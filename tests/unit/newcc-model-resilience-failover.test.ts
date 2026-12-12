import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentLoop,
  evaluateGoal,
  type CoreModelRequest,
  type ModelStreamChunk,
} from '@oria/agent-core';
import { NewCcModelClient } from '@electron/core/adapters/newcc-model-client';
import {
  createDefaultTransport,
  createNewCcAgentModel,
  type ModelTransport,
} from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';

const fetchModel = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', mock);
  return mock;
});

const PRIMARY = {
  providerId: 'openai-compatible',
  modelId: 'primary',
  baseUrl: 'https://primary.example.test/v1',
};
const FALLBACK = {
  providerId: 'anthropic',
  modelId: 'fallback',
  baseUrl: 'https://fallback.example.test',
};
const REQUEST: CoreModelRequest = { messages: [], tools: [] };
const OPENAI_SUCCESS =
  'data: {"choices":[{"delta":{"content":"recovered"},"finish_reason":"stop"}]}\n\n';
const ANTHROPIC_SUCCESS =
  'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"fallback reply"}}\n\n' +
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n';
const USAGE_ONLY = 'data: {"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n';

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function sse(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

function droppedSse(firstChunk: string): Response {
  let sent = false;
  return sse(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error('terminated'));
        else controller.enqueue(new TextEncoder().encode(firstChunk));
        sent = true;
      },
    })
  );
}

afterEach(() => {
  fetchModel.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => vi.unstubAllGlobals());

describe('New CC transport resilience', () => {
  it.each([
    ['12', 12_000],
    ['Sat, 06 Dec 2025 00:00:20 GMT', 20_000],
    ['120', 30_000],
    ['Sat, 06 Dec 2025 00:05:00 GMT', 30_000],
    ['Fri, 05 Dec 2025 23:59:50 GMT', 0],
    ['12.5', 250],
  ])('uses Retry-After %s as a %d ms delay', async (retryAfter, expectedDelay) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-12-06T00:00:00Z'));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('retry later', {
          status: 429,
          headers: { 'Retry-After': retryAfter },
        })
      )
      .mockResolvedValueOnce(sse(OPENAI_SUCCESS));
    const sleep = vi.fn(async (_delayMs: number) => undefined);
    const model = createNewCcAgentModel(PRIMARY, {
      transport: createDefaultTransport({ fetchImpl }),
      sleep,
    });

    const events = await collect(model.stream(REQUEST));

    expect(sleep.mock.calls).toEqual([[expectedDelay]]);
    expect(events).toEqual([
      { type: 'text-delta', text: 'recovered' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('jitters default backoff within a bounded range', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const transport = vi
      .fn<ModelTransport>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValue({ ok: false, status: 401 });
    const model = createNewCcAgentModel(PRIMARY, { transport });

    const events = collect(model.stream(REQUEST));
    await vi.advanceTimersByTimeAsync(100);
    expect(transport).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(149);
    expect(transport).toHaveBeenCalledTimes(2);

    expect((await events).at(-1)).toMatchObject({ type: 'finish', reason: 'error' });
  });

  it.each([
    ['socket drop', () => droppedSse(USAGE_ONLY)],
    ['early EOF', () => sse(`${USAGE_ONLY}data: {"choices":[`)],
    [
      'idle timeout',
      () =>
        sse(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(USAGE_ONLY));
            },
          })
        ),
    ],
  ])(
    'retries a zero-delta %s and discards the interrupted attempt’s usage',
    async (_label, failure) => {
      vi.useFakeTimers();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(failure())
        .mockResolvedValueOnce(sse(OPENAI_SUCCESS));
      const sleep = vi.fn(async (_delayMs: number) => undefined);
      const model = createNewCcAgentModel(PRIMARY, {
        transport: createDefaultTransport({ fetchImpl, timeouts: { idleMs: 20 } }),
        sleep,
      });

      const events = collect(model.stream(REQUEST));
      await vi.advanceTimersByTimeAsync(20);

      expect(await events).toEqual([
        { type: 'text-delta', text: 'recovered' },
        { type: 'finish', reason: 'stop' },
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['text-delta', '{"content":"started"}'],
    ['reasoning-delta', '{"reasoning_content":"started"}'],
    ['tool-call-delta', '{"tool_calls":[{"index":0,"function":{"name":"read","arguments":"{"}}]}'],
  ])('does not replay a dropped stream after %s', async (type, delta) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(droppedSse(`data: {"choices":[{"delta":${delta}}]}\n\n`))
      .mockResolvedValueOnce(sse(OPENAI_SUCCESS));
    const model = createNewCcAgentModel(PRIMARY, {
      transport: createDefaultTransport({ fetchImpl }),
      sleep: async () => undefined,
    });

    const events = await collect(model.stream(REQUEST));

    expect(events).toMatchObject([
      { type },
      { type: 'finish', reason: 'error', error: 'terminated' },
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('shares one retry budget across establishment errors and zero-delta stream drops', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(droppedSse(': ping\n\n'))
      .mockResolvedValueOnce(sse(OPENAI_SUCCESS));
    const model = createNewCcAgentModel(PRIMARY, {
      transport: createDefaultTransport({ fetchImpl }),
      retry: { maxRetries: 1 },
      sleep: async () => undefined,
    });

    const events = await collect(model.stream(REQUEST));

    expect(events).toMatchObject([{ type: 'finish', reason: 'error', error: 'terminated' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries when the prompt-tool shim has only buffered text from the failed attempt', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(droppedSse('data: {"choices":[{"delta":{"content":"stale"}}]}\n\n'))
      .mockResolvedValueOnce(sse(OPENAI_SUCCESS));
    const model = createNewCcAgentModel(
      { ...PRIMARY, toolMode: 'prompt' },
      {
        transport: createDefaultTransport({ fetchImpl }),
        sleep: async () => undefined,
      }
    );
    const events = await collect(
      model.stream({
        ...REQUEST,
        tools: [{ name: 'read', description: 'Read a file', inputSchema: { type: 'object' } }],
      })
    );

    expect(events).toEqual([
      { type: 'text-delta', text: 'recovered' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('NewCcModelClient model failover', () => {
  it.each([429, 503])('fails over HTTP %s after the primary retry budget', async (status) => {
    const standby = { ...PRIMARY, modelId: 'standby', baseUrl: 'https://standby.example.test/v1' };
    const seen: string[] = [];
    fetchModel.mockImplementation(async (_url, init) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      seen.push(model);
      if (model === FALLBACK.modelId) return sse(ANTHROPIC_SUCCESS);
      // A quota failure also advances to the next configured fallback.
      return new Response(model === 'standby' ? 'Quota exceeded' : 'Try again later', {
        status: model === 'standby' ? 403 : status,
        headers: { 'Retry-After': '0' },
      });
    });
    const client = new NewCcModelClient(PRIMARY, [standby, FALLBACK]);

    const chunks = await collect(client.stream(REQUEST));

    expect(seen).toEqual(['primary', 'primary', 'primary', 'standby', 'fallback']);
    expect(chunks).toMatchObject([
      { type: 'text_delta', text: 'fallback reply' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    expect(fetchModel.mock.calls.at(-1)?.[0]).toBe('https://fallback.example.test/v1/messages');
  });

  it('fails over an in-stream quota error before content and omits the failed model’s usage', async () => {
    vi.useFakeTimers();
    fetchModel.mockImplementation(async (url) =>
      String(url).includes('primary.example.test')
        ? sse(
            `${USAGE_ONLY}data: {"error":{"code":"insufficient_quota","message":"Please review your account"}}\n\n`
          )
        : sse(ANTHROPIC_SUCCESS)
    );
    const client = new NewCcModelClient(PRIMARY, [FALLBACK]);

    const chunks = collect(client.stream(REQUEST));
    await vi.runAllTimersAsync();

    expect(await chunks).toMatchObject([
      { type: 'text_delta', text: 'fallback reply' },
      { type: 'completed', stopReason: 'stop' },
    ]);
  });

  it('fails over an exhausted zero-delta transport failure', async () => {
    vi.useFakeTimers();
    fetchModel.mockImplementation(async (url) =>
      String(url).includes('primary.example.test')
        ? droppedSse(': keepalive\n\n')
        : sse(ANTHROPIC_SUCCESS)
    );
    const client = new NewCcModelClient(PRIMARY, [FALLBACK]);

    const chunks = collect(client.stream(REQUEST));
    await vi.runAllTimersAsync();

    expect(await chunks).toMatchObject([
      { type: 'text_delta', text: 'fallback reply' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    expect(fetchModel).toHaveBeenCalledTimes(4);
  });

  it('does not fail over after the primary has streamed text', async () => {
    fetchModel
      .mockResolvedValueOnce(
        droppedSse('data: {"choices":[{"delta":{"content":"primary reply"}}]}\n\n')
      )
      .mockResolvedValueOnce(sse(ANTHROPIC_SUCCESS));
    const client = new NewCcModelClient(PRIMARY, [FALLBACK]);

    const chunks = await collect(client.stream(REQUEST));

    expect(chunks).toMatchObject([
      { type: 'text_delta', text: 'primary reply' },
      { type: 'completed', stopReason: 'error', error: 'terminated' },
    ]);
    expect(fetchModel).toHaveBeenCalledOnce();
  });

  it('does not fail over an authentication error', async () => {
    fetchModel.mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    const client = new NewCcModelClient(PRIMARY, [FALLBACK]);

    const chunks = await collect(client.stream(REQUEST));

    expect(chunks).toMatchObject([
      { type: 'completed', stopReason: 'error', error: expect.stringContaining('401') },
    ]);
    expect(fetchModel).toHaveBeenCalledOnce();
  });

  it('cancels a long Retry-After wait without retrying or visiting a fallback', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetchModel.mockImplementation(
      async () =>
        new Response('retry later', {
          status: 429,
          headers: { 'Retry-After': '30' },
        })
    );
    const client = new NewCcModelClient(PRIMARY, [FALLBACK]);
    const chunks = collect(client.stream({ ...REQUEST, signal: controller.signal }));

    await vi.advanceTimersByTimeAsync(50);
    expect(fetchModel).toHaveBeenCalledOnce();
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(await chunks).toMatchObject([{ type: 'completed', stopReason: 'aborted' }]);
    expect(fetchModel).toHaveBeenCalledOnce();
  });
});

describe('tool batch completion from SSE to ToolHost', () => {
  const payload = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
  const openAi = (delta: unknown, finish_reason?: string) =>
    payload({ choices: [{ delta, finish_reason }] });
  const call = (index: number, args: string | undefined) => ({
    index,
    function: { name: 'read', arguments: args },
  });
  const native = openAi({ content: 'visible', tool_calls: [call(0, '{}')] });
  const prompt = '<tool_call>{"name":"read","arguments":{}}</tool_call>';
  const anthropic =
    payload({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'visible' },
    }) +
    payload({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', name: 'read', input: {} },
    });
  const anthropicArgs = (partial_json: string) =>
    payload({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json },
    });
  const anthropicFinish = (stop_reason: string) =>
    payload({ type: 'message_delta', delta: { stop_reason } });

  async function run(
    body: string | ReadableStream<Uint8Array>,
    mode: 'native' | 'prompt' | 'anthropic'
  ) {
    fetchModel
      .mockResolvedValueOnce(sse(body))
      .mockResolvedValueOnce(sse(mode === 'anthropic' ? ANTHROPIC_SUCCESS : OPENAI_SUCCESS));
    const client = new NewCcModelClient(
      {
        ...(mode === 'anthropic' ? FALLBACK : PRIMARY),
        modelCapabilities: { nativeToolCalling: mode !== 'prompt' },
      },
      [FALLBACK]
    );
    const chunks: ModelStreamChunk[] = [];
    const execute = vi.fn(async () => ({ output: 'ok' }));
    let nextId = 0;
    const result = await new AgentLoop({
      model: {
        async *stream(request) {
          for await (const chunk of client.stream(request)) {
            chunks.push(chunk);
            yield chunk;
          }
        },
      },
      toolHost: {
        listTools: async () => [
          { name: 'read', description: 'read', inputSchema: { type: 'object' } },
        ],
        execute,
      },
      sessionStore: {
        loadItems: async () => [],
        appendItem: async () => {},
        appendEvent: async () => {},
      },
      threadStore: { get: async () => undefined, ensure: async (thread) => thread },
      eventBus: { publish: () => {}, subscribe: () => () => {} },
      clock: { nowIso: () => '2026-12-06T00:00:00.000Z' },
      ids: { next: () => String(nextId++) },
    }).runTurn({ threadId: 'test', turnId: 'turn', userMessage: 'read' });
    return { result, execute, chunks };
  }

  it('keeps published text and discards a pending tool batch when only heartbeats follow', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
        source.enqueue(new TextEncoder().encode(native + openAi({ tool_calls: [call(1, '{')] })));
      },
      cancel,
    });
    const turn = run(body, 'native');
    await vi.advanceTimersByTimeAsync(40_000);
    source.enqueue(new TextEncoder().encode(': keepalive\n\n'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ phase: 'idle' }));
    const { result, execute, chunks } = await turn;
    expect(result).toMatchObject({ stopReason: 'error', text: 'visible' });
    expect(chunks.some((chunk) => chunk.type === 'tool_call')).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(fetchModel).toHaveBeenCalledOnce();
  });

  it('splits glued SSE frames without interpreting a data marker inside quoted text', async () => {
    const body =
      openAi({ content: 'literal }data: [DONE]' }).trimEnd() +
      openAi({ content: ' final' }, 'stop');
    const { result, execute } = await run(body, 'native');
    expect(result.text).toBe('literal }data: [DONE] final');
    expect(fetchModel).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not mask an HTTP 200 JSON error after a published prefix', async () => {
    const { result, execute } = await run(
      openAi({ content: 'kept' }) + '{"error":{"message":"upstream failed"}}',
      'native'
    );
    expect(result).toMatchObject({ text: 'kept', stopReason: 'error' });
    expect(fetchModel).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });

  it('requires an explicit stop for goal evaluation even when EOF follows a complete verdict', async () => {
    const delta = { content: JSON.stringify({ met: true, reason: 'ok' }) };
    for (const finish of [undefined, 'stop']) {
      fetchModel.mockResolvedValueOnce(sse(openAi(delta, finish)));
      const result = await evaluateGoal(new NewCcModelClient(PRIMARY), 'finish', 'check');
      expect(result.status).toBe(finish ? 'met' : 'unknown');
    }
  });

  it('cuts periodic reasoning without a stop signal, then makes one tool-free answer request', async () => {
    const repeating = openAi({ reasoning_content: 'compare the same alternative. '.repeat(700) });
    const { result, execute, chunks } = await run(
      repeating + openAi({ content: 'late stale content' }, 'stop'),
      'native'
    );
    expect(result).toMatchObject({ status: 'completed', text: 'recovered' });
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: 'completed', reasoningLoop: true })
    );
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['same event', 'earlier event', 'long but varying'])(
    'does not interrupt real progress (%s)',
    async (kind) => {
      const repeated = 'unchanged sentence. '.repeat(1000);
      const varying = Array.from({ length: 4000 }, (_, n) => 'node ' + n).join(' ');
      const body =
        kind === 'same event'
          ? openAi({ reasoning_content: repeated, content: 'answer' })
          : kind === 'earlier event'
            ? openAi({ content: 'answer' }) + openAi({ reasoning_content: repeated })
            : openAi({ reasoning_content: varying }) + openAi({ content: 'answer' });
      const { result } = await run(body + openAi({}, 'stop'), 'native');
      expect(result.text).toBe('answer');
      expect(fetchModel).toHaveBeenCalledOnce();
    }
  );
  it('recovers only a reasoning-only length and gives the second call no tools or private thoughts', async () => {
    const body = openAi({ content: '<THIN' }) + openAi({ content: 'KING>hidden text' }, 'length');
    const { result, execute } = await run(body, 'native');
    expect(result).toMatchObject({ status: 'completed', text: 'recovered' });
    expect(execute).not.toHaveBeenCalled();
    expect(fetchModel).toHaveBeenCalledTimes(2);
    const [, init] = fetchModel.mock.calls[1];
    const wire = JSON.parse(String(init?.body));
    expect(wire.tools).toBeUndefined();
    expect(JSON.stringify(wire.messages)).not.toContain('hidden text');
  });

  it.each([
    openAi({ reasoning_content: 'hidden', tool_calls: [call(0, '{')] }, 'length'),
    openAi({ reasoning_content: 'hidden' }),
    openAi({ reasoning_content: 'hidden' }, 'content_filter'),
  ])('does not reissue a request after a cut tool, EOF or a refusal (#%#)', async (body) => {
    const { result, execute } = await run(body, 'native');
    expect(result.status).not.toBe('completed');
    expect(fetchModel).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['native', native, 'error'],
    ['native', native + 'data: [DONE]\n\n', 'error'],
    ['native', native + openAi({}, 'length'), 'max_tokens'],
    ['native', native + openAi({}, 'content_filter'), 'error'],
    ['native', native + openAi({ refusal: 'blocked' }, 'tool_calls'), 'error'],
    ['native', native + 'data: {"choices":[\n\n' + openAi({}, 'tool_calls'), 'error'],
    ['native', native + openAi({}, 'stop'), 'stop'],
    ['native', native + payload({ error: { message: 'quota exceeded' } }), 'error'],
    ['anthropic', anthropic, 'error'],
    ['anthropic', anthropic + anthropicFinish('max_tokens'), 'max_tokens'],
    ['anthropic', anthropic + anthropicFinish('refusal'), 'error'],
    ['anthropic', anthropic + anthropicArgs('{"x":1') + anthropicFinish('tool_use'), 'error'],
    ['prompt', openAi({ content: 'visible' + prompt }), 'stop'],
    ['prompt', openAi({ content: 'visible' + prompt }, 'length'), 'max_tokens'],
    ['prompt', openAi({ content: 'visible' + prompt }, 'content_filter'), 'error'],
    ['prompt', openAi({ content: 'visible' + prompt }, 'unknown'), 'error'],
    ['prompt', openAi({ content: 'visible' + prompt }, 'tool_calls'), 'stop'],
    ['prompt', openAi({ content: 'visible' + prompt + '<tool_call>{' }, 'stop'), 'stop'],
    [
      'prompt',
      openAi({ content: 'visible' + prompt + '<tool_call>{"name":"read"}</tool_call>' }, 'stop'),
      'stop',
    ],
  ] as const)(
    'does not execute or replay incomplete %s stream (#%#)',
    async (mode, body, stopReason) => {
      const { result, execute, chunks } = await run(body, mode);
      expect(result.stopReason).toBe(stopReason);
      expect(result.text).toContain('visible');
      expect(chunks.some((chunk) => chunk.type === 'tool_call')).toBe(false);
      expect(execute).not.toHaveBeenCalled();
      expect(fetchModel).toHaveBeenCalledOnce();
    }
  );

  it.each([undefined, '', ' ', '{', '{"path":"x"', '{}{}', '[{}]', 'null', 'oops'])(
    'refuses the entire native batch when the second call has arguments %j',
    async (args) => {
      const { result, execute, chunks } = await run(
        native + openAi({ tool_calls: [call(1, args)] }, 'tool_calls'),
        'native'
      );
      expect(result).toMatchObject({ stopReason: 'error', text: 'visible' });
      expect(chunks.some((chunk) => chunk.type === 'tool_call')).toBe(false);
      expect(execute).not.toHaveBeenCalled();
      expect(fetchModel).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['native', native + openAi({}, 'tool_calls'), {}],
    ['prompt', openAi({ content: prompt }, 'stop'), {}],
    ['anthropic', anthropic + anthropicFinish('tool_use'), {}],
    [
      'anthropic',
      anthropic + anthropicArgs('{"x":') + anthropicArgs('1}') + anthropicFinish('tool_use'),
      { x: 1 },
    ],
  ] as const)('dispatches a complete %s call once (#%#)', async (mode, body, input) => {
    const { result, execute } = await run(body, mode);
    expect(result.status).toBe('completed');
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ toolName: 'read', input }),
      expect.anything()
    );
    expect(fetchModel).toHaveBeenCalledTimes(2);
  });
});
