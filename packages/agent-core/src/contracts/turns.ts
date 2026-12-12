/**
 * Turn / thread request contracts. A turn is one user message → one
 * think→tool→observe cycle.
 */

import type { StopReason } from './events';
import type { CoreModelFilePart, CoreModelImagePart } from './model';
import type { UsageTotals } from './usage';

export interface StartTurnRequest {
  threadId: string;
  turnId: string;
  /** The user's message that starts this turn. */
  userMessage: string;
  /** Optional multimodal image inputs attached to this turn. */
  images?: CoreModelImagePart[];
  /** Optional native file inputs attached to this turn. */
  files?: CoreModelFilePart[];
  /** Canonical persisted ID supplied by the conversation layer. */
  userMessageId?: string;
  /** Optional canonical ID for the final assistant item. */
  assistantMessageId?: string;
  /** Optional system prompt; M1 uses a minimal default when absent. */
  systemPrompt?: string;
  /** Working directory for tool resolution. */
  cwd?: string;
}

export interface TurnResult {
  turnId: string;
  status: 'completed' | 'aborted' | 'failed';
  /** Final assistant text of the turn. */
  text: string;
  stopReason: StopReason;
  /** Text can be shown, but the stream did not certify a final answer. */
  incomplete?: true;
  error?: string;
  /** Persisted ID of the latest assistant text item produced by this turn. */
  assistantMessageId?: string;
  /** Aggregated token usage for the turn (token-only; no pricing). */
  usage?: UsageTotals;
}

export interface ThreadRecord {
  id: string;
  title?: string;
  mode?: string;
  model?: string;
  workspaceRoot?: string;
}
