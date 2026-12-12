import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { visibleStreamingMarkdown } from '../../src/shared/lib/oria-core/safeMarkdownBoundary';
import type {
  OriaCoreHostEventView,
  OriaCoreRuntimeStatusView,
} from '../../src/modules/oria-shell/model/types';

const readyStatus: OriaCoreRuntimeStatusView = { state: 'ready', version: '0.20.5' };
const root = join(__dirname, '../fixtures/oria-core-events/ux5');

function loadNdjson(name: string): OriaCoreHostEventView[] {
  return readFileSync(join(root, name), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const row = JSON.parse(line) as {
        type: string;
        session_id?: string;
        payload?: Record<string, unknown>;
        receivedAt?: number;
      };
      return {
        ownerId: 1,
        receivedAt: row.receivedAt ?? index + 1,
        type: row.type,
        payload: row.payload ?? {},
        session_id: row.session_id ?? 's1',
      };
    });
}

/** Numbered list items with a real body (not bare markers). */
function listItems(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(?:\d+[.)]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫])\s*\S/.test(line));
}

function renderedCorpus(state: ReturnType<typeof emptyOriaCoreChatProjection>): string {
  const sealed = state.messages
    .filter((m) => m.role === 'assistant')
    .map((m) => m.content)
    .join('\n');
  const live = visibleStreamingMarkdown(state.streamingText);
  return `${sealed}\n${live}`;
}

function ev(
  receivedAt: number,
  type: string,
  payload: Record<string, unknown>
): OriaCoreHostEventView {
  return {
    ownerId: 1,
    receivedAt,
    type,
    payload,
    session_id: 's1',
  };
}

describe('interim → live atomic handoff (no double list)', () => {
  it('suppresses chunked sealed replay until prefix completes', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealed = '1. First item\n2. Second item\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    state = projectOriaCoreEvent(state, ev(3, 'message.delta', { text: '1. First item\n' }));
    expect(state.streamingText).toBe('');
    expect(listItems(renderedCorpus(state)).filter((i) => i.startsWith('1.')).length).toBe(1);
    state = projectOriaCoreEvent(
      state,
      ev(4, 'message.delta', { text: '2. Second item\n3. Third item\n' })
    );
    expect(state.streamingText.trim()).toBe('3. Third item');
    expect(state.streamingText).not.toContain('1. First');
  });

  it('preserves same-turn quotation of sealed text (not a prefix replay)', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealed = 'Plan A: inspect disk\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    state = projectOriaCoreEvent(
      state,
      ev(3, 'message.delta', {
        text: 'Previously we said: "Plan A: inspect disk". Now compare it.\n',
      })
    );
    expect(state.streamingText).toContain('Plan A: inspect disk');
    expect(state.streamingText).toContain('Now compare it');
  });

  it('cross-turn quotation survives after complete resets streamSegmentId', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealed = 'Plan A: inspect disk\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    state = projectOriaCoreEvent(
      state,
      ev(3, 'message.complete', { text: sealed + 'Done.\n', status: 'complete' })
    );
    expect(state.streamSegmentId).toBe(0);
    state = projectOriaCoreEvent(
      state,
      ev(4, 'message.delta', {
        text: 'Previously we said: "Plan A: inspect disk". Now compare it.\n',
      })
    );
    expect(state.streamingText).toContain('Plan A: inspect disk');
    expect(state.streamingText).toContain('Now compare it');
  });

  it('does not strip a later legitimate quotation of an older interim', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealedA = '计划 A：先检查磁盘\n';
    const sealedB = '计划 B：再检查内存\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealedA }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealedA, already_streamed: true })
    );
    state = projectOriaCoreEvent(state, ev(3, 'message.delta', { text: sealedB }));
    state = projectOriaCoreEvent(
      state,
      ev(4, 'message.interim', { text: sealedB, already_streamed: true })
    );
    state = projectOriaCoreEvent(
      state,
      ev(5, 'message.delta', {
        text: '回顾：此前「计划 A：先检查磁盘」已完成。\n下一步开始汇总。\n',
      })
    );
    expect(state.streamingText).toContain('计划 A：先检查磁盘');
    expect(state.streamingText).toContain('下一步开始汇总');
  });

  it('skips re-emitted sealed prefix after segment reset (offset advance)', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealed = '① 第一批\n② 第二批\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    expect(state.streamingText).toBe('');
    expect(state.assistantStreamAccum).toBe('');
    state = projectOriaCoreEvent(state, ev(3, 'message.delta', { text: sealed + '③ 第三批\n' }));
    expect(state.streamingText.trim()).toBe('③ 第三批');
    expect(state.streamingText).not.toContain('①');
    const items = listItems(renderedCorpus(state));
    expect(items.filter((i) => i.startsWith('①')).length).toBe(1);
    expect(items.filter((i) => i.startsWith('③')).length).toBe(1);
  });

  it('Interrupted stream: after interim+tools, sealed list items do not reappear in live tail', () => {
    const events = loadNdjson('orphan-list-under-tools.ndjson');
    let state = {
      ...emptyOriaCoreChatProjection(readyStatus),
      activeSessionId: 's-orphan',
    };
    for (const event of events) {
      state = projectOriaCoreEvent(state, event);
      if (
        event.type !== 'message.interim' &&
        event.type !== 'message.delta' &&
        event.type !== 'tool.start' &&
        event.type !== 'message.complete'
      ) {
        continue;
      }
      const items = listItems(renderedCorpus(state));
      const counts = new Map<string, number>();
      for (const item of items) {
        counts.set(item, (counts.get(item) ?? 0) + 1);
      }
      for (const [item, n] of counts) {
        expect(n, `duplicate "${item}" after ${event.type}`).toBe(1);
      }
      const lastInterim = [...state.messages].reverse().find((m) => m.interim);
      if (lastInterim && state.streamingText) {
        const live = visibleStreamingMarkdown(state.streamingText).trim();
        if (live) {
          expect(lastInterim.content.includes(live) && live.length > 20).toBe(false);
        }
      }
    }
  });

  it('real Hermes fixture: every replay step has unique numbered list items in sealed+live', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ?? 's1';
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    let steps = 0;
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      state = projectOriaCoreEvent(state, event);
      if (
        event.type !== 'message.interim' &&
        event.type !== 'message.delta' &&
        event.type !== 'tool.start' &&
        event.type !== 'tool.complete' &&
        event.type !== 'message.complete'
      ) {
        continue;
      }
      steps += 1;
      const items = listItems(renderedCorpus(state));
      const counts = new Map<string, number>();
      for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
      for (const [item, n] of counts) {
        expect(n, `dup "${item}" @${event.type}#${steps}`).toBe(1);
      }
      if (event.type === 'message.interim') {
        const last = state.messages.at(-1);
        expect(state.streamSegmentId).toBeGreaterThan(0);
        expect(state.sealedStreamOffset).toBe(0);
        expect(state.assistantStreamAccum.length).toBeLessThanOrEqual(8);
        if (last?.interim && last.content.trim()) {
          const live = visibleStreamingMarkdown(state.streamingText).trim();
          expect(live === last.content.trim()).toBe(false);
          for (const item of listItems(last.content)) {
            expect(listItems(live)).not.toContain(item);
          }
        }
      }
    }
    expect(steps).toBeGreaterThan(10);
  });

  it('does not strip a near-match prefix like diskette', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const sealed = 'Plan A: inspect disk\n';
    state = projectOriaCoreEvent(state, ev(1, 'message.delta', { text: sealed }));
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', { text: sealed, already_streamed: true })
    );
    state = projectOriaCoreEvent(
      state,
      ev(3, 'message.delta', { text: 'Plan A: inspect diskette was next.\n' })
    );
    expect(state.streamingText).toContain('diskette');
    expect(state.streamingText.startsWith('ette')).toBe(false);
  });

  it('deltas after interim only extend the unsealed suffix (segment offset)', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    state = projectOriaCoreEvent(
      state,
      ev(1, 'message.delta', { text: '前言\n\n1. 第一步\n2. 第二步\n' })
    );
    state = projectOriaCoreEvent(
      state,
      ev(2, 'message.interim', {
        text: '前言\n\n1. 第一步\n2. 第二步\n',
        already_streamed: true,
      })
    );
    expect(state.messages.at(-1)?.content).toContain('1. 第一步');
    expect(state.streamingText).toBe('');
    expect(state.sealedStreamOffset).toBe(0);
    expect(state.assistantStreamAccum).toBe('');
    const sealedSeg = state.streamSegmentId;

    state = projectOriaCoreEvent(state, ev(3, 'tool.start', { tool_id: 't1', name: 'terminal' }));
    state = projectOriaCoreEvent(
      state,
      ev(4, 'message.delta', { text: '3. 第三步继续\n4. 第四步\n' })
    );
    expect(state.streamSegmentId).toBe(sealedSeg);
    expect(state.streamingText).toBe('3. 第三步继续\n4. 第四步\n');
    expect(state.streamingText).not.toContain('1. 第一步');
    const items = listItems(renderedCorpus(state));
    expect(items.filter((i) => i.startsWith('1.')).length).toBe(1);
    expect(items.filter((i) => i.startsWith('3.')).length).toBe(1);
  });
});
