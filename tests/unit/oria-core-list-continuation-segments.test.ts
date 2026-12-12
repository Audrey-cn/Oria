import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  joinedContinuedProcessText,
  withContinuedListNumbering,
} from '../../src/modules/chat-shell/components/oriaCoreProcessSummary';
import { continueOrderedListNumbering } from '../../src/shared/lib/oria-core/oriaCoreAssistantText';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import type { OriaCoreTurnSegment } from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';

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

function visibleListNumbers(markdown: string): number[] {
  const nums: number[] = [];
  for (const line of markdown.split('\n')) {
    const m = line.match(/^\s*(\d{1,9})[.)]\s+\S/);
    if (m) nums.push(Number(m[1]));
  }
  return nums;
}

describe('ordered list continuation across turn text segments', () => {
  it('replays restart-at-1 deltas into contiguous 1..N then final N+1', () => {
    const segs: OriaCoreTurnSegment[] = [
      { id: 't1', kind: 'text', text: '本机环境速览\n\n1. 执行 uname -a\n', interim: true },
      { id: 'to1', kind: 'tools', toolIds: ['a'] },
      { id: 't2', kind: 'text', text: '1. 执行 cat /etc/os-release\n', interim: true },
      { id: 'to2', kind: 'tools', toolIds: ['b'] },
      { id: 't3', kind: 'text', text: '1. 执行 df -h\n', interim: true },
      { id: 'to3', kind: 'tools', toolIds: ['c'] },
      { id: 't4', kind: 'text', text: '1. 执行 free -h\n', interim: true },
      { id: 'to4', kind: 'tools', toolIds: ['d'] },
      { id: 't5', kind: 'text', text: '1. 将结论写入 artifact.txt\n', interim: true },
    ];
    const display = withContinuedListNumbering(segs);
    const nums = visibleListNumbers(
      display
        .filter((s) => s.kind === 'text')
        .map((s) => s.text)
        .join('\n')
    );
    expect(nums).toEqual([1, 2, 3, 4, 5]);
    const final = continueOrderedListNumbering(
      joinedContinuedProcessText(segs),
      '1. 汇总为 Markdown 表格\n'
    );
    expect(visibleListNumbers(final)).toEqual([6]);
  });

  it('fixture real-thinking-lists-tools interim payloads stay 1..5 under display rewrite', () => {
    const events = loadNdjson('real-thinking-lists-tools.ndjson');
    const texts: string[] = [];
    for (const event of events) {
      if (event.type !== 'message.interim' && event.type !== 'message.complete') continue;
      const payload = (event.payload ?? {}) as { text?: string; content?: string };
      const text = payload.text ?? payload.content ?? '';
      if (text.trim()) texts.push(text);
    }
    expect(texts.length).toBeGreaterThan(1);
    const segs = texts.map((text, i) => ({
      id: `tx${i}`,
      kind: 'text' as const,
      text,
      interim: i < texts.length - 1,
    }));
    const display = withContinuedListNumbering(segs);
    const nums = visibleListNumbers(display.map((s) => s.text).join('\n'));
    // Fixture already emits real 1..5 — rewrite must not create duplicate 1s.
    expect(nums.filter((n) => n === 1)).toHaveLength(1);
    expect(nums).toEqual(expect.arrayContaining([1, 2, 3, 4, 5]));
  });
});
