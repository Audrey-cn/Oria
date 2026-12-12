import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentToolDefinition,
  ModelProviderEvent,
  ModelProviderMessage,
  ModelProviderRequest,
} from '@oria/agent-core';
import {
  buildOpenAiChatBody,
  toOpenAiMessages,
  toOpenAiTools,
  parseOpenAiStreamData,
  mapOpenAiFinishReason,
  resolveChatCompletionsUrl,
  normalizeOpenAiCompatibleBaseUrl,
  normalizeWireModelId,
  extractThinkTags,
  createThinkTagStream,
} from '@electron/modules/agent-bridge/newcc-model/openai-translate';
import {
  createDefaultTransport,
  createNewCcAgentModel,
  type ModelTransport,
} from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';
import * as newCcModelModule from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';
import { coreMessagesToProviderMessages } from '@electron/core/adapters/newcc-model-client';

const CONFIG = {
  providerId: 'ollama',
  modelId: 'qwen2.5-coder',
  baseUrl: 'http://localhost:11434/v1',
  apiKey: 'sk-test',
};

async function collect(iterable: AsyncIterable<ModelProviderEvent>): Promise<ModelProviderEvent[]> {
  const out: ModelProviderEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

afterEach(() => {
  vi.useRealTimers();
});

/** A transport that replays a fixed SSE string, split into byte chunks (mid-line ok). */
function fakeTransport(sse: string, chunkSize = 7): ModelTransport {
  return async () => {
    const bytes = new TextEncoder().encode(sse);
    const stream = (async function* () {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        yield bytes.slice(i, i + chunkSize);
      }
    })();
    return { ok: true, status: 200, stream };
  };
}

describe('openai-translate', () => {
  it('translates roles, tool calls, and tool results into OpenAI messages', () => {
    const messages: ModelProviderMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'reading' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'read_files', input: { path: 'a.ts' } },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'c1', toolName: 'read_files', output: 'file body' },
        ],
      },
    ];
    const out = toOpenAiMessages('You are New CC.', messages);
    expect(out[0]).toEqual({ role: 'system', content: 'You are New CC.' });
    expect(out[1]).toEqual({ role: 'user', content: 'hi' });
    expect(out[2]).toMatchObject({
      role: 'assistant',
      content: 'reading',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'read_files', arguments: '{"path":"a.ts"}' },
        },
      ],
    });
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'file body' });
  });

  it('maps user image parts to OpenAI-compatible vision content', () => {
    const out = toOpenAiMessages(undefined, [
      {
        id: 'u',
        role: 'user',
        createdAt: 0,
        content: [
          { type: 'text', text: 'What is in this screenshot?' },
          { type: 'image', image: 'iVBORw0KGgo=', mediaType: 'image/png' },
        ],
      },
    ]);

    expect(out).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this screenshot?' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        ],
      },
    ]);
  });

  it('maps user PDF parts to OpenAI Chat Completions file content', () => {
    const message = {
      id: 'u-pdf',
      role: 'user',
      createdAt: 0,
      content: [
        { type: 'text', text: 'Summarize this document.' },
        {
          type: 'file',
          data: 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0Y=',
          mediaType: 'application/pdf',
          filename: 'spec.pdf',
        },
      ],
    } as unknown as ModelProviderMessage;

    expect(toOpenAiMessages(undefined, [message])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Summarize this document.' },
          {
            type: 'file',
            file: { file_data: 'JVBERi0xLjQKJSVFT0Y=', filename: 'spec.pdf' },
          },
        ],
      },
    ]);
  });

  it('sends PDF files only to the official OpenAI profile and degrades compatible endpoints safely', () => {
    const request = {
      messages: [
        {
          id: 'u-pdf',
          role: 'user',
          createdAt: 0,
          content: [
            { type: 'text', text: 'Summarize this document.' },
            {
              type: 'file',
              data: 'JVBERi0xLjQKJSVFT0Y=',
              mediaType: 'application/pdf',
              filename: 'spec.pdf',
            },
          ],
        },
      ],
      tools: [],
    } as unknown as ModelProviderRequest;

    const openAiBody = buildOpenAiChatBody(request, {
      ...CONFIG,
      providerId: 'openai',
      modelId: 'gpt-5.2',
    });
    const compatibleBody = buildOpenAiChatBody(request, CONFIG);

    expect(openAiBody.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Summarize this document.' },
          {
            type: 'file',
            file: { file_data: 'JVBERi0xLjQKJSVFT0Y=', filename: 'spec.pdf' },
          },
        ],
      },
    ]);
    expect(compatibleBody.messages).toEqual([
      { role: 'user', content: 'Summarize this document.' },
    ]);
  });

  it('rejects path-shaped file data before it reaches the OpenAI request', () => {
    const message = {
      id: 'unsafe-pdf',
      role: 'user',
      createdAt: 0,
      content: [
        { type: 'text', text: 'Inspect safely.' },
        {
          type: 'file',
          data: '/Users/example/private.pdf',
          mediaType: 'application/pdf',
          filename: '/Users/example/private.pdf',
        },
      ],
    } as unknown as ModelProviderMessage;

    expect(toOpenAiMessages(undefined, [message])).toEqual([
      { role: 'user', content: 'Inspect safely.' },
    ]);
  });

  it('replays tool-result images as a follow-up OpenAI-compatible vision turn', () => {
    const toolMessage = {
      id: 'tool-vision',
      role: 'tool',
      createdAt: 0,
      content: [
        {
          type: 'tool-result',
          toolCallId: 'shot-1',
          toolName: 'browser_screenshot',
          output: 'Screenshot captured.',
          images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
        },
      ],
    } as unknown as ModelProviderMessage;

    expect(toOpenAiMessages(undefined, [toolMessage])).toEqual([
      { role: 'tool', tool_call_id: 'shot-1', content: 'Screenshot captured.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Visual result from browser_screenshot:' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        ],
      },
    ]);
  });

  it('converts core image messages to provider image parts before translation', () => {
    const providerMessages = coreMessagesToProviderMessages([
      {
        role: 'user',
        text: 'Inspect this UI',
        images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
      },
    ]);

    expect(providerMessages[0].content).toEqual([
      { type: 'text', text: 'Inspect this UI' },
      { type: 'image', image: 'iVBORw0KGgo=', mediaType: 'image/png' },
    ]);
  });

  it('converts core file messages to provider file parts before translation', () => {
    const providerMessages = coreMessagesToProviderMessages([
      {
        role: 'user',
        text: 'Inspect this PDF',
        files: [
          {
            data: 'JVBERi0xLjQKJSVFT0Y=',
            mediaType: 'application/pdf',
            filename: 'spec.pdf',
          },
        ],
      },
    ]);

    expect(providerMessages[0].content).toEqual([
      { type: 'text', text: 'Inspect this PDF' },
      {
        type: 'file',
        data: 'JVBERi0xLjQKJSVFT0Y=',
        mediaType: 'application/pdf',
        filename: 'spec.pdf',
      },
    ]);
  });

  it('converts core tool-result images to provider tool-result image parts', () => {
    const providerMessages = coreMessagesToProviderMessages([
      {
        role: 'tool',
        toolResults: [
          {
            toolCallId: 'shot-1',
            toolName: 'browser_screenshot',
            output: 'Screenshot captured.',
            images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
          },
        ],
      },
    ]);

    expect(providerMessages[0].content).toEqual([
      {
        type: 'tool-result',
        toolCallId: 'shot-1',
        toolName: 'browser_screenshot',
        output: 'Screenshot captured.',
        isError: undefined,
        images: [{ type: 'image', image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
      },
    ]);
  });

  it('renders structured tool results for OpenAI replay without object stringification leaks', () => {
    const messages: ModelProviderMessage[] = [
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'read_files',
            output: [{ path: 'package.json', content: '{"name":"new-cc"}' }],
          },
        ],
      },
    ];

    const out = toOpenAiMessages(undefined, messages);

    expect(out[0]).toEqual({
      role: 'tool',
      tool_call_id: 'c1',
      content: 'package.json\n{"name":"new-cc"}',
    });
    expect(out[0].content).not.toContain('[object Object]');
  });

  it('keeps tool-call arguments as JSON even when circular values are present', () => {
    const input: Record<string, unknown> = { path: 'a.ts' };
    input.self = input;
    const messages: ModelProviderMessage[] = [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_files', input }],
      },
    ];

    const out = toOpenAiMessages(undefined, messages);

    expect(out[0].tool_calls?.[0].function.arguments).toContain('"self":"[Circular]"');
    expect(out[0].tool_calls?.[0].function.arguments).not.toContain('[object Object]');
  });

  it('replays reasoning in reasoning_content, not content (DeepSeek thinking-mode 400 fix)', () => {
    const messages: ModelProviderMessage[] = [
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'Let me read package.json first.' },
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'read_files',
            input: { path: 'package.json' },
          },
        ],
      },
    ];
    const out = toOpenAiMessages(undefined, messages);
    // Reasoning rides in its own field; content stays empty (→ null) so DeepSeek's
    // thinking models don't 400 on the second hop after a tool call.
    expect(out[0]).toEqual({
      role: 'assistant',
      content: null,
      reasoning_content: 'Let me read package.json first.',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'read_files', arguments: '{"path":"package.json"}' },
        },
      ],
    });
  });

  it('omits reasoning_content when the assistant produced no reasoning', () => {
    const out = toOpenAiMessages(undefined, [
      { role: 'assistant', content: [{ type: 'text', text: 'just text' }] },
    ]);
    expect(out[0]).toEqual({ role: 'assistant', content: 'just text' });
    expect('reasoning_content' in (out[0] as object)).toBe(false);
  });

  it('keeps required DeepSeek tool-call fields present across reasoning-free sub-turns', () => {
    const messages: ModelProviderMessage[] = [
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'First tool decision.' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'update_plan', input: {} },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'update_plan',
            output: 'plan saved',
          },
        ],
      },
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: 'c2', toolName: 'read_files', input: {} }],
      },
    ];

    const body = buildOpenAiChatBody(
      { messages, tools: [] },
      { ...CONFIG, providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    );
    const wireMessages = body.messages as Array<Record<string, unknown>>;

    expect(wireMessages[0]).toMatchObject({
      role: 'assistant',
      content: '',
      reasoning_content: 'First tool decision.',
    });
    expect(wireMessages[2]).toMatchObject({
      role: 'assistant',
      content: '',
      reasoning_content: '',
    });
  });

  it('does not send tool_choice to DeepSeek thinking-mode requests', () => {
    const body = buildOpenAiChatBody(
      {
        messages: [{ role: 'user', content: [{ type: 'text', text: 'inspect' }] }],
        tools: [
          {
            name: 'read_files',
            description: 'Read files',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
      { ...CONFIG, providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    );

    expect(body.tools).toBeDefined();
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('builds a streaming chat body with tools and parameters', () => {
    const tools: AgentToolDefinition[] = [
      {
        name: 'read_files',
        description: 'Read files',
        inputSchema: { type: 'object', properties: {} },
      },
    ];
    const body = buildOpenAiChatBody(
      {
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
        tools,
      },
      { ...CONFIG, temperature: 0.3, maxTokens: 512 }
    );
    expect(body).toMatchObject({
      model: 'qwen2.5-coder',
      stream: true,
      tool_choice: 'auto',
      temperature: 0.3,
      max_tokens: 512,
    });
    expect(toOpenAiTools(tools)?.[0].function.name).toBe('read_files');
  });

  it('uses max_completion_tokens for native-OpenAI chat models', () => {
    const body = buildOpenAiChatBody(
      { messages: [], tools: [] },
      { ...CONFIG, maxTokens: 256, preferMaxCompletionTokens: true }
    );
    expect(body.max_completion_tokens).toBe(256);
    expect(body.max_tokens).toBeUndefined();
  });

  it('maps finish reasons and resolves the endpoint url', () => {
    expect(mapOpenAiFinishReason('tool_calls')).toBe('tool-calls');
    expect(mapOpenAiFinishReason('length')).toBe('max-tokens');
    expect(mapOpenAiFinishReason('stop')).toBe('stop');
    expect(resolveChatCompletionsUrl(CONFIG)).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('points the Ollama OpenAI transport at /v1 (native default lacks it)', () => {
    expect(normalizeOpenAiCompatibleBaseUrl('ollama', 'http://localhost:11434')).toBe(
      'http://localhost:11434/v1'
    );
    expect(normalizeOpenAiCompatibleBaseUrl('ollama', undefined)).toBe('http://localhost:11434/v1');
    expect(normalizeOpenAiCompatibleBaseUrl('ollama', 'http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1'
    );
    // Non-Ollama providers are left untouched.
    expect(normalizeOpenAiCompatibleBaseUrl('openai', 'https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1'
    );
  });

  it('parses text, tool-call, usage, and finish stream chunks', () => {
    expect(parseOpenAiStreamData('{"choices":[{"delta":{"content":"Hi"}}]}')).toEqual([
      { type: 'text-delta', text: 'Hi' },
    ]);
    const toolEvents = parseOpenAiStreamData(
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_files","arguments":"{}"}}]}}]}'
    );
    expect(toolEvents[0]).toMatchObject({
      type: 'tool-call-delta',
      index: 0,
      toolName: 'read_files',
      inputText: '{}',
    });
    // Keyed by index, not the provider id — see the multi-chunk regression below.
    expect((toolEvents[0] as { toolCallId?: string }).toolCallId).toBeUndefined();
    expect(parseOpenAiStreamData('not json')).toEqual([]);
  });

  it('keys multi-chunk tool-call deltas by index, not the first-chunk-only id', () => {
    // Regression: DeepSeek/OpenAI emit the tool-call id on the first chunk only,
    // then stream the arguments across later chunks that carry just index. If the
    // id were forwarded, Cline would key chunk 1 under the id and the argument
    // chunks under `tool_${index}`, splitting the args off the named call → empty
    // arguments → zod "Invalid input". Both deltas must key by index (no toolCallId).
    const first = parseOpenAiStreamData(
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"read_files","arguments":""}}]}}]}'
    );
    const rest = parseOpenAiStreamData(
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"a.ts\\"}"}}]}}]}'
    );
    expect(first[0]).toMatchObject({ type: 'tool-call-delta', index: 0, toolName: 'read_files' });
    expect((first[0] as { toolCallId?: string }).toolCallId).toBeUndefined();
    expect(rest[0]).toMatchObject({
      type: 'tool-call-delta',
      index: 0,
      inputText: '{"path":"a.ts"}',
    });
    expect((rest[0] as { toolCallId?: string }).toolCallId).toBeUndefined();
  });

  it('ignores empty tool_call arrays and deltas with no usable name/arguments', () => {
    expect(parseOpenAiStreamData('{"choices":[{"delta":{"tool_calls":[]}}]}')).toEqual([]);
    expect(parseOpenAiStreamData('{"choices":[{"delta":{"tool_calls":[{}]}}]}')).toEqual([]);
    expect(
      parseOpenAiStreamData('{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{}}]}}]}')
    ).toEqual([]);
  });

  it.each(['think', 'THOUGHT', 'Thinking'])('splits every boundary of a %s tag', (tag) => {
    const raw = '前<' + tag + '>private</' + tag.toLowerCase() + '>后';
    for (let i = 0; i <= raw.length; i++) {
      const splitter = createThinkTagStream();
      const parts = [splitter.push(raw.slice(0, i)), splitter.push(raw.slice(i)), splitter.flush()];
      expect(parts.map((p) => p.text).join('')).toBe('前后');
      expect(parts.map((p) => p.reasoning).join('')).toBe('private');
    }
  });

  it('keeps nested thoughts and an orphan terminator in a single frame out of the answer', () => {
    expect(extractThinkTags('hidden</thinking>answer')).toEqual({
      text: 'answer',
      reasoning: 'hidden',
    });
    expect(extractThinkTags('<THINK>draft<thought>x</thought>private</think>answer')).toEqual({
      text: 'answer',
      reasoning: 'draftxprivate',
    });
  });

  it('strips <think> blocks from visible text and routes their content to reasoning', () => {
    expect(
      parseOpenAiStreamData(
        JSON.stringify({
          choices: [{ delta: { content: 'before<think>inner</think>after' } }],
        })
      )
    ).toEqual([
      { type: 'reasoning-delta', text: 'inner' },
      { type: 'text-delta', text: 'beforeafter' },
    ]);

    expect(
      parseOpenAiStreamData(
        JSON.stringify({
          choices: [{ delta: { content: '<think>a</think>mid<think>b</think>end' } }],
        })
      )
    ).toEqual([
      { type: 'reasoning-delta', text: 'ab' },
      { type: 'text-delta', text: 'midend' },
    ]);

    // An unclosed block is reasoning all the way to the end of the content.
    expect(extractThinkTags('start<think>unfinished')).toEqual({
      text: 'start',
      reasoning: 'unfinished',
    });
  });
});

describe('createNewCcAgentModel', () => {
  it('exposes an injectable default transport factory for timeout testing', () => {
    expect(
      typeof (newCcModelModule as unknown as { createDefaultTransport?: unknown })
        .createDefaultTransport
    ).toBe('function');
  });

  it('strips UI model-variant suffixes from the wire model id', () => {
    expect(normalizeWireModelId('claude-opus-4-8[1M]')).toBe('claude-opus-4-8');
    expect(normalizeWireModelId('gemini-2.5-pro[200k]')).toBe('gemini-2.5-pro');
    expect(normalizeWireModelId('qwen2.5-coder[128K]')).toBe('qwen2.5-coder');
    expect(normalizeWireModelId('qwen2.5-coder')).toBe('qwen2.5-coder');
    // Non-matching bracket suffixes and suffix-only ids are preserved.
    expect(normalizeWireModelId('model[large]')).toBe('model[large]');
    expect(normalizeWireModelId('[1M]')).toBe('[1M]');

    const body = buildOpenAiChatBody(
      { messages: [], tools: [] },
      { ...CONFIG, modelId: 'qwen2.5-coder[1M]' }
    );
    expect(body.model).toBe('qwen2.5-coder');
  });

  it('times out while waiting for response headers', async () => {
    vi.useFakeTimers();
    const fetchImpl = (() => new Promise<Response>(() => {})) as typeof fetch;
    const options = {
      fetchImpl,
      timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
    } as Parameters<typeof createDefaultTransport>[0];
    const transport = createDefaultTransport(options);
    let caught: unknown;

    void transport({ url: 'https://example.test', headers: {}, body: '{}' }).catch((error) => {
      caught = error;
    });
    await vi.advanceTimersByTimeAsync(11);

    expect(caught).toMatchObject({
      name: 'ModelStreamTimeoutError',
      phase: 'response-headers',
      timeoutMs: 10,
    });
  });

  it('times out while waiting for the first non-empty response byte', async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({ start: () => undefined });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const transport = createDefaultTransport({
      fetchImpl,
      timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
    });
    const response = await transport({ url: 'https://example.test', headers: {}, body: '{}' });
    let caught: unknown;

    void (async () => {
      try {
        for await (const _chunk of response.stream ?? []) void _chunk;
      } catch (error) {
        caught = error;
      }
    })();
    await vi.advanceTimersByTimeAsync(21);

    expect(caught).toMatchObject({ phase: 'first-byte', timeoutMs: 20 });
  });

  it('reports a timeout even when stream cancellation never settles', async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({
      start: () => undefined,
      cancel: () => new Promise<void>(() => {}),
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const transport = createDefaultTransport({
      fetchImpl,
      timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
    });
    const response = await transport({ url: 'https://example.test', headers: {}, body: '{}' });
    let caught: unknown;

    void (async () => {
      try {
        for await (const _chunk of response.stream ?? []) void _chunk;
      } catch (error) {
        caught = error;
      }
    })();
    await vi.advanceTimersByTimeAsync(21);

    expect(caught).toMatchObject({ phase: 'first-byte', timeoutMs: 20 });
  });

  it('times out a stalled HTTP error body but preserves the HTTP status for retry policy', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetchImpl = (async () => new Response(body, { status: 500 })) as typeof fetch;
    const transport = createDefaultTransport({
      fetchImpl,
      timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
    });
    const response = transport({ url: 'https://example.test', headers: {}, body: '{}' });
    await vi.advanceTimersByTimeAsync(19);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'first-byte', timeoutMs: 20 })
    );
    expect(await response).toMatchObject({ ok: false, status: 500, errorBody: '' });
    expect(body.locked).toBe(false);
  });

  it('times out when a response stream becomes idle after its first byte', async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const transport = createDefaultTransport({
      fetchImpl,
      timeouts: { responseHeadersMs: 10, firstByteMs: 20, idleMs: 30 },
    });
    const response = await transport({ url: 'https://example.test', headers: {}, body: '{}' });
    let caught: unknown;

    void (async () => {
      try {
        for await (const _chunk of response.stream ?? []) void _chunk;
      } catch (error) {
        caught = error;
      }
    })();
    await vi.advanceTimersByTimeAsync(31);

    expect(caught).toMatchObject({ phase: 'idle', timeoutMs: 30 });
  });

  it('classifies an externally aborted request as aborted rather than error', async () => {
    const controller = new AbortController();
    controller.abort('user-cancelled');
    const model = createNewCcAgentModel(CONFIG, {
      transport: async () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
    });

    const events = await collect(
      model.stream({ messages: [], tools: [], signal: controller.signal })
    );

    expect(events).toEqual([{ type: 'finish', reason: 'aborted' }]);
  });

  it('reports an empty successful response body as a stream error', async () => {
    const model = createNewCcAgentModel(CONFIG, {
      transport: fakeTransport(''),
      retry: { maxRetries: 0 },
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events).toEqual([
      {
        type: 'finish',
        reason: 'error',
        error: 'Model stream ended without any valid SSE events.',
        retryable: true,
      },
    ]);
  });

  it('streams text + tool-call deltas and a finish from an SSE transport', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hel"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"lo"}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_files","arguments":"{\\"p\\":1}"}}]}}]}',
      '',
      'data: {"choices":[{"finish_reason":"tool_calls"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');

    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse, 5) });
    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events).toEqual([
      { type: 'text-delta', text: 'Hel' },
      { type: 'text-delta', text: 'lo' },
      {
        type: 'tool-call-delta',
        index: 0,
        toolCallId: undefined,
        toolName: 'read_files',
        inputText: '{"p":1}',
      },
      { type: 'finish', reason: 'tool-calls' },
    ]);
  });

  it('emits at most one terminal event when the provider repeats finish chunks', async () => {
    const sse = [
      'data: {"choices":[{"finish_reason":"stop"}]}',
      '',
      'data: {"choices":[{"finish_reason":"length"}]}',
      '',
    ].join('\n');
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse) });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events).toEqual([{ type: 'finish', reason: 'stop' }]);
  });

  it('emits a finish:error when the transport reports a non-ok response', async () => {
    const calls = vi.fn();
    const errorTransport: ModelTransport = async () => {
      calls();
      return {
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        errorBody: 'bad key',
      };
    };
    const model = createNewCcAgentModel(CONFIG, { transport: errorTransport });
    const events = await collect(model.stream({ messages: [], tools: [] }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'finish', reason: 'error' });
    expect((events[0] as { error?: string }).error).toContain('401');
    expect(calls).toHaveBeenCalledOnce();
  });

  it('retries bounded transient HTTP failures before the response stream starts', async () => {
    const transport = vi
      .fn<ModelTransport>()
      .mockResolvedValueOnce({ ok: false, status: 429, errorBody: 'rate limited' })
      .mockImplementationOnce(fakeTransport('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
    const sleep = vi.fn(async () => undefined);
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep,
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1);
    expect(events).toContainEqual({ type: 'text-delta', text: 'ok' });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop', inferredStop: true });
  });

  it('stops after the configured transient retry budget', async () => {
    const transport = vi.fn<ModelTransport>().mockResolvedValue({
      ok: false,
      status: 503,
      errorBody: 'service unavailable',
    });
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep: vi.fn(async () => undefined),
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledTimes(3);
    expect(events).toEqual([
      {
        type: 'finish',
        reason: 'error',
        error: 'Model transport HTTP 503: service unavailable',
        retryable: true,
      },
    ]);
  });

  it.each([409, 600])('does not retry non-transient HTTP status %s', async (status) => {
    const transport = vi.fn<ModelTransport>().mockResolvedValue({
      ok: false,
      status,
      errorBody: 'not retryable',
    });
    const sleep = vi.fn(async () => undefined);
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep,
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        type: 'finish',
        reason: 'error',
        error: `Model transport HTTP ${status}: not retryable`,
      },
    ]);
  });

  it('does not retry a non-network TypeError and preserves its message', async () => {
    const transport = vi
      .fn<ModelTransport>()
      .mockRejectedValue(new TypeError('Invalid model transport configuration'));
    const sleep = vi.fn(async () => undefined);
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep,
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        type: 'finish',
        reason: 'error',
        error: 'Invalid model transport configuration',
      },
    ]);
  });

  it('does not start another retry when the request aborts during backoff', async () => {
    const controller = new AbortController();
    const transport = vi.fn<ModelTransport>().mockRejectedValue(new TypeError('fetch failed'));
    const sleep = vi.fn(async () => {
      controller.abort('cancelled-during-backoff');
    });
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep,
    });

    const events = await collect(
      model.stream({ messages: [], tools: [], signal: controller.signal })
    );

    expect(transport).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledOnce();
    expect(events).toEqual([{ type: 'finish', reason: 'aborted' }]);
  });

  it('caps exponential retry delays', async () => {
    const transport = vi.fn<ModelTransport>().mockResolvedValue({
      ok: false,
      status: 503,
      errorBody: 'service unavailable',
    });
    const sleep = vi.fn(async () => undefined);
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 3, baseDelayMs: 15_000 },
      sleep,
    });

    await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls.map(([delayMs]) => delayMs)).toEqual([15_000, 30_000, 30_000]);
  });

  it('never replays a response stream after the first event', async () => {
    const transport = vi.fn<ModelTransport>(async () => ({
      ok: true,
      status: 200,
      stream: (async function* () {
        yield new TextEncoder().encode('data: {"choices":[{"delta":{"content":"started"}}]}\n\n');
        throw new TypeError('socket reset after stream start');
      })(),
    }));
    const sleep = vi.fn(async () => undefined);
    const model = createNewCcAgentModel(CONFIG, {
      transport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep,
    });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(transport).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(events).toEqual([
      { type: 'text-delta', text: 'started' },
      { type: 'finish', reason: 'error', error: 'socket reset after stream start' },
    ]);
  });

  it('retries a network establishment error but never retries an aborted request', async () => {
    const recoveredTransport = vi
      .fn<ModelTransport>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementationOnce(fakeTransport('data: {"choices":[{"finish_reason":"stop"}]}\n\n'));
    const recovered = createNewCcAgentModel(CONFIG, {
      transport: recoveredTransport,
      retry: { maxRetries: 1, baseDelayMs: 1 },
      sleep: vi.fn(async () => undefined),
    });
    await expect(collect(recovered.stream({ messages: [], tools: [] }))).resolves.toEqual([
      { type: 'finish', reason: 'stop' },
    ]);
    expect(recoveredTransport).toHaveBeenCalledTimes(2);

    const controller = new AbortController();
    controller.abort();
    const abortedTransport = vi.fn<ModelTransport>().mockRejectedValue(new Error('fetch failed'));
    const aborted = createNewCcAgentModel(CONFIG, {
      transport: abortedTransport,
      retry: { maxRetries: 2, baseDelayMs: 1 },
      sleep: vi.fn(async () => undefined),
    });
    await expect(
      collect(aborted.stream({ messages: [], tools: [], signal: controller.signal }))
    ).resolves.toEqual([{ type: 'finish', reason: 'aborted' }]);
    expect(abortedTransport).toHaveBeenCalledOnce();
  });

  it('synthesizes a finish when the stream ends without one', async () => {
    const model = createNewCcAgentModel(CONFIG, {
      transport: fakeTransport('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'),
    });
    const events = await collect(model.stream({ messages: [], tools: [] }));
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop', inferredStop: true });
  });

  it('normalizes a tool_calls finish with zero valid tool calls to stop', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[]}}]}',
      '',
      'data: {"choices":[{"finish_reason":"tool_calls"}]}',
      '',
    ].join('\n');
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse) });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events).toEqual([{ type: 'finish', reason: 'stop', inferredStop: true }]);
  });

  it('does not emit a phantom call for a nameless tool-call fragment', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}',
      '',
      'data: {"choices":[{"finish_reason":"tool_calls"}]}',
      '',
    ].join('\n');
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse) });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events.some((event) => event.type === 'tool-call-delta' && event.toolName)).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop', inferredStop: true });
  });

  it('rejects tool deltas at EOF without an explicit finish_reason', async () => {
    const sse =
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"read_files","arguments":"{}"}}]}}]}\n\n';
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse) });

    const events = await collect(model.stream({ messages: [], tools: [] }));

    expect(events.at(-1)).toMatchObject({ type: 'finish', reason: 'error' });
  });

  it('routes <think> content split across stream deltas to reasoning without leaking tags', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"visible<thi"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"nk>secret</think"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"> more"}}]}',
      '',
      'data: {"choices":[{"finish_reason":"stop"}]}',
      '',
    ].join('\n');
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse, 3) });

    const events = await collect(model.stream({ messages: [], tools: [] }));
    const text = events
      .filter((event) => event.type === 'text-delta')
      .map((event) => event.text)
      .join('');
    const reasoning = events
      .filter((event) => event.type === 'reasoning-delta')
      .map((event) => event.text)
      .join('');

    expect(text).toBe('visible more');
    expect(reasoning).toBe('secret');
    expect(text).not.toContain('think');
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  });

  it('flushes an unclosed <think> tail to reasoning when the stream ends', async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"answer<think>partial"}}]}\n\n';
    const model = createNewCcAgentModel(CONFIG, { transport: fakeTransport(sse) });

    const events = await collect(model.stream({ messages: [], tools: [] }));
    const reasoning = events
      .filter((event) => event.type === 'reasoning-delta')
      .map((event) => event.text)
      .join('');

    expect(reasoning).toBe('partial');
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop', inferredStop: true });
  });
});
