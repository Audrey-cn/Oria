import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNewCcAgentModel,
  type NewCcModelTransportConfig,
} from '@electron/modules/agent-bridge/newcc-model';
import { createDefaultTransport } from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';

const config: NewCcModelTransportConfig = {
  providerId: 'openai-compatible',
  modelId: 'test',
  baseUrl: 'https://model.example.test',
};
const request = { messages: [], tools: [] };
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const delta = (value: unknown, finish_reason?: string) =>
  frame({ choices: [{ delta: value, finish_reason }] });

function liveResponse(status = 200) {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller;
    },
    cancel,
  });
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
  const transport = createDefaultTransport({
    fetchImpl,
    timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
  });
  return {
    body,
    cancel,
    fetchImpl,
    push: (data: string) => source.enqueue(new TextEncoder().encode(data)),
    reset: () => source.error(new TypeError('network socket reset')),
    model: (options: Partial<NewCcModelTransportConfig> = {}, maxRetries = 0) =>
      createNewCcAgentModel(
        { ...config, ...options },
        { transport, retry: { maxRetries }, sleep: async () => {} }
      ),
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const event of stream) result.push(event);
  return result;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('New CC live response lifetime', () => {
  it.each(['timeout', 'reset'])(
    'keeps an HTTP 401 when the error body fails before its first byte (%s)',
    async (failure) => {
      vi.useFakeTimers();
      const live = liveResponse(401);
      const events = collect(live.model({}, 2).stream(request));
      if (failure === 'reset') live.reset();
      await vi.advanceTimersByTimeAsync(20);
      expect(live.fetchImpl).toHaveBeenCalledOnce();
      expect(await events).toEqual([
        { type: 'finish', reason: 'error', error: 'Model transport HTTP 401' },
      ]);
      expect(live.body.locked).toBe(false);
    }
  );

  it('stops an oversized error body without waiting for the gateway to close', async () => {
    vi.useFakeTimers();
    const live = liveResponse(401);
    live.push('{"error":{"message":"' + 'x'.repeat(16 * 1024));
    const events = collect(live.model({}, 2).stream(request));
    await vi.advanceTimersByTimeAsync(0);
    expect(live.cancel).toHaveBeenCalledOnce();
    expect(await events).toEqual([
      { type: 'finish', reason: 'error', error: 'Model transport HTTP 401: Model provider error' },
    ]);
    expect(live.fetchImpl).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves HTTP failure policy when diagnostics keep trickling in', async () => {
    vi.useFakeTimers();
    const live = liveResponse(401);
    live.push('bad credentials');
    const events = collect(live.model({}, 2).stream(request));
    await vi.advanceTimersByTimeAsync(20);
    live.push(' ');
    await vi.advanceTimersByTimeAsync(10);
    expect(live.cancel).toHaveBeenCalledOnce();
    expect(await events).toEqual([
      { type: 'finish', reason: 'error', error: 'Model transport HTTP 401: bad credentials' },
    ]);
    expect(live.fetchImpl).toHaveBeenCalledOnce();
  });

  it('does not count zero-byte reads as the first byte', async () => {
    vi.useFakeTimers();
    const live = liveResponse();
    const events = collect(live.model().stream(request));
    await vi.advanceTimersByTimeAsync(15);
    live.push('');
    await vi.advanceTimersByTimeAsync(5);
    expect(live.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'first-byte', timeoutMs: 20 })
    );
    expect(await events).toMatchObject([{ type: 'finish', reason: 'error' }]);
  });

  it.each([
    ['SSE comment', ': keepalive\n\n'],
    ['Anthropic ping', frame({ type: 'ping' })],
    ['metadata', frame({ usage: { completion_tokens: 0 } })],
    ['partial frame', 'data: {"choices":['],
  ])('limits %s traffic after the first byte', async (kind, chunk) => {
    vi.useFakeTimers();
    const live = liveResponse();
    const model = live.model({ wireFormat: kind === 'Anthropic ping' ? 'anthropic' : 'openai' });
    const events = collect(model.stream(request));
    await vi.advanceTimersByTimeAsync(15);
    live.push(chunk);
    for (const delay of [10, 10, 9]) {
      await vi.advanceTimersByTimeAsync(delay);
      live.push(chunk);
    }
    expect(live.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(live.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'idle', timeoutMs: 30 })
    );
    expect((await events).at(-1)).toMatchObject({
      reason: 'error',
      error: expect.stringContaining('idle'),
    });
    expect(live.body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows sustained reasoning, text and tool arguments, then stops at DONE after usage', async () => {
    vi.useFakeTimers();
    const live = liveResponse();
    const events = collect(live.model().stream(request));
    for (const chunk of [
      delta({ reasoning_content: 'first' }),
      delta({ reasoning_content: 'second' }),
      delta({ content: 'answer' }),
      delta({ tool_calls: [{ index: 0, function: { name: 'read', arguments: '{' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }),
      delta({}, 'tool_calls'),
    ]) {
      live.push(chunk);
      await vi.advanceTimersByTimeAsync(25);
      expect(live.cancel).not.toHaveBeenCalled();
    }
    live.push(frame({ usage: { completion_tokens: 12 } }) + 'data: [DONE]\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(live.cancel).toHaveBeenCalledOnce();
    expect(await events).toMatchObject([
      { type: 'reasoning-delta', text: 'first' },
      { type: 'reasoning-delta', text: 'second' },
      { type: 'text-delta', text: 'answer' },
      { type: 'tool-call-delta', inputText: '{' },
      { type: 'tool-call-delta', inputText: '}' },
      { type: 'finish', reason: 'tool-calls' },
      { type: 'usage', usage: { outputTokens: 12 } },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps buffered prompt-mode text without promoting tools or replaying a timeout', async () => {
    vi.useFakeTimers();
    const live = liveResponse();
    const text = 'answer<tool_call>{"name":"read","arguments":{}}</tool_call>';
    live.push(delta({ content: text }));
    const events = collect(
      live.model({ toolMode: 'prompt' }, 2).stream({
        ...request,
        tools: [{ name: 'read', description: 'read', inputSchema: { type: 'object' } }],
      })
    );
    await vi.advanceTimersByTimeAsync(30);
    expect(live.fetchImpl).toHaveBeenCalledOnce();
    expect(await events).toMatchObject([
      { type: 'text-delta', text },
      { type: 'finish', reason: 'error' },
    ]);
  });

  it('excludes downstream backpressure and closes Anthropic after final usage', async () => {
    vi.useFakeTimers();
    const live = liveResponse();
    const stream = live.model({ wireFormat: 'anthropic' }).stream(request)[Symbol.asyncIterator]();
    live.push(frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'kept' } }));
    expect((await stream.next()).value).toEqual({ type: 'text-delta', text: 'kept' });
    await vi.advanceTimersByTimeAsync(200);
    live.push(
      frame({
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      })
    );
    expect((await stream.next()).value).toMatchObject({
      type: 'usage',
      usage: { outputTokens: 2 },
    });
    expect((await stream.next()).value).toEqual({ type: 'finish', reason: 'stop' });
    expect((await stream.next()).done).toBe(true);
    expect(live.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts immediately while fetching headers and cancels a late response', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const late = liveResponse();
    let respond!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        })
    );
    const model = createNewCcAgentModel(config, {
      transport: createDefaultTransport({ fetchImpl }),
    });
    const events = collect(model.stream({ ...request, signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort('cancelled');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(await events).toEqual([{ type: 'finish', reason: 'aborted' }]);
    respond(new Response(late.body));
    await vi.advanceTimersByTimeAsync(0);
    expect(late.cancel).toHaveBeenCalledWith('cancelled');
  });

  it('releases a response on abort while the consumer is paused after a delta', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const live = liveResponse();
    live.push(delta({ content: 'kept' }));
    const response = live.model().stream({ ...request, signal: controller.signal });
    const stream = response[Symbol.asyncIterator]();
    expect((await stream.next()).value).toMatchObject({ type: 'text-delta', text: 'kept' });
    controller.abort('cancelled');
    expect(live.cancel).toHaveBeenCalledWith('cancelled');
    expect(live.body.locked).toBe(false);
    expect((await stream.next()).value).toEqual({ type: 'finish', reason: 'aborted' });
    expect((await stream.next()).done).toBe(true);
    expect(live.fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'aborts a pending read immediately (partial output %s)',
    async (started) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const live = liveResponse();
      if (started) live.push(delta({ content: 'kept' }));
      const events = collect(live.model({}, 2).stream({ ...request, signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(5);
      controller.abort('cancelled');
      await vi.advanceTimersByTimeAsync(0);
      expect(live.cancel).toHaveBeenCalledWith('cancelled');
      expect(await events).toEqual([
        ...(started ? [{ type: 'text-delta', text: 'kept' }] : []),
        { type: 'finish', reason: 'aborted' },
      ]);
      expect(live.body.locked).toBe(false);
      expect(live.fetchImpl).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
