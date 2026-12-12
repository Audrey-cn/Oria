/**
 * runtime-event-recorder — a stamp → persist → publish boundary for run events.
 *
 * Original New CC implementation. The naive path publishes to the live bus and
 * then fire-and-forgets the persistence write; a consumer that reads the stored
 * backlog and then subscribes can miss an event that was published-but-not-yet-
 * persisted, and events carry no ordering key. This recorder fixes both: it
 * stamps each event with its owning turn, a monotonic per-turn `seq`, and an ISO `at`, then
 * persists short bursts BEFORE publishing them. Batches are serialized through a
 * promise chain so order is preserved without forcing one database rewrite per
 * model token. A persistence failure still publishes (availability over a lost
 * log batch). `drain()` flushes pending events before the turn returns.
 */

import type { RuntimeEvent } from '../contracts/events';
import type { Clock } from '../ports/clock';
import { redactSecrets, redactSecretsDeep } from '../safety/secret-redaction';

/** Minimal sink so a lost persistence write stays observable without coupling to a logger. */
export type RuntimeEventPersistFailureSink = (error: unknown, count: number) => void;

function sanitizeEvent(event: RuntimeEvent): RuntimeEvent {
  switch (event.type) {
    case 'tool_call.started':
      return {
        ...event,
        input: redactSecretsDeep(event.input) as Record<string, unknown>,
      };
    case 'tool_call.finished':
      return {
        ...event,
        output: redactSecrets(event.output),
        ...(event.metadata
          ? { metadata: redactSecretsDeep(event.metadata) as typeof event.metadata }
          : {}),
      };
    case 'assistant.reasoning.delta':
    case 'assistant.reasoning.complete':
      return { ...event, text: redactSecrets(event.text) };
    case 'error':
      return { ...event, message: redactSecrets(event.message) };
    default:
      return { ...event };
  }
}

export class RuntimeEventRecorder {
  private static readonly BATCH_WINDOW_MS = 16;
  private chain: Promise<void> = Promise.resolve();
  private readonly pending: RuntimeEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor(
    private readonly persist: (events: readonly RuntimeEvent[]) => Promise<void>,
    private readonly publish: (event: RuntimeEvent) => void,
    private readonly clock?: Clock,
    private readonly turnId?: string,
    private readonly onPersistFailure?: RuntimeEventPersistFailureSink
  ) {}

  emit(event: RuntimeEvent): void {
    this.seq += 1;
    const stamped: RuntimeEvent = {
      ...sanitizeEvent(event),
      seq: this.seq,
      ...(this.turnId ? { turnId: this.turnId } : {}),
    };
    if (this.clock) stamped.at = this.clock.nowIso();
    this.pending.push(stamped);
    if (this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.flushPending();
      }, RuntimeEventRecorder.BATCH_WINDOW_MS);
    }
  }

  private flushPending(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.pending.length === 0) return;
    const batch = this.pending.splice(0);
    this.chain = this.chain.then(async () => {
      try {
        await this.persist(batch);
      } catch (error) {
        // A lost persistence write must not silently drop the live event.
        // Surface the failure through the optional sink so operators can
        // observe audit gaps instead of discovering them later.
        this.onPersistFailure?.(error, batch.length);
      }
      for (const stamped of batch) this.publish(stamped);
    });
  }

  /** Await all queued persist→publish writes (call before the turn returns). */
  async drain(): Promise<void> {
    for (;;) {
      this.flushPending();
      const observedChain = this.chain;
      await observedChain;
      if (this.pending.length === 0 && this.chain === observedChain) return;
    }
  }
}
