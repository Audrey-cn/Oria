import { z } from 'zod';
import {
  rpeToolCategorySchema as toolCategory,
  rpeFailureKindSchema as failureKind,
  rpeWorkflowRuleProposalSchema,
} from '../../shared/rsi';
import { rsiProposalId } from './routing-advisor';
import { withVault } from '../memory/vault';
import {
  appendRsiRowLocked,
  appendRsiRow,
  readRsiRows,
  RSI_OUTCOME_LIMIT,
} from './telemetry-archive';

import { digestSchema, recipeSchema, withdrawExperience } from './rpe-experience';

const FILENAME = 'rsi-rpe-signals.jsonl';
const rpeSignalSchema = z
  .object({
    toolCategory,
    failureKind: failureKind.nullable(),
    scope: digestSchema.optional(),
    filterResetSchema: digestSchema.optional(),
    eventId: digestSchema.optional(),
    capability: z
      .string()
      .regex(/^[a-zA-Z0-9_.-]{1,96}$/)
      .optional(),
    version: digestSchema.optional(),
    recipe: recipeSchema.optional(),
    withdrawn: digestSchema.optional(),
    succeeded: z.boolean(),
    timestamp: z.iso.datetime({ offset: true }),
  })
  .refine((signal) => signal.succeeded === (signal.failureKind === null));

export type RsiRpeSignal = z.infer<typeof rpeSignalSchema>;

export function recordRsiRpeSignal(vaultDir: string, signal: RsiRpeSignal): Promise<void> {
  return appendRsiRow(
    vaultDir,
    FILENAME,
    rpeSignalSchema,
    signal,
    (old, next) => !!next.eventId && old.eventId === next.eventId
  );
}

export function readRsiRpeSignals(vaultDir: string): Promise<RsiRpeSignal[]> {
  return readRsiRows(vaultDir, FILENAME, rpeSignalSchema);
}

/** Serialize the active-run check with new deliveries and concurrent feedback. */
export function withdrawActiveRecipe(
  vault: string,
  scope: string,
  operationId: string,
  runId: string,
  isCurrent: () => Promise<boolean>
) {
  return withVault(vault, async (directory) => {
    const rows = await readRsiRpeSignals(directory);
    const feedback = withdrawExperience(rows, scope, operationId, runId);
    if (!feedback || !(await isCurrent())) return false;
    await appendRsiRowLocked(directory, FILENAME, rpeSignalSchema, feedback);
    return true;
  });
}

const rules: Record<z.infer<typeof failureKind>, string> = {
  'missing-input': 'Check required inputs before starting the operation.',
  conflict: 'Check for conflicting state before continuing.',
  unsupported: 'Check that the requested operation is supported before submitting it.',
  'verification-failed':
    'Require a successful verification result before continuing dependent steps.',
  interrupted: 'Check the existing operation state before retrying.',
};

export function synthesizeRpeRsiProposals(signals: readonly RsiRpeSignal[]) {
  const all = signals.slice(-RSI_OUTCOME_LIMIT).map((signal) => rpeSignalSchema.parse(signal));
  const proposals: z.infer<typeof rpeWorkflowRuleProposalSchema>[] = [];
  const buckets = new Map<string, RsiRpeSignal[]>();
  for (const row of all) {
    const key = JSON.stringify([row.scope, row.capability, row.version]);
    const group = buckets.get(key) ?? [];
    if (!row.withdrawn) group.push(row);
    buckets.set(key, group);
  }
  for (const recent of buckets.values())
    for (const failure of failureKind.options) {
      const matching = recent.filter((signal) => signal.failureKind === failure);
      if (matching.length < 3) continue;
      const category = matching[0].toolCategory;
      const singleCategory = matching.every(({ toolCategory }) => toolCategory === category);
      const samples = singleCategory
        ? recent.filter(({ toolCategory }) => toolCategory === category).length
        : recent.length;
      proposals.push({
        id: rsiProposalId(
          'rpe-workflow-rule',
          failure,
          ...(matching[0].scope
            ? [
                matching[0].scope,
                matching[0].capability ?? '',
                matching[0].version ?? '',
                matching[0].eventId ?? '',
              ]
            : [])
        ),
        kind: 'workflow-rule',
        status: 'pending',
        verifierGate: 'workflow-review',
        rationale: rules[failure],
        evidence: {
          toolCategory: singleCategory ? category : 'multiple',
          failureKind: failure,
          ...(matching[0].scope
            ? { scope: matching[0].scope, capability: matching[0].capability }
            : {}),
          samples,
          occurrences: matching.length,
        },
      });
    }
  return proposals;
}
