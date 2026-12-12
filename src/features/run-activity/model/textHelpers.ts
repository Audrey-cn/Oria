import type { DiffSummary, DiffSummaryFile } from '../../../entities/run';

export function pickFirstString(
  record: Record<string, unknown>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

export function compactOneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 140);
}

export function parseDiffSummary(detail?: string): DiffSummary | undefined {
  if (!detail) return undefined;
  const files: DiffSummaryFile[] = detail
    .split('\n')
    .map((line) =>
      /^(added|modified|deleted|renamed|untracked):\s+(.+?)(?:\s+\(\+(\d+)\/-(\d+)\))?\s*$/.exec(
        line.trim()
      )
    )
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => ({
      kind: match[1] as DiffSummaryFile['kind'],
      path: match[2],
      additions: match[3] ? Number.parseInt(match[3], 10) : undefined,
      deletions: match[4] ? Number.parseInt(match[4], 10) : undefined,
    }));

  if (files.length === 0 && !/No file changes detected/i.test(detail)) return undefined;

  const additions = files.reduce((sum, f) => sum + (f.additions ?? 0), 0);
  const deletions = files.reduce((sum, f) => sum + (f.deletions ?? 0), 0);

  return {
    fileCount: files.length,
    additions,
    deletions,
    hasChanges: files.length > 0,
    files,
  };
}
