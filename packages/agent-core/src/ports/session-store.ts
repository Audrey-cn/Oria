/**
 * SessionStore port — the per-thread item + event log. The Electron adapter
 * persists to New CC's SQLite `database.ts` (messages + run_events). The loop
 * uses `loadItems` once at turn start to seed prior history, then write-throughs
 * each new item and short chronological event batch.
 */

import type { TurnItem } from '../contracts/items';
import type { RuntimeEvent } from '../contracts/events';

export interface SessionStore {
  /** Prior conversation items for the thread (chronological). */
  loadItems(threadId: string): Promise<TurnItem[]>;
  /** Append (persist) one item. */
  appendItem(threadId: string, item: TurnItem): Promise<void>;
  /** Append (persist) one runtime event. */
  appendEvent(threadId: string, event: RuntimeEvent): Promise<void>;
  /** Append a chronological runtime-event batch atomically when supported. */
  appendEvents?(threadId: string, events: readonly RuntimeEvent[]): Promise<void>;
}
