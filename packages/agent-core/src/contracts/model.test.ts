import { describe, expect, it } from 'vitest';
import type { ModelProviderEvent, ModelProviderFinishReason, ModelProviderRequest } from './model';
import { isTerminalModelProviderEvent } from './model';

function eventSummary(event: ModelProviderEvent): string {
  switch (event.type) {
    case 'text-delta':
      return `text:${event.text}`;
    case 'reasoning-delta':
      return `reasoning:${event.text}`;
    case 'tool-call-delta':
      return `tool:${event.index}:${event.toolName}:${event.inputText}`;
    case 'usage':
      return `usage:${event.usage.inputTokens}:${event.usage.outputTokens}:${event.usage.cacheReadTokens}:${event.usage.cacheWriteTokens}`;
    case 'finish':
      return `finish:${event.reason}:${event.error ?? ''}`;
  }
}

describe('owned model contracts', () => {
  it('represents text and reasoning deltas without provider types', () => {
    const events: ModelProviderEvent[] = [
      { type: 'text-delta', text: 'answer' },
      { type: 'reasoning-delta', text: 'thinking', redacted: false, metadata: { source: 'wire' } },
    ];

    expect(events.map(eventSummary)).toEqual(['text:answer', 'reasoning:thinking']);
  });

  it('represents fragmented tool calls by stable stream index', () => {
    const fragments: ModelProviderEvent[] = [
      { type: 'tool-call-delta', index: 0, toolName: 'read_files', inputText: '{"path":' },
      { type: 'tool-call-delta', index: 0, inputText: '"a.ts"}' },
    ];

    expect(fragments.map(eventSummary)).toEqual([
      'tool:0:read_files:{"path":',
      'tool:0:undefined:"a.ts"}',
    ]);
  });

  it('carries usage and provider cache-token telemetry', () => {
    const event: ModelProviderEvent = {
      type: 'usage',
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 80,
        cacheWriteTokens: 10,
        reasoningTokenCount: 5,
      },
    };

    expect(eventSummary(event)).toBe('usage:100:20:80:10');
  });

  it.each<ModelProviderFinishReason>(['stop', 'tool-calls', 'max-tokens', 'aborted', 'error'])(
    'represents the %s stop reason',
    (reason) => {
      expect(eventSummary({ type: 'finish', reason })).toBe(`finish:${reason}:`);
    }
  );

  it('keeps provider errors on the terminal event', () => {
    const event: ModelProviderEvent = {
      type: 'finish',
      reason: 'error',
      error: 'Model transport HTTP 429: rate limited',
    };

    expect(eventSummary(event)).toBe('finish:error:Model transport HTTP 429: rate limited');
    expect(isTerminalModelProviderEvent(event)).toBe(true);
    expect(isTerminalModelProviderEvent({ type: 'text-delta', text: 'still streaming' })).toBe(
      false
    );
  });

  it('owns request messages, tools, and cancellation', () => {
    const controller = new AbortController();
    const request: ModelProviderRequest = {
      systemPrompt: 'You are New CC.',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          createdAt: 1,
          content: [
            { type: 'reasoning', text: 'inspect first' },
            { type: 'text', text: 'Checking.' },
            { type: 'image', image: 'iVBORw0KGgo=', mediaType: 'image/png' },
            {
              type: 'tool-call',
              toolCallId: 'call_1',
              toolName: 'read_files',
              input: { path: 'a.ts' },
            },
          ],
        },
      ],
      tools: [
        {
          name: 'read_files',
          description: 'Read files',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
      signal: controller.signal,
    };

    expect(request.messages[0].content).toHaveLength(4);
    expect(request.tools[0].name).toBe('read_files');
    expect(request.signal).toBe(controller.signal);
  });
});
