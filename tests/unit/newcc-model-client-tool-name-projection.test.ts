import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreModelRequest, ModelStreamChunk } from '@oria/agent-core';
import { NewCcModelClient } from '@electron/core/adapters/newcc-model-client';

interface CapturedBody {
  model?: string;
  messages?: Array<{
    role?: string;
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string; function?: { name?: string } }>;
  }>;
  tools?: Array<{
    function?: { name?: string; description?: string };
  }>;
}

const fetchModel = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', mock);
  return mock;
});

afterEach(() => {
  fetchModel.mockReset();
});
afterAll(() => vi.unstubAllGlobals());

function mockModelEndpoint(
  options: {
    splitToolName?: boolean;
    switchToolName?: boolean;
    returnHistoryName?: boolean;
    omitToolCallId?: boolean;
    omitToolCallIndex?: boolean;
    splitArguments?: boolean;
    namelessToolCall?: boolean;
  } = {}
) {
  const baseUrl = 'https://tool-projection.example.test';
  const requests: CapturedBody[] = [];
  fetchModel.mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as CapturedBody;
    requests.push(body);
    const projectedName = body.tools?.find((tool) => tool.function?.description === 'Dotted tool')
      ?.function?.name;
    const historyName = body.messages?.find((message) => message.role === 'assistant')
      ?.tool_calls?.[0]?.function?.name;
    const returnedName = options.returnHistoryName ? historyName : projectedName;

    const chunks: string[] = [];
    if (options.namelessToolCall) {
      chunks.push(
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }],
        })}\n\n`,
        'data: {"choices":[{"finish_reason":"tool_calls"}]}\n\n'
      );
    } else if (returnedName) {
      const nameParts = options.switchToolName
        ? ['read_files', 'skill_load']
        : options.splitToolName
          ? [
              returnedName.slice(0, Math.ceil(returnedName.length / 2)),
              returnedName.slice(Math.ceil(returnedName.length / 2)),
            ]
          : [returnedName];
      const argumentParts = options.splitArguments
        ? ['{"path":"README', '.md"}']
        : ['{"path":"README.md"}'];
      const fragmentCount = Math.max(nameParts.length, argumentParts.length);
      Array.from({ length: fragmentCount }).forEach((_, index) => {
        const name = nameParts[index] ?? nameParts.at(-1);
        chunks.push(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      ...(!options.omitToolCallIndex ? { index: 0 } : {}),
                      ...(index === 0 && !options.omitToolCallId ? { id: 'call-dotted' } : {}),
                      function: {
                        name,
                        arguments: argumentParts[index] ?? '',
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`
        );
      });
      chunks.push('data: {"choices":[{"finish_reason":"tool_calls"}]}\n\n');
    } else {
      chunks.push('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
    }
    chunks.push('data: [DONE]\n\n');
    return new Response(chunks.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  return { baseUrl, requests };
}

async function collect(iterable: AsyncIterable<ModelStreamChunk>) {
  const chunks: ModelStreamChunk[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

function emittedToolCalls(chunks: readonly ModelStreamChunk[]) {
  return chunks.filter(
    (chunk): chunk is Extract<ModelStreamChunk, { type: 'tool_call' }> => chunk.type === 'tool_call'
  );
}

function requestWithTools(
  tools: CoreModelRequest['tools'],
  priorToolCallId = 'prior-call'
): CoreModelRequest {
  return {
    messages: [
      {
        role: 'assistant',
        toolCalls: [
          {
            toolCallId: priorToolCallId,
            toolName: 'skill.load',
            input: { name: 'computer-use' },
          },
        ],
      },
      {
        role: 'tool',
        toolResults: [
          {
            toolCallId: priorToolCallId,
            toolName: 'skill.load',
            output: 'loaded',
          },
        ],
      },
      { role: 'user', text: 'Continue.' },
    ],
    tools,
  };
}

const TOOL_SET: CoreModelRequest['tools'] = [
  { name: 'skill.load', description: 'Dotted tool', inputSchema: { type: 'object' } },
  { name: 'skill_load', description: 'Legal collision candidate', inputSchema: { type: 'object' } },
  { name: 'read_files', description: 'Legal tool', inputSchema: { type: 'object' } },
  { name: 'newccw_reserved', description: 'Reserved prefix', inputSchema: { type: 'object' } },
  {
    name: `工具/读取/${'x'.repeat(80)}`,
    description: 'Unicode long tool',
    inputSchema: { type: 'object' },
  },
];

describe('NewCcModelClient provider-safe tool names', () => {
  it.each(['deepseek', 'openai-compatible'])(
    'projects definitions and history for %s, then restores the logical call name',
    async (providerId) => {
      const { baseUrl, requests } = mockModelEndpoint();
      const client = new NewCcModelClient({
        providerId,
        modelId: 'test-model',
        baseUrl,
        chatCompletionPath: '/chat/completions',
        modelCapabilities: { nativeToolCalling: true },
      });

      const chunks = await collect(client.stream(requestWithTools(TOOL_SET)));
      const body = requests[0];
      const wireNames = body.tools?.map((tool) => tool.function?.name ?? '') ?? [];
      const dottedWireName = body.tools?.find(
        (tool) => tool.function?.description === 'Dotted tool'
      )?.function?.name;
      const replayedName = body.messages?.find((message) => message.role === 'assistant')
        ?.tool_calls?.[0]?.function?.name;
      const reservedWireName = body.tools?.find(
        (tool) => tool.function?.description === 'Reserved prefix'
      )?.function?.name;

      expect(wireNames).toHaveLength(TOOL_SET.length);
      expect(wireNames.every((name) => /^[A-Za-z0-9_-]{1,64}$/.test(name))).toBe(true);
      expect(new Set(wireNames).size).toBe(wireNames.length);
      expect(wireNames).toContain('read_files');
      expect(wireNames).toContain('skill_load');
      expect(dottedWireName).not.toBe('skill.load');
      expect(reservedWireName).not.toBe('newccw_reserved');
      expect(replayedName).toBe(dottedWireName);
      expect(chunks).toContainEqual(
        expect.objectContaining({
          type: 'tool_call',
          toolName: 'skill.load',
          input: { path: 'README.md' },
        })
      );
    }
  );

  it('drops nameless tool-call fragments instead of emitting a phantom call', async () => {
    const { baseUrl } = mockModelEndpoint({ namelessToolCall: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    const chunks = await collect(client.stream(requestWithTools(TOOL_SET)));

    expect(emittedToolCalls(chunks)).toHaveLength(0);
    expect(chunks.at(-1)).toMatchObject({ type: 'completed', stopReason: 'stop' });
  });

  it('strips UI model-variant suffixes before sending the request', async () => {
    const { baseUrl, requests } = mockModelEndpoint();
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model[1M]',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    await collect(client.stream(requestWithTools(TOOL_SET)));

    expect(requests[0]?.model).toBe('test-model');
  });

  it('keeps wire-name projection deterministic when tool discovery order changes', async () => {
    const { baseUrl, requests } = mockModelEndpoint();
    for (const tools of [TOOL_SET, [...TOOL_SET].reverse()]) {
      const client = new NewCcModelClient({
        providerId: 'openai-compatible',
        modelId: 'test-model',
        baseUrl,
        chatCompletionPath: '/chat/completions',
        modelCapabilities: { nativeToolCalling: true },
      });
      await collect(client.stream(requestWithTools(tools)));
    }

    const mappings = requests.map((body) =>
      Object.fromEntries(
        (body.tools ?? []).map((tool) => [
          tool.function?.description ?? '',
          tool.function?.name ?? '',
        ])
      )
    );
    expect(mappings[1]).toEqual(mappings[0]);
  });

  it('reassembles a provider tool name delivered across stream deltas', async () => {
    const { baseUrl } = mockModelEndpoint({ splitToolName: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    await expect(collect(client.stream(requestWithTools(TOOL_SET)))).resolves.toContainEqual(
      expect.objectContaining({ type: 'tool_call', toolName: 'skill.load' })
    );
  });

  it('assigns different fallback ids to index-only tool calls from independent requests', async () => {
    const { baseUrl } = mockModelEndpoint({ omitToolCallId: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    const first = emittedToolCalls(await collect(client.stream(requestWithTools(TOOL_SET))));
    const second = emittedToolCalls(await collect(client.stream(requestWithTools(TOOL_SET))));

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.toolCallId).not.toBe(second[0]?.toolCallId);
  });

  it('keeps one fallback id while merging multiple deltas for the same request index', async () => {
    const { baseUrl } = mockModelEndpoint({ omitToolCallId: true, splitArguments: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    const calls = emittedToolCalls(await collect(client.stream(requestWithTools(TOOL_SET))));

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      toolName: 'skill.load',
      input: { path: 'README.md' },
    });
    expect(calls[0]?.toolCallId).toBeTruthy();
  });

  it('namespaces a repeated provider tool-call id across independent requests', async () => {
    const { baseUrl, requests } = mockModelEndpoint({ omitToolCallIndex: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    const first = emittedToolCalls(await collect(client.stream(requestWithTools(TOOL_SET))));
    const second = emittedToolCalls(await collect(client.stream(requestWithTools(TOOL_SET))));

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.toolCallId).not.toBe('call-dotted');
    expect(second[0]?.toolCallId).not.toBe('call-dotted');
    expect(first[0]?.toolCallId).not.toBe(second[0]?.toolCallId);

    const internalId = first[0]?.toolCallId;
    expect(internalId).toBeTruthy();
    await collect(client.stream(requestWithTools(TOOL_SET, internalId)));
    const replayedMessages = requests[2]?.messages ?? [];
    expect(
      replayedMessages.find((message) => message.role === 'assistant')?.tool_calls?.[0]?.id
    ).toBe(internalId);
    expect(replayedMessages.find((message) => message.role === 'tool')?.tool_call_id).toBe(
      internalId
    );
  });

  it('does not revive a historical tool that is absent from current definitions', async () => {
    const { baseUrl } = mockModelEndpoint({ returnHistoryName: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });
    const currentTools = TOOL_SET.filter((tool) => tool.name !== 'skill.load');

    await expect(collect(client.stream(requestWithTools(currentTools)))).rejects.toThrow(
      'unknown tool'
    );
  });

  it('rejects a provider that switches a resolved tool call to another tool', async () => {
    const { baseUrl } = mockModelEndpoint({ switchToolName: true });
    const client = new NewCcModelClient({
      providerId: 'openai-compatible',
      modelId: 'test-model',
      baseUrl,
      chatCompletionPath: '/chat/completions',
      modelCapabilities: { nativeToolCalling: true },
    });

    await expect(collect(client.stream(requestWithTools(TOOL_SET)))).rejects.toThrow(
      'cannot change a resolved tool name'
    );
  });
});
