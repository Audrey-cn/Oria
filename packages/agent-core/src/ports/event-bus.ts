/**
 * EventBus port — in-memory pub/sub for runtime events, keyed by thread. The
 * Electron native-kernel adapter subscribes and maps events to AgentKernelEvent.
 */

import type { RuntimeEvent } from '../contracts/events';

export type RuntimeEventHandler = (event: RuntimeEvent) => void;

export interface EventBus {
  publish(threadId: string, event: RuntimeEvent): void;
  subscribe(threadId: string, handler: RuntimeEventHandler): () => void;
}
