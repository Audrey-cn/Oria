/**
 * Stream-update coalescer (gap vs WeSight's streamUpdateCoalescer).
 *
 * While the final assistant TEXT is paced by the typewriter loop, the run-event
 * progress stream (`model:response`/`model:reasoning` → `run:step:update`) is emitted
 * PER MODEL DELTA with no batching: a fast model fires ~1 IPC `agent:run-event` per
 * token. This coalesces those streaming updates into at most one flush per frame
 * (~33ms), merging incremental content/output deltas and keeping the latest metadata
 * per turn item.
 *
 * Correctness: full `content`/`output` values are authoritative, while incremental
 * `contentDelta`/`outputDelta` values are concatenated within the frame. Metadata-only
 * updates preserve any pending text, so coalescing never drops model/tool output.
 * Non-streaming events (step complete/error, tool events, run start/complete) are
 * NEVER coalesced: pending updates are flushed first (to preserve order) then the
 * event passes through immediately.
 */

import type { AgentRunEventPayload } from './types';

export type CoalescerEmit = (sessionId: string, event: AgentRunEventPayload) => void;

export interface StreamCoalescerOptions {
  emit: CoalescerEmit;
  /** Flush cadence in ms (default ~33 ≈ 30fps). */
  intervalMs?: number;
  /** Injectable timer (defaults to global setTimeout) — returns a handle. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  /** Injectable clear (defaults to global clearTimeout). */
  clearTimer?: (handle: unknown) => void;
}

/** A streaming progress update that is safe to coalesce per item. */
export function isCoalescableUpdate(event: AgentRunEventPayload): boolean {
  if (event.eventType !== 'run:step:update') return false;
  const item = event.turnItem;
  if (!item) return false;
  return item.phase === 'delta' || item.status === 'running';
}

function itemKey(sessionId: string, event: AgentRunEventPayload): string {
  return JSON.stringify([
    sessionId,
    event.runId,
    event.turnItem?.itemId ?? event.stepId ?? 'unknown',
  ]);
}

function mergeTextField(
  previousFull: string | undefined,
  previousDelta: string | undefined,
  incomingFull: string | undefined,
  incomingDelta: string | undefined
): { full: string | undefined; delta: string | undefined } {
  if (incomingFull !== undefined) return { full: incomingFull, delta: undefined };
  if (incomingDelta !== undefined) {
    if (previousFull !== undefined) {
      return { full: previousFull + incomingDelta, delta: undefined };
    }
    return { full: undefined, delta: (previousDelta ?? '') + incomingDelta };
  }
  return { full: previousFull, delta: previousDelta };
}

function mergeCoalescedUpdate(
  previous: AgentRunEventPayload | undefined,
  incoming: AgentRunEventPayload
): AgentRunEventPayload {
  if (!previous?.turnItem || !incoming.turnItem) return incoming;
  const content = mergeTextField(
    previous.turnItem.content,
    previous.turnItem.contentDelta,
    incoming.turnItem.content,
    incoming.turnItem.contentDelta
  );
  const output = mergeTextField(
    previous.turnItem.output,
    previous.turnItem.outputDelta,
    incoming.turnItem.output,
    incoming.turnItem.outputDelta
  );
  return {
    ...incoming,
    turnItem: {
      ...incoming.turnItem,
      content: content.full,
      contentDelta: content.delta,
      output: output.full,
      outputDelta: output.delta,
    },
  };
}

export class StreamUpdateCoalescer {
  private readonly emit: CoalescerEmit;
  private readonly intervalMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private readonly pending: Array<{
    key: string;
    sessionId: string;
    event: AgentRunEventPayload;
  }> = [];
  private timer: unknown = null;

  constructor(options: StreamCoalescerOptions) {
    this.emit = options.emit;
    this.intervalMs = options.intervalMs ?? 33;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Route a run event: coalesce streaming updates, pass everything else through. */
  push(sessionId: string, event: AgentRunEventPayload): void {
    if (!isCoalescableUpdate(event)) {
      this.flush(); // preserve ordering: drain buffered updates before this event
      this.emit(sessionId, event);
      return;
    }
    const key = itemKey(sessionId, event);
    const previous = this.pending.at(-1);
    if (previous?.key === key) {
      previous.event =
        previous.event.id && previous.event.id === event.id
          ? previous.event
          : mergeCoalescedUpdate(previous.event, event);
    } else {
      // Only merge a contiguous segment. Reusing a per-item map here would turn
      // A→B→A into A→B and reorder the second A update ahead of B.
      this.pending.push({ key, sessionId, event });
    }
    this.schedule();
  }

  /** Emit all buffered updates now (latest per item, in arrival order). */
  flush(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.pending.length === 0) return;
    const snapshot = this.pending.splice(0);
    for (const { sessionId, event } of snapshot) this.emit(sessionId, event);
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.flush();
    }, this.intervalMs);
  }
}
