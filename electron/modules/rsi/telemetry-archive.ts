import path from 'node:path';
import { z } from 'zod';
import {
  rsiArchiveEntrySchema,
  rsiProposalIdSchema,
  rsiReviewArchiveEntrySchema,
  rsiSlotSchema,
  rsiTargetSchema,
  RSI_OUTCOME_LIMIT,
  type RsiArchiveEntry,
} from '../../shared/rsi';
import { readVaultSidecar, withVault, writeAtomic } from '../memory/vault';

export {
  rsiProposalIdSchema,
  rsiReviewArchiveEntrySchema,
  rsiSlotSchema,
  rsiTargetSchema,
  RSI_OUTCOME_LIMIT,
  type RsiArchiveEntry,
};
const OUTCOMES_FILENAME = 'rsi-outcomes.jsonl';
const ARCHIVE_FILENAME = 'rsi-archive.jsonl';

const outcomeSchema = z.object({
  slot: rsiSlotSchema,
  target: rsiTargetSchema,
  latencyMs: z.number().nonnegative(),
  succeeded: z.boolean(),
  retried: z.boolean(),
  userRegenerated: z.boolean(),
  timestamp: z.iso.datetime({ offset: true }),
});

export type RsiOutcome = z.infer<typeof outcomeSchema>;

function parseRecentRows<T>(raw: string, schema: z.ZodType<T>): T[] {
  const rows: T[] = [];
  for (const line of raw.trimEnd().split('\n').reverse()) {
    if (!line.trim()) continue;
    try {
      const parsed = schema.safeParse(JSON.parse(line));
      if (parsed.success) rows.push(parsed.data);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (rows.length === RSI_OUTCOME_LIMIT) break;
  }
  return rows.reverse();
}

function writeRows(filePath: string, rows: readonly unknown[]): Promise<void> {
  const content = rows.map((row) => JSON.stringify(row)).join('\n');
  return writeAtomic(filePath, content ? `${content}\n` : '');
}

export async function readRsiRows<T>(
  directory: string,
  filename: string,
  schema: z.ZodType<T>
): Promise<T[]> {
  const raw = await readVaultSidecar(path.join(directory, filename));
  return raw === null ? [] : parseRecentRows(raw, schema);
}

export function appendRsiRow<T>(
  vaultDir: string,
  filename: string,
  schema: z.ZodType<T>,
  row: T,
  sameEntry?: (previous: T, next: T) => boolean
): Promise<void> {
  return withVault(vaultDir, (directory) =>
    appendRsiRowLocked(directory, filename, schema, row, sameEntry)
  );
}

/** Caller already holds the vault lock. */
export async function appendRsiRowLocked<T>(
  directory: string,
  filename: string,
  schema: z.ZodType<T>,
  row: T,
  sameEntry?: (previous: T, next: T) => boolean
): Promise<void> {
  const entry = schema.parse(row);
  const rows = await readRsiRows(directory, filename, schema);
  if (sameEntry && rows.some((previous) => sameEntry(previous, entry))) return;
  rows.push(entry);
  await writeRows(path.join(directory, filename), rows.slice(-RSI_OUTCOME_LIMIT));
}

/** The schema allowlists the persisted fields, even when a caller passes a wider object. */
export function recordRsiOutcome(vaultDir: string, outcome: RsiOutcome): Promise<void> {
  return appendRsiRow(vaultDir, OUTCOMES_FILENAME, outcomeSchema, outcome);
}

export async function readRsiOutcomes(vaultDir: string): Promise<RsiOutcome[]> {
  const raw = await readVaultSidecar(path.join(vaultDir, OUTCOMES_FILENAME));
  return raw === null ? [] : parseRecentRows(raw, outcomeSchema);
}

export async function pruneRsiOutcomes(vaultDir: string): Promise<void> {
  await withVault(vaultDir, async (directory) => {
    const filePath = path.join(directory, OUTCOMES_FILENAME);
    const raw = await readVaultSidecar(filePath);
    if (raw !== null) await writeRows(filePath, parseRecentRows(raw, outcomeSchema));
  });
}

export function recordRsiArchiveEntry(vaultDir: string, entry: RsiArchiveEntry): Promise<void> {
  return appendRsiRow(vaultDir, ARCHIVE_FILENAME, rsiArchiveEntrySchema, entry);
}

/** Caller holds the vault lock while completing a review. */
export function recordRsiReviewLocked(
  directory: string,
  entry: z.infer<typeof rsiReviewArchiveEntrySchema>
): Promise<void> {
  return appendRsiRowLocked(
    directory,
    ARCHIVE_FILENAME,
    rsiArchiveEntrySchema,
    entry,
    (previous, next) => previous.id === next.id
  );
}

export function readRsiArchiveEntries(vaultDir: string): Promise<RsiArchiveEntry[]> {
  return readRsiRows(vaultDir, ARCHIVE_FILENAME, rsiArchiveEntrySchema);
}
