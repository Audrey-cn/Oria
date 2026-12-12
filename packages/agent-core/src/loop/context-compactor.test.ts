import { describe, it, expect } from 'vitest';
import {
  shouldCompact,
  compactionTrigger,
  compactMessages,
  CompactionHistory,
} from './context-compactor';
import type { CoreModelMessage } from '../ports/model-client';
import type { Summarizer } from '../ports/summarizer';

function makeMessages(n: number): CoreModelMessage[] {
  return Array.from({ length: n }, (_, i) => ({ role: 'user' as const, text: `m${i}` }));
}

const fakeSummarizer: Summarizer = {
  async summarize(messages) {
    return `summary of ${messages.length} messages`;
  },
};

describe('context-compactor', () => {
  it('shouldCompact triggers above the message threshold', () => {
    expect(shouldCompact(makeMessages(10), { maxMessagesBeforeCompact: 20 })).toBe(false);
    expect(shouldCompact(makeMessages(25), { maxMessagesBeforeCompact: 20 })).toBe(true);
  });

  it('token threshold takes precedence and reports its trigger', () => {
    // 5 short latin messages → tiny token total, but a low token cap fires first.
    expect(compactionTrigger(makeMessages(5), { maxTokensBeforeCompact: 1 })).toBe('tokens');
    // Same messages under a generous token cap and high message cap → no compaction.
    expect(
      compactionTrigger(makeMessages(5), {
        maxTokensBeforeCompact: 10_000,
        maxMessagesBeforeCompact: 20,
      })
    ).toBeNull();
  });

  it('fixedOverheadTokens (system + tool schemas) pushes the token trigger over', () => {
    const msgs = makeMessages(3); // tiny message token total
    // Without overhead, well under a 1000-token cap.
    expect(compactionTrigger(msgs, { maxTokensBeforeCompact: 1000 })).toBeNull();
    // A large fixed overhead (tool-heavy turn) tips it over.
    expect(
      compactionTrigger(msgs, { maxTokensBeforeCompact: 1000, fixedOverheadTokens: 1200 })
    ).toBe('tokens');
  });

  it('CJK history triggers token-based compaction that a message count would miss', () => {
    const cjk: CoreModelMessage[] = Array.from({ length: 4 }, () => ({
      role: 'user' as const,
      text: '这是一段很长的中文对话内容用于测试上下文压缩'.repeat(5),
    }));
    // Only 4 messages — a message-count threshold of 20 never fires…
    expect(shouldCompact(cjk, { maxMessagesBeforeCompact: 20 })).toBe(false);
    // …but the token budget does, because CJK is ~1 token/char.
    expect(compactionTrigger(cjk, { maxTokensBeforeCompact: 200 })).toBe('tokens');
  });

  it('replaces the older slice with a summary and keeps recent verbatim', async () => {
    const messages = makeMessages(30);
    const { messages: out, marker } = await compactMessages(messages, fakeSummarizer, {
      maxMessagesBeforeCompact: 20,
      keepRecentMessages: 5,
    });
    // 1 summary + 5 recent
    expect(out).toHaveLength(6);
    expect(out[0].role).toBe('user');
    expect(out[0].text).toContain('Earlier conversation summary');
    expect(out[0].text).toContain('summary of 25 messages');
    // last 5 preserved verbatim
    expect(out[1].text).toBe('m25');
    expect(out[5].text).toBe('m29');
    // marker records what happened
    expect(marker).toBeDefined();
    expect(marker!.trigger).toBe('messages');
    expect(marker!.messagesBefore).toBe(30);
    expect(marker!.messagesAfter).toBe(6);
    expect(marker!.compressedMessages).toBe(25);
    expect(marker!.tokensSaved).toBeGreaterThan(0);
    expect(marker!.summaryDigest).toMatch(/^[0-9a-f]{8}$/);
  });

  it('moves the compaction boundary so a tool call and its result stay atomic', async () => {
    const messages: CoreModelMessage[] = [
      { role: 'user', text: 'old one' },
      { role: 'user', text: 'old two' },
      {
        role: 'assistant',
        toolCalls: [{ toolCallId: 'call-1', toolName: 'read', input: { path: 'a.ts' } }],
      },
      {
        role: 'tool',
        toolResults: [{ toolCallId: 'call-1', toolName: 'read', output: 'content' }],
      },
      { role: 'user', text: 'latest' },
    ];

    const summarizedCounts: number[] = [];
    const summarizer: Summarizer = {
      async summarize(older) {
        summarizedCounts.push(older.length);
        return 'older summary';
      },
    };
    const { messages: out, marker } = await compactMessages(messages, summarizer, {
      maxMessagesBeforeCompact: 1,
      keepRecentMessages: 2,
    });

    expect(summarizedCounts).toEqual([2]);
    expect(out.slice(1)).toEqual(messages.slice(2));
    expect(marker?.compressedMessages).toBe(2);
  });

  it('is a no-op below threshold and returns no marker', async () => {
    const messages = makeMessages(5);
    const { messages: out, marker } = await compactMessages(messages, fakeSummarizer, {
      maxMessagesBeforeCompact: 20,
    });
    expect(out).toHaveLength(5);
    expect(marker).toBeUndefined();
  });

  it('CompactionHistory accumulates markers and total savings', async () => {
    const history = new CompactionHistory();
    expect(history.count()).toBe(0);
    const r1 = await compactMessages(makeMessages(30), fakeSummarizer, {
      maxMessagesBeforeCompact: 20,
      keepRecentMessages: 5,
    });
    history.record(r1.marker!);
    const r2 = await compactMessages(makeMessages(40), fakeSummarizer, {
      maxMessagesBeforeCompact: 20,
      keepRecentMessages: 5,
    });
    history.record(r2.marker!);
    expect(history.count()).toBe(2);
    expect(history.totalTokensSaved()).toBe(r1.marker!.tokensSaved + r2.marker!.tokensSaved);
  });
});
