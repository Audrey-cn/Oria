export type AgentMailPriority = 'normal' | 'high';

export interface AgentMailMessage {
  id: string;
  from: string;
  to: string;
  content: string;
  priority: AgentMailPriority;
  correlationId?: string;
  sentAt: string;
}

export interface SendAgentMailInput {
  from: string;
  to: string;
  content: string;
  priority?: AgentMailPriority;
  correlationId?: string;
}

export interface SendAgentMailResult {
  delivered: boolean;
  message?: AgentMailMessage;
  reason?: 'recipient_closed' | 'queue_full' | 'invalid_payload';
}

export interface WaitForMailOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

type WakeListener = (message: AgentMailMessage) => void;

interface PendingWaiter {
  resolve: (message: AgentMailMessage | undefined) => void;
  cleanup: () => void;
}

interface MailboxSlot {
  queue: AgentMailMessage[];
  listeners: Set<WakeListener>;
  waiters: PendingWaiter[];
  closed: boolean;
}

/**
 * Event-driven, zero-polling asynchronous mailbox bus for parent/subagent/peer
 * communication. Supports priority preemption, bounded backpressure, reactive
 * wake callbacks, and clean recipient shutdown.
 */
export class AgentMailboxBus {
  private readonly boxes = new Map<string, MailboxSlot>();
  private readonly maxQueueSize: number;
  private seq = 0;

  constructor(options: { maxQueueSize?: number } = {}) {
    this.maxQueueSize = options.maxQueueSize ?? 64;
  }

  private ensureSlot(agentId: string): MailboxSlot {
    let slot = this.boxes.get(agentId);
    if (!slot) {
      slot = {
        queue: [],
        listeners: new Set(),
        waiters: [],
        closed: false,
      };
      this.boxes.set(agentId, slot);
    }
    return slot;
  }

  /** Register an agent mailbox explicitly (also auto-created on first send/subscribe). */
  open(agentId: string): void {
    const slot = this.ensureSlot(agentId);
    slot.closed = false;
  }

  /** Subscribe to reactive wake notifications whenever a message arrives for `agentId`. */
  subscribe(agentId: string, listener: WakeListener): () => void {
    const slot = this.ensureSlot(agentId);
    slot.listeners.add(listener);
    return () => {
      slot.listeners.delete(listener);
    };
  }

  send(input: SendAgentMailInput): SendAgentMailResult {
    const from = input.from.trim();
    const to = input.to.trim();
    const content = input.content;
    if (!from || !to || typeof content !== 'string' || content.length === 0) {
      return { delivered: false, reason: 'invalid_payload' };
    }

    const slot = this.ensureSlot(to);
    if (slot.closed) {
      return { delivered: false, reason: 'recipient_closed' };
    }

    this.seq += 1;
    const message: AgentMailMessage = {
      id: `mail-${this.seq}`,
      from,
      to,
      content,
      priority: input.priority ?? 'normal',
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      sentAt: new Date().toISOString(),
    };

    // If a waiter is asleep waiting for the next message, wake it immediately without queuing.
    const waiter = slot.waiters.shift();
    if (waiter) {
      waiter.cleanup();
      waiter.resolve(message);
    } else {
      if (slot.queue.length >= this.maxQueueSize) {
        return { delivered: false, reason: 'queue_full' };
      }
      if (message.priority === 'high') {
        // Insert ahead of normal-priority messages while preserving order among high-priority ones.
        const firstNormalIdx = slot.queue.findIndex((m) => m.priority !== 'high');
        if (firstNormalIdx < 0) slot.queue.push(message);
        else slot.queue.splice(firstNormalIdx, 0, message);
      } else {
        slot.queue.push(message);
      }
    }

    for (const listener of slot.listeners) {
      try {
        listener(message);
      } catch {
        /* A misbehaving wake listener must never break message delivery. */
      }
    }

    return { delivered: true, message };
  }

  /** Drain all queued messages for `agentId` in delivery order (high priority first). */
  drain(agentId: string): AgentMailMessage[] {
    const slot = this.boxes.get(agentId);
    if (!slot || slot.queue.length === 0) return [];
    const out = slot.queue.splice(0, slot.queue.length);
    return out;
  }

  /** Peek how many unread messages are queued for `agentId`. */
  pendingCount(agentId: string): number {
    return this.boxes.get(agentId)?.queue.length ?? 0;
  }

  /**
   * Reactively wait for the next message addressed to `agentId` without polling.
   * Resolves immediately if a message is already queued, or returns `undefined`
   * on timeout / abort / mailbox close.
   */
  waitForMessage(
    agentId: string,
    options: WaitForMailOptions = {}
  ): Promise<AgentMailMessage | undefined> {
    const slot = this.ensureSlot(agentId);
    if (slot.queue.length > 0) {
      return Promise.resolve(slot.queue.shift());
    }
    if (slot.closed || options.signal?.aborted) {
      return Promise.resolve(undefined);
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        removeWaiter();
        resolve(undefined);
      };

      const removeWaiter = () => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        const idx = slot.waiters.indexOf(waiter);
        if (idx >= 0) slot.waiters.splice(idx, 1);
      };

      const waiter: PendingWaiter = {
        resolve,
        cleanup: () => {
          if (timer) clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);
        },
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      if (typeof options.timeoutMs === 'number' && options.timeoutMs >= 0) {
        timer = setTimeout(() => {
          removeWaiter();
          resolve(undefined);
        }, options.timeoutMs);
      }

      slot.waiters.push(waiter);
    });
  }

  /** Close a mailbox so pending waiters wake cleanly and future sends are rejected. */
  close(agentId: string): void {
    const slot = this.ensureSlot(agentId);
    slot.closed = true;
    while (slot.waiters.length > 0) {
      const waiter = slot.waiters.shift();
      if (waiter) {
        waiter.cleanup();
        waiter.resolve(undefined);
      }
    }
  }
}
