import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { visibleStreamingMarkdown } from '../../src/shared/lib/oria-core/safeMarkdownBoundary';
import {
  continueOrderedListNumbering,
  stripOriaCoreStatusGlyphs,
  stripMediaDirectives,
} from '../../src/shared/lib/oria-core/oriaCoreAssistantText';
import type {
  OriaCoreHostEventView,
  OriaCoreRuntimeStatusView,
} from '../../src/modules/oria-shell/model/types';

const readyStatus: OriaCoreRuntimeStatusView = { state: 'ready', version: '0.20.5' };
const root = join(__dirname, '../fixtures/oria-core-events/ux5');

function loadNdjson(name: string): OriaCoreHostEventView[] {
  const raw = readFileSync(join(root, name), 'utf8');
  return raw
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

function projectAll(events: OriaCoreHostEventView[], sessionId: string) {
  let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
  const snapshots: Array<{
    type: string;
    streamingText: string;
    display: string;
    lastAssistant?: string;
  }> = [];
  for (const event of events) {
    state = projectOriaCoreEvent(state, event);
    if (
      event.type === 'message.interim' ||
      event.type === 'tool.start' ||
      event.type === 'message.delta' ||
      event.type === 'message.complete'
    ) {
      snapshots.push({
        type: event.type,
        streamingText: state.streamingText,
        display: visibleStreamingMarkdown(state.streamingText),
        lastAssistant: state.messages.filter((m) => m.role === 'assistant').at(-1)?.content,
      });
    }
  }
  return { state, snapshots };
}

const bareOrphan = /(^|\n)\s*\d+[.)]\s*(\n\s*\d+[.)]\s*)+(\n|$)/u;

describe('real Hermes fixture replay (ux5)', () => {
  it('replays captured thinking+tools+lists stream without orphan-only live tail', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    expect(events.length).toBeGreaterThan(50);
    expect(events.some((e) => e.type === 'thinking.delta' || e.type === 'reasoning.delta')).toBe(
      true
    );
    expect(events.some((e) => e.type === 'message.interim')).toBe(true);
    expect(events.some((e) => e.type === 'tool.start')).toBe(true);

    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
      events.find((e) => e.session_id)?.session_id ??
      's1';
    const { state, snapshots } = projectAll(
      events.filter((e) => !e.session_id || e.session_id === sessionId),
      sessionId
    );

    for (const snap of snapshots) {
      expect(snap.display).not.toMatch(bareOrphan);
      if (/^(\s*\d+[.)]\s*\n)*\s*\d+[.)]\s*$/u.test(snap.streamingText.trim())) {
        expect(snap.display.trim()).toBe('');
      }
    }
    const assistants = state.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    expect(state.messages.length).toBeGreaterThan(0);
    expect(assistants.join('\n').length).toBeGreaterThan(50);
  });

  it('Interrupted stream: orphan markers under tools: seal clean + no live orphans', () => {
    const events = loadNdjson('orphan-list-under-tools.ndjson');
    const { snapshots } = projectAll(events, 's-orphan');

    const afterInterim = snapshots.find((s) => s.type === 'message.interim');
    expect(afterInterim).toBeTruthy();
    expect(afterInterim!.streamingText).toBe('');
    expect(afterInterim!.display).toBe('');
    expect(afterInterim!.lastAssistant ?? '').toContain('好的！本轮聚焦');
    expect(afterInterim!.lastAssistant ?? '').not.toMatch(/6\.\s*$/m);
    expect(afterInterim!.lastAssistant ?? '').not.toMatch(/^\s*6\.\s*$/m);

    for (const snap of snapshots) {
      expect(snap.display).not.toMatch(/^\s*6\.\s*$/m);
      expect(snap.display).not.toMatch(bareOrphan);
    }

    // After tools, real list bodies stream cleanly.
    const afterDelta = [...snapshots].reverse().find((s) => s.type === 'message.delta');
    expect(afterDelta?.streamingText).toContain('6. 汇总电池信息');
  });

  it('fixture: reasoning/thinking never lands in streaming body; MEDIA stripped; no strip gaps', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
      events.find((e) => e.session_id)?.session_id ??
      's1';
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      state = projectOriaCoreEvent(state, event);
      if (event.type === 'reasoning.delta' || event.type === 'thinking.delta') {
        const text = String((event.payload as { text?: string }).text ?? '');
        if (text) {
          expect(state.streamingText).not.toContain(text.slice(0, Math.min(24, text.length)));
        }
      }
      if (event.type === 'tool.start') {
        const args = (event.payload as { args?: Record<string, unknown> }).args;
        const cmd = args && typeof args.command === 'string' ? args.command : '';
        if (cmd) expect(state.streamingText).not.toContain(cmd);
      }
      expect(state.streamingText).not.toMatch(/MEDIA:/);
      expect(visibleStreamingMarkdown(state.streamingText)).not.toMatch(/MEDIA:/);
    }
    const body = state.messages.map((m) => m.content).join('\n');
    expect(body).not.toMatch(/MEDIA:/);
    // stripMediaDirectives must not leave 3+ space runs from tag removal alone
    const sample = stripMediaDirectives('结论 MEDIA:/tmp/a.txt 已写入');
    expect(sample).not.toMatch(/MEDIA:/);
    expect(sample).not.toMatch(/ {3,}/);
  });

  it('fixture: list numbering continues across tool/interim boundaries', () => {
    const sealed = '1. 收集内核\n2. 收集磁盘\n';
    const live = '1. 写产物\n';
    expect(continueOrderedListNumbering(sealed, live)).toMatch(/^3\. 写产物/m);
  });

  it('fixture: no status glyphs in thinking or body; thinking armed from start', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
      events.find((e) => e.session_id)?.session_id ??
      's1';
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    let sawThinkingStart = false;
    let maxThinking = 0;
    const glyphLeak =
      /(?:formulating|ruminating|reflecting|brainstorming|synthesizing)(?:\.{2,}|…)/i;
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      state = projectOriaCoreEvent(state, event);
      if (
        event.type === 'message.start' ||
        event.type === 'thinking.delta' ||
        event.type === 'reasoning.delta'
      ) {
        if (state.thinkingStartedAt != null) sawThinkingStart = true;
      }
      maxThinking = Math.max(maxThinking, state.thinkingText.length);
      expect(state.thinkingText).not.toMatch(glyphLeak);
      expect(state.streamingText).not.toMatch(glyphLeak);
      expect(state.thinkingText).not.toMatch(/[◔٩]/u);
      const display = visibleStreamingMarkdown(state.streamingText);
      expect(display.trim()).not.toMatch(/^[\u4e00-\u9fff]$/u);
      expect(display.trim()).not.toMatch(/^artifact-ux5.*\.txt$/);
    }
    expect(sawThinkingStart).toBe(true);
    expect(maxThinking).toBeGreaterThan(0);
  });

  it('retains >=80% of non-glyph reasoning characters in thinkingText', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
      events.find((e) => e.session_id)?.session_id ??
      's1';
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    let expected = '';
    let maxThinking = '';
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      if (event.type === 'reasoning.delta' || event.type === 'thinking.delta') {
        const raw = String((event.payload as { text?: string }).text ?? '');
        expected += stripOriaCoreStatusGlyphs(raw).cleaned;
      } else if (event.type === 'reasoning.available') {
        // Snapshots only land in thinkingText when a thinking segment is already active.
        const raw = String((event.payload as { text?: string }).text ?? '');
        const cleaned = stripOriaCoreStatusGlyphs(raw).cleaned;
        const last = state.turnSegments[state.turnSegments.length - 1];
        if (cleaned && last?.kind === 'thinking') expected += cleaned;
      }
      state = projectOriaCoreEvent(state, event);
      if (state.thinkingText.length >= maxThinking.length) maxThinking = state.thinkingText;
    }
    const expLen = expected.replace(/\s+/g, '').length;
    const gotLen = maxThinking.replace(/\s+/g, '').length;
    expect(expLen).toBeGreaterThan(50);
    expect(gotLen / expLen).toBeGreaterThanOrEqual(0.8);
  });

  it('builds chronological turnSegments: thinking/tools alternate across tool calls', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId =
      events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
      events.find((e) => e.session_id)?.session_id ??
      's1';
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      state = projectOriaCoreEvent(state, event);
    }
    // After complete, turnSegments cleared — check mid-stream instead via replay snapshot
    expect(Array.isArray(state.turnSegments)).toBe(true);
    // Final message should carry stamped segments when complete cleared live ones
    const final = [...state.messages].reverse().find((m) => m.role === 'assistant' && !m.interim);
    expect(final?.turnSegments?.length ?? 0).toBeGreaterThan(0);
    const finalKinds = (final?.turnSegments ?? []).map((s) => s.kind);
    expect(finalKinds).toContain('thinking');
    expect(finalKinds).toContain('tools');
    // tools should not be a single trailing mega-group only — at least one thinking after a tools
    const firstTools = finalKinds.indexOf('tools');
    const thinkingAfterTools = finalKinds.findIndex((k, i) => i > firstTools && k === 'thinking');
    expect(firstTools).toBeGreaterThanOrEqual(0);
    expect(thinkingAfterTools).toBeGreaterThan(firstTools);
  });
});
