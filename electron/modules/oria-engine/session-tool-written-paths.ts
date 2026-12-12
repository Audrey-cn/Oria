/**
 * Main-process allowlist of absolute paths written by Oria Core tools in a session.
 * Live tool.complete events populate the registry; old sessions hydrate once from
 * persisted Oria Core history (lazy, cached) — never from a renderer-supplied list.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { normalizePathForComparison } from '../../shared/path-identity';

const WRITE_TOOL_NAME =
  /write|create|save|edit|search_replace|patch|generate|export|render|screenshot|draw/i;

const PATH_KEYS = ['path', 'file', 'filepath', 'output'] as const;

/** sessionId → normalized absolute path keys (realpath when known) */
const bySession = new Map<string, Set<string>>();
/** Sessions with a completed history read, including a valid empty history. */
const hydratedSessions = new Set<string>();
const hydrateInFlight = new Map<string, Promise<void>>();

export type SessionToolWrittenHistoryMessage = {
  role?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  toolStatus?: string;
  content?: unknown;
};

export type SessionToolWrittenAccess =
  { status: 'allowed'; path: string } | { status: 'missing' } | { status: 'denied' };

type HistoryHydrator = (
  ownerId: number,
  sessionId: string
) => Promise<SessionToolWrittenHistoryMessage[]>;

let historyHydrator: HistoryHydrator | null = null;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function addCandidate(into: Set<string>, value: unknown): void {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (!trimmed || /[\n\r\0]/.test(trimmed) || /^[a-z]+:\/\//i.test(trimmed)) return;
  if (!/\.[a-z0-9]{1,12}$/i.test(trimmed)) return;
  into.add(trimmed);
}

/** Extract raw path strings from a Oria Core tool.complete payload. */
export function extractToolWritePathCandidates(payload: unknown): string[] {
  const body = object(payload);
  const name = typeof body.name === 'string' ? body.name : '';
  if (!WRITE_TOOL_NAME.test(name)) return [];
  if (body.is_error === true) return [];

  let structured = object(body.result);
  if (typeof body.result === 'string') {
    try {
      structured = object(JSON.parse(body.result));
    } catch {
      structured = {};
    }
  }
  if (structured.error) return [];

  const found = new Set<string>();
  const args = object(body.args);
  for (const key of PATH_KEYS) addCandidate(found, args[key]);
  for (const key of PATH_KEYS) addCandidate(found, structured[key]);
  if (typeof body.result === 'string') {
    for (const match of body.result.matchAll(
      /(?:Wrote|Saved|Created|Updated)\s+[`"']?([^\s`"']+\.[a-zA-Z0-9]{1,12})/gi
    )) {
      addCandidate(found, match[1]);
    }
  }
  return [...found];
}

/**
 * Recover write paths from persisted Oria Core history messages (tool role rows and
 * assistant-embedded tool_calls). Relative paths stay relative for later cwd resolve.
 */
export function extractToolWritePathsFromHistory(
  messages: readonly SessionToolWrittenHistoryMessage[]
): string[] {
  const found = new Set<string>();
  for (const message of messages) {
    // Only persisted successful tool rows. Never admit assistant-embedded tool_call
    // args alone (those may be proposed / never executed / failed).
    if (message.role !== 'tool' || typeof message.toolName !== 'string') continue;
    if (!WRITE_TOOL_NAME.test(message.toolName)) continue;
    // Require an explicit complete status when present; absent status is fail-closed.
    if (message.toolStatus !== 'complete') continue;
    const payload = {
      name: message.toolName,
      args: message.toolArgs ?? {},
      result: message.toolResult ?? message.content,
    };
    for (const candidate of extractToolWritePathCandidates(payload)) found.add(candidate);
  }
  return [...found];
}

function canonicalizeForRemember(filePath: string): string | null {
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  const absolute = path.isAbsolute(filePath) ? path.normalize(filePath) : null;
  if (!absolute) return null;
  try {
    return realpathSync(absolute);
  } catch {
    // Remember lexical absolute so a later missing-file check can distinguish
    // "was a product" from "never allowed".
    return absolute;
  }
}

export function rememberSessionToolWrittenPaths(
  sessionId: string,
  candidates: readonly string[],
  sessionCwd?: string | null,
  options: { realpath?: boolean } = {}
): void {
  if (!sessionId || !candidates.length) return;
  let bucket = bySession.get(sessionId);
  if (!bucket) {
    bucket = new Set();
    bySession.set(sessionId, bucket);
  }
  const useRealpath = options.realpath !== false;
  for (const raw of candidates) {
    const resolved = path.isAbsolute(raw) ? raw : sessionCwd ? path.resolve(sessionCwd, raw) : raw;
    if (!path.isAbsolute(resolved)) continue;
    // History hydration stores the lexical path so a retargeted symlink cannot
    // authorize a new destination after restart.
    const recordedPath = useRealpath ? canonicalizeForRemember(resolved) : resolved;
    if (recordedPath) bucket.add(normalizePathForComparison(recordedPath));
  }
}

export function rememberToolCompleteForSession(
  sessionId: string,
  payload: unknown,
  sessionCwd?: string | null
): void {
  rememberSessionToolWrittenPaths(sessionId, extractToolWritePathCandidates(payload), sessionCwd);
}

/**
 * Resolve access for a candidate path against the in-memory registry.
 * - allowed: realpath matches a remembered path
 * - missing: path was a remembered product but file is gone / unreadable
 * - denied: not in registry (or symlink retargeted off the remembered realpath)
 */
export function accessSessionToolWrittenPath(
  sessionId: string,
  target: string,
  sessionCwd?: string | null
): SessionToolWrittenAccess {
  const bucket = bySession.get(sessionId);
  if (!bucket?.size) return { status: 'denied' };
  const absolute = path.isAbsolute(target)
    ? target
    : sessionCwd
      ? path.resolve(sessionCwd, target)
      : null;
  if (!absolute) return { status: 'denied' };
  try {
    const realPath = realpathSync(absolute);
    if (bucket.has(normalizePathForComparison(realPath))) {
      return { status: 'allowed', path: realPath };
    }
  } catch {
    if (bucket.has(normalizePathForComparison(absolute))) return { status: 'missing' };
  }
  return { status: 'denied' };
}

/** Backward-compatible helper used by sync workspace validators. */
export function resolveSessionToolWrittenPath(
  sessionId: string,
  target: string,
  sessionCwd?: string | null
): string | null {
  const access = accessSessionToolWrittenPath(sessionId, target, sessionCwd);
  return access.status === 'allowed' ? access.path : null;
}

export function registerSessionToolWrittenHistoryHydrator(hydrator: HistoryHydrator | null): void {
  if (historyHydrator !== hydrator) hydrateInFlight.clear();
  historyHydrator = hydrator;
}

/**
 * Lazy-load write paths from Oria Core persisted history once per session.
 * Concurrent viewers share a read. Failed reads remain retryable.
 */
export async function ensureSessionToolWrittenHydrated(
  ownerId: number,
  sessionId: string,
  sessionCwd?: string | null
): Promise<void> {
  const hydrate = historyHydrator;
  if (!sessionId || !hydrate || hydratedSessions.has(sessionId)) return;
  const existing = hydrateInFlight.get(sessionId);
  if (existing) return existing;

  // Publish the operation before invoking the hydrator. Clearing a session
  // revokes this exact read, even if its id is immediately reused.
  const run: Promise<void> = Promise.resolve().then(async () => {
    if (hydrateInFlight.get(sessionId) !== run) return;
    try {
      const messages = await hydrate(ownerId, sessionId);
      if (hydrateInFlight.get(sessionId) !== run) return;
      const candidates = extractToolWritePathsFromHistory(messages);
      rememberSessionToolWrittenPaths(sessionId, candidates, sessionCwd, { realpath: false });
      hydratedSessions.add(sessionId);
    } catch {
      // Fail closed without suppressing the next authorized history read.
    } finally {
      if (hydrateInFlight.get(sessionId) === run) hydrateInFlight.delete(sessionId);
    }
  });
  hydrateInFlight.set(sessionId, run);
  return run;
}

export function clearSessionToolWrittenPaths(sessionId: string): void {
  bySession.delete(sessionId);
  hydratedSessions.delete(sessionId);
  hydrateInFlight.delete(sessionId);
}

/** Test helper */
export function resetSessionToolWrittenPathsForTests(): void {
  bySession.clear();
  hydratedSessions.clear();
  hydrateInFlight.clear();
  historyHydrator = null;
}

export function listSessionToolWrittenPathsForTests(sessionId: string): string[] {
  return [...(bySession.get(sessionId) ?? [])];
}

export function wasSessionToolWrittenHydratedForTests(sessionId: string): boolean {
  return hydratedSessions.has(sessionId);
}
