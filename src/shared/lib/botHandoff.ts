/**
 * Unified handoff envelope shared by Forward, custody delegation, message_agent and stages.
 *
 * Oria Core's `submitPrompt` carries text only, so the envelope travels to the engine as one
 * compact header line appended to the prompt. The UI hides that line (see
 * `userMessageDisplayText`). Ledger tasks carry the envelope in `metadata.handoff`.
 */

export type BotHandoffKind = 'forward' | 'custody' | 'message' | 'stage';

export interface BotHandoffParty {
  profileId: string;
  sessionId: string;
  messageId?: string;
}

export interface BotHandoffReturnTo {
  profileId: string;
  sessionId: string;
}

export interface BotHandoffEnvelope {
  handoffId: string;
  kind: BotHandoffKind;
  from: BotHandoffParty;
  returnTo?: BotHandoffReturnTo;
  createdAt: number;
}

export const HANDOFF_HEADER_PREFIX = '[Oria handoff envelope] ';
const HANDOFF_HEADER_LINE = /(?:^|\r?\n)\[Oria handoff envelope\] (\{[^\r\n]*\})[ \t]*(?=\r?\n|$)/g;
const KINDS: readonly BotHandoffKind[] = ['forward', 'custody', 'message', 'stage'];

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function createHandoffEnvelope(input: {
  kind: BotHandoffKind;
  from: BotHandoffParty;
  returnTo?: BotHandoffReturnTo;
  handoffId?: string;
  now?: number;
}): BotHandoffEnvelope {
  return {
    handoffId: input.handoffId?.trim() || crypto.randomUUID(),
    kind: input.kind,
    from: {
      profileId: input.from.profileId,
      sessionId: input.from.sessionId,
      ...(input.from.messageId ? { messageId: input.from.messageId } : {}),
    },
    ...(input.returnTo && nonEmpty(input.returnTo.profileId) && nonEmpty(input.returnTo.sessionId)
      ? { returnTo: { profileId: input.returnTo.profileId, sessionId: input.returnTo.sessionId } }
      : {}),
    createdAt: input.now ?? Date.now(),
  };
}

/** Validate untrusted data (metadata from disk, header from a transcript). */
export function parseHandoffEnvelope(value: unknown): BotHandoffEnvelope | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const from = raw.from as Record<string, unknown> | undefined;
  if (!nonEmpty(raw.handoffId) || !KINDS.includes(raw.kind as BotHandoffKind)) return null;
  if (!from || typeof from !== 'object' || !nonEmpty(from.profileId)) return null;
  if (typeof from.sessionId !== 'string') return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  const returnTo = raw.returnTo as Record<string, unknown> | undefined;
  return createHandoffEnvelope({
    handoffId: raw.handoffId,
    kind: raw.kind as BotHandoffKind,
    from: {
      profileId: from.profileId,
      sessionId: from.sessionId,
      ...(nonEmpty(from.messageId) ? { messageId: from.messageId } : {}),
    },
    ...(returnTo && nonEmpty(returnTo.profileId) && nonEmpty(returnTo.sessionId)
      ? { returnTo: { profileId: returnTo.profileId, sessionId: returnTo.sessionId } }
      : {}),
    now: raw.createdAt,
  });
}

export function appendHandoffHeader(text: string, envelope: BotHandoffEnvelope): string {
  // JSON.stringify never emits a raw newline, so the header stays a single line.
  return `${text}\n${HANDOFF_HEADER_PREFIX}${JSON.stringify(envelope).replaceAll('@', '\\u0040')}`;
}

export function extractHandoffEnvelope(text: string): BotHandoffEnvelope | null {
  for (const match of text.matchAll(HANDOFF_HEADER_LINE)) {
    try {
      const parsed = parseHandoffEnvelope(JSON.parse(match[1]));
      if (parsed) return parsed;
    } catch {
      // A malformed header stays ordinary text for the caller to ignore.
    }
  }
  return null;
}

/** Remove valid-looking header lines from display text. */
export function stripHandoffHeader(text: string): string {
  if (!text.includes(HANDOFF_HEADER_PREFIX)) return text;
  return text.replace(HANDOFF_HEADER_LINE, '');
}

/** Ledger task metadata carrying the envelope; spread into `CreateBotTaskInput.metadata`. */
export function handoffTaskMetadata(envelope: BotHandoffEnvelope): { handoff: BotHandoffEnvelope } {
  return { handoff: envelope };
}

/**
 * Where a task result should return. Reads the envelope first; tasks written before the
 * envelope existed only have `delegatedFromBotId`, which names an origin bot but no session.
 */
export function readTaskHandoff(task: { metadata?: Record<string, unknown> }): {
  envelope: BotHandoffEnvelope | null;
  originBotId: string | null;
  returnTo: BotHandoffReturnTo | null;
} {
  const envelope = parseHandoffEnvelope(task.metadata?.handoff);
  const legacy = task.metadata?.delegatedFromBotId;
  return {
    envelope,
    originBotId: envelope?.from.profileId ?? (nonEmpty(legacy) ? legacy : null),
    returnTo: envelope?.returnTo ?? null,
  };
}

/** Map message_agent's existing delivery fields onto the envelope. */
export function envelopeFromMessageAgent(input: {
  deliveryId: string;
  fromProfileId: string;
  fromSessionId: string;
  createdAt?: number;
}): BotHandoffEnvelope {
  return createHandoffEnvelope({
    kind: 'message',
    handoffId: input.deliveryId,
    from: { profileId: input.fromProfileId, sessionId: input.fromSessionId },
    returnTo: { profileId: input.fromProfileId, sessionId: input.fromSessionId },
    now: input.createdAt,
  });
}

export const HANDOFF_RETURN_PREFIX = '[Oria handoff return] ';
const HANDOFF_RETURN_LINE = /(?:^|\r?\n)\[Oria handoff return\] (\{[^\r\n]*\})[ \t]*(?=\r?\n|$)/g;

export interface BotHandoffReturnRef {
  handoffId: string;
  taskId: string;
  targetProfileId: string;
  status: 'completed' | 'failed';
}

export function buildHandoffReturnNotice(input: {
  ref: BotHandoffReturnRef;
  botName: string;
  title: string;
  language: 'zh' | 'en';
}): { submissionId: string; text: string } {
  const { ref, botName, title, language } = input;
  const ok = ref.status === 'completed';
  const body =
    language === 'zh'
      ? `${botName} ${ok ? '完成了你转交的任务' : '未能完成你转交的任务'}：${title}`
      : `${botName} ${ok ? 'finished the task you handed over' : 'could not finish the task you handed over'}: ${title}`;
  return {
    submissionId: handoffReturnSubmissionId(ref.handoffId),
    text: `${body}\n${HANDOFF_RETURN_PREFIX}${JSON.stringify(ref)}`,
  };
}

/** Same id on every replay, so the engine's prompt receipt also refuses a second injection. */
export function handoffReturnSubmissionId(handoffId: string): string {
  // The engine journal and IPC schema only accept UUID submission ids.
  const input = `oria.handoff-return:${handoffId}`;
  let h = [0x9747b28c, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f];
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h = h.map((v, k) =>
      Math.imul(v ^ (c + k), [2654435761, 1597334677, 2246822519, 3266489917][k])
    );
    h = [h[1] ^ (h[0] >>> 13), h[2] ^ (h[1] >>> 11), h[3] ^ (h[2] >>> 15), h[0] ^ (h[3] >>> 9)];
  }
  const hex = h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function extractHandoffReturn(text: string): BotHandoffReturnRef | null {
  for (const match of text.matchAll(HANDOFF_RETURN_LINE)) {
    try {
      const raw = JSON.parse(match[1]);
      if (
        nonEmpty(raw?.handoffId) &&
        nonEmpty(raw.taskId) &&
        nonEmpty(raw.targetProfileId) &&
        (raw.status === 'completed' || raw.status === 'failed')
      )
        return raw;
    } catch {
      // ignore
    }
  }
  return null;
}

export function stripHandoffReturnHeader(text: string): string {
  return text.includes(HANDOFF_RETURN_PREFIX) ? text.replace(HANDOFF_RETURN_LINE, '') : text;
}

/** Terminal statuses that send a result back. Cancelled is the user's own choice: no echo. */
export function isHandoffReturnStatus(status: string): status is 'completed' | 'failed' {
  return status === 'completed' || status === 'failed';
}

const CLAIM_KEY = 'oria.botHandoff.returned.v1';
const CLAIM_LIMIT = 200;

export interface HandoffClaimStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function readClaims(storage: HandoffClaimStorage): string[] {
  try {
    const parsed = JSON.parse(storage.getItem(CLAIM_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function isHandoffReturned(storage: HandoffClaimStorage, handoffId: string): boolean {
  return readClaims(storage).includes(handoffId);
}

/** Record a delivered return. Returns false when it was already recorded. */
export function markHandoffReturned(storage: HandoffClaimStorage, handoffId: string): boolean {
  const claims = readClaims(storage);
  if (claims.includes(handoffId)) return false;
  try {
    storage.setItem(CLAIM_KEY, JSON.stringify([...claims, handoffId].slice(-CLAIM_LIMIT)));
  } catch {
    // Storage full or blocked: the engine-side submission id still refuses a duplicate.
  }
  return true;
}
