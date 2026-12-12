import { describe, expect, it } from 'vitest';

import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import type { OriaCoreRuntimeStatusView } from '../../src/modules/oria-shell/model/types';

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

describe('thinking.delta projection', () => {
  it('accumulates text and stamps startedAt from the first delta', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1000, 'thinking.delta', { text: 'let me think' }));
    s = projectOriaCoreEvent(s, event(1200, 'thinking.delta', { text: ' about options' }));
    expect(s.thinkingText).toBe('let me think about options');
    expect(s.thinkingStartedAt).toBe(1000);
    expect(s.activeTurnStatus).toBe('running');
  });

  it('ignores deltas with empty text', () => {
    const s = state();
    const next = projectOriaCoreEvent(s, event(1000, 'thinking.delta', { text: '' }));
    expect(next.thinkingText).toBe('');
    // Empty thinking.delta still arms the thinking header clock (no blank gap).
    expect(next.thinkingStartedAt).toBe(1000);
  });

  it('ignores deltas for a non-active session', () => {
    const s = state();
    const next = projectOriaCoreEvent(s, {
      ownerId: 1,
      receivedAt: 1000,
      type: 'thinking.delta',
      payload: { text: 'x' },
      session_id: 'other',
    });
    expect(next.thinkingText).toBe('');
    expect(next.thinkingStartedAt).toBeNull();
  });

  it('closes thinking onto the assistant message with elapsed ms and resets live state', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1000, 'thinking.delta', { text: 'steps…' }));
    s = projectOriaCoreEvent(s, event(2000, 'message.delta', { text: 'Hello' }));
    s = projectOriaCoreEvent(s, event(6500, 'message.complete', { text: 'Hello' }));
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({
      role: 'assistant',
      content: 'Hello',
      thinking: { text: 'steps…', elapsedMs: 1000 },
    });
    expect(s.thinkingText).toBe('');
    expect(s.thinkingStartedAt).toBeNull();
  });

  it('keeps a thinking-only turn visible as an empty-content assistant message', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1000, 'thinking.delta', { text: 'silent reasoning' }));
    s = projectOriaCoreEvent(s, event(2000, 'message.complete', { text: '' }));
    expect(s.messages[0]).toMatchObject({ content: '', thinking: { text: 'silent reasoning' } });
  });

  it('omits thinking when no thinking delta arrived', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1000, 'message.complete', { text: 'plain answer' }));
    expect(s.messages[0]).toMatchObject({ content: 'plain answer' });
    expect('thinking' in s.messages[0]).toBe(false);
  });

  it('starts a fresh thinking window after a completed turn', () => {
    let s = state();
    s = projectOriaCoreEvent(s, event(1000, 'thinking.delta', { text: 'first' }));
    s = projectOriaCoreEvent(s, event(2000, 'message.complete', { text: 'done' }));
    s = projectOriaCoreEvent(s, event(3000, 'thinking.delta', { text: 'second' }));
    expect(s.thinkingText).toBe('second');
    expect(s.thinkingStartedAt).toBe(3000);
  });
});

describe('message.thinking through product shell', () => {
  it('forwards thinking onto the active session ChatMessage', async () => {
    const { projectOriaCoreProductSessions } =
      await import('../../src/modules/oria-shell/model/projectOriaCoreProductShell');
    const result = projectOriaCoreProductSessions({
      ...state(),
      sessions: [
        {
          sessionId: 's1',
          storedSessionId: 'stored-1',
          parentSessionId: null,
          title: 'title',
          workspaceKind: 'projectless' as const,
          cwd: null,
          profile: null,
          updatedAt: '2026-08-24T00:00:00.000Z',
          pinned: false,
          semanticArchive: null,
        },
      ],
      messages: [
        {
          id: 'hermes-1-0',
          role: 'assistant' as const,
          content: 'answer',
          timestamp: '2026-08-24T00:00:00.000Z',
          thinking: { text: 'reasoned', elapsedMs: 1234 },
        },
      ],
    });
    expect(result).toHaveLength(1);
    expect(result[0].messages[0].thinking).toEqual({ text: 'reasoned', elapsedMs: 1234 });
  });
});

describe('UX-2 reasoning and interim stream', () => {
  it('updates the reasoning snapshot and keeps the first thinking start', () => {
    let s = projectOriaCoreEvent(state(), event(1000, 'reasoning.delta', { text: 'Reason' }));
    s = projectOriaCoreEvent(s, event(1100, 'reasoning.available', { text: 'Reason more' }));
    expect(s.thinkingText).toBe('Reason more');
    expect(s.thinkingStartedAt).toBe(1000);
    expect(s.activeTurnStatus).toBe('running');
  });
  it('keeps tool order and streaming across completion and an interim boundary', () => {
    let s = projectOriaCoreEvent(state(), event(1000, 'thinking.delta', { text: 'Plan' }));
    s = projectOriaCoreEvent(s, event(1100, 'tool.start', { tool_id: 't1', name: 'read_file' }));
    s = projectOriaCoreEvent(s, event(1200, 'message.delta', { text: 'First' }));
    s = projectOriaCoreEvent(s, event(1300, 'tool.complete', { tool_id: 't1', result: 'ok' }));
    s = projectOriaCoreEvent(s, event(1400, 'message.delta', { text: ' segment' }));
    expect(s.streamingText).toBe('First segment');
    expect(s.tools).toMatchObject([{ id: 't1', order: 0, status: 'complete', receivedAt: 1100 }]);
    s = projectOriaCoreEvent(s, event(1500, 'message.interim', { text: 'First segment' }));
    expect(s.streamingText).toBe('');
    s = projectOriaCoreEvent(s, event(1600, 'message.delta', { text: 'New tail' }));
    expect(s.streamingText).toBe('New tail');
    expect(s.messages[0].content).toBe('First segment');
    expect(s.activeTurnStatus).toBe('running');
  });
});
