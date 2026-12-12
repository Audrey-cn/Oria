import { assistantMessageDisplayText } from '../../../shared/utils/assistantMessageDisplayText';
import { userMessageDisplayText } from '../../../shared/utils/userMessageDisplayText';
import { toolFileChanges } from './botFileChanges';
import type { BotMessage, BotThread, BotToolStep } from './types';

const nonempty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;
const index = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
const uids = (message: BotMessage) =>
  [message.messageUid, ...(message.absorbedMessageUids ?? [])].filter(Boolean);

/** Strong identities must never collapse two different turns with the same prose. */
function matchRank(left: BotMessage, right: BotMessage): number {
  if (left.role !== right.role) return 0;
  const a = uids(left);
  const b = uids(right);
  if (a.some((id) => b.includes(id))) return 3;
  if (left.turnId && right.turnId) {
    if (left.turnId !== right.turnId) return 0;
    if (left.segment !== undefined && right.segment !== undefined)
      return left.segment === right.segment ? 2 : 0;
  }
  if (a.length && b.length) return 0;
  const raw = normalize(left.text);
  if (raw && raw === normalize(right.text)) return 1;
  const displayText =
    left.role === 'user'
      ? userMessageDisplayText
      : left.role === 'assistant'
        ? assistantMessageDisplayText
        : undefined;
  if (!displayText) return 0;
  const text = normalize(displayText(left.text));
  return text && text === normalize(displayText(right.text)) ? 1 : 0;
}

function mergeProcess(durable: BotMessage, live: BotMessage): BotMessage {
  const tools = new Map((live.toolSteps ?? []).map((step) => [step.id, step]));
  for (const step of durable.toolSteps ?? [])
    tools.set(step.id, { ...tools.get(step.id), ...step });
  return {
    ...live,
    ...durable,
    pending: durable.pending,
    reasoning:
      [
        ...new Set(
          [live.reasoning ?? '', durable.reasoning ?? '']
            .flatMap((text) => text.split(/\n{2,}/))
            .map((text) => text.trim())
            .filter(Boolean)
        ),
      ].join('\n\n') || undefined,
    ...(tools.size ? { toolSteps: [...tools.values()] } : {}),
    ...(durable.artifactPaths?.length || live.artifactPaths?.length
      ? {
          artifactPaths: [
            ...new Set([...(live.artifactPaths ?? []), ...(durable.artifactPaths ?? [])]),
          ],
        }
      : {}),
  };
}

type RecoverableStream = BotStreamDraft &
  Pick<BotThread, 'messages' | 'interruptedTurn'> &
  Partial<Pick<BotThread, 'error'>>;

export function interruptBotStream(
  thread: RecoverableStream,
  notice: string | null,
  reconnecting = false
) {
  const previous = thread.interruptedTurn?.reply;
  const reply: BotMessage =
    previous && !thread.draft.trim()
      ? previous
      : {
          id: `interrupted:${crypto.randomUUID()}`,
          role: 'assistant',
          text: thread.draft,
          timestamp: new Date().toISOString(),
          ...botDraftMessage(thread),
          artifactPaths: thread.draftArtifactPaths,
        };
  return {
    running: false,
    activeToolIds: [],
    activeToolLabel: undefined,
    messages:
      reply !== previous && reply.text.trim() ? [...thread.messages, reply] : thread.messages,
    ...clearBotStreamDraft(),
    // Revoking the viewer's lease does not establish that the worker exited.
    // Preserve the partial for replay, but wait for a terminal result before
    // requesting user action. Never erase an unrelated operation error.
    interruptedTurn: { reply, notice, ...(reconnecting ? { reconnecting } : {}) },
    error: thread.error ?? (reconnecting ? null : notice),
  };
}

// A completion can arrive before the history read catches up. It may replace only
// its own interrupted answer, and never acts as a permission or submission receipt.
export function recoverBotCompletion(thread: RecoverableStream, payload: Record<string, unknown>) {
  const interrupted = thread.interruptedTurn;
  if (
    !interrupted ||
    payload.error ||
    payload.status === 'error' ||
    payload.status === 'interrupted' ||
    payload.kind === 'digest'
  )
    return;
  const text = typeof payload.text === 'string' && payload.text ? payload.text : payload.rendered;
  if (typeof text !== 'string' || !text.trim()) return;
  const { reply, notice } = interrupted;
  const complete = {
    ...reply,
    ...botDraftMessage(reduceBotStreamDraft(clearBotStreamDraft(), 'message.complete', payload)),
    text,
  };
  if (thread.draftTurnId && thread.draftTurnId !== complete.turnId) return;
  if (interruptedReplyIndex([complete], [], reply) < 0) return;
  const final = mergeProcess(complete, reply);
  return {
    ...clearBotStreamDraft(),
    running: false,
    activeToolIds: [],
    activeToolLabel: undefined,
    messages: thread.messages.some((row) => row.id === reply.id)
      ? thread.messages.map((row) => (row.id === reply.id ? final : row))
      : [...thread.messages, final],
    interruptedTurn: { reply: final, notice },
    error: thread.error === notice ? null : (thread.error ?? null),
  };
}

function interruptedReplyIndex(
  durable: readonly BotMessage[],
  context: readonly BotMessage[],
  reply: BotMessage,
  settled = false
) {
  const isAnswer = (row: BotMessage) =>
    row.role === 'assistant' && row.kind !== 'digest' && !!row.text.trim();
  const exact = durable.findIndex((row) => isAnswer(row) && matchRank(row, reply) >= 2);
  if (exact >= 0) return exact;

  // Older transcripts have no UIDs. Consume earlier rows in order, including repeated
  // prompts, so an earlier answer or a different turn cannot confirm the interrupted one.
  let cursor = -1;
  let promptMatched: boolean | undefined;
  for (const row of context) {
    if (row.role === 'system' || row.kind === 'digest') continue;
    const at = durable.findIndex((other, i) => i > cursor && matchRank(row, other) > 0);
    if (row.role === 'user') promptMatched = at >= 0;
    if (at >= 0) cursor = at;
  }
  if (promptMatched === false) return -1;
  const prefix = normalize(assistantMessageDisplayText(reply.text));
  for (let i = cursor + 1; i < durable.length; i++) {
    const row = durable[i];
    if (row.role === 'user' && promptMatched) break;
    if (!isAnswer(row)) continue;
    if (reply.turnId && row.turnId && reply.turnId !== row.turnId) continue;
    if (reply.segment !== undefined && row.segment !== undefined && reply.segment !== row.segment)
      continue;
    if (uids(reply).length && uids(row).length) continue;
    if (reply.turnId && row.turnId === reply.turnId) return i;
    if (settled && promptMatched && durable[cursor]?.role === 'user') return i;
    if (prefix && normalize(row.text).startsWith(prefix)) return i;
  }
  return -1;
}

export function reconcileBotSnapshot(
  durable: readonly BotMessage[],
  thread: BotThread,
  atRead: readonly BotMessage[]
): Pick<BotThread, 'messages' | 'interruptedTurn' | 'error'> {
  const interrupted = thread.interruptedTurn;
  if (!interrupted)
    return { messages: reconcileBotHistory(durable, thread, atRead), error: thread.error };
  const { reply, notice } = interrupted;
  const position = thread.messages.findIndex((message) => message.id === reply.id);
  const context = position < 0 ? thread.messages : thread.messages.slice(0, position);
  const index = interruptedReplyIndex(durable, context, reply, !thread.running);
  // Keep the partial out of generic prose matching. A lagging history can still be
  // missing the user row, which must remain available for the next reconciliation.
  const local = {
    ...thread,
    messages: thread.messages.filter((message) => message.id !== reply.id),
  };
  const prompt = context.findLast((message) => message.role === 'user');
  const messages = reconcileBotHistory(
    durable,
    local,
    index < 0 && prompt ? atRead.filter((message) => message.id !== prompt.id) : atRead
  );
  if (index < 0) {
    if (position >= 0) messages.push(reply);
    return { messages, interruptedTurn: interrupted, error: thread.error };
  }
  messages[index] = mergeProcess(messages[index], reply);
  return {
    messages,
    interruptedTurn: undefined,
    error: thread.error === notice ? null : thread.error,
  };
}

/** History orders settled turns. Only in-flight work or writes after this read may trail it. */
export function reconcileBotHistory(
  durable: readonly BotMessage[],
  thread: BotThread,
  atRead: readonly BotMessage[]
): BotMessage[] {
  const used = new Set<number>();
  const usedProcess = new Set<number>();
  let lastMatched = -1;
  const messages = durable.map((historic) => {
    let best = -1;
    let rank = 0;
    thread.messages.forEach((live, position) => {
      if (used.has(position)) return;
      const candidate = matchRank(historic, live);
      if (candidate > rank) {
        best = position;
        rank = candidate;
      }
    });
    let result = historic;
    const matches =
      best < 0
        ? []
        : rank >= 2
          ? thread.messages.flatMap((live, position) =>
              !used.has(position) && matchRank(historic, live) >= 2 ? [position] : []
            )
          : [best];
    let process = thread.messages[matches[0]];
    for (const position of matches) {
      used.add(position);
      lastMatched = Math.max(lastMatched, position);
      process = mergeProcess(thread.messages[position], process);
    }
    if (process) result = mergeProcess(historic, process);
    const cached = thread.settledProcessMessages ?? [];
    const strong = cached.flatMap((message, at) =>
      !usedProcess.has(at) && matchRank(historic, message) >= 2 ? [at] : []
    );
    const exact = strong.length
      ? -1
      : cached.findIndex(
          (message, at) => !usedProcess.has(at) && matchRank(historic, message) === 1
        );
    for (const at of strong.length ? strong : exact < 0 ? [] : [exact]) {
      usedProcess.add(at);
      result = mergeProcess(result, cached[at]);
    }
    return result;
  });
  const before = new Map(atRead.map((message) => [message.id, message]));
  const lastUser = thread.messages.map((message) => message.role).lastIndexOf('user');
  thread.messages.forEach((message, position) => {
    if (used.has(position) || message.id.startsWith('completion:')) return;
    const previous = before.get(message.id);
    const newer =
      !previous ||
      previous.text !== message.text ||
      previous.reasoning !== message.reasoning ||
      JSON.stringify(previous.toolSteps) !== JSON.stringify(message.toolSteps);
    const active =
      thread.running &&
      (thread.draftTurnId && message.turnId
        ? thread.draftTurnId === message.turnId
        : position > lastMatched && position >= lastUser);
    if (active || (newer && position > lastMatched)) messages.push(message);
  });
  return messages;
}

export type BotStreamDraft = Pick<
  BotThread,
  | 'draft'
  | 'draftArtifactPaths'
  | 'draftTurnId'
  | 'draftSegment'
  | 'draftMessageUid'
  | 'draftAbsorbedMessageUids'
  | 'draftOffset'
  | 'draftChunks'
  | 'draftReasoning'
  | 'draftToolSteps'
>;

export const clearBotStreamDraft = (): BotStreamDraft => ({
  draft: '',
  draftArtifactPaths: [],
  draftTurnId: undefined,
  draftSegment: undefined,
  draftMessageUid: undefined,
  draftAbsorbedMessageUids: undefined,
  draftOffset: undefined,
  draftChunks: [],
  draftReasoning: undefined,
  draftToolSteps: [],
});

/** Keep sparse UTF-16 ranges until contiguous; the first received bytes own overlaps. */
export function applyBotDelta(
  draft: string,
  chunks: BotThread['draftChunks'],
  text: string,
  offset: unknown
): { draft: string; draftChunks: BotThread['draftChunks'] } {
  const start = index(offset);
  if (start === undefined) return { draft: draft + text, draftChunks: chunks };
  const pending = [...(chunks ?? [])];
  let cursor = Math.max(start, draft.length);
  const end = start + text.length;
  while (cursor < end) {
    const covered = pending.find(
      (chunk) => chunk.offset <= cursor && chunk.offset + chunk.text.length > cursor
    );
    if (covered) {
      cursor = covered.offset + covered.text.length;
      continue;
    }
    const next = Math.min(
      end,
      ...pending.filter((chunk) => chunk.offset > cursor).map((chunk) => chunk.offset)
    );
    pending.push({ offset: cursor, text: text.slice(cursor - start, next - start) });
    cursor = next;
  }
  pending.sort((a, b) => a.offset - b.offset);
  while (pending.length && pending[0].offset <= draft.length) {
    const chunk = pending.shift()!;
    draft += chunk.text.slice(Math.max(0, draft.length - chunk.offset));
  }
  return { draft, draftChunks: pending };
}

export function reduceBotStreamDraft<T extends BotStreamDraft>(
  thread: T,
  type: string,
  payload: Record<string, unknown>
): T {
  const turnId = nonempty(payload.turn_id ?? payload.turnId);
  const segment = index(payload.segment);
  const newTurn = !!turnId && !!thread.draftTurnId && turnId !== thread.draftTurnId;
  if (newTurn && type !== 'message.start') return thread;
  const newSegment =
    segment !== undefined && thread.draftSegment !== undefined && segment !== thread.draftSegment;
  if (!newTurn && newSegment && segment! < thread.draftSegment!) return thread;
  const base = newTurn
    ? { ...thread, ...clearBotStreamDraft() }
    : newSegment
      ? {
          ...thread,
          ...clearBotStreamDraft(),
          draftTurnId: thread.draftTurnId,
          draftReasoning: thread.draftReasoning,
          draftToolSteps: thread.draftToolSteps,
          draftArtifactPaths: thread.draftArtifactPaths,
        }
      : thread;
  const messageUid = nonempty(payload.message_uid ?? payload.messageUid);
  const absorbed = payload.absorbed_message_uids ?? payload.absorbedMessageUids;
  const reasoning = [payload.thinking, payload.reasoning, payload.reasoning_content].filter(
    (part): part is string => typeof part === 'string' && !!part.trim()
  );
  const next = {
    ...base,
    ...(turnId ? { draftTurnId: turnId } : {}),
    ...(segment !== undefined ? { draftSegment: segment } : {}),
    ...(messageUid ? { draftMessageUid: messageUid } : {}),
    ...(Array.isArray(absorbed)
      ? {
          draftAbsorbedMessageUids: absorbed.filter(
            (uid): uid is string => typeof uid === 'string'
          ),
        }
      : {}),
    ...(index(payload.offset) !== undefined ? { draftOffset: index(payload.offset) } : {}),
    ...(reasoning.length ? { draftReasoning: [...new Set(reasoning)].join('\n\n') } : {}),
  };
  const text = typeof payload.text === 'string' ? payload.text : '';
  if (type === 'reasoning.available')
    return { ...next, draftReasoning: text || next.draftReasoning };
  if (type === 'reasoning.delta' || type === 'thinking.delta')
    return { ...next, draftReasoning: (next.draftReasoning ?? '') + text };
  if (type === 'message.delta')
    return { ...next, ...applyBotDelta(next.draft, next.draftChunks, text, payload.offset) };
  return next;
}

export function reduceBotToolSteps(
  previous: BotToolStep[] | undefined,
  type: string,
  payload: Record<string, unknown>
): BotToolStep[] | undefined {
  const id = nonempty(payload.tool_uid ?? payload.tool_id ?? payload.tool_call_id);
  if (!id) return previous;
  const old = previous?.find((step) => step.id === id);
  const name =
    nonempty(payload.name ?? payload.tool_name ?? payload.toolName) ?? old?.name ?? 'Tool';
  const failed = payload.is_error === true || payload.status === 'error';
  const changes = toolFileChanges(name, payload.args ?? payload.arguments, payload.result);
  const step: BotToolStep = {
    ...old,
    id,
    name,
    ...(changes ? { changes } : {}),
    status: failed ? 'error' : type === 'tool.complete' ? 'complete' : 'running',
    ...(nonempty(payload.summary) ? { summary: nonempty(payload.summary) } : {}),
  };
  return old
    ? previous!.map((value) => (value.id === id ? step : value))
    : [...(previous ?? []), step];
}

export function botDraftMessage(thread: BotStreamDraft): Partial<BotMessage> {
  return {
    messageUid: thread.draftMessageUid,
    absorbedMessageUids: thread.draftAbsorbedMessageUids,
    turnId: thread.draftTurnId,
    segment: thread.draftSegment,
    reasoning: thread.draftReasoning,
    toolSteps: thread.draftToolSteps,
  };
}

export function upsertBotStreamMessage(messages: BotMessage[], message: BotMessage): BotMessage[] {
  const position = messages.findIndex((existing) => matchRank(existing, message) >= 2);
  if (position >= 0)
    return messages.map((existing, at) =>
      at === position ? mergeProcess({ ...message, id: existing.id }, existing) : existing
    );
  const last = messages.at(-1);
  if (last && matchRank(last, message) === 1)
    return [...messages.slice(0, -1), mergeProcess({ ...message, id: last.id }, last)];
  return [...messages, message];
}
