import { OriaCoreTransportClosedError } from './shutdown-error';
import { isDeepStrictEqual } from 'node:util';
import type { OriaCoreGatewayEvent as Frame } from './protocol';
import type {
  OriaCoreProfileSessionIdentity as Target,
  OriaCoreSupervisorPort,
} from './service-types';
import { object, runtimeProfile } from './service-parsers';

// The canonical owner keeps at most 512 events / 4 MiB per session. Allow one
// replay window plus a second window for live events racing the attach.
const MAX_FRAMES = 1024;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DRAFT = 512 * 1024;
const MAX_SESSIONS = 64;

interface Checkpoint {
  scope: string;
  liveId: string;
  authority: number;
  epoch: string;
  seq: number;
  generation: number;
  suppressTail?: boolean;
  // Undefined means that the start of this segment is missing. Never turn
  // an isolated suffix into a new reply, even when the suffix is contiguous.
  draft?: string;
  // Gateway offsets count UTF-16 units before redaction. Only retain the
  // count alongside the masked draft, never a second copy of the raw text.
  wireLength: number;
  turnId?: string;
  segment?: number;
}

interface Pending {
  target: Target;
  previous?: Checkpoint;
  result?: Record<string, unknown>;
  frames: Frame[];
  bytes: number;
  overflow: boolean;
}

function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function matches(event: Frame, cursor: Checkpoint): event is Frame & { seq: number } {
  return (
    event.session_id === cursor.liveId &&
    event.replay_epoch === cursor.epoch &&
    (event.authority_epoch === undefined || event.authority_epoch === cursor.authority) &&
    counter(event.seq) &&
    event.seq > 0 &&
    typeof event.type === 'string' &&
    !!event.type &&
    (event.execution_generation === undefined || counter(event.execution_generation))
  );
}

function advance(
  cursor: Checkpoint,
  event: Frame & { seq: number },
  redact: (payload: unknown) => unknown
) {
  cursor.seq = event.seq;
  const generation = event.execution_generation ?? cursor.generation;
  if (generation < cursor.generation) return;
  if (generation > cursor.generation || event.type === 'message.complete') {
    cursor.generation = generation;
    cursor.draft = cursor.turnId = cursor.segment = undefined;
    cursor.wireLength = 0;
    cursor.suppressTail = true;
  }
  if (event.type === 'message.start' || event.type === 'message.interim') {
    cursor.draft = '';
    cursor.wireLength = 0;
    cursor.suppressTail = false;
    const { turn_id: turn } = object(redact(event.payload));
    cursor.turnId = typeof turn === 'string' ? turn : undefined;
    cursor.segment = undefined;
  }
  if (event.type !== 'message.delta' || cursor.draft === undefined) return;
  const rawText = object(event.payload).text;
  // Local tool boundaries emit a null delta without advancing TurnSegments.
  if (rawText === null) return;
  const { text, turn_id: turn, segment, offset } = object(redact(event.payload));
  if (
    typeof rawText !== 'string' ||
    typeof text !== 'string' ||
    (offset !== undefined && offset !== cursor.wireLength) ||
    (cursor.turnId !== undefined && turn !== undefined && cursor.turnId !== turn) ||
    (cursor.segment !== undefined && segment !== undefined && cursor.segment !== segment) ||
    cursor.draft.length + text.length > MAX_DRAFT
  ) {
    cursor.draft = undefined;
    return;
  }
  cursor.wireLength += rawText.length;
  cursor.draft += text;
  if (typeof turn === 'string') cursor.turnId = turn;
  if (counter(segment)) cursor.segment = segment;
}

/** Reconstruct only the open display segment. Tool calls, authorizations and
 * completed messages come from the owned snapshots, never from historical events. */
function reconcile(pending: Pending, snapshot: Checkpoint, redact: (payload: unknown) => unknown) {
  const { previous, result, frames } = pending;
  if (
    !previous ||
    previous.scope !== snapshot.scope ||
    previous.liveId !== snapshot.liveId ||
    previous.authority !== snapshot.authority ||
    previous.epoch !== snapshot.epoch ||
    previous.seq > snapshot.seq ||
    previous.generation > snapshot.generation
  )
    return;
  // An overflow retires the new subscription. The next read must start at
  // the last verified bytes, not an attach watermark with no matching draft.
  // Never paint this older prefix before the replacement read reconciles it.
  if (pending.overflow)
    return previous.generation === snapshot.generation ? { ...previous } : undefined;
  if (
    !result ||
    result.replay_epoch !== snapshot.epoch ||
    (result.epoch !== undefined && result.epoch !== snapshot.epoch) ||
    result.snapshot_required !== false ||
    result.truncated !== false ||
    !Array.isArray(result.events) ||
    result.events.length > MAX_FRAMES ||
    !counter(result.latest_seq) ||
    result.latest_seq < previous.seq ||
    result.latest_seq > snapshot.seq ||
    (result.last_sequence !== undefined && result.last_sequence !== result.latest_seq) ||
    (result.count !== undefined && result.count !== result.events.length)
  )
    return;
  const ordered = new Map<number, Frame & { seq: number }>();
  const insert = (frame: Frame & { seq: number }) => {
    const seen = ordered.get(frame.seq);
    if (seen)
      return (
        seen.type === frame.type &&
        seen.execution_generation === frame.execution_generation &&
        isDeepStrictEqual(seen.payload, frame.payload)
      );
    ordered.set(frame.seq, frame);
    return true;
  };
  for (const frame of result.events) {
    if (!frame || !matches(frame, snapshot) || frame.seq > result.latest_seq || !insert(frame))
      return;
  }
  for (const frame of frames) {
    if (!matches(frame, snapshot)) return;
    if (frame.seq <= snapshot.seq && !insert(frame)) return;
  }
  if (snapshot.seq - previous.seq > ordered.size) return;
  const next = { ...previous };
  while (next.seq < snapshot.seq) {
    const event = ordered.get(next.seq + 1);
    if (!event || (event.execution_generation ?? 0) > snapshot.generation) return;
    advance(next, event, redact);
  }
  return next.generation === snapshot.generation ? next : undefined;
}

/** A checkpoint and the redacted bytes it describes share one lifetime.
 * A fresh process, scope change or eviction always starts from durable history. */
export class OriaCoreSessionReplay {
  private readonly checkpoints = new Map<string, Checkpoint>();
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly supervisor: OriaCoreSupervisorPort,
    private readonly redact: (payload: unknown) => unknown,
    private readonly display: (sessionId: string, event: Frame) => void,
    private readonly live: (event: Frame) => void,
    private readonly recover: (sessionId: string) => void
  ) {}

  private scope(target: Target) {
    const wire = this.supervisor.getStatus().wire;
    if (!wire?.sessionEventsSince) return;
    return JSON.stringify([
      wire.receiptScope,
      runtimeProfile(target.profile),
      target.storedSessionId,
    ]);
  }

  private save(id: string, cursor: Checkpoint) {
    // A newly created named-profile session can acquire its namespaced
    // public alias on the very next catalog refresh after a disconnect.
    for (const [key, previous] of this.checkpoints) {
      if (previous.scope === cursor.scope) this.checkpoints.delete(key);
    }
    this.checkpoints.delete(id);
    this.checkpoints.set(id, cursor);
    if (this.checkpoints.size > MAX_SESSIONS) {
      this.checkpoints.delete(this.checkpoints.keys().next().value!);
    }
  }

  forget(id: string) {
    this.checkpoints.delete(id);
  }

  disconnect(keepDrafts: boolean) {
    this.pending.clear();
    if (!keepDrafts) this.checkpoints.clear();
  }

  begin(id: string, target: Target) {
    const scope = this.scope(target);
    if (!scope) return;
    const previous = [...this.checkpoints.values()].find((cursor) => cursor.scope === scope);
    const pending: Pending = { target, previous, frames: [], bytes: 0, overflow: false };
    this.pending.set(id, pending);
    return pending;
  }

  cancel(id: string) {
    this.pending.delete(id);
  }

  async read(pending: Pending) {
    const { previous, target } = pending;
    if (!previous) return;
    try {
      pending.result = object(
        await this.supervisor.request('session.events.since', {
          session_id: target.storedSessionId,
          ...(target.profile ? { profile: target.profile } : {}),
          replay_epoch: previous.epoch,
          last_sequence: previous.seq,
        })
      );
    } catch (error) {
      if (error instanceof OriaCoreTransportClosedError) throw error;
      // A cold or replaced authority may no longer have the ring. Resume
      // still has to reauthorize the target and obtain its current state.
    }
  }

  hold(event: Frame, boundId?: string) {
    if (!event.session_id) return false;
    // Two Profiles can have the same stored id. A new attach must not
    // intercept frames already authenticated by a different live stream.
    const bound = boundId && this.checkpoints.get(boundId);
    const boundStream = bound && matches(event, bound);
    let held = false;
    for (const [id, pending] of this.pending) {
      if (boundStream && id !== boundId) continue;
      if (
        pending.target.storedSessionId !== event.session_id &&
        pending.previous?.liveId !== event.session_id
      )
        continue;
      held = true;
      if (pending.overflow) continue;
      pending.bytes += Buffer.byteLength(JSON.stringify(event));
      if (
        pending.frames.length >= MAX_FRAMES ||
        pending.bytes > MAX_BYTES ||
        event.type === 'session.replay_gap'
      ) {
        pending.overflow = true;
        pending.frames.length = 0;
      } else pending.frames.push(event);
    }
    return held;
  }

  // Called only after the workspace, owner and execution snapshot have been bound.
  attach(id: string, target: Target, response: Record<string, unknown>, pending?: Pending) {
    if (pending) this.cancel(id);
    this.forget(id);
    const scope = this.scope(target);
    const {
      authority_epoch: authority,
      replay_epoch: epoch,
      last_sequence: seq,
      execution_generation: generation,
      session_id: liveId,
    } = response;
    if (
      !scope ||
      !counter(authority) ||
      !counter(seq) ||
      !counter(generation) ||
      typeof epoch !== 'string' ||
      !epoch ||
      typeof liveId !== 'string'
    )
      return;
    const snapshot: Checkpoint = {
      scope,
      authority,
      epoch,
      seq,
      generation,
      liveId,
      wireLength: 0,
    };
    const restored = pending && reconcile(pending, snapshot, this.redact);
    const cursor = response.running === true && restored ? restored : snapshot;
    cursor.suppressTail = cursor.draft === undefined;
    this.save(id, cursor);
    if (!pending) return;
    if (Array.isArray(response.prompts) && (pending.previous || response.prompts.length)) {
      // Re-read the *current* authorized list, including removals. A request
      // in the ring can already be settled or belong to an older generation.
      this.display(id, { type: 'approval.snapshot.changed', session_id: id, payload: {} });
    }
    if (cursor.draft && !pending.overflow) {
      this.display(id, {
        type: 'message.delta',
        session_id: id,
        execution_generation: generation,
        seq,
        replay_epoch: epoch,
        payload: {
          text: cursor.draft,
          offset: 0,
          recovered_prefix: true,
          ...(cursor.turnId ? { turn_id: cursor.turnId } : {}),
          ...(cursor.segment !== undefined ? { segment: cursor.segment } : {}),
        },
      });
    }
    // These frames were published after attach under the authority lock.
    // They are live input, not replay, and must be handled exactly once.
    const live = pending.frames.filter((frame) => matches(frame, snapshot) && frame.seq > seq);
    live.sort((a, b) => Number(a.seq) - Number(b.seq));
    for (const frame of live) this.dispatch(id, frame);
    if (pending.overflow) this.recover(id);
  }

  dispatch(id: string, event: Frame) {
    const cursor = this.checkpoints.get(id);
    if (!cursor) {
      if (
        event.type === 'session.replay_gap' &&
        this.supervisor.getStatus().wire?.sessionEventsSince
      ) {
        this.recover(id);
        return;
      }
      this.live(event);
      return;
    }
    if (event.type === 'session.replay_gap') {
      this.recover(id);
      return;
    }
    if (event.authority_epoch !== undefined && event.authority_epoch !== cursor.authority) return;
    if (event.seq === undefined && event.replay_epoch === undefined) {
      if (
        event.type === 'message.delta' ||
        event.type === 'message.complete' ||
        event.type === 'message.start'
      ) {
        this.recover(id);
        return;
      }
      this.live(event);
      return;
    }
    if (!matches(event, cursor)) {
      this.recover(id);
      return;
    }
    if (event.seq <= cursor.seq) return;
    if (event.seq !== cursor.seq + 1) {
      this.recover(id);
      return;
    }
    // Don't expose the suffix of a missing segment as a standalone draft.
    const generation = event.execution_generation ?? cursor.generation;
    if (generation >= cursor.generation) {
      if (event.type !== 'message.delta') this.live(event);
      else if (!cursor.suppressTail && generation === cursor.generation) {
        const payload = object(event.payload);
        const offset = cursor.draft?.length;
        // Bot assembles chunks by offset in the text it actually receives.
        // Keep the original frame intact for checkpoint validation below.
        this.live(
          offset !== undefined && payload.offset === cursor.wireLength && payload.offset !== offset
            ? { ...event, payload: { ...payload, offset } }
            : event
        );
      }
    }
    advance(cursor, event, this.redact);
  }
}
