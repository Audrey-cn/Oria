import { naturalIntent, resolveJsonTurn } from '../../shared/rpe-natural-intent';
import { randomUUID } from 'node:crypto';
import { lstat, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  draftCommand,
  reviewKey,
  safeBasename,
  type JsonDraft,
  type JsonReviewRequest,
  type JsonReviewReply,
} from '../../shared/rpe-json-review';

const id = z.string().min(1).max(512);
export const jsonReviewSchema = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('inspect'), sessionId: id, original: z.string().min(1).max(512) })
    .strict(),
  z.object({ action: z.literal('apply'), sessionId: id, ticket: z.string().uuid() }).strict(),
]);

// Metadata only. Never open a document, follow a link, scan recursively, or
// return a directory listing to the renderer. An incomplete scan is inconclusive.
class Unavailable extends Error {
  constructor(readonly reason: 'exists' | 'missing' | 'too-large') {
    super(reason);
  }
}
async function snapshot(root: string, draft: JsonDraft) {
  if (!path.isAbsolute(root) || !safeBasename(draft.source)) return;
  const sourceKey = reviewKey(draft.source);
  const target = draft.action === 'copy' ? draft.target : null;
  if (target !== null && (!safeBasename(target) || sourceKey === reviewKey(target))) return;
  const absolute = path.resolve(root);
  if (process.platform === 'win32' && !/^[a-z]:\\/iu.test(absolute)) return;
  const directory = await lstat(absolute, { bigint: true });
  if (!directory.isDirectory() || directory.ino === 0n || (await realpath(absolute)) !== absolute)
    return;
  let count = 0,
    found = false;
  for await (const entry of await opendir(absolute)) {
    if (++count > 4096 || entry.name.includes('\uFFFD')) return;
    const key = reviewKey(entry.name);
    if (target !== null && key === reviewKey(target)) throw new Unavailable('exists');
    if (key !== sourceKey) continue;
    if (found || entry.name !== draft.source || !entry.isFile() || entry.isSymbolicLink()) return;
    found = true;
  }
  if (!found) throw new Unavailable('missing');
  const source = path.join(absolute, draft.source);
  const stat = await lstat(source, { bigint: true });
  // A full-text draft cannot be fulfilled beyond the host's read limit.
  if (draft.action === 'preview' && stat.size > 8192n) throw new Unavailable('too-large');
  if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || (await realpath(source)) !== source)
    return;
  if (target !== null) {
    try {
      await lstat(path.join(absolute, target));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const end = await lstat(absolute, { bigint: true });
  if (
    end.dev !== directory.dev ||
    end.ino !== directory.ino ||
    end.ctimeNs !== directory.ctimeNs ||
    end.mtimeNs !== directory.mtimeNs
  )
    return;
  return [
    absolute,
    directory.dev,
    directory.ino,
    stat.dev,
    stat.ino,
    stat.birthtimeNs,
    stat.ctimeNs,
    stat.mtimeNs,
    stat.size,
  ] as const;
}
type Stamp = NonNullable<Awaited<ReturnType<typeof snapshot>>>;
type Context = { ownerId: number; sessionId: string; workspace: string; assertCurrent: () => void };
type Binding = { draft: JsonDraft; stamp: Stamp; scope: Context; expires: number };
type Turn = Binding & { generation?: number; ack?: string; settled?: string };
type Pending = Binding & { command: string; ticket: string; directText?: string };
const changed: JsonReviewReply = { kind: 'clarify', reason: 'changed' };
const ttl = 120000;
export function createJsonReview(now = Date.now) {
  const turns = new Map<number, Turn>();
  const pending = new Map<number, Pending>();
  const applied = new Map<number, Pending>();
  const revisions = new Map<number, { sessionId: string }>();
  function current(ref: Binding, scope: Context) {
    if (
      ref.expires <= now() ||
      ref.scope.ownerId !== scope.ownerId ||
      ref.scope.sessionId !== scope.sessionId ||
      ref.scope.workspace !== scope.workspace
    )
      return false;
    ref.scope.assertCurrent();
    scope.assertCurrent();
    return true;
  }
  function clearOwner(owner: number) {
    revisions.delete(owner);
    pending.delete(owner);
    applied.delete(owner);
    turns.delete(owner);
  }
  function clearSession(id: string) {
    for (const [owner, revision] of revisions) if (revision.sessionId === id) clearOwner(owner);
  }
  function revise(scope: Context) {
    if (revisions.get(scope.ownerId)?.sessionId !== scope.sessionId) clearOwner(scope.ownerId);
    const revision = { sessionId: scope.sessionId };
    revisions.set(scope.ownerId, revision);
    pending.delete(scope.ownerId);
    return revision;
  }
  async function review(scope: Context, input: JsonReviewRequest): Promise<JsonReviewReply> {
    const { ownerId, sessionId, workspace } = scope;
    if (input.sessionId !== sessionId) return changed;
    const offer = pending.get(ownerId);
    const revision = revise(scope);
    const valid = () => {
      scope.assertCurrent();
      return revisions.get(ownerId) === revision;
    };
    try {
      if (input.action === 'apply') {
        if (!offer || offer.ticket !== input.ticket || !current(offer, scope)) return changed;
        const fresh = await snapshot(workspace, offer.draft);
        if (!valid() || !current(offer, scope) || !isDeepStrictEqual(fresh, offer.stamp))
          return changed;
        applied.set(ownerId, offer);
        return { kind: 'applied', text: offer.command };
      }
      if (!valid()) return changed;
      const prior = turns.get(ownerId);
      const anchor =
        prior?.ack && prior.ack === prior.settled && current(prior, scope) ? prior : undefined;
      const { plan, intent: route } = resolveJsonTurn(input.original, anchor?.draft);
      if (!plan) return { kind: 'clarify', reason: 'conditions' };
      if (plan.kind === 'clarify') return plan;
      const { draft, previous } = plan;
      // A review may narrow to an existing registered command, never invent one.
      const intent = naturalIntent(draftCommand(draft));
      if (
        !intent ||
        intent.kind === 'clarify' ||
        intent.source !== draft.source ||
        (draft.action === 'preview'
          ? intent.kind !== 'read'
          : intent.kind !== 'copy' ||
            intent.style !== draft.style ||
            intent.target !== draft.target)
      )
        return { kind: 'clarify', reason: 'unsupported' };
      const first = await snapshot(workspace, draft);
      if (!first || !valid()) return { kind: 'clarify', reason: 'unavailable' };
      if (previous && (!anchor || !isDeepStrictEqual(first, anchor.stamp))) return changed;
      const second = await snapshot(workspace, draft);
      if (
        !valid() ||
        !isDeepStrictEqual(first, second) ||
        (previous && (!anchor || !current(anchor, scope) || turns.get(ownerId) !== anchor))
      )
        return changed;
      // An inspection of unchanged text is not consent to replace an
      // applied selection. Keep it binding until the new ticket is applied.
      const selected = applied.get(ownerId);
      const sameText =
        selected && selected.command === input.original.trim() ? selected : undefined;
      const reselect =
        sameText &&
        (!current(sameText, scope) ||
          !isDeepStrictEqual(first, sameText.stamp) ||
          !isDeepStrictEqual(draft, sameText.draft));
      const expires =
        previous && anchor
          ? anchor.expires
          : sameText && !reselect
            ? sameText.expires
            : now() + ttl;
      const ticket = randomUUID();
      pending.set(ownerId, {
        draft,
        scope,
        ticket,
        command: /[\u4e00-\u9fff]/u.test(input.original)
          ? draft.action === 'preview'
            ? '预览 ' + draft.source
            : '把 ' +
              draft.source +
              (draft.style === 'pretty' ? ' 格式化另存为 ' : ' 压缩另存为 ') +
              draft.target
          : draftCommand(draft),
        directText: route && route.kind !== 'clarify' ? input.original.trim() : undefined,
        stamp: first,
        expires,
      });
      return {
        kind: reselect ? 'reselect' : 'ready',
        ticket,
        draft,
        previous,
        expiresInMs: Math.max(0, expires - now()),
      };
    } catch (error) {
      if (error instanceof Unavailable) return { kind: 'clarify', reason: error.reason };
      return changed;
    }
  }
  // Capture only an explicit user command. A model answer, a history row,
  // or a queued/superseded turn can never establish the next reference.
  function begin(scope: Context) {
    const { ownerId, sessionId, workspace } = scope;
    const direct = pending.get(ownerId);
    const selected = applied.get(ownerId);
    clearOwner(ownerId);
    const epoch = revise(scope);
    if (selected) applied.set(ownerId, selected);
    return async (text: string, draft: JsonDraft | null) => {
      const bound =
        selected && selected.command === text.trim()
          ? selected
          : direct?.directText === text.trim()
            ? direct
            : undefined;
      const stamp =
        draft && workspace ? await snapshot(workspace, draft).catch(() => undefined) : undefined;
      scope.assertCurrent();
      const active = revisions.get(ownerId) === epoch;
      if (
        (draft && !stamp) ||
        (bound &&
          (!active ||
            !current(bound, scope) ||
            !isDeepStrictEqual(draft, bound.draft) ||
            !isDeepStrictEqual(stamp, bound.stamp)))
      )
        throw new Error('File selection changed. Review the source and destination again.');
      if (active) applied.delete(ownerId);
      if (!active || !stamp || !draft) return;
      const slot: Turn = { draft, stamp, scope, expires: now() + ttl };
      turns.set(ownerId, slot);
      return (admission: string) => {
        if (turns.get(ownerId) !== slot) return;
        if (
          !admission ||
          slot.scope.sessionId !== sessionId ||
          (slot.settled && slot.settled !== admission)
        )
          turns.delete(ownerId);
        else slot.ack = admission;
      };
    };
  }
  return {
    review,
    begin,
    clearOwner,
    clearSession,
    reset() {
      revisions.clear();
      pending.clear();
      applied.clear();
      turns.clear();
    },
    start(sessionId: string, generation?: number) {
      for (const [owner, revision] of revisions) {
        if (revision.sessionId !== sessionId) continue;
        const turn = turns.get(owner);
        if (
          !turn ||
          turn.generation !== undefined ||
          !Number.isSafeInteger(generation) ||
          (generation ?? 0) < 1
        )
          clearOwner(owner);
        else turn.generation = generation;
      }
    },
    complete(sessionId: string, payload: Record<string, unknown>, generation?: number) {
      for (const [owner, slot] of turns) {
        if (slot.scope.sessionId !== sessionId) continue;
        const ack = payload.admission_id;
        if (
          slot.generation === undefined ||
          generation !== slot.generation ||
          typeof ack !== 'string' ||
          !ack ||
          (slot.ack && slot.ack !== ack) ||
          (slot.settled && slot.settled !== ack) ||
          payload.status !== 'complete' ||
          payload.outcome !== 'completed' ||
          payload.warning ||
          payload.partial ||
          payload.oria_rpe_no_dispatch
        )
          clearOwner(owner);
        else slot.settled = ack;
      }
    },
  };
}
