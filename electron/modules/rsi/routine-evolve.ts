import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { routineHashSchema, routineTuneProposalSchema } from '../../shared/rsi';
import type { BotTaskRecord } from '../bot-task-ledger/types';
import { loggerService } from '../logger/service';
import { getVaultConfig, withVault, writeAtomic } from '../memory/vault';
import { rsiProposalId } from './routing-advisor';
import { readRsiRows, RSI_OUTCOME_LIMIT } from './telemetry-archive';

const FILENAME = 'rsi-routine-signals.jsonl';
const routineSignalSchema = z.object({
  routineId: routineHashSchema,
  runId: routineHashSchema.optional(),
  durationMs: z.int().nonnegative(),
  succeeded: z.boolean(),
  userAdopted: z.boolean(),
  timestamp: z.iso.datetime({ offset: true }),
});

export type RsiRoutineSignal = z.infer<typeof routineSignalSchema>;

export function hashRsiRoutineId(routineId: string): string {
  return createHash('sha256').update(routineId).digest('hex').slice(0, 32);
}

export function recordRsiRoutineSignal(vaultDir: string, signal: RsiRoutineSignal): Promise<void> {
  const entry = routineSignalSchema.parse({
    ...signal,
    routineId: hashRsiRoutineId(signal.routineId),
    ...(signal.runId ? { runId: hashRsiRoutineId(signal.runId) } : {}),
  });
  return withVault(vaultDir, async (directory) => {
    const rows = await readRsiRoutineSignals(directory);
    const index = entry.runId ? rows.findIndex((row) => row.runId === entry.runId) : -1;
    if (index === -1) rows.push(entry);
    else if (entry.userAdopted && !rows[index].userAdopted) rows[index].userAdopted = true;
    else return;
    const content = rows
      .slice(-RSI_OUTCOME_LIMIT)
      .map((row) => JSON.stringify(row))
      .join('\n');
    await writeAtomic(path.join(directory, FILENAME), content + '\n');
  });
}

export async function recordRsiRoutineTaskSettlement(task: BotTaskRecord): Promise<void> {
  if (task.finishedAt === undefined) return;
  const metadata = task.metadata;
  const scheduled = ['cron_interval', 'scheduled', 'routine'].includes(
    String(metadata?.triggerType)
  );
  const identity = [
    metadata?.routineId,
    metadata?.scheduleId,
    ...(scheduled || task.tier === 'overnight' ? [metadata?.triggerKey] : []),
  ].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  if (!identity && !scheduled && task.tier !== 'overnight') return;
  try {
    const { vaultPath } = await getVaultConfig();
    await recordRsiRoutineSignal(vaultPath, {
      routineId: identity ?? JSON.stringify([task.botId, task.title]),
      runId: task.id,
      durationMs: Math.max(0, Math.trunc(task.finishedAt - (task.startedAt ?? task.createdAt))),
      succeeded: task.status === 'completed',
      userAdopted: task.delivery?.acknowledgedAt != null || metadata?.userAdopted === true,
      timestamp: new Date(task.finishedAt).toISOString(),
    });
  } catch (error) {
    loggerService.log('warn', 'Could not record routine outcome', 'rsi', {
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

export function readRsiRoutineSignals(vaultDir: string): Promise<RsiRoutineSignal[]> {
  return readRsiRows(vaultDir, FILENAME, routineSignalSchema);
}

export function synthesizeRoutineRsiProposals(signals: readonly RsiRoutineSignal[]) {
  const groups = new Map<string, RsiRoutineSignal[]>();
  for (const input of signals.slice(-RSI_OUTCOME_LIMIT)) {
    const signal = routineSignalSchema.parse(input);
    const runs = groups.get(signal.routineId) ?? [];
    runs.push(signal);
    groups.set(signal.routineId, runs);
  }
  const proposals: z.infer<typeof routineTuneProposalSchema>[] = [];
  for (const [routineId, runs] of groups) {
    const samples = runs.length;
    if (samples < 5) continue;
    const adoptionRate = runs.filter(({ userAdopted }) => userAdopted).length / samples;
    const failureRate = runs.filter(({ succeeded }) => !succeeded).length / samples;
    if (adoptionRate >= 0.25 && failureRate < 0.6) continue;
    const recommendation = failureRate >= 0.6 ? 'review-failures' : 'review-cadence';
    proposals.push({
      id: rsiProposalId('routine-tune', routineId, recommendation),
      kind: 'routine-tune',
      status: 'pending',
      routineId,
      recommendation,
      rationale:
        recommendation === 'review-failures'
          ? 'Review routine prerequisites before the next scheduled run.'
          : 'Review the routine schedule and whether its output is still useful.',
      evidence: { samples, adoptionRate, failureRate },
      verifierGate: 'routine-review',
    });
  }
  return proposals;
}
