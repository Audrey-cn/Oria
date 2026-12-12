/**
 * ThreadStore port — queryable thread metadata index. M1 needs only get/ensure
 * so the loop can resolve a thread's workspace + title. Backed by `sessions` in
 * New CC's database.ts.
 */

import type { ThreadRecord } from '../contracts/turns';

export interface ThreadStore {
  get(threadId: string): Promise<ThreadRecord | undefined>;
  /** Create the thread if missing; returns the resolved record. */
  ensure(thread: ThreadRecord): Promise<ThreadRecord>;
}
