/**
 * TurnItem — the normalized, persisted unit of conversation content the loop
 * speaks (5 variants). The loop
 * appends items as it runs; the SessionStore persists them; the model request is
 * rebuilt from them each step.
 */

import type { CoreModelFilePart, CoreModelImagePart } from './model';

export interface UserMessageItem {
  type: 'user_message';
  id: string;
  text: string;
  images?: CoreModelImagePart[];
  files?: CoreModelFilePart[];
}

export interface AssistantTextItem {
  type: 'assistant_text';
  id: string;
  text: string;
  /** Reasoning ("thinking") content for this assistant turn, when the model
   * emitted any. Replayed to providers that require it (e.g. DeepSeek reasoner). */
  reasoning?: string;
}

export interface ToolCallItem {
  type: 'tool_call';
  id: string;
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface ToolResultItem {
  type: 'tool_result';
  id: string;
  toolCallId: string;
  toolName: string;
  output: string;
  isError?: boolean;
  images?: CoreModelImagePart[];
}

export interface ErrorItem {
  type: 'error';
  id: string;
  message: string;
}

export type TurnItem =
  UserMessageItem | AssistantTextItem | ToolCallItem | ToolResultItem | ErrorItem;
