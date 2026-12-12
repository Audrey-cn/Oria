import { describe, expect, it } from 'vitest';
import type { AgentToolDefinition, ModelProviderEvent } from '@oria/agent-core';
import {
  buildPromptToolInstructions,
  createTextToolCallParser,
  decideToolCallText,
} from '@electron/modules/agent-bridge/newcc-model/tool-call-shim';
import {
  createNewCcAgentModel,
  type ModelTransport,
} from '@electron/modules/agent-bridge/newcc-model/newcc-agent-model';

const TOOLS: AgentToolDefinition[] = [
  {
    name: 'read_file',
    description: 'Read a file',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  },
];

async function collect(iterable: AsyncIterable<ModelProviderEvent>): Promise<ModelProviderEvent[]> {
  const out: ModelProviderEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

describe('buildPromptToolInstructions', () => {
  it('describes the protocol and each tool', () => {
    const text = buildPromptToolInstructions(TOOLS);
    expect(text).toContain('<tool_call>');
    expect(text).toContain('</tool_call>');
    expect(text).toContain('read_file');
    expect(buildPromptToolInstructions([])).toBe('');
  });
});

describe('createTextToolCallParser', () => {
  it('passes through plain text (concatenated; a tail is held back to catch split delimiters)', () => {
    const p = createTextToolCallParser();
    const events = [...p.push('hello '), ...p.push('world'), ...p.flush()];
    expect(events.every((e) => e.type === 'text')).toBe(true);
    expect(events.map((e) => (e as { text: string }).text).join('')).toBe('hello world');
    expect(p.sawToolCall()).toBe(false);
  });

  it('extracts a tool call and the prose before it', () => {
    const p = createTextToolCallParser();
    const events = [
      ...p.push(
        'I will read it. <tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>'
      ),
      ...p.flush(),
    ];
    expect(events).toContainEqual({ type: 'text', text: 'I will read it. ' });
    expect(events).toContainEqual({
      type: 'tool-call',
      toolName: 'read_file',
      input: { path: 'a.ts' },
    });
    expect(p.sawToolCall()).toBe(true);
  });

  it('handles a delimiter split across chunks', () => {
    const p = createTextToolCallParser();
    const events = [
      ...p.push('go <tool_c'),
      ...p.push('all>{"name":"read_file","arguments":{}}</tool_'),
      ...p.push('call>'),
      ...p.flush(),
    ];
    expect(events.filter((e) => e.type === 'tool-call')).toEqual([
      { type: 'tool-call', toolName: 'read_file', input: {} },
    ]);
    // The "go " prose is preserved and not corrupted by the held-back delimiter.
    expect(
      events
        .filter((e) => e.type === 'text')
        .map((e) => (e as { text: string }).text)
        .join('')
    ).toBe('go ');
  });

  it('tolerates a fenced json block and alternate keys', () => {
    const p = createTextToolCallParser();
    const events = [
      ...p.push('<tool_call>```json\n{"tool":"read_file","input":{"path":"x"}}\n```</tool_call>'),
      ...p.flush(),
    ];
    expect(events).toContainEqual({
      type: 'tool-call',
      toolName: 'read_file',
      input: { path: 'x' },
    });
  });

  it('accepts a BARE json tool call matching a known tool (real qwen2.5-coder:1.5b behavior)', () => {
    // The model emitted exactly this — no <tool_call> delimiters.
    const bare = '{\n  "name": "read_file",\n  "arguments": {\n    "path": "/etc/hosts"\n  }\n}';
    const yes = decideToolCallText(bare, ['read_file']);
    expect(yes.sawToolCall).toBe(true);
    expect(yes.events).toEqual([
      { type: 'tool-call', toolName: 'read_file', input: { path: '/etc/hosts' } },
    ]);

    // Safety: bare json whose name is NOT a known tool stays text (no false positive).
    const no = decideToolCallText('{"name":"not_a_tool","arguments":{}}', ['read_file']);
    expect(no.sawToolCall).toBe(false);
    expect(no.events[0].type).toBe('text');
  });

  it('keeps conflicting names and partially valid batches as text', () => {
    const valid = '<tool_call>{"name":"read_file","arguments":{}}</tool_call>';
    for (const ambiguous of [
      '{"name":"read_file","tool":"write_file","arguments":{}}',
      '{"name":"write_file","name":"read_file","arguments":{}}',
      '{"name":"read_file","arguments":{"path":"a","path":"b"}}',
      '{"name":"read_file","arguments":{},}',
      '{"name":"read_file","arguments":{},"input":{"path":"x"}}',
      '{"name":"read_file","arguments":{},"args":{"path":"x"}}',
    ]) {
      for (const text of [ambiguous, valid + '<tool_call>' + ambiguous + '</tool_call>']) {
        expect(decideToolCallText(text, ['read_file', 'write_file'])).toEqual({
          events: [{ type: 'text', text }],
          sawToolCall: false,
        });
      }
    }
  });

  it('does not infer a bare tool invocation without a known name or with an empty allowlist', () => {
    const text = '{"name":"read_file","arguments":{}}';
    expect(decideToolCallText(text).sawToolCall).toBe(false);
    expect(decideToolCallText(text, []).sawToolCall).toBe(false);
    expect(decideToolCallText('<tool_call>' + text + '</tool_call>', []).sawToolCall).toBe(false);
  });

  it('extracts a tool call from a mangled/fenced delimiter (real gemma3:4b output)', () => {
    // gemma3:4b got the tool name + args right but wrapped it as ```tool_call>...</tool_call>```
    const gemma =
      '```tool_call>{"name": "browser_navigate", "arguments": {"url": "https://www.example.com"}}</tool_call>```';
    const r = decideToolCallText(gemma, ['browser_navigate']);
    expect(r.sawToolCall).toBe(true);
    expect(r.events).toEqual([
      {
        type: 'tool-call',
        toolName: 'browser_navigate',
        input: { url: 'https://www.example.com' },
      },
    ]);
  });

  it('does not mistake embedded JSON with an unknown name for a tool call', () => {
    const r = decideToolCallText('Example config: {"name":"foo","arguments":{}}', [
      'browser_navigate',
    ]);
    expect(r.sawToolCall).toBe(false);
    expect(r.events[0].type).toBe('text');
  });
});

describe('createNewCcAgentModel toolMode=prompt', () => {
  it('strips native tools, injects the protocol, and reconstructs the tool call from text', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const sse = [
      'data: {"choices":[{"delta":{"content":"Reading. "}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"<tool_call>{\\"name\\":\\"read_file\\",\\"arguments\\":{\\"path\\":\\"a.ts\\"}}</tool_call>"}}]}',
      '',
      'data: {"choices":[{"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const transport: ModelTransport = async (req) => {
      capturedBody = JSON.parse(req.body);
      const bytes = new TextEncoder().encode(sse);
      const stream = (async function* () {
        for (let i = 0; i < bytes.length; i += 9) yield bytes.slice(i, i + 9);
      })();
      return { ok: true, status: 200, stream };
    };

    const model = createNewCcAgentModel(
      {
        providerId: 'ollama',
        modelId: 'qwen2.5-coder:1.5b',
        baseUrl: 'http://localhost:11434/v1',
        toolMode: 'prompt',
      },
      { transport }
    );
    const events = await collect(
      model.stream({ systemPrompt: 'Be helpful.', messages: [], tools: TOOLS })
    );

    // Native tools must NOT be sent in prompt mode; the protocol is in the system prompt.
    expect(capturedBody?.tools).toBeUndefined();
    const systemMsg = (capturedBody?.messages as Array<{ role: string; content: string }>)[0];
    expect(systemMsg.role).toBe('system');
    expect(systemMsg.content).toContain('<tool_call>');

    // The text tool call becomes a structured tool-call-delta, and finish flips to tool-calls.
    expect(events).toContainEqual({ type: 'text-delta', text: 'Reading. ' });
    expect(events).toContainEqual({
      type: 'tool-call-delta',
      index: 0,
      toolCallId: 'call_0',
      toolName: 'read_file',
      inputText: '{"path":"a.ts"}',
    });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'tool-calls' });
  });

  it('reconstructs a BARE-json tool call (the actual qwen2.5-coder:1.5b output)', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"{\\"name\\": \\"read_file\\", \\"arguments\\": {\\"path\\": \\"/etc/hosts\\"}}"}}]}',
      '',
      'data: {"choices":[{"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const transport: ModelTransport = async () => {
      const bytes = new TextEncoder().encode(sse);
      const stream = (async function* () {
        for (let i = 0; i < bytes.length; i += 11) yield bytes.slice(i, i + 11);
      })();
      return { ok: true, status: 200, stream };
    };
    const model = createNewCcAgentModel(
      {
        providerId: 'ollama',
        modelId: 'qwen2.5-coder:1.5b',
        baseUrl: 'http://localhost:11434/v1',
        toolMode: 'prompt',
      },
      { transport }
    );
    const events = await collect(model.stream({ messages: [], tools: TOOLS }));
    expect(events).toContainEqual({
      type: 'tool-call-delta',
      index: 0,
      toolCallId: 'call_0',
      toolName: 'read_file',
      inputText: '{"path":"/etc/hosts"}',
    });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'tool-calls' });
  });
});
