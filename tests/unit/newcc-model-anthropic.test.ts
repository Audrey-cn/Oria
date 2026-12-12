import { describe, expect, it } from 'vitest';
import type {
  AgentToolDefinition,
  ModelProviderEvent,
  ModelProviderMessage,
} from '@oria/agent-core';
import {
  buildAnthropicBody,
  toAnthropicMessages,
  toAnthropicTools,
  parseAnthropicStreamData,
  mapAnthropicStopReason,
  buildAnthropicHeaders,
  resolveAnthropicMessagesUrl,
} from '@electron/modules/agent-bridge/newcc-model/anthropic-translate';
import {
  createNewCcAgentModel,
  type ModelTransport,
} from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';

const CONFIG = {
  providerId: 'anthropic',
  modelId: 'claude-sonnet-4-6',
  apiKey: 'sk-ant-test',
  wireFormat: 'anthropic' as const,
};

function userMessage(text: string): ModelProviderMessage {
  return { id: 'm', role: 'user', content: [{ type: 'text', text }], createdAt: 0 };
}

describe('toAnthropicMessages', () => {
  it('maps a plain user turn', () => {
    expect(toAnthropicMessages([userMessage('hi')])).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ]);
  });

  it('maps user image parts to Anthropic-native vision blocks', () => {
    const message = {
      id: 'u',
      role: 'user',
      createdAt: 0,
      content: [
        { type: 'text', text: 'What is in this screenshot?' },
        { type: 'image', image: 'iVBORw0KGgo=', mediaType: 'image/png' },
      ],
    } as unknown as ModelProviderMessage;

    expect(toAnthropicMessages([message])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this screenshot?' },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
          },
        ],
      },
    ]);
  });

  it('maps user PDF parts to Anthropic-native document blocks', () => {
    const message = {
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
    } as unknown as ModelProviderMessage;

    expect(toAnthropicMessages([message])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Summarize this document.' },
          {
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: 'JVBERi0xLjQKJSVFT0Y=',
            },
            title: 'spec.pdf',
          },
        ],
      },
    ]);
  });

  it('rejects path-shaped file data before it reaches the Anthropic request', () => {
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

    expect(toAnthropicMessages([message])).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Inspect safely.' }] },
    ]);
  });

  it('maps assistant text + tool calls to text/tool_use blocks', () => {
    const assistant = {
      id: 'a',
      role: 'assistant',
      createdAt: 0,
      content: [
        { type: 'text', text: 'let me check' },
        {
          type: 'tool-call',
          toolCallId: 'call_1',
          toolName: 'read_files',
          input: { path: 'a.ts' },
        },
      ],
    } as unknown as ModelProviderMessage;
    expect(toAnthropicMessages([assistant])).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'let me check' },
          { type: 'tool_use', id: 'call_1', name: 'read_files', input: { path: 'a.ts' } },
        ],
      },
    ]);
  });

  it('maps a Cline tool message to a user tool_result block', () => {
    const toolMsg = {
      id: 't',
      role: 'tool',
      createdAt: 0,
      content: [{ type: 'tool-result', toolCallId: 'call_1', output: { ok: true } }],
    } as unknown as ModelProviderMessage;
    expect(toAnthropicMessages([toolMsg])).toEqual([
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok: true' }],
      },
    ]);
  });

  it('keeps the failure marker on a tool result merged with the next user message', () => {
    expect(
      toAnthropicMessages([
        {
          id: 'tool',
          createdAt: 1,
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'a',
              toolName: 'read',
              isError: true,
              output: 'denied',
            },
          ],
        },
        { id: 'user', createdAt: 2, role: 'user', content: [{ type: 'text', text: 'go on' }] },
      ])
    ).toEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'denied' },
          { type: 'text', text: 'go on' },
        ],
      },
    ]);
  });

  it('embeds tool-result images inside the Anthropic tool_result block', () => {
    const toolMsg = {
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

    expect(toAnthropicMessages([toolMsg])).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'shot-1',
            content: [
              { type: 'text', text: 'Screenshot captured.' },
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: 'image/png',
                  data: 'iVBORw0KGgo=',
                },
              },
            ],
          },
        ],
      },
    ]);
  });

  it('renders structured tool results without object stringification leaks', () => {
    const toolMsg = {
      id: 't',
      role: 'tool',
      createdAt: 0,
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call_1',
          output: [{ command: 'echo ok', stdout: 'ok\n', exitCode: 0 }],
        },
      ],
    } as unknown as ModelProviderMessage;

    expect(toAnthropicMessages([toolMsg])).toEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: '$ echo ok\nok\nexit code: 0' },
        ],
      },
    ]);
  });

  it('drops empty messages (Anthropic rejects empty content)', () => {
    expect(toAnthropicMessages([userMessage('   ')])).toEqual([]);
  });

  it('merges consecutive same-role messages so roles alternate', () => {
    const toolMsg = {
      id: 't',
      role: 'tool',
      createdAt: 0,
      content: [{ type: 'tool-result', toolCallId: 'call_1', output: 'done' }],
    } as unknown as ModelProviderMessage;
    // a user turn directly followed by a tool-result turn → both are 'user' role
    const merged = toAnthropicMessages([userMessage('and now'), toolMsg]);
    expect(merged).toHaveLength(1);
    expect(merged[0].role).toBe('user');
    expect(merged[0].content).toEqual([
      { type: 'text', text: 'and now' },
      { type: 'tool_result', tool_use_id: 'call_1', content: 'done' },
    ]);
  });
});

describe('toAnthropicTools', () => {
  it('maps to name/description/input_schema', () => {
    const tools: AgentToolDefinition[] = [
      { name: 'editor', description: 'edit', inputSchema: { type: 'object', properties: {} } },
    ] as AgentToolDefinition[];
    expect(toAnthropicTools(tools)).toEqual([
      { name: 'editor', description: 'edit', input_schema: { type: 'object', properties: {} } },
    ]);
  });

  it('returns undefined for no tools', () => {
    expect(toAnthropicTools([])).toBeUndefined();
  });
});

describe('buildAnthropicBody', () => {
  it('builds a streaming body with system, max_tokens, tools and tool_choice', () => {
    const body = buildAnthropicBody(
      {
        systemPrompt: 'be helpful',
        messages: [userMessage('hi')],
        tools: [
          { name: 'editor', description: 'edit', inputSchema: { type: 'object' } },
        ] as AgentToolDefinition[],
      },
      { ...CONFIG, temperature: 0.2, maxTokens: 1000 }
    );
    expect(body.model).toBe('claude-sonnet-4-6');
    expect(body.max_tokens).toBe(1000);
    expect(body.system).toBe('be helpful');
    expect(body.stream).toBe(true);
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.temperature).toBe(0.2);
    expect(Array.isArray(body.tools)).toBe(true);
  });

  it('defaults max_tokens and omits system/tools when absent', () => {
    const body = buildAnthropicBody({ messages: [userMessage('hi')], tools: [] }, CONFIG);
    expect(typeof body.max_tokens).toBe('number');
    expect(body.max_tokens).toBeGreaterThan(0);
    expect('system' in body).toBe(false);
    expect('tools' in body).toBe(false);
  });
});

describe('mapAnthropicStopReason', () => {
  it('maps stop reasons to the model contract', () => {
    expect(mapAnthropicStopReason('end_turn')).toBe('stop');
    expect(mapAnthropicStopReason('stop_sequence')).toBe('stop');
    expect(mapAnthropicStopReason('max_tokens')).toBe('max-tokens');
    expect(mapAnthropicStopReason('tool_use')).toBe('tool-calls');
    expect(mapAnthropicStopReason(null)).toBe('stop');
  });
});

describe('parseAnthropicStreamData', () => {
  it('emits usage from message_start', () => {
    const events = parseAnthropicStreamData(
      JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 12 } } })
    );
    expect(events).toEqual([
      {
        type: 'usage',
        usage: { inputTokens: 12, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    ]);
  });

  it('emits text and reasoning deltas', () => {
    expect(
      parseAnthropicStreamData(
        JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'hello' },
        })
      )
    ).toEqual([{ type: 'text-delta', text: 'hello' }]);
    expect(
      parseAnthropicStreamData(
        JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'hmm' },
        })
      )
    ).toEqual([{ type: 'reasoning-delta', text: 'hmm' }]);
  });

  it('keys the tool-call start + input_json deltas by index, not the block id', () => {
    // Regression: only content_block_start carries the tool_use id; the
    // input_json_delta chunks that follow carry just `index`. Cline keys deltas by
    // `toolCallId ?? tool_${index}`, so forwarding the id on the start would split
    // the argument deltas off the named call → empty input → zod "Invalid input".
    // Both must key by the shared content-block index (no toolCallId).
    const start = parseAnthropicStreamData(
      JSON.stringify({
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'editor' },
      })
    );
    expect(start).toEqual([
      { type: 'tool-call-delta', index: 1, toolName: 'editor', inputText: '' },
    ]);
    expect((start[0] as { toolCallId?: string }).toolCallId).toBeUndefined();
    expect(
      parseAnthropicStreamData(
        JSON.stringify({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"path":' },
        })
      )
    ).toEqual([{ type: 'tool-call-delta', index: 1, inputText: '{"path":' }]);
  });

  it('emits usage + finish from message_delta', () => {
    expect(
      parseAnthropicStreamData(
        JSON.stringify({
          type: 'message_delta',
          delta: { stop_reason: 'tool_use' },
          usage: { output_tokens: 7 },
        })
      )
    ).toEqual([
      {
        type: 'usage',
        usage: { inputTokens: 0, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
      { type: 'finish', reason: 'tool-calls' },
    ]);
  });

  it('maps an Anthropic error event to a terminal provider error', () => {
    expect(
      parseAnthropicStreamData(
        JSON.stringify({
          type: 'error',
          error: { type: 'overloaded_error', message: 'Anthropic is temporarily overloaded' },
        })
      )
    ).toEqual([
      {
        type: 'finish',
        reason: 'error',
        error: 'Anthropic is temporarily overloaded',
      },
    ]);
  });

  it('ignores message_stop / ping / malformed payloads', () => {
    expect(parseAnthropicStreamData(JSON.stringify({ type: 'message_stop' }))).toEqual([]);
    expect(parseAnthropicStreamData(JSON.stringify({ type: 'ping' }))).toEqual([]);
    expect(parseAnthropicStreamData('not json')).toEqual([]);
  });
});

describe('headers + url', () => {
  it('builds x-api-key + anthropic-version headers', () => {
    const headers = buildAnthropicHeaders(CONFIG);
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers.Accept).toBe('text/event-stream');
  });

  it('resolves the /v1/messages url and avoids double /v1', () => {
    expect(resolveAnthropicMessagesUrl(CONFIG)).toBe('https://api.anthropic.com/v1/messages');
    expect(resolveAnthropicMessagesUrl({ ...CONFIG, baseUrl: 'https://proxy.test/v1' })).toBe(
      'https://proxy.test/v1/messages'
    );
  });
});

describe('createNewCcAgentModel (anthropic wire)', () => {
  function sseTransport(lines: string[]): ModelTransport {
    return async () => ({
      ok: true,
      status: 200,
      stream: (async function* () {
        yield new TextEncoder().encode(lines.map((l) => `${l}\n`).join(''));
      })(),
    });
  }

  it('drives a full tool-use turn end to end via the anthropic adapter', async () => {
    const model = createNewCcAgentModel(CONFIG, {
      transport: sseTransport([
        'event: message_start',
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 5 } } })}`,
        'event: content_block_start',
        `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'editor' } })}`,
        'event: content_block_delta',
        `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' } })}`,
        'event: message_delta',
        `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } })}`,
        'event: message_stop',
        `data: ${JSON.stringify({ type: 'message_stop' })}`,
      ]),
    });

    const events: ModelProviderEvent[] = [];
    for await (const event of model.stream({ messages: [userMessage('edit it')], tools: [] })) {
      events.push(event);
    }

    const toolDeltas = events.filter((e) => e.type === 'tool-call-delta');
    expect(toolDeltas).toEqual([
      { type: 'tool-call-delta', index: 0, toolName: 'editor', inputText: '' },
      { type: 'tool-call-delta', index: 0, inputText: '{"path":"a.ts"}' },
    ]);
    expect(events.some((e) => e.type === 'finish' && e.reason === 'tool-calls')).toBe(true);
  });

  it('keeps an Anthropic stream error terminal after earlier usage', async () => {
    const model = createNewCcAgentModel(CONFIG, {
      retry: { maxRetries: 0 },
      transport: sseTransport([
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 5 } } })}`,
        `data: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Try again later' } })}`,
      ]),
    });

    const events: ModelProviderEvent[] = [];
    for await (const event of model.stream({ messages: [userMessage('hello')], tools: [] })) {
      events.push(event);
    }

    expect(events).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    expect(events.at(-1)).toEqual({
      type: 'finish',
      reason: 'error',
      error: 'Try again later',
      retryable: true,
    });
    expect(events).not.toContainEqual({ type: 'finish', reason: 'stop' });
  });
});
