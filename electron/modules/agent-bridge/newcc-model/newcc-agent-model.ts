/**
 * New-CC-owned model transport (L2 / B plan). Implements New CC's provider stream
 * contract, so model
 * designation AND transport are owned here. Speaks two wire formats, selected by
 * `config.wireFormat`: the OpenAI-compatible family (OpenAI / OpenRouter / DeepSeek
 * / local Ollama·LM Studio·vLLM) and Anthropic-native Messages (L2-a').
 */

import {
  redactSecrets,
  type ModelProvider,
  type ModelProviderEvent,
  type ModelProviderRequest,
} from '@oria/agent-core';
import {
  buildOpenAiChatBody,
  createThinkTagStream,
  parseOpenAiStreamData,
  resolveChatCompletionsUrl,
  type NewCcModelTransportConfig,
} from './openai-translate';
import {
  buildAnthropicBody,
  buildAnthropicHeaders,
  parseAnthropicStreamData,
  resolveAnthropicMessagesUrl,
} from './anthropic-translate';
import {
  buildPromptToolInstructions,
  decideToolCallText,
  type ToolCallStreamEvent,
} from './tool-call-shim';

export interface ModelTransportResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  /** Present when !ok — the error body text for diagnostics. */
  errorBody?: string;
  retryAfter?: string | null;
  /** Present when ok — the raw response byte stream (SSE). */
  stream?: AsyncIterable<Uint8Array>;
  /** Renew the idle budget only when the decoder observes model output. */
  markProgress?: () => void;
}

export interface ModelTransportRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type ModelTransport = (request: ModelTransportRequest) => Promise<ModelTransportResponse>;

export interface NewCcAgentModelDeps {
  /** Injectable for tests; defaults to a global-fetch SSE transport. */
  transport?: ModelTransport;
  /**
   * Reports token usage (including prompt-cache hits) as it arrives, before the
   * normalized core stream records aggregate telemetry.
   */
  onUsage?: (usage: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  }) => void;
  /** Shared retry budget for request establishment and streams without output. */
  retry?: Partial<ModelTransportRetryOptions>;
  /** Injectable backoff seam for deterministic tests. */
  sleep?: (delayMs: number) => Promise<void>;
}

export interface ModelTransportRetryOptions {
  maxRetries: number;
  baseDelayMs: number;
}

type ModelFinishEvent = Extract<ModelProviderEvent, { type: 'finish' }> & {
  retryable?: true;
  /** Input rejected. Repeating the identical request cannot fix this. */
  contextOverflow?: true;
  /** Abort of a periodic reasoning-only stream, never a transport retry. */
  reasoningLoop?: true;
  /** A text fallback must never authorize tools or structured judgments. */
  inferredStop?: true;
};
type NewCcModelEvent = Exclude<ModelProviderEvent, { type: 'finish' }> | ModelFinishEvent;

interface NewCcModelProvider extends ModelProvider {
  stream(request: ModelProviderRequest): AsyncIterable<NewCcModelEvent>;
}

export interface DefaultTransportOptions {
  fetchImpl?: typeof fetch;
  timeouts?: Partial<ModelStreamTimeouts>;
}

export interface ModelStreamTimeouts {
  responseHeadersMs: number;
  firstByteMs: number;
  idleMs: number;
}

export type ModelStreamTimeoutPhase = 'response-headers' | 'first-byte' | 'idle';

export class ModelStreamTimeoutError extends Error {
  readonly name = 'ModelStreamTimeoutError';

  constructor(
    readonly phase: ModelStreamTimeoutPhase,
    readonly timeoutMs: number
  ) {
    super(`Model stream timed out during ${phase} after ${timeoutMs}ms.`);
  }
}

const DEFAULT_STREAM_TIMEOUTS: ModelStreamTimeouts = {
  responseHeadersMs: 30_000,
  firstByteMs: 30_000,
  idleMs: 60_000,
};

const DEFAULT_TRANSPORT_RETRY: ModelTransportRetryOptions = {
  maxRetries: 2,
  baseDelayMs: 250,
};
const MAX_RETRY_DELAY_MS = 30_000;

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isTransientTransportError(error: unknown): boolean {
  if (error instanceof ModelStreamTimeoutError) return true;
  return /network|fetch failed|failed to fetch|econn|enotfound|eai_again|etimedout|socket|connection (?:reset|closed|refused)|^terminated$/i.test(
    errorMessage(error)
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProviderCapacityError(detail: string): boolean {
  return /\b(?:rate *limit(?:ed|s)?|quota|overloaded|resource *exhausted)\b/i.test(
    detail.replace(/[_-]/g, ' ')
  );
}

function failedFinish(error: string, retryable: boolean): ModelFinishEvent {
  return {
    type: 'finish',
    reason: 'error',
    error: redactSecrets(error).slice(0, 480),
    ...(retryable ? { retryable: true } : {}),
  };
}

function retryAfterDelay(header: string | null | undefined): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1_000, MAX_RETRY_DELAY_MS);
  // Date.parse also accepts strings like "12.5", which are not HTTP dates.
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:,| )/i.test(value)) return undefined;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.min(Math.max(0, date - Date.now()), MAX_RETRY_DELAY_MS);
}

function transportRetryDelay(baseDelayMs: number, failedAttempt: number, jitter: boolean): number {
  const delayMs = Math.min(baseDelayMs * 2 ** (failedAttempt - 1), MAX_RETRY_DELAY_MS);
  return jitter ? Math.round(delayMs * (0.75 + 0.25 * Math.random())) : delayMs;
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || delayMs === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const complete = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', complete);
      resolve();
    };
    const timer = setTimeout(complete, delayMs);
    signal?.addEventListener('abort', complete, { once: true });
  });
}

async function waitWithTimeout<T>(
  promise: Promise<T>,
  phase: ModelStreamTimeoutPhase,
  timeoutMs: number,
  controller: AbortController,
  remainingMs = timeoutMs
): Promise<T> {
  const { signal } = controller;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  const expire = () => controller.abort(new ModelStreamTimeoutError(phase, timeoutMs));
  const timer = setTimeout(expire, Math.ceil(remainingMs));
  // A continuously readable stream can starve timers with queued microtasks.
  if (remainingMs <= 0) expire();
  try {
    return await Promise.race([aborted, promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

async function readNextNonEmptyChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  controller: AbortController,
  timeouts: ModelStreamTimeouts,
  idleDeadline?: number
) {
  const phase = idleDeadline === undefined ? 'first-byte' : 'idle';
  const timeoutMs = phase === 'idle' ? timeouts.idleMs : timeouts.firstByteMs;
  const deadline = idleDeadline ?? performance.now() + timeoutMs;
  for (;;) {
    const result = await waitWithTimeout(
      reader.read(),
      phase,
      timeoutMs,
      controller,
      deadline - performance.now()
    );
    if (result.done || result.value.byteLength) return result;
  }
}

function cancelReaderBestEffort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  reason: unknown
): void {
  // Cancellation is cleanup, not part of timeout delivery. Some custom streams
  // never settle cancel(), so never await it on the error path.
  void reader.cancel(reason).catch(() => undefined);
}

async function readErrorBody(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
  timeouts: ModelStreamTimeouts
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let remainingBytes = 16 * 1024;
  let idleDeadline: number | undefined;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await readNextNonEmptyChunk(
        reader,
        controller,
        timeouts,
        idleDeadline
      );
      if (done) {
        completed = true;
        break;
      }
      // A failed HTTP request is already terminal. Bound diagnostics even if
      // the gateway keeps sending bytes after the actual error.
      idleDeadline ??= performance.now() + timeouts.idleMs;
      const sample = value.subarray(0, remainingBytes);
      text += decoder.decode(sample, { stream: true });
      remainingBytes -= sample.byteLength;
      if (!remainingBytes) break;
    }
    return text + decoder.decode();
  } catch (error) {
    // Keep the original HTTP status for retry policy (e.g. a 401 stays fatal).
    if (controller.signal.aborted && !(error instanceof ModelStreamTimeoutError)) throw error;
    return text + decoder.decode();
  } finally {
    if (!completed) cancelReaderBestEffort(reader, controller.signal.reason);
    reader.releaseLock();
  }
}

export function createDefaultTransport(options: DefaultTransportOptions = {}): ModelTransport {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeouts = { ...DEFAULT_STREAM_TIMEOUTS, ...options.timeouts };
  return async ({ url, headers, body, signal }) => {
    const controller = new AbortController();
    const abortFromRequest = () => controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abortFromRequest, { once: true });
    let res: Response;
    try {
      res = await waitWithTimeout(
        fetchImpl(url, { method: 'POST', headers, body, signal: controller.signal }).then((res) => {
          // A fetch implementation may ignore the abort and resolve late.
          if (controller.signal.aborted) {
            void res.body?.cancel(controller.signal.reason).catch(() => undefined);
            controller.signal.throwIfAborted();
          }
          return res;
        }),
        'response-headers',
        timeouts.responseHeadersMs,
        controller
      );
    } catch (error) {
      signal?.removeEventListener('abort', abortFromRequest);
      throw error;
    }
    if (!res.ok) {
      let errorBody = '';
      try {
        if (res.body) errorBody = await readErrorBody(res.body, controller, timeouts);
      } finally {
        signal?.removeEventListener('abort', abortFromRequest);
      }
      return {
        ok: false,
        status: res.status,
        statusText: res.statusText,
        errorBody,
        retryAfter: res.headers.get('Retry-After'),
      };
    }
    if (!res.body) {
      signal?.removeEventListener('abort', abortFromRequest);
      return {
        ok: true,
        status: res.status,
        statusText: res.statusText,
        errorBody: '',
      };
    }
    let progressed = false;
    const markProgress = () => {
      progressed = true;
    };
    const reader = res.body.getReader();
    let released = false;
    const release = (completed: boolean) => {
      if (released) return;
      released = true;
      if (!completed) cancelReaderBestEffort(reader, controller.signal.reason);
      signal?.removeEventListener('abort', abortFromRequest);
      controller.signal.removeEventListener('abort', cancelResponse);
      reader.releaseLock();
    };
    // Cancellation can arrive before the first next() or while the consumer
    // is suspended at a yield, with no pending read to unwind the generator.
    const cancelResponse = () => release(false);
    if (controller.signal.aborted) cancelResponse();
    else controller.signal.addEventListener('abort', cancelResponse, { once: true });
    const stream = (async function* () {
      let idleDeadline: number | undefined;
      let completed = false;
      try {
        for (;;) {
          controller.signal.throwIfAborted();
          const { done, value } = await readNextNonEmptyChunk(
            reader,
            controller,
            timeouts,
            idleDeadline
          );
          controller.signal.throwIfAborted();
          if (done) {
            completed = true;
            break;
          }
          yield value;
          // The first byte starts the idle clock. Only decoded output renews
          // it. Start on resume so consumer backpressure does not count as idle.
          if (idleDeadline === undefined || progressed) {
            idleDeadline = performance.now() + timeouts.idleMs;
            progressed = false;
          }
        }
      } finally {
        release(completed);
      }
    })();
    return { ok: true, status: res.status, stream, markProgress };
  };
}

const defaultTransport = createDefaultTransport();

function buildOpenAiHeaders(config: NewCcModelTransportConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  if (config.headers) Object.assign(headers, config.headers);
  return headers;
}

/**
 * A wire adapter isolates the per-format differences (URL, auth headers, request
 * body, SSE payload parsing); the streaming/loop machinery below is shared.
 */
interface WireAdapter {
  url: string;
  headers: Record<string, string>;
  buildBody: (request: ModelProviderRequest) => string;
  parse: (data: string) => ModelProviderEvent[];
  /** Anthropic sends final usage at message_delta, before message_stop. */
  usageBeforeFinish?: true;
  /** Emit any parser state buffered at stream end (e.g. a split `<think>` tail). */
  flush?: () => ModelProviderEvent[];
}

function createWireAdapter(config: NewCcModelTransportConfig): WireAdapter {
  if (config.wireFormat === 'anthropic') {
    return {
      url: resolveAnthropicMessagesUrl(config),
      headers: buildAnthropicHeaders(config),
      buildBody: (request) => JSON.stringify(buildAnthropicBody(request, config)),
      parse: parseAnthropicStreamData,
      usageBeforeFinish: true,
    };
  }
  const thinkStream = createThinkTagStream();
  return {
    url: resolveChatCompletionsUrl(config),
    headers: buildOpenAiHeaders(config),
    buildBody: (request) => JSON.stringify(buildOpenAiChatBody(request, config)),
    parse: (data) => parseOpenAiStreamData(data, thinkStream),
    flush: () => {
      const rest = thinkStream.flush();
      const events: ModelProviderEvent[] = [];
      if (rest.reasoning) events.push({ type: 'reasoning-delta', text: rest.reasoning });
      if (rest.text) events.push({ type: 'text-delta', text: rest.text });
      return events;
    },
  };
}

// Restrict this to input limits. Bad output budgets, quota failures and generic
// schema errors must not cause the agent to discard context.
function isContextRejection(detail: string): boolean {
  return /\b(?:context_length_exceeded|context_window_exceeded|prompt_too_long|maximum context length|(?:prompt|input)(?: is)? too long|input token count .{0,40}exceeds|exceeds (?:the )?(?:model['’]s )?(?:maximum )?context (?:length|window))\b/i.test(
    detail
  );
}

// Select diagnostic fields before classification and redaction. A gateway may
// echo the request (including messages) alongside a perfectly ordinary error.
function providerFailure(data: string, httpError = false) {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data);
  } catch {
    if (!httpError) return;
    // A partial JSON envelope is not safe to display verbatim.
    const plain = data.startsWith('{') || data.startsWith('[') ? 'Model provider error' : data;
    return { message: plain, detail: plain };
  }
  if (
    !httpError &&
    payload?.error == null &&
    payload?.type !== 'error' &&
    payload?.status !== 'failed'
  )
    return;
  const error = payload?.error ?? payload;
  const fields =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const details = [error, fields.message, fields.detail, fields.type, fields.code].filter(
    (part): part is string => typeof part === 'string' && !!part.trim()
  );
  return { message: details[0] ?? 'Model provider error', detail: details.join(' ') };
}

function parseSseError(data: string): ModelFinishEvent | undefined {
  if (!data.includes('"error"') && !data.includes('"failed"')) return;
  const failure = providerFailure(data);
  if (!failure) return;
  if (isContextRejection(failure.detail)) {
    return {
      type: 'finish',
      reason: 'error',
      error: 'Model input exceeds the context limit.',
      contextOverflow: true,
    };
  }
  return failedFinish(failure.message, isProviderCapacityError(failure.detail));
}

// Some proxies drop line breaks between SSE events. Split only after a full
// top-level JSON container. Strings (including serialized arguments) are opaque.
function* splitEventData(data: string): Generator<string> {
  if (!data.includes('data:')) {
    yield data;
    return;
  }
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (quoted && ch === '\\') {
      i++;
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === '{' || ch === '[') depth++;
    if (ch !== '}' && ch !== ']') continue;
    depth--;
    if (depth !== 0) continue;
    let next = i + 1;
    while (data[next] === ' ' || data[next] === '\t') next++;
    if (!data.startsWith('data:', next)) continue;
    yield data.slice(start, i + 1).trim();
    start = next + 5;
    i = start - 1;
  }
  yield data.slice(start).trim();
}

// A chatty upstream can keep resetting the idle timer without making progress.
// Do not cap legitimate long reasoning. Require a fully periodic 4 Ki-character
// tail (at least four complete cycles) and no visible answer or tool fragment.
function createReasoningLoopGuard() {
  let eligible = true;
  let count = 0;
  let nextCheck = 16_384;
  let tail = '';
  return (events: NewCcModelEvent[]) => {
    if (!eligible) return false;
    if (
      events.some(
        (event) =>
          event.type === 'finish' ||
          event.type === 'tool-call-delta' ||
          (event.type === 'text-delta' && event.text.trim())
      )
    ) {
      eligible = false;
      tail = '';
      return false;
    }
    for (const event of events) {
      if (event.type !== 'reasoning-delta') continue;
      count += event.text.length;
      tail = (tail + event.text.slice(-4096)).slice(-4096);
    }
    if (count < nextCheck) return false;
    nextCheck = count + 512;
    const anchor = tail.length - 128;
    const previous = tail.lastIndexOf(tail.slice(anchor), anchor - 1);
    const period = anchor - previous;
    return period <= 1024 && tail.slice(period) === tail.slice(0, -period);
  };
}

async function* readResponseEvents(
  stream: AsyncIterable<Uint8Array>,
  adapter: WireAdapter,
  signal?: AbortSignal,
  markProgress?: () => void
): AsyncIterable<NewCcModelEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  let finish: ModelFinishEvent | undefined;
  let sawDelta = false;
  let sawUsage = false;
  let sawDone = false;
  let sawToolName = false;
  const reasoningLoop = createReasoningLoopGuard();

  function* drainLine(line: string): Generator<NewCcModelEvent> {
    const trimmed = line.trim();
    if (sawDone) return;
    if (trimmed.startsWith('{')) {
      // A gateway can send a JSON error envelope even with HTTP 200.
      const failure = parseSseError(trimmed);
      if (!finish && failure) {
        finish = failure;
        yield failure;
      }
      return;
    }
    if (!trimmed.startsWith('data:')) return;
    for (const data of splitEventData(trimmed.slice(5).trim())) {
      if (data) yield* drainPayload(data);
      if (sawDone || finish?.reason === 'error') return;
    }
  }

  function* drainPayload(data: string): Generator<NewCcModelEvent> {
    if (data === '[DONE]') {
      sawDone = true;
      return;
    }
    const failure = parseSseError(data);
    const parsed: NewCcModelEvent[] = failure ? [failure] : adapter.parse(data);
    if (!finish && reasoningLoop(parsed)) {
      for (const event of parsed) if (event.type === 'usage') yield event;
      finish = {
        type: 'finish',
        reason: 'error',
        reasoningLoop: true,
        error: 'Model repeated reasoning without an answer.',
      };
      yield finish;
      return;
    }
    if (!finish && parsed.length === 0) {
      // The stateless parsers also return [] for heartbeats. A broken data
      // frame, however, might contain part of a pending call or another call.
      try {
        JSON.parse(data);
      } catch {
        finish = failedFinish('Malformed model stream event.', true);
        yield finish;
        return;
      }
    }
    for (let event of parsed) {
      if (finish && event.type !== 'usage') continue;
      if (event.type === 'usage') {
        sawUsage = true;
      } else if (event.type === 'finish') {
        // A provider can announce tool calls while sending an empty or nameless array.
        if (signal?.aborted) {
          event = { type: 'finish', reason: 'aborted' };
        } else if (event.reason === 'tool-calls' && !sawToolName) {
          event = { type: 'finish', reason: 'stop', inferredStop: true };
        }
        finish = event;
        markProgress?.();
        if (event.reason !== 'error' && adapter.flush) yield* adapter.flush();
      } else {
        sawDelta = true;
        if (
          event.type === 'tool-call-delta' ? event.toolName || event.inputText : event.text.trim()
        ) {
          markProgress?.();
        }
        if (event.type === 'tool-call-delta' && event.toolName) sawToolName = true;
      }
      yield event;
    }
  }

  try {
    readStream: for await (const chunk of stream) {
      buffer += decoder.decode(chunk, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        yield* drainLine(line);
        if (finish?.reason === 'error' || (finish && adapter.usageBeforeFinish)) return;
        if (sawDone) break readStream;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield* drainLine(buffer);
  } catch (error) {
    if (!finish) {
      yield signal?.aborted
        ? { type: 'finish', reason: 'aborted' }
        : failedFinish(
            errorMessage(error),
            !(sawDelta && error instanceof ModelStreamTimeoutError)
          );
    }
    return;
  }

  if (finish) return;
  if (signal?.aborted) {
    yield { type: 'finish', reason: 'aborted' };
  } else if (sawDelta || (sawDone && sawUsage)) {
    // Some servers close normally without sending a finish reason.
    if (adapter.flush) yield* adapter.flush();
    yield sawToolName
      ? failedFinish('Model stream ended before the tool call finish.', false)
      : { type: 'finish', reason: 'stop', inferredStop: true };
  } else {
    yield failedFinish('Model stream ended without any valid SSE events.', true);
  }
}

/**
 * Build a New CC model provider. The returned stream yields normalized text,
 * reasoning and tool-call deltas, usage, and finish events.
 */
export function createNewCcAgentModel(
  config: NewCcModelTransportConfig,
  deps: NewCcAgentModelDeps = {}
): NewCcModelProvider {
  const transport = deps.transport ?? defaultTransport;
  const retry = { ...DEFAULT_TRANSPORT_RETRY, ...deps.retry };
  const jitter = !deps.sleep && !deps.retry;

  async function* streamWithRetries(
    request: ModelProviderRequest,
    promptToolNames?: string[]
  ): AsyncIterable<NewCcModelEvent> {
    let body: string | undefined;
    for (let attempt = 1; ; attempt += 1) {
      // Each request attempt gets fresh state for split <think> tags and tool calls.
      const adapter = createWireAdapter(config);
      body ??= adapter.buildBody(request);
      let response: ModelTransportResponse | undefined;
      let finish: ModelFinishEvent | undefined;
      let retryDelay: number | undefined;
      try {
        response = await transport({
          url: adapter.url,
          headers: adapter.headers,
          body,
          signal: request.signal,
        });
      } catch (error) {
        finish = failedFinish(errorMessage(error), isTransientTransportError(error));
      }
      if (request.signal?.aborted) {
        yield { type: 'finish', reason: 'aborted' };
        return;
      }

      const canRetry = attempt <= retry.maxRetries;
      if (response?.ok && response.stream) {
        const rawEvents = readResponseEvents(
          response.stream,
          adapter,
          request.signal,
          response.markProgress
        );
        const events = promptToolNames
          ? promptToolStream(rawEvents, promptToolNames, canRetry)
          : rawEvents;
        const pendingUsage: Array<Extract<NewCcModelEvent, { type: 'usage' }>> = [];
        let sawDelta = false;
        let committed = false;
        for await (const event of events) {
          if (!sawDelta && event.type === 'finish' && event.retryable && canRetry) {
            finish = event;
            break;
          }
          if (!committed && event.type === 'usage') {
            pendingUsage.push(event);
            continue;
          }
          if (!committed) {
            committed = true;
            for (const usage of pendingUsage.splice(0)) {
              deps.onUsage?.(usage.usage);
              yield usage;
            }
          }
          if (event.type === 'usage') deps.onUsage?.(event.usage);
          else if (event.type !== 'finish') sawDelta = true;
          // Once a delta is delivered, the error is terminal for this turn.
          yield event.type === 'finish' && event.retryable && sawDelta
            ? failedFinish(event.error ?? 'Model stream failed', false)
            : event;
        }
        if (!finish) return;
      } else if (response) {
        const { status } = response;
        const diagnostic = providerFailure(
          response.errorBody?.trim() || response.statusText || '',
          true
        );
        const detail = diagnostic?.detail ?? '';
        if (status === 413 || ((status === 400 || status === 422) && isContextRejection(detail))) {
          yield {
            type: 'finish',
            reason: 'error',
            contextOverflow: true,
            error: `Model transport HTTP ${status}: input exceeds the context limit.`,
          };
          return;
        }
        const transient = isTransientHttpStatus(status) || response.ok;
        const capacityFailure =
          status === 402 || ((status === 400 || status === 403) && isProviderCapacityError(detail));
        finish = failedFinish(
          `Model transport HTTP ${status}${diagnostic?.message ? `: ${diagnostic.message}` : ''}`,
          transient || capacityFailure
        );
        if (!transient || !canRetry) {
          yield finish;
          return;
        }
        retryDelay = retryAfterDelay(response.retryAfter);
      }

      if (!finish?.retryable || !canRetry) {
        yield finish ?? failedFinish('Model transport HTTP 0: No response', true);
        return;
      }

      const delayMs = retryDelay ?? transportRetryDelay(retry.baseDelayMs, attempt, jitter);
      if (deps.sleep) await deps.sleep(delayMs);
      else await waitForRetry(delayMs, request.signal);
      if (request.signal?.aborted) {
        yield { type: 'finish', reason: 'aborted' };
        return;
      }
    }
  }

  // Prompt-mode transform (L2-d): inject the text tool protocol, strip native
  // tools from the request, and turn the model's `<tool_call>` text back into
  // structured tool-call events so non-native local models can use tools.
  async function* promptToolStream(
    events: AsyncIterable<NewCcModelEvent>,
    toolNames: string[],
    canRetry: boolean
  ): AsyncIterable<NewCcModelEvent> {
    let toolIndex = 0;
    let rawText = '';
    // Buffer the whole assistant message, then resolve it once at finish via
    // decideToolCallText. (An earlier streaming push/flush parser miscounted the
    // buffer inside the async generator; deciding on the full text is robust and
    // keeps tool-call output clean.)
    function* emitDecided(events: ToolCallStreamEvent[]): Generator<ModelProviderEvent> {
      for (const out of events) {
        if (out.type === 'text') {
          if (out.text) yield { type: 'text-delta', text: out.text };
        } else {
          yield {
            type: 'tool-call-delta',
            index: toolIndex,
            toolCallId: `call_${toolIndex}`,
            toolName: out.toolName,
            inputText: JSON.stringify(out.input),
          };
          toolIndex += 1;
        }
      }
    }
    let sawReasoning = false;
    let sawNativeTool = false;
    for await (const event of events) {
      if (event.type === 'text-delta') {
        rawText += event.text;
      } else if (event.type === 'tool-call-delta') {
        // This request supplied no native tools. Do not mix both protocols.
        sawNativeTool = true;
      } else if (event.type === 'finish') {
        // The prompt shim has not published its buffered text yet.
        if (event.retryable && canRetry && !sawReasoning) {
          yield event;
          return;
        }
        if (event.reason !== 'stop' || event.inferredStop || sawNativeTool) {
          if (rawText) yield { type: 'text-delta', text: rawText };
          yield sawNativeTool &&
          (event.reason === 'stop' ||
            event.reason === 'tool-calls' ||
            event.reason === 'max-tokens')
            ? failedFinish('Unexpected native tool call in prompt mode.', false)
            : event;
          continue;
        }
        const decided = decideToolCallText(rawText, toolNames);
        yield* emitDecided(decided.events);
        yield decided.sawToolCall ? { type: 'finish', reason: 'tool-calls' } : event;
      } else {
        if (event.type === 'reasoning-delta') sawReasoning = true;
        yield event;
      }
    }
  }

  return {
    async *stream(request: ModelProviderRequest): AsyncIterable<NewCcModelEvent> {
      // Prompt-mode shim is for local OpenAI-compatible models without native
      // function-calling; Anthropic always has first-class tool use.
      if (
        config.wireFormat !== 'anthropic' &&
        config.toolMode === 'prompt' &&
        request.tools.length > 0
      ) {
        const instructions = buildPromptToolInstructions(request.tools);
        yield* streamWithRetries(
          {
            ...request,
            systemPrompt: [instructions, request.systemPrompt].filter(Boolean).join('\n\n'),
            tools: [],
          },
          request.tools.map((tool) => tool.name)
        );
        return;
      }
      yield* streamWithRetries(request);
    },
  };
}
