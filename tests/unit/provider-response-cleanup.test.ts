import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerCircuitBreaker } from '../../electron/modules/provider-registry/circuit-breaker';
import { providerRegistryService } from '../../electron/modules/provider-registry/service';
import { stripInlineThoughts } from '../../electron/modules/provider-registry/visible-content';

describe('inline thought removal', () => {
  it.each([
    ['a<ThiNk>private</think>b<THINKING>x</Thinking>c<thought>y</THOUGHT>', 'abc'],
    ['[{"id":"private"}]</think>answer', 'answer'],
    ['<thought>[{"id":"private"}]', ''],
    ['<think\n[{"id":"private"}]', ''],
    ['<think type="reasoning">private</think>answer', 'answer'],
    ['```json\n<think>[{"id":"private"}]</think>[]\n```', '```json\n[]\n```'],
    ['answer<thinking>private</thin', 'answer'],
    ['answer<Thi', 'answer'],
    ['private</thoug', ''],
    ['<think><thinking>x</thinking>private</think>answer', 'answer'],
    ['<think>{"example":"</think>","secret":"private"}</think>answer', 'answer'],
  ])('discards private content in %j', (raw, content) => {
    expect(stripInlineThoughts(raw)).toEqual({ content, hasReasoning: true });
  });

  it.each([
    '  keep this whitespace  ',
    JSON.stringify([{ title: 'quote " and <think> literal </think>' }]),
    'Use `<think>` to mark thoughts.',
    '\n```xml\n<THINKING>example</thinking>\n```\n',
    'a < b && <thinkable> is a different tag',
  ])('preserves literal examples in %j', (content) => {
    expect(stripInlineThoughts(content)).toEqual({ content, hasReasoning: false });
  });
});

async function complete(providerId: string, payload: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal('fetch', fetchMock);
  const provider = await providerRegistryService.createFromConfig({
    providerId,
    baseUrl: 'https://provider.example/api',
  });
  const result = await provider.chatCompletion({ model: 'requested-model', messages: [] });
  expect(fetchMock).toHaveBeenCalledOnce();
  return result;
}

describe('non-streaming provider content and outcome flags', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    providerCircuitBreaker.reset();
  });

  it.each(['openai', 'openrouter'])('extracts only visible %s blocks', async (provider) => {
    const result = await complete(provider, {
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: 'a<thi' },
              { type: 'text', text: 'nk>[{"id":"private"}]</think>' },
              { type: 'reasoning', text: 'private' },
              { type: 'text', thought: true, text: 'private' },
              { type: 'text', reasoning: 'private', text: 'mixed' },
              { type: 'text', arguments: '{"id":"private"}', text: 'mixed' },
              { type: 'text', input: { query: 'private' }, text: 'mixed' },
              { type: 'text', inlineData: { data: 'private' }, text: 'mixed' },
              { type: 'tool_call', text: 'tool', arguments: '{"id":"private"}' },
              { type: 'unknown', text: 'unknown' },
              { text: 'missing type' },
              null,
              { type: 'output_text', text: 'b' },
            ],
          },
          finish_reason: 'stop',
        },
        { message: { content: 'another choice' } },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 9 },
      model: 'served-model',
    });
    expect(result).toEqual({
      content: 'ab',
      inputTokens: 3,
      outputTokens: 9,
      finishReason: 'stop',
      model: 'served-model',
      hasReasoning: true,
      hasToolCall: true,
      invalidResponse: true,
    });
  });

  it('opens the circuit for an HTTP 200 permission error without echoing provider text', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        error: { code: 403, status: 'PERMISSION_DENIED', message: 'private prompt excerpt' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = await providerRegistryService.createFromConfig({
      providerId: 'openai',
      baseUrl: 'https://provider.example/api',
    });
    const request = { model: 'requested-model', messages: [] };
    await expect(provider.chatCompletion(request)).rejects.toMatchObject({
      status: 403,
      hardBreaker: true,
      message: 'Provider returned a completion error',
    });
    await expect(provider.chatCompletion(request)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    [{ reasoning_content: 'secret' }, 'stop', { hasReasoning: true }],
    [{ reasoning: 'secret' }, 'stop', { hasReasoning: true }],
    [{ thought: true, content: 'secret' }, 'stop', { hasReasoning: true }],
    [{ type: 'thinking', content: 'secret' }, 'stop', { hasReasoning: true }],
    [{ content: [{ type: 'reasoning_content', text: 'secret' }] }, 'stop', { hasReasoning: true }],
    [{ reasoning_details: [{ data: 'secret' }] }, 'stop', { hasReasoning: true }],
    [{ tool_calls: [{ function: { arguments: 'secret' } }] }, 'stop', { hasToolCall: true }],
    [{ function_call: { arguments: 'secret' } }, 'stop', { hasToolCall: true }],
    [{}, 'tool_calls', { hasToolCall: true }],
    [{}, 'content_filter', { blocked: true }],
    [{ refusal: 'declined' }, 'stop', { blocked: true }],
    [{ content: [{ type: 'refusal', text: 'declined' }] }, 'stop', { blocked: true }],
    [{ reasoning: '', reasoning_details: [], tool_calls: [], refusal: null }, 'stop', {}],
    [null, 'stop', {}],
  ] as const)('classifies %j with %s', async (message, finishReason, flags) => {
    const result = await complete('openai', {
      choices: [{ message, finish_reason: finishReason }],
    });
    expect(result).toEqual({
      content: '',
      model: 'requested-model',
      inputTokens: 0,
      outputTokens: 0,
      finishReason,
      ...flags,
    });
  });

  it('keeps visible text separate from OpenRouter native finish and reasoning usage', async () => {
    const result = await complete('openrouter', {
      choices: [{ message: { content: 'answer' }, native_finish_reason: 'MAX_TOKENS' }],
      usage: { completion_tokens_details: { reasoning_tokens: 3 } },
    });
    expect(result).toMatchObject({
      content: 'answer',
      hasReasoning: true,
      finishReason: 'MAX_TOKENS',
    });
  });

  it('drops native Gemini thoughts, mixed parts and tool arguments', async () => {
    const result = await complete('gemini', {
      candidates: [
        {
          content: {
            parts: [
              { text: '[{"id":"private"}]', thought: true },
              { functionCall: { name: 'lookup', args: { query: 'secret' } }, text: 'mixed' },
              { type: 'unknown', text: 'unknown' },
              { inlineData: { data: 'secret' }, text: 'mixed' },
              { text: 'answer', thoughtSignature: 'signature' },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    });
    expect(result).toMatchObject({
      content: 'answer',
      hasReasoning: true,
      hasToolCall: true,
      finishReason: 'STOP',
    });
  });

  it('keeps Gemini text boundaries and ignores empty safety and reasoning metadata', async () => {
    const result = await complete('gemini', {
      candidates: [
        {
          content: { parts: [{ text: ' a ' }, { text: ' b ', thought: false }] },
          finishReason: 'STOP',
          safetyRatings: [null, { blocked: false }],
        },
      ],
      usageMetadata: { thoughtsTokenCount: 0 },
      promptFeedback: { blockReason: 'BLOCK_REASON_UNSPECIFIED' },
    });
    expect(result).toEqual({
      model: 'requested-model',
      content: 'a\nb',
      finishReason: 'STOP',
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it.each([
    [{ promptFeedback: { blockReason: 'SAFETY' } }, { blocked: true }],
    [
      { candidates: [{ finishReason: 'RECITATION' }] },
      { blocked: true, finishReason: 'RECITATION' },
    ],
    [{ candidates: [{ safetyRatings: [{ blocked: true }] }] }, { blocked: true }],
    [{ usageMetadata: { thoughtsTokenCount: 2 } }, { hasReasoning: true }],
  ])('recognizes Gemini metadata without visible text %j', async (payload, flags) => {
    expect(await complete('gemini', payload)).toMatchObject({ content: '', ...flags });
  });

  it('discards Anthropic thinking, redactions and tool blocks while joining text', async () => {
    const result = await complete('anthropic', {
      content: [
        { type: 'text', text: 'a' },
        { type: 'redacted_thinking', data: 'secret' },
        { type: 'thinking', thinking: 'secret', text: 'mixed' },
        { type: 'tool_use', input: { text: 'secret' } },
        { type: 'text', text: '<thought>private</thought>b' },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 2, output_tokens: 5 },
    });
    expect(result).toEqual({
      content: 'ab',
      inputTokens: 2,
      outputTokens: 5,
      model: 'requested-model',
      finishReason: 'end_turn',
      hasReasoning: true,
      hasToolCall: true,
    });
  });

  it('reports Anthropic refusal without a text block', async () => {
    expect(await complete('anthropic', { content: [], stop_reason: 'refusal' })).toMatchObject({
      content: '',
      blocked: true,
      finishReason: 'refusal',
    });
  });

  it('preserves Ollama done_reason, usage and private metadata flags', async () => {
    const result = await complete('ollama', {
      message: { thinking: 'secret', content: 'private</think>answer', tool_calls: [{}] },
      done_reason: 'length',
      prompt_eval_count: 7,
      eval_count: 8,
    });
    expect(result).toEqual({
      content: 'answer',
      model: 'requested-model',
      inputTokens: 7,
      outputTokens: 8,
      finishReason: 'length',
      hasReasoning: true,
      hasToolCall: true,
    });
  });
});
