import { describe, expect, it } from 'vitest';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import {
  isBareListMarkerCarry,
  splitAtSafeMarkdownBoundary,
  visibleStreamingMarkdown,
} from '../../src/shared/lib/oria-core/safeMarkdownBoundary';
import type {
  OriaCoreHostEventView,
  OriaCoreRuntimeStatusView,
} from '../../src/modules/oria-shell/model/types';

const readyStatus: OriaCoreRuntimeStatusView = { state: 'ready', version: '0.20.0' };

function event(
  receivedAt: number,
  type: string,
  payload: Record<string, unknown>
): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt, type, payload, session_id: 's1' };
}

function state() {
  return { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
}

describe('safeMarkdownBoundary helpers', () => {
  it('detects bare list-marker carry', () => {
    expect(isBareListMarkerCarry('6.\n7.\n1.')).toBe(true);
    expect(isBareListMarkerCarry('6. 汇总')).toBe(false);
    expect(visibleStreamingMarkdown('前言\n\n6.\n7.\n1.')).toBe('前言');
    expect(visibleStreamingMarkdown('前言\n\n6. 汇总电池')).toContain('6. 汇总电池');
  });
});

describe('message.interim markdown boundary', () => {
  it('seals safe prose and drops bare numbered markers from streamingText (Hermes-aligned)', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1, 'message.delta', { text: '第 1 步：采集\n\n4.\n5.' }));
    s = projectOriaCoreEvent(s, event(2, 'message.interim', { text: s.streamingText }));
    expect(s.messages.at(-1)?.content).toContain('第 1 步');
    expect(s.messages.at(-1)?.content ?? '').not.toMatch(/4\.\s*$/m);
    // Bare markers must not linger in the live tail under tool cards.
    expect(s.streamingText).toBe('');
    expect(visibleStreamingMarkdown(s.streamingText)).toBe('');
  });

  it('starts fresh when the next real list item delta arrives after interim', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1, 'message.delta', { text: '第 1 步：采集\n\n4.\n5.' }));
    s = projectOriaCoreEvent(s, event(2, 'message.interim', { text: s.streamingText }));
    s = projectOriaCoreEvent(
      s,
      event(3, 'message.delta', { text: '4. 汇总电池信息\n5. 输出报告。' })
    );
    expect(s.streamingText).toBe('4. 汇总电池信息\n5. 输出报告。');
    expect(s.streamingText).not.toMatch(/5\.4\./);
    expect(visibleStreamingMarkdown(s.streamingText)).toContain('4. 汇总电池信息');
  });

  it('keeps unclosed fence carry (not bare markers)', () => {
    const text = 'intro\n\n```bash\necho hi';
    const { sealed, carry } = splitAtSafeMarkdownBoundary(text);
    expect(sealed).toContain('intro');
    expect(carry.startsWith('```')).toBe(true);
    let s = state();
    s = projectOriaCoreEvent(s, event(1, 'message.delta', { text }));
    s = projectOriaCoreEvent(s, event(2, 'message.interim', { text: s.streamingText }));
    expect(s.streamingText.startsWith('```')).toBe(true);
  });
});
