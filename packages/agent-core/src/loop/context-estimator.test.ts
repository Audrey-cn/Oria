import { describe, it, expect } from 'vitest';
import {
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
  LATIN_CHARS_PER_TOKEN,
  CJK_TOKENS_PER_CHAR,
  PER_MESSAGE_OVERHEAD_TOKENS,
} from './context-estimator';
import type { CoreModelMessage, CoreToolSpec } from '../ports/model-client';

describe('context-estimator', () => {
  it('returns 0 for empty / undefined text', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens(undefined)).toBe(0);
  });

  it('weights latin text at ~4 chars per token', () => {
    const text = 'a'.repeat(40); // 40 latin chars
    expect(estimateTextTokens(text)).toBe(40 / LATIN_CHARS_PER_TOKEN);
  });

  it('weights CJK characters far more heavily than latin', () => {
    const cjk = '你好世界再见'; // 6 CJK chars → 6 tokens
    expect(estimateTextTokens(cjk)).toBe(6 * CJK_TOKENS_PER_CHAR);
    // Same character count in latin would be a quarter of the cost.
    const latin = 'abcdef';
    expect(estimateTextTokens(cjk)).toBeGreaterThanOrEqual(estimateTextTokens(latin) * 3);
  });

  it('does NOT collapse CJK to the naive 4-chars-per-token figure', () => {
    // A 100-char Chinese string is ~100 tokens, not 25.
    const cjk = '字'.repeat(100);
    const naive = 100 / LATIN_CHARS_PER_TOKEN; // 25
    expect(estimateTextTokens(cjk)).toBeGreaterThan(naive * 3);
  });

  it('counts emoji (astral code points) once, weighted up', () => {
    // Two emoji should not be counted as 4 surrogate halves of latin text.
    const tokens = estimateTextTokens('🚀🔥');
    expect(tokens).toBeGreaterThanOrEqual(2);
  });

  it('handles mixed CJK + latin + emoji', () => {
    const mixed = 'Hello 世界 🚀';
    const tokens = estimateTextTokens(mixed);
    // strictly greater than the latin-only portion alone
    expect(tokens).toBeGreaterThan(estimateTextTokens('Hello '));
  });

  it('estimateMessageTokens includes overhead, text, reasoning and tools', () => {
    const msg: CoreModelMessage = {
      role: 'assistant',
      text: 'aaaa', // 1 token
      reasoning: 'bbbb', // 1 token
      toolCalls: [{ toolCallId: 't1', toolName: 'read', input: { path: '/x' } }],
    };
    const tokens = estimateMessageTokens(msg);
    expect(tokens).toBeGreaterThan(PER_MESSAGE_OVERHEAD_TOKENS);
    // Tool call contributes overhead + serialized input.
    const withoutTool = estimateMessageTokens({
      role: 'assistant',
      text: 'aaaa',
      reasoning: 'bbbb',
    });
    expect(tokens).toBeGreaterThan(withoutTool);
  });

  it('estimateMessagesTokens sums across the list', () => {
    const msgs: CoreModelMessage[] = [
      { role: 'user', text: 'aaaa' },
      { role: 'assistant', text: 'bbbb' },
    ];
    expect(estimateMessagesTokens(msgs)).toBe(
      estimateMessageTokens(msgs[0]) + estimateMessageTokens(msgs[1])
    );
    expect(estimateMessagesTokens([])).toBe(0);
  });

  it('estimateRequestOverheadTokens counts system prompt + tool schemas', () => {
    const tools: CoreToolSpec[] = [
      {
        name: 'read',
        description: 'read a file',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      },
      { name: 'grep', description: 'search', inputSchema: { type: 'object' } },
    ];
    const withTools = estimateRequestOverheadTokens('You are helpful.', tools);
    const noTools = estimateRequestOverheadTokens('You are helpful.', []);
    expect(withTools).toBeGreaterThan(noTools);
    expect(noTools).toBe(estimateTextTokens('You are helpful.'));
    expect(estimateRequestOverheadTokens(undefined, [])).toBe(0);
  });

  it('tool result payloads are counted', () => {
    const big: CoreModelMessage = {
      role: 'tool',
      toolResults: [{ toolCallId: 't1', toolName: 'grep', output: 'x'.repeat(400) }],
    };
    // 400 latin chars ≈ 100 tokens + overhead.
    expect(estimateMessageTokens(big)).toBeGreaterThan(90);
  });

  it('counts native file parts without treating base64 bytes as prompt text', () => {
    const withoutFile = estimateMessageTokens({ role: 'user', text: 'inspect' });
    const withFile = estimateMessageTokens({
      role: 'user',
      text: 'inspect',
      files: [
        {
          data: 'JVBERi0xLjQKJSVFT0Y='.repeat(100),
          mediaType: 'application/pdf',
          filename: 'spec.pdf',
        },
      ],
    } as CoreModelMessage);

    expect(withFile).toBeGreaterThan(withoutFile);
    expect(withFile - withoutFile).toBeLessThan(2_000);
  });
});
