import type { EventBus, RuntimeEvent, RuntimeEventHandler } from '@oria/agent-core';

/**
 * In-memory per-thread pub/sub. The native-kernel adapter is the sole subscriber
 * (it maps events → AgentKernelEvent). Handlers run synchronously in publish
 * order so streaming stays ordered.
 */
export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Map<string, Set<RuntimeEventHandler>>();

  publish(threadId: string, event: RuntimeEvent): void {
    const set = this.handlers.get(threadId);
    if (!set) return;
    for (const handler of [...set]) {
      handler(event);
    }
  }

  subscribe(threadId: string, handler: RuntimeEventHandler): () => void {
    let set = this.handlers.get(threadId);
    if (!set) {
      set = new Set();
      this.handlers.set(threadId, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) this.handlers.delete(threadId);
    };
  }
}
