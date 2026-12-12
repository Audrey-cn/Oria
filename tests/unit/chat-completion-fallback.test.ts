import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AgentBridgeConfig } from '@electron/modules/agent-bridge/types-internal';
import type { ModelPreferences } from '@electron/modules/model-settings';

// Mock the usage-tracker dependency
vi.mock('@electron/modules/usage-tracker', () => ({
  usageTrackerService: { record: vi.fn() },
}));

// Import after mocks are set up
import { ChatCompletionFallback } from '@electron/modules/agent-bridge/chat-completion-fallback';
import { usageTrackerService } from '@electron/modules/usage-tracker';

// ── Helper to build config ──────────────────────────────────────────────

function makeConfig(overrides: Partial<AgentBridgeConfig> = {}): () => AgentBridgeConfig {
  return () => ({
    providerId: 'deepseek',
    modelId: 'deepseek-v4-flash',
    baseUrl: 'https://api.deepseek.com/anthropic',
    ...overrides,
  });
}

// ── canUse ──────────────────────────────────────────────────────────────

describe('ChatCompletionFallback.canUse', () => {
  it('returns false when config returns null', () => {
    const fallback = new ChatCompletionFallback(() => null);
    expect(fallback.canUse()).toBe(false);
  });

  it('returns false when baseUrl is undefined', () => {
    const fallback = new ChatCompletionFallback(makeConfig({ baseUrl: undefined }));
    expect(fallback.canUse()).toBe(false);
  });

  it('returns false when baseUrl is empty string', () => {
    const fallback = new ChatCompletionFallback(makeConfig({ baseUrl: '' }));
    expect(fallback.canUse()).toBe(false);
  });

  it.each([
    'deepseek',
    'openai',
    'openai-compatible',
    'openrouter',
    'lm-studio',
    'anthropic',
    'gemini',
  ] as const)('returns true for supported provider: %s', (providerId) => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId, baseUrl: 'https://example.com' })
    );
    expect(fallback.canUse()).toBe(true);
  });

  it('returns false for unsupported provider', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'some-unknown-provider', baseUrl: 'https://example.com' })
    );
    expect(fallback.canUse()).toBe(false);
  });
});

// ── modelId ─────────────────────────────────────────────────────────────

describe('ChatCompletionFallback.modelId', () => {
  it('returns empty string when config is null', () => {
    const fallback = new ChatCompletionFallback(() => null);
    expect(fallback.modelId()).toBe('');
  });

  it('returns the configured model id for deepseek-v4-flash', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', modelId: 'deepseek-v4-flash' })
    );
    expect(fallback.modelId()).toBe('deepseek-v4-flash');
  });

  it('returns the configured model id for deepseek-v4-pro', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', modelId: 'deepseek-v4-pro' })
    );
    expect(fallback.modelId()).toBe('deepseek-v4-pro');
  });

  it('returns raw modelId for deepseek with other model', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', modelId: 'deepseek-coder' })
    );
    expect(fallback.modelId()).toBe('deepseek-coder');
  });

  it('returns raw modelId for non-deepseek providers', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', modelId: 'gpt-4o' })
    );
    expect(fallback.modelId()).toBe('gpt-4o');
  });
});

// ── baseUrl ─────────────────────────────────────────────────────────────

describe('ChatCompletionFallback.baseUrl', () => {
  it('returns empty string when config is null', () => {
    const fallback = new ChatCompletionFallback(() => null);
    expect(fallback.baseUrl()).toBe('');
  });

  it('strips /anthropic suffix for deepseek', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic' })
    );
    expect(fallback.baseUrl()).toBe('https://api.deepseek.com');
  });

  it('strips /anthropic/ with trailing slash for deepseek', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic/' })
    );
    expect(fallback.baseUrl()).toBe('https://api.deepseek.com');
  });

  it('returns raw baseUrl for non-deepseek providers', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    expect(fallback.baseUrl()).toBe('https://api.openai.com/v1');
  });
});

// ── endpoint ────────────────────────────────────────────────────────────

describe('ChatCompletionFallback.endpoint', () => {
  it('appends /chat/completions to baseUrl', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    expect(fallback.endpoint()).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('handles trailing slashes on baseUrl', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1/' })
    );
    expect(fallback.endpoint()).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('strips deepseek /anthropic before appending path', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic' })
    );
    expect(fallback.endpoint()).toBe('https://api.deepseek.com/chat/completions');
  });

  it('uses a configured chat completion path', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai-compatible',
        baseUrl: 'http://localhost:4000/v1',
        chatCompletionPath: '/api/chat',
      })
    );
    expect(fallback.endpoint()).toBe('http://localhost:4000/v1/api/chat');
  });

  it('uses Gemini generateContent endpoint with API key query parameter', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'gemini',
        modelId: 'gemini-2.0-flash',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'gemini-key',
      })
    );
    expect(fallback.endpoint()).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=gemini-key'
    );
  });
});

// ── extractText ─────────────────────────────────────────────────────────

describe('ChatCompletionFallback.extractText', () => {
  const fallback = new ChatCompletionFallback(() => null);

  it('extracts from choices[0].message.content (string)', () => {
    expect(
      fallback.extractText({
        choices: [{ message: { content: 'Hello world' } }],
      })
    ).toBe('Hello world');
  });

  it('trims whitespace from string content', () => {
    expect(
      fallback.extractText({
        choices: [{ message: { content: '  trimmed  ' } }],
      })
    ).toBe('trimmed');
  });

  it('extracts from choices[0].message.content (array of text parts)', () => {
    expect(
      fallback.extractText({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'Part one' },
                { type: 'text', text: 'Part two' },
              ],
            },
          },
        ],
      })
    ).toBe('Part one\nPart two');
  });

  it('filters non-text parts from array content', () => {
    expect(
      fallback.extractText({
        choices: [
          {
            message: {
              content: [
                { type: 'image', text: 'ignored' },
                { type: 'text', text: 'kept' },
              ],
            },
          },
        ],
      })
    ).toBe('kept');
  });

  it('falls back to choices[0].text when message.content is missing', () => {
    expect(
      fallback.extractText({
        choices: [{ text: 'Legacy format' }],
      })
    ).toBe('Legacy format');
  });

  it('returns empty string for empty choices array', () => {
    expect(fallback.extractText({ choices: [] })).toBe('');
  });

  it('returns empty string when choices is undefined', () => {
    expect(fallback.extractText({})).toBe('');
  });

  it('returns empty string when message.content is empty string', () => {
    expect(
      fallback.extractText({
        choices: [{ message: { content: '' } }],
      })
    ).toBe('');
  });

  it('returns empty string when message.content is only whitespace', () => {
    expect(
      fallback.extractText({
        choices: [{ message: { content: '   ' } }],
      })
    ).toBe('');
  });

  it('trims text from choices[0].text fallback', () => {
    expect(
      fallback.extractText({
        choices: [{ text: '  spaced  ' }],
      })
    ).toBe('spaced');
  });
});

// ── run() ─────────────────────────────────────────────────────────────

const okResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }) as unknown as Response;

const failResponse = (status: number, statusText: string, bodyText: string): Response =>
  ({
    ok: false,
    status,
    statusText,
    json: () => Promise.reject(new Error('not json')),
    text: () => Promise.resolve(bodyText),
  }) as unknown as Response;

const defaultSuccessBody = {
  choices: [{ message: { content: 'Hello from API' } }],
  usage: { prompt_tokens: 10, completion_tokens: 20 },
};

describe('ChatCompletionFallback.run', () => {
  const mockFetch = vi.fn();
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = mockFetch;
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(okResponse(defaultSuccessBody));
    vi.mocked(usageTrackerService.record).mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns empty string when config is null', async () => {
    const fallback = new ChatCompletionFallback(() => null);
    expect(await fallback.run('hi', null)).toBe('');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns empty string when canUse() is false (unsupported provider)', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'some-unknown-provider', baseUrl: 'https://example.com' })
    );
    expect(await fallback.run('hi', null)).toBe('');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('calls fetch with correct URL and POST method', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    await fallback.run('test message', 'session-1');

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(opts.method).toBe('POST');
  });

  it('calls fetch with configured chat completion path', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai-compatible',
        baseUrl: 'http://localhost:4000/v1',
        chatCompletionPath: '/api/chat',
      })
    );
    await fallback.run('test message', 'session-1');

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe('http://localhost:4000/v1/api/chat');
    expect(opts.method).toBe('POST');
  });

  it('calls Gemini generateContent with native request and extracts text', async () => {
    mockFetch.mockResolvedValue(
      okResponse({
        candidates: [{ content: { parts: [{ text: 'Hello from Gemini' }] } }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 11 },
      })
    );
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'gemini',
        modelId: 'gemini-2.0-flash',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'gemini-key',
      })
    );

    const text = await fallback.run('test message', 'session-1');

    expect(text).toBe('Hello from Gemini');
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=gemini-key'
    );
    expect(opts.headers.Authorization).toBeUndefined();
    expect(JSON.parse(opts.body)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'test message' }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 4096 },
    });
    expect(usageTrackerService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'gemini',
        inputTokens: 7,
        outputTokens: 11,
      })
    );
  });

  it('includes Authorization header when apiKey is present', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-secret',
      })
    );
    await fallback.run('hi', 'session-1');

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer sk-secret');
    expect(opts.headers['Content-Type']).toBe('application/json');
    expect(opts.headers.Accept).toBe('application/json');
  });

  it('includes configured runtime headers for compatible providers', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai-compatible',
        baseUrl: 'https://gateway.example.com/v1',
        headers: {
          'X-Gateway-Token': 'local-secret',
          'X-NewCC-Provider': 'custom-gateway',
        },
      })
    );
    await fallback.run('hi', 'session-1');

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.headers['X-Gateway-Token']).toBe('local-secret');
    expect(opts.headers['X-NewCC-Provider']).toBe('custom-gateway');
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('keeps configured OpenRouter attribution headers', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        headers: {
          'HTTP-Referer': 'https://workspace.example.com',
          'X-Title': 'Workspace Gateway',
        },
      })
    );
    await fallback.run('hi', 'session-1');

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.headers['HTTP-Referer']).toBe('https://workspace.example.com');
    expect(opts.headers['X-Title']).toBe('Workspace Gateway');
  });

  it('does NOT include Authorization header when no apiKey', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    await fallback.run('hi', 'session-1');

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.headers.Authorization).toBeUndefined();
  });

  it('returns extracted text on successful response', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    const result = await fallback.run('hello', 'session-1');
    expect(result).toBe('Hello from API');
  });

  it('throws on non-ok response with status code', async () => {
    mockFetch.mockResolvedValue(failResponse(429, 'Too Many Requests', 'Rate limit exceeded'));
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    await expect(fallback.run('hi', 'session-1')).rejects.toThrow(
      'Chat completion fallback failed: 429 Too Many Requests Rate limit exceeded'
    );
  });

  it('records usage on success', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        baseUrl: 'https://api.deepseek.com/anthropic',
      })
    );
    await fallback.run('hi', 'session-123');

    expect(vi.mocked(usageTrackerService.record)).toHaveBeenCalledOnce();
    const arg = vi.mocked(usageTrackerService.record).mock.calls[0][0];
    expect(arg.sessionId).toBe('session-123');
    expect(arg.providerId).toBe('deepseek');
    expect(arg.modelId).toBe('deepseek-v4-flash');
    expect(arg.inputTokens).toBe(10);
    expect(arg.outputTokens).toBe(20);
    expect(arg.status).toBe('success');
  });

  it('records usage with sessionId "unknown" when activeSessionId is null', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    await fallback.run('hi', null);
    expect(vi.mocked(usageTrackerService.record).mock.calls[0][0].sessionId).toBe('unknown');
  });

  it('usage recording failure does not block result', async () => {
    vi.mocked(usageTrackerService.record).mockImplementation(() => {
      throw new Error('db unavailable');
    });
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', baseUrl: 'https://api.openai.com/v1' })
    );
    // Should not throw — the catch is non-blocking
    const result = await fallback.run('hi', 'session-1');
    expect(result).toBe('Hello from API');
  });

  it('includes temperature in body when capabilities allow', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        temperature: 0.8,
        modelCapabilities: { temperature: true },
      })
    );
    await fallback.run('hi', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.temperature).toBeDefined();
    expect(typeof body.temperature).toBe('number');
  });

  it('does NOT include temperature when capabilities.temperature is false', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        temperature: 0.8,
        modelCapabilities: { temperature: false },
      })
    );
    await fallback.run('hi', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.temperature).toBeUndefined();
  });

  it('keeps unknown custom-compatible models to the minimal request body', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai-compatible',
        modelId: 'qwen-coder-local',
        baseUrl: 'http://localhost:4000/v1',
        temperature: 0.8,
        maxTokens: 8192,
        modelCapabilities: {
          source: 'unknown',
          nativeThinking: false,
        },
      })
    );
    await fallback.run('hi', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body).toEqual({
      model: 'qwen-coder-local',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });
  });

  it('includes max_completion_tokens for maxCompletionTokens capability', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        maxTokens: 8192,
        modelCapabilities: { maxCompletionTokens: true },
      })
    );
    await fallback.run('hi', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.max_completion_tokens).toBe(8192);
    expect(body.max_tokens).toBeUndefined();
  });

  it('includes max_tokens when maxCompletionTokens capability is false', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        maxTokens: 4096,
        modelCapabilities: { maxCompletionTokens: false },
      })
    );
    await fallback.run('hi', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.max_tokens).toBe(4096);
    expect(body.max_completion_tokens).toBeUndefined();
  });

  it('includes reasoning_effort when nativeThinkingParameter is reasoning_effort', async () => {
    const prefs: ModelPreferences = { intelligence: 'high', speed: 'standard', thinking: 'on' };
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        modelCapabilities: { nativeThinkingParameter: 'reasoning_effort' },
      })
    );
    await fallback.run('hi', 'session-1', prefs);

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('high');
    expect(body.reasoning).toBeUndefined();
  });

  it('includes reasoning object when nativeThinkingParameter is reasoning', async () => {
    const prefs: ModelPreferences = { intelligence: 'high', speed: 'standard', thinking: 'on' };
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        modelCapabilities: { nativeThinkingParameter: 'reasoning' },
      })
    );
    await fallback.run('hi', 'session-1', prefs);

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.reasoning_effort).toBeUndefined();
  });

  it('does not include reasoning fields when reasoningEffort is undefined', async () => {
    const prefs: ModelPreferences = {
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'auto',
    };
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        modelCapabilities: { nativeThinkingParameter: 'reasoning_effort' },
      })
    );
    await fallback.run('hi', 'session-1', prefs);

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.reasoning).toBeUndefined();
  });

  it('includes model and messages in request body', async () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({ providerId: 'openai', modelId: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' })
    );
    await fallback.run('What is 2+2?', 'session-1');

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.model).toBe('gpt-4o');
    expect(body.messages).toEqual([{ role: 'user', content: 'What is 2+2?' }]);
    expect(body.stream).toBe(false);
  });
});

describe('ChatCompletionFallback.buildAnthropicRequest', () => {
  it('includes configured runtime headers', () => {
    const fallback = new ChatCompletionFallback(
      makeConfig({
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-20250514',
        baseUrl: 'https://api.anthropic.com',
        headers: {
          'X-Gateway-Token': 'anthropic-gateway',
          'anthropic-beta': 'custom-beta',
        },
      })
    );

    const request = fallback.buildAnthropicRequest('hi');

    expect(request.headers['X-Gateway-Token']).toBe('anthropic-gateway');
    expect(request.headers['anthropic-beta']).toBe('custom-beta');
    expect(request.headers['Content-Type']).toBe('application/json');
  });
});
