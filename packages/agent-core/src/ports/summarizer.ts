/**
 * Summarizer port — condenses an older slice of the conversation into a short
 * summary used by context compaction. Implemented Electron-side (typically a
 * cheap model call). Optional: when absent, the loop skips compaction.
 */

import type { CoreModelMessage } from './model-client';

export interface Summarizer {
  summarize(messages: readonly CoreModelMessage[]): Promise<string>;
}
