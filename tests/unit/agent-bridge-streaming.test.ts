import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createStreamingContext } from '@electron/modules/agent-bridge/streaming';

// ── Mocks ───────────────────────────────────────────────────────────────────

vi.mock('@electron/modules/response-policy', () => ({
  createStreamingOutputSanitizer: vi.fn(() => ({
    pushDelta: vi.fn((text: string) => ({ text, accumulated: text })),
    setFull: vi.fn((text: string) => ({ text, accumulated: text })),
  })),
}));

vi.mock('@electron/modules/agent-bridge/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@electron/modules/agent-bridge/utils')>();
  return { ...actual, delay: vi.fn(() => Promise.resolve()) };
});

describe('AgentBridgeService kernel streaming integration', () => {
  it('captures accumulated kernel text while forwarding sanitizer deltas', () => {
    const source = readFileSync('electron/modules/agent-bridge/run-orchestrator.ts', 'utf8');

    expect(source).toContain('streamText: (text, accumulated) => {');
    expect(source).toContain('accumulatedText = accumulated;');
    expect(source).toContain('sendSanitizedStream(text);');
  });

  it('binds direct fallback to the current run config instead of shared service config', () => {
    const source = readFileSync('electron/modules/agent-bridge/run-orchestrator.ts', 'utf8');

    expect(source).toContain('const runFallback = new ChatCompletionFallback(() => runConfig);');
    expect(source).not.toContain('this.chatCompletionFallback');
  });
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function createMockSendToRenderer() {
  return vi.fn();
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('createStreamingContext', () => {
  let sendToRenderer: ReturnType<typeof createMockSendToRenderer>;
  const sessionId = 'test-session';

  beforeEach(() => {
    vi.clearAllMocks();
    sendToRenderer = createMockSendToRenderer();
  });

  // 1. Returns all expected methods
  it('returns all expected methods', () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    expect(ctx).toHaveProperty('sendSanitizedStream');
    expect(ctx).toHaveProperty('streamSanitizedBackfill');
    expect(ctx).toHaveProperty('streamRendererSuffix');
    expect(ctx).toHaveProperty('getRendererAccumulatedText');
    expect(ctx).toHaveProperty('setRendererAccumulatedText');
    expect(ctx).toHaveProperty('awaitBackfill');

    expect(typeof ctx.sendSanitizedStream).toBe('function');
    expect(typeof ctx.streamSanitizedBackfill).toBe('function');
    expect(typeof ctx.streamRendererSuffix).toBe('function');
    expect(typeof ctx.getRendererAccumulatedText).toBe('function');
    expect(typeof ctx.setRendererAccumulatedText).toBe('function');
    expect(typeof ctx.awaitBackfill).toBe('function');
  });

  // 2. getRendererAccumulatedText starts empty
  it('getRendererAccumulatedText starts empty', () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);
    expect(ctx.getRendererAccumulatedText()).toBe('');
  });

  // 3. setRendererAccumulatedText updates the text
  it('setRendererAccumulatedText updates the text', () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);
    ctx.setRendererAccumulatedText('hello world');
    expect(ctx.getRendererAccumulatedText()).toBe('hello world');
  });

  // 4. sendSanitizedStream calls sanitizer.pushDelta and sends to renderer
  it('sendSanitizedStream calls sanitizer.pushDelta and sends to renderer', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.sendSanitizedStream('hello');
    // sendSanitizedStream enqueues a backfill, wait for it
    await ctx.awaitBackfill();

    // pushDelta should have been called with 'hello'
    expect(sendToRenderer).toHaveBeenCalled();
    // Check agent:delta channel
    expect(sendToRenderer).toHaveBeenCalledWith('agent:delta', {
      sessionId,
      delta: expect.any(String),
      accumulated: expect.any(String),
    });
  });

  it('coalesces a synchronous burst to the latest complete renderer target', async () => {
    const { createStreamingOutputSanitizer } = await import('@electron/modules/response-policy');
    let accumulated = '';
    const mockSanitizer = {
      pushDelta: vi.fn((delta: string) => {
        accumulated += delta;
        return { text: delta, accumulated };
      }),
      setFull: vi.fn((text: string) => ({ text, accumulated: text })),
    };
    (createStreamingOutputSanitizer as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      mockSanitizer
    );
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.sendSanitizedStream('a');
    ctx.sendSanitizedStream('b');
    ctx.sendSanitizedStream('c');
    await ctx.awaitBackfill();

    const deltaCalls = sendToRenderer.mock.calls.filter(([channel]) => channel === 'agent:delta');
    expect(deltaCalls).toHaveLength(1);
    expect(deltaCalls[0][1]).toEqual({ sessionId, delta: 'abc', accumulated: 'abc' });
  });

  it('does not strand a target queued after an earlier drain microtask', async () => {
    const { createStreamingOutputSanitizer } = await import('@electron/modules/response-policy');
    let accumulated = '';
    (createStreamingOutputSanitizer as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      pushDelta: vi.fn((delta: string) => {
        accumulated += delta;
        return { text: delta, accumulated };
      }),
      setFull: vi.fn((text: string) => ({ text, accumulated: text })),
    });
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.sendSanitizedStream('a');
    await Promise.resolve();
    ctx.sendSanitizedStream('b');
    await ctx.awaitBackfill();

    const deltaCalls = sendToRenderer.mock.calls.filter(([channel]) => channel === 'agent:delta');
    expect(deltaCalls.at(-1)?.[1]).toEqual({ sessionId, delta: 'b', accumulated: 'ab' });
  });

  // 5. sendSanitizedStream with accumulated calls sanitizer.setFull
  it('sendSanitizedStream with accumulated calls sanitizer.setFull', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    // Use setRendererAccumulatedText to set different accumulated text
    // so streamRendererSuffix will send updates
    ctx.sendSanitizedStream('delta', 'full text');
    await ctx.awaitBackfill();

    // The sanitizer's setFull was called with 'full text'
    // and renderer should have received updates
    expect(sendToRenderer).toHaveBeenCalled();
  });

  // 6. sendSanitizedStream does nothing when chunk.text is empty
  it('sendSanitizedStream does nothing when chunk.text is empty', async () => {
    const { createStreamingOutputSanitizer } = await import('@electron/modules/response-policy');
    const mockSanitizer = {
      pushDelta: vi.fn(() => ({ text: '', accumulated: '' })),
      setFull: vi.fn(() => ({ text: '', accumulated: '' })),
    };
    (createStreamingOutputSanitizer as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      mockSanitizer
    );

    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);
    ctx.sendSanitizedStream('anything');
    await ctx.awaitBackfill();

    expect(sendToRenderer).not.toHaveBeenCalled();
  });

  // 7. streamRendererSuffix does nothing for empty text
  it('streamRendererSuffix does nothing for empty text', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    await ctx.streamRendererSuffix('');

    expect(sendToRenderer).not.toHaveBeenCalled();
  });

  // 8. streamRendererSuffix does nothing when already at target
  it('streamRendererSuffix does nothing when already at target', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.setRendererAccumulatedText('same text');
    await ctx.streamRendererSuffix('same text');

    expect(sendToRenderer).not.toHaveBeenCalled();
  });

  // 9. streamRendererSuffix sends delta updates
  it('streamRendererSuffix sends delta updates', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    // Target starts with current text, so it appends suffix
    ctx.setRendererAccumulatedText('hello');
    await ctx.streamRendererSuffix('hello world');

    // Should have sent at least one update
    expect(sendToRenderer).toHaveBeenCalled();
    // Final accumulated should be 'hello world'
    expect(ctx.getRendererAccumulatedText()).toBe('hello world');
  });

  // 10. streamRendererSuffix handles prefix mismatch (reset)
  it('streamRendererSuffix handles prefix mismatch (reset)', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    // Set some text that doesn't prefix-match the target
    ctx.setRendererAccumulatedText('old text');
    await ctx.streamRendererSuffix('new text');

    // Should have sent updates (reset + stream)
    expect(sendToRenderer).toHaveBeenCalled();
    expect(ctx.getRendererAccumulatedText()).toBe('new text');
  });

  // 11. streamSanitizedBackfill with accumulated calls setFull
  it('streamSanitizedBackfill with accumulated calls setFull', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.streamSanitizedBackfill('delta', 'full accumulated text');
    await ctx.awaitBackfill();

    // setFull returns { text: 'full accumulated text', accumulated: 'full accumulated text' }
    // streamRendererSuffix will be called with 'full accumulated text'
    expect(ctx.getRendererAccumulatedText()).toBe('full accumulated text');
  });

  // 12. streamSanitizedBackfill without accumulated calls pushDelta in chunks
  it('streamSanitizedBackfill without accumulated calls pushDelta in chunks', async () => {
    // Override the mock so pushDelta tracks real accumulated state
    const { createStreamingOutputSanitizer } = await import('@electron/modules/response-policy');
    let acc = '';
    const mockSanitizer = {
      pushDelta: vi.fn((delta: string) => {
        acc += delta;
        return { text: delta, accumulated: acc };
      }),
      setFull: vi.fn((text: string) => ({ text, accumulated: text })),
    };
    (createStreamingOutputSanitizer as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      mockSanitizer
    );

    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    ctx.streamSanitizedBackfill('ab');
    await ctx.awaitBackfill();

    // pushDelta was called in chunks (each char for small text)
    expect(mockSanitizer.pushDelta).toHaveBeenCalled();
    // Text should be fully rendered
    expect(ctx.getRendererAccumulatedText()).toBe('ab');
  });

  // 13. awaitBackfill returns a promise
  it('awaitBackfill returns a promise', () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    const result = ctx.awaitBackfill();
    expect(result).toBeInstanceOf(Promise);
  });

  // 14. sendToRenderer is called with correct channel names
  it('sendToRenderer is called with correct channel names', async () => {
    const ctx = createStreamingContext('sanitize', sessionId, sendToRenderer);

    // Use streamRendererSuffix which directly calls sendRendererTextUpdate
    ctx.setRendererAccumulatedText('hi');
    await ctx.streamRendererSuffix('hi there');

    const calls = sendToRenderer.mock.calls;
    const channels = calls.map((c) => c[0]);

    // Every call should be 'agent:delta'
    for (const channel of channels) {
      expect(channel).toBe('agent:delta');
    }

    expect(channels).toContain('agent:delta');
  });
});
