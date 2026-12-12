/**
 * history-healing — normalize a loaded item log before it drives a turn.
 *
 * Original New CC implementation. Persisted history can drift or arrive partially
 * written (missing ids, wrong-typed fields, orphaned tool results). Feeding such
 * items to the model breaks tool_use↔tool_result pairing. This repairs what it
 * can (fills ids, coerces output to string) and drops what it can't, returning a
 * clean `TurnItem[]` plus a small report for logging.
 */

import type { TurnItem } from '../contracts/items';
import type { CoreModelFilePart, CoreModelImagePart } from '../contracts/model';

export interface HealReport {
  kept: number;
  repaired: number;
  dropped: number;
  /** Orphaned tool_call / tool_result items removed to keep provider pairing valid. */
  unpaired: number;
}

const STATUSES = new Set(['user_message', 'assistant_text', 'tool_call', 'tool_result', 'error']);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function healHistory(
  raw: readonly unknown[],
  makeId: (scope: string) => string
): { items: TurnItem[]; report: HealReport } {
  const items: TurnItem[] = [];
  let repaired = 0;
  let dropped = 0;

  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record || !str(record.type) || !STATUSES.has(record.type as string)) {
      dropped += 1;
      continue;
    }
    const ensureId = (): string => {
      if (str(record.id)) return record.id as string;
      repaired += 1;
      return makeId('item');
    };

    switch (record.type) {
      case 'user_message': {
        const text = str(record.text);
        if (text === undefined) {
          dropped += 1;
          break;
        }
        const images = Array.isArray(record.images)
          ? (record.images as CoreModelImagePart[])
          : undefined;
        const files = Array.isArray(record.files)
          ? (record.files as CoreModelFilePart[])
          : undefined;
        items.push({
          type: 'user_message',
          id: ensureId(),
          text,
          ...(images ? { images } : {}),
          ...(files ? { files } : {}),
        });
        break;
      }
      case 'assistant_text': {
        const text = str(record.text) ?? '';
        const reasoning = str(record.reasoning);
        if (!text && !reasoning) {
          dropped += 1;
          break;
        }
        items.push({ type: 'assistant_text', id: ensureId(), text, reasoning });
        break;
      }
      case 'tool_call': {
        const toolCallId = str(record.toolCallId);
        const toolName = str(record.toolName);
        const input = asRecord(record.input);
        if (!toolCallId || !toolName) {
          dropped += 1;
          break;
        }
        items.push({ type: 'tool_call', id: ensureId(), toolCallId, toolName, input: input ?? {} });
        break;
      }
      case 'tool_result': {
        const toolCallId = str(record.toolCallId);
        const toolName = str(record.toolName);
        if (!toolCallId || !toolName) {
          dropped += 1;
          break;
        }
        const output =
          str(record.output) ?? (record.output === undefined ? '' : String(record.output));
        const images = Array.isArray(record.images)
          ? (record.images as CoreModelImagePart[])
          : undefined;
        items.push({
          type: 'tool_result',
          id: ensureId(),
          toolCallId,
          toolName,
          output,
          isError: typeof record.isError === 'boolean' ? record.isError : undefined,
          ...(images ? { images } : {}),
        });
        break;
      }
      case 'error': {
        const message = str(record.message);
        if (message === undefined) {
          dropped += 1;
          break;
        }
        items.push({ type: 'error', id: ensureId(), message });
        break;
      }
      default:
        dropped += 1;
    }
  }

  // Match the same assistant/tool batches that itemsToMessages will emit.
  // IDs may be reused on later turns. Never borrow an old result or infer a
  // missing one, and never replay a tool to repair interrupted history.
  const keep = new Set<TurnItem>();
  const pending = new Map<string, Extract<TurnItem, { type: 'tool_call' }> | null>();
  let inResults = false;
  for (const item of items) {
    if (item.type === 'tool_result') {
      inResults = true;
      const call = pending.get(item.toolCallId);
      if (call && item.toolName === call.toolName) {
        keep.add(call);
        keep.add(item);
        pending.delete(item.toolCallId);
      }
      continue;
    }
    if (inResults || item.type === 'user_message' || item.type === 'error') pending.clear();
    inResults = false;
    if (item.type === 'tool_call') {
      // Two calls sharing an ID in the same batch are ambiguous.
      pending.set(item.toolCallId, pending.has(item.toolCallId) ? null : item);
    } else {
      keep.add(item);
    }
  }
  const paired = items.filter((item) => keep.has(item));
  const unpaired = items.length - paired.length;
  return { items: paired, report: { kept: paired.length, repaired, dropped, unpaired } };
}
