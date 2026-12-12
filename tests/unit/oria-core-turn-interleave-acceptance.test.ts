import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import {
  joinThinkingParagraph,
  joinThinkingText,
  needsThinkingSeparator,
  resetSegSeqForTests,
  type OriaCoreTurnSegment,
} from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';
import type {
  OriaCoreHostEventView,
  OriaCoreRuntimeStatusView,
} from '../../src/modules/oria-shell/model/types';
import { stripOriaCoreStatusGlyphs } from '../../src/shared/lib/oria-core/oriaCoreAssistantText';

const readyStatus: OriaCoreRuntimeStatusView = { state: 'ready', version: '0.20.5' };
const root = join(__dirname, '../fixtures/oria-core-events/ux5');

function loadNdjson(name: string): OriaCoreHostEventView[] {
  return readFileSync(join(root, name), 'utf8')
    .split('\n')
    .map((l) => l.trim())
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
        session_id: row.session_id,
      };
    });
}

function fixtureSessionId(events: OriaCoreHostEventView[]): string {
  return (
    events.find((e) => e.type.startsWith('message.') && e.session_id)?.session_id ??
    events.find((e) => e.session_id)?.session_id ??
    's1'
  );
}

function contributesKind(
  type: string,
  payload: Record<string, unknown>,
  segmentsBefore: OriaCoreTurnSegment[]
): 'thinking' | 'text' | 'tools' | null {
  if (type === 'thinking.delta' || type === 'reasoning.delta') {
    const raw = String(payload.text ?? '');
    if (!raw) return null;
    const { cleaned } = stripOriaCoreStatusGlyphs(raw);
    if (!cleaned.trim()) return null;
    return 'thinking';
  }
  if (type === 'reasoning.available') {
    const raw = String(payload.text ?? '');
    if (!raw) return null;
    const { cleaned } = stripOriaCoreStatusGlyphs(raw);
    if (!cleaned.trim()) return null;
    const last = segmentsBefore[segmentsBefore.length - 1];
    return last?.kind === 'thinking' ? 'thinking' : null;
  }
  if (type === 'message.delta') {
    const raw = String(payload.text ?? '');
    if (!raw) return null;
    const { cleaned } = stripOriaCoreStatusGlyphs(raw);
    if (!cleaned.trim()) return null;
    return 'text';
  }
  if (type === 'message.interim') {
    const raw = String(payload.text ?? '');
    return raw.trim() ? 'text' : null;
  }
  if (type === 'tool.start') return 'tools';
  return null;
}

function collapseKinds(
  kinds: Array<'thinking' | 'text' | 'tools'>
): Array<'thinking' | 'text' | 'tools'> {
  const out: Array<'thinking' | 'text' | 'tools'> = [];
  for (const k of kinds) {
    if (out[out.length - 1] === k) continue;
    out.push(k);
  }
  return out;
}

describe('hermes turn interleave acceptance', () => {
  beforeEach(() => resetSegSeqForTests());

  it('(b) per-delta join is plain concat; paragraph separators only at block boundaries', () => {
    // Detector still flags glue risk, but intra-segment deltas must NOT split words.
    expect(needsThinkingSeparator('Good.', '步骤')).toBe(true);
    expect(joinThinkingText('Good.', '步骤1∼2')).toBe('Good.步骤1∼2');
    expect(joinThinkingText('CPU/m', 'em.')).toBe('CPU/mem.');
    // Real segment / available boundary uses paragraph join
    expect(joinThinkingParagraph('Good.', '步骤1∼2')).toMatch(/Good\.\n\n步骤/);
  });

  it('(a) step-by-step: turnSegments kinds equal collapsed event-kind sequence', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId = fixtureSessionId(events);
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    const expectedKinds: Array<'thinking' | 'text' | 'tools'> = [];
    let sawComplete = false;

    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      if (event.type === 'message.complete') {
        state = projectOriaCoreEvent(state, event);
        sawComplete = true;
        const final = [...state.messages]
          .reverse()
          .find((m) => m.role === 'assistant' && !m.interim);
        expect(final?.turnSegments?.length ?? 0).toBeGreaterThan(0);
        const kinds = (final?.turnSegments ?? []).map((s) => s.kind);
        expect(kinds[0]).toBe('thinking');
        expect(kinds).toContain('text');
        expect(kinds).toContain('tools');
        const firstThinking = kinds.indexOf('thinking');
        const firstText = kinds.indexOf('text');
        const firstTools = kinds.indexOf('tools');
        expect(firstText).toBeGreaterThan(firstThinking);
        expect(firstTools).toBeGreaterThan(firstText);
        break;
      }

      const contrib = contributesKind(
        event.type,
        event.payload as Record<string, unknown>,
        state.turnSegments
      );
      state = projectOriaCoreEvent(state, event);
      if (contrib) expectedKinds.push(contrib);
      const expected = collapseKinds(expectedKinds);
      const actual = state.turnSegments.map((s) => s.kind);
      expect(actual).toEqual(expected);
    }
    expect(sawComplete).toBe(true);
  });

  it('(b) each thinking segment text is only its own deltas (not prior segments)', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId = fixtureSessionId(events);
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      state = projectOriaCoreEvent(state, event);
    }
    const final = [...state.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && m.turnSegments);
    const segs = final?.turnSegments ?? [];
    const thinkingSegs = segs.filter((s) => s.kind === 'thinking') as Extract<
      OriaCoreTurnSegment,
      { kind: 'thinking' }
    >[];
    expect(thinkingSegs.length).toBeGreaterThan(1);
    const texts = thinkingSegs.map((s) => s.text);
    expect(texts[0]).not.toEqual(texts[1]);
    const flat = texts.join('\n\n');
    expect(texts.some((t) => t === flat && texts.length > 1)).toBe(false);
    expect(texts[0]!.toLowerCase()).toMatch(/user|chinese|step|command|environment|overview|plan/);
  });

  it('(b) fixture reasoning.delta stream does not insert per-delta newlines inside a segment', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const sessionId = fixtureSessionId(events);
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: sessionId };
    for (const event of events.filter((e) => !e.session_id || e.session_id === sessionId)) {
      if (
        event.type === 'tool.start' ||
        event.type === 'message.delta' ||
        event.type === 'message.interim'
      ) {
        break; // first thinking segment only
      }
      state = projectOriaCoreEvent(state, event);
    }
    const thinking = state.turnSegments.find((s) => s.kind === 'thinking');
    expect(thinking && thinking.kind === 'thinking').toBe(true);
    if (thinking && thinking.kind === 'thinking') {
      // Must not contain artificial blank lines from token splits like "CPU/m"+"em."
      expect(thinking.text.includes('CPU/m\n\nem')).toBe(false);
      expect(thinking.text.includes('free/n\n\nproc')).toBe(false);
      // Plain concatenation of early English planning tokens
      expect(thinking.text.toLowerCase()).toMatch(
        /user|chinese|command|environment|overview|plan|step/
      );
    }
  });
});
