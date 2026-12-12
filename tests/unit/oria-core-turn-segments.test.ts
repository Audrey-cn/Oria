import { describe, expect, it, beforeEach } from 'vitest';
import {
  appendThinkingDelta,
  appendToolId,
  appendTextDelta,
  flattenThinkingText,
  joinThinkingText,
  needsThinkingSeparator,
  resetSegSeqForTests,
  sealOpenThinking,
  sealTextInterim,
  setOpenTextContent,
  emptyTurnSegments,
} from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';

describe('oriaCoreTurnSegments', () => {
  beforeEach(() => resetSegSeqForTests());

  it('detects glued wordish joins but does not insert per-delta separators', () => {
    expect(needsThinkingSeparator('artifact', 'Actually')).toBe(true);
    expect(needsThinkingSeparator('标识', 'Continue')).toBe(true);
    expect(needsThinkingSeparator('table.\n\n', 'Now')).toBe(false);
    // Intra-segment deltas concatenate — no \n\n (avoids CPU/m + em. splits)
    expect(joinThinkingText('标识', 'Continue')).toBe('标识Continue');
    expect(joinThinkingText('CPU/m', 'em.')).toBe('CPU/mem.');
  });

  it('opens new thinking after tools (no single glued mega-block)', () => {
    let segs = emptyTurnSegments();
    segs = appendThinkingDelta(segs, 'First plan.', 1);
    segs = appendToolId(sealOpenThinking(segs), 't1');
    segs = appendThinkingDelta(segs, 'Continue with steps.', 2);
    expect(segs.map((s) => s.kind)).toEqual(['thinking', 'tools', 'thinking']);
    expect(flattenThinkingText(segs)).toContain('First plan.');
    expect(flattenThinkingText(segs)).toContain('Continue with steps.');
    expect(flattenThinkingText(segs)).toContain('\n\n');
  });

  it('groups only consecutive tools between text/thinking', () => {
    let segs = emptyTurnSegments();
    segs = appendThinkingDelta(segs, 'A', 1);
    segs = appendToolId(sealOpenThinking(segs), 't1');
    segs = appendToolId(segs, 't2');
    segs = appendTextDelta(segs, 'Body');
    segs = appendToolId(segs, 't3');
    expect(segs.map((s) => s.kind)).toEqual(['thinking', 'tools', 'text', 'tools']);
    expect(segs[1]).toMatchObject({ kind: 'tools', toolIds: ['t1', 't2'] });
    expect(segs[3]).toMatchObject({ kind: 'tools', toolIds: ['t3'] });
  });

  it('sealTextInterim records text segment with message id', () => {
    let segs = appendThinkingDelta(emptyTurnSegments(), 'Think', 1);
    segs = sealTextInterim(segs, '步骤 1', 'msg-1');
    expect(segs.map((s) => s.kind)).toEqual(['thinking', 'text']);
    expect(segs[1]).toMatchObject({ kind: 'text', messageId: 'msg-1', interim: true });
  });
});

it('opens a fresh text segment after tools with post-boundary live only', () => {
  let segs = appendTextDelta(emptyTurnSegments(), '步骤 1∼2');
  segs = appendToolId(segs, 't1');
  // Projection advances sealedStreamOffset on tool.start; live is the new tail only.
  segs = setOpenTextContent(segs, '步骤 3');
  expect(segs.map((s) => s.kind)).toEqual(['text', 'tools', 'text']);
  expect(segs[2]).toMatchObject({ kind: 'text', text: '步骤 3' });
});
