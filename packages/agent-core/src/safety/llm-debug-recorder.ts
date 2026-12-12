/**
 * llm-debug-recorder — a bounded ring buffer of recent model exchanges.
 *
 * Original New CC implementation. When a turn misbehaves (a 400, a truncated
 * stream, a tool-call that never resolves), the fastest way to diagnose is to
 * see the actual request and response. This keeps the last N exchanges in
 * memory, with secrets redacted on the way in, so a debug view can show them
 * without persisting credentials. Oldest entries are evicted past capacity.
 */

import { redactSecrets, redactSecretsDeep } from './secret-redaction';

export interface LlmDebugRequest {
  model?: string;
  systemPrompt?: string;
  messageCount?: number;
  toolCount?: number;
  /** Optional raw payload (redacted on record). */
  payload?: unknown;
}

export interface LlmDebugResponse {
  text?: string;
  stopReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
  /** Wall-clock duration in ms, if the caller measured it. */
  durationMs?: number;
}

export interface LlmDebugEntry {
  id: string;
  startedAt?: string;
  request: LlmDebugRequest;
  response?: LlmDebugResponse;
}

export const DEFAULT_LLM_DEBUG_CAPACITY = 20;

export class LlmDebugRecorder {
  private readonly entries: LlmDebugEntry[] = [];
  private seq = 0;

  constructor(private readonly capacity: number = DEFAULT_LLM_DEBUG_CAPACITY) {}

  /** Record a request; returns the entry id to pass to `complete`. */
  record(request: LlmDebugRequest, startedAt?: string): string {
    const id = `llm-${(this.seq += 1)}`;
    const entry: LlmDebugEntry = {
      id,
      startedAt,
      request: {
        ...request,
        systemPrompt: request.systemPrompt ? redactSecrets(request.systemPrompt) : undefined,
        payload: request.payload === undefined ? undefined : redactSecretsDeep(request.payload),
      },
    };
    this.entries.push(entry);
    while (this.entries.length > this.capacity) this.entries.shift();
    return id;
  }

  /** Attach the response to a previously recorded request (no-op if evicted). */
  complete(id: string, response: LlmDebugResponse): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    entry.response = {
      ...response,
      text: response.text ? redactSecrets(response.text) : response.text,
      error: response.error ? redactSecrets(response.error) : response.error,
    };
  }

  /** Most-recent-last snapshot of the buffer. */
  list(): readonly LlmDebugEntry[] {
    return [...this.entries];
  }

  count(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }
}
