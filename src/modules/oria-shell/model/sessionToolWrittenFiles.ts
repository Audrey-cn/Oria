import type { OutcomeArtifact, TurnOutcome, TurnOutcomeIndex } from '../../../entities/run';

export interface SessionToolWrittenFile {
  path: string;
  title: string;
  kind: Extract<OutcomeArtifact['kind'], 'file' | 'image'>;
}

export interface SessionTurnWrittenFiles {
  turnId: string;
  turnLabel: string;
  updatedAt: Date;
  files: SessionToolWrittenFile[];
}

/**
 * Right-rail "this session's files" — ONLY file/image outputs from tool write
 * inference (TurnOutcome.outputs). No change-tracker / file watcher.
 */
export function buildSessionToolWrittenFiles(
  index: TurnOutcomeIndex | null | undefined,
  language: 'zh' | 'en' = 'en'
): SessionTurnWrittenFiles[] {
  if (!index?.all?.length) return [];
  const turns: SessionTurnWrittenFiles[] = [];
  let turnOrdinal = 0;
  for (const outcome of index.all) {
    if (!outcome.scope) turnOrdinal += 1;
    const files = filesFromOutcome(outcome);
    if (!files.length) continue;
    turns.push({
      turnId: outcome.id,
      turnLabel:
        outcome.scope === 'session'
          ? language === 'zh'
            ? '会话文件 · 轮次未确定'
            : 'Session files · turn unknown'
          : language === 'zh'
            ? `第 ${turnOrdinal} 轮`
            : `Turn ${turnOrdinal}`,
      updatedAt: outcome.updatedAt,
      files,
    });
  }
  return turns;
}

function filesFromOutcome(outcome: TurnOutcome): SessionToolWrittenFile[] {
  const seen = new Set<string>();
  const files: SessionToolWrittenFile[] = [];
  for (const artifact of outcome.outputs) {
    // Accept only tool write events — structured outputs from write-like tools.
    if (artifact.source !== 'structured') continue;
    if (artifact.kind !== 'file' && artifact.kind !== 'image') continue;
    const path = artifact.value.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    files.push({
      path,
      title: artifact.title || path.replaceAll('\\', '/').split('/').at(-1) || path,
      kind: artifact.kind,
    });
  }
  return files;
}
