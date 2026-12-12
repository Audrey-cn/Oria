import path from 'node:path';
import { z } from 'zod';
import type { DreamRunStatus } from '../../../src/types/electron-api-features';
import { loggerService } from '../logger/service';
import { readVaultSidecar, withVault, writeAtomic } from './vault';

// This is a one-run diagnostic and a cursor, never a second copy of the notes or model output.
const filename = '_dream-run.json';
const storedRun = z.object({
  ranAt: z.string().datetime(),
  outcome: z.enum([
    'no-pairs',
    'model-empty',
    'filtered',
    'duplicate',
    'changed',
    'generated',
    'model-call',
    'invalid-response',
    'truncated',
    'reasoning-only',
    'blocked',
  ]),
  scannedNotes: z.number().int().nonnegative(),
  candidatePairs: z.number().int().min(0).max(2),
  proposals: z.number().int().nonnegative(),
  calls: z.number().int().min(0).max(4).optional(),
  repairs: z.number().int().min(0).max(2).optional(),
  recoveries: z.number().int().min(0).max(2).optional(),
  cursor: z
    .string()
    .regex(/^spark-[a-f0-9]{32}$/)
    .optional(),
});

async function loadStoredRun(directory: string) {
  const raw = await readVaultSidecar(path.join(directory, filename), 4096);
  if (raw === null) return;
  const result = storedRun.parse(JSON.parse(raw));
  if (Date.parse(result.ranAt) <= Date.now()) return result;
}

export async function readDreamRun(directory: string) {
  try {
    return await loadStoredRun(directory);
  } catch {
    // A missing or corrupt diagnostic must never prevent reading valid ideas.
    loggerService.log('warn', 'Could not read the last Dream run summary', 'memory');
  }
}

export async function recordDreamRun(vaultPath: string, status: DreamRunStatus, cursor?: string) {
  loggerService.log('info', 'Dream run completed', 'memory', status);
  try {
    await withVault(vaultPath, async (directory) => {
      // Unlike a display read, an unreadable sidecar must block replacement.
      const current = await loadStoredRun(directory);
      // An older, slower request may finish after a newer manual run.
      if (current && Date.parse(current.ranAt) > Date.parse(status.ranAt)) return;
      await writeAtomic(
        path.join(directory, filename),
        JSON.stringify({ ...status, cursor }) + '\n'
      );
    });
  } catch {
    loggerService.log('warn', 'Could not save the last Dream run summary', 'memory');
  }
}
