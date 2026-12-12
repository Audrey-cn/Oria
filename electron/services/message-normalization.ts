import type { ChatMessageDB } from './database-types';

export function normalizeLegacyMessageRows(rows: readonly ChatMessageDB[]): ChatMessageDB[] {
  const normalized: ChatMessageDB[] = [];
  const previousBySequence = new Map<string, { index: number; row: ChatMessageDB }>();

  for (const persistedRow of rows) {
    const row = normalizeLegacyMessageSource(persistedRow);
    const sequenceKey = [row.session_id, row.role, canonicalLegacyContent(row.content)].join(
      '\u0000'
    );
    const previous = previousBySequence.get(sequenceKey);
    if (previous && isKnownDualWriterPair(previous.row, row)) {
      normalized[previous.index] = preferMessageRecord(previous.row, row);
      previousBySequence.delete(sequenceKey);
      continue;
    }
    normalized.push(row);
    previousBySequence.set(sequenceKey, { index: normalized.length - 1, row });
  }

  return normalized;
}

function normalizeLegacyMessageSource(row: ChatMessageDB): ChatMessageDB {
  return row.source === 'cline-sdk' ? { ...row, source: 'newcc-native' } : row;
}

function isKnownDualWriterPair(left: ChatMessageDB, right: ChatMessageDB): boolean {
  if (
    left.session_id !== right.session_id ||
    left.role !== right.role ||
    canonicalLegacyContent(left.content) !== canonicalLegacyContent(right.content)
  ) {
    return false;
  }

  const leftIsCore = left.id.startsWith('item_');
  const rightIsCore = right.id.startsWith('item_');
  if (leftIsCore === rightIsCore) return false;

  const leftTime = new Date(left.timestamp).getTime();
  const rightTime = new Date(right.timestamp).getTime();
  return (
    Number.isFinite(leftTime) &&
    Number.isFinite(rightTime) &&
    Math.abs(rightTime - leftTime) <= 2_000
  );
}

function canonicalLegacyContent(content: string): string {
  return content.replace(/\s+/gu, ' ').trim();
}

function preferMessageRecord(left: ChatMessageDB, right: ChatMessageDB): ChatMessageDB {
  const leftMetadata = metadataCount(left);
  const rightMetadata = metadataCount(right);
  if (leftMetadata !== rightMetadata) return leftMetadata > rightMetadata ? left : right;
  return left.id.startsWith('item_') ? right : left;
}

function metadataCount(message: ChatMessageDB): number {
  return [message.source, message.plan_steps, message.tool_call].filter(Boolean).length;
}
