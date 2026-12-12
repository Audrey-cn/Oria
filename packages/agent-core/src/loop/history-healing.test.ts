import { describe, it, expect } from 'vitest';
import { healHistory } from './history-healing';

let n = 0;
const makeId = () => `fixed-${(n += 1)}`;

describe('healHistory', () => {
  it('matches parallel calls only to immediately following results, once per id and tool', () => {
    const call = (id: string, toolCallId: string) => ({
      type: 'tool_call',
      id,
      toolCallId,
      toolName: 'read',
      input: {},
    });
    const result = (id: string, toolCallId: string, toolName = 'read') => ({
      type: 'tool_result',
      id,
      toolCallId,
      toolName,
      output: id,
    });
    const log = [
      result('too-soon', 'a'),
      call('a1', 'a'),
      call('b1', 'b'),
      call('c1', 'c'),
      result('rb', 'b'),
      result('wrong', 'a', 'write'),
      result('ra', 'a'),
      result('duplicated', 'a'),
      { type: 'user_message', id: 'user', text: 'continue' },
      result('stale', 'c'),
      call('a2', 'a'),
      { type: 'assistant_text', id: 'text', text: 'checking' },
      call('d1', 'd'),
      result('rd', 'd'),
    ];
    const healed = healHistory(log, makeId);
    expect(healed.items.map((item) => item.id)).toEqual([
      'a1',
      'b1',
      'rb',
      'ra',
      'user',
      'text',
      'd1',
      'rd',
    ]);
    expect(healed.report.unpaired).toBe(6);
    expect(healHistory(healed.items, makeId).items).toEqual(healed.items);
    expect(log).toHaveLength(14);
  });

  it('rejects ambiguous ids in one batch without discarding a later independent use', () => {
    const call = { type: 'tool_call', toolCallId: 'same', toolName: 'read', input: {} };
    const result = { type: 'tool_result', toolCallId: 'same', toolName: 'read', output: 'done' };
    const healed = healHistory(
      [call, call, result, { ...call, id: 'fresh' }, { ...result, id: 'answer' }],
      makeId
    );
    expect(healed.items.map((item) => item.id)).toEqual(['fresh', 'answer']);
    expect(healed.report.unpaired).toBe(3);
  });

  it('keeps well-formed items unchanged in shape', () => {
    const { items, report } = healHistory(
      [
        { type: 'user_message', id: 'u1', text: 'hi' },
        { type: 'assistant_text', id: 'a1', text: 'hello' },
      ],
      makeId
    );
    expect(items).toHaveLength(2);
    expect(report.dropped).toBe(0);
    expect(report.repaired).toBe(0);
  });

  it('preserves user and tool-result attachments while healing persisted history', () => {
    const image = { data: 'data:image/png;base64,AAAA', mediaType: 'image/png' };
    const file = { data: 'ZmlsZQ==', mediaType: 'text/plain', filename: 'note.txt' };
    const { items } = healHistory(
      [
        { type: 'user_message', id: 'u1', text: 'inspect', images: [image], files: [file] },
        { type: 'tool_call', id: 'c1', toolCallId: 't1', toolName: 'view', input: {} },
        {
          type: 'tool_result',
          id: 'r1',
          toolCallId: 't1',
          toolName: 'view',
          output: 'ok',
          images: [image],
        },
      ],
      makeId
    );

    expect(items[0]).toMatchObject({ type: 'user_message', images: [image], files: [file] });
    expect(items[2]).toMatchObject({ type: 'tool_result', images: [image] });
  });

  it('fills missing ids (repaired) and counts them', () => {
    const { items, report } = healHistory([{ type: 'user_message', text: 'hi' }], makeId);
    expect(items[0].id).toMatch(/^fixed-/);
    expect(report.repaired).toBe(1);
  });

  it('drops irreparable items: unknown type, missing fields — keeps a valid pair', () => {
    const { items, report } = healHistory(
      [
        { type: 'bogus', id: 'x' },
        { type: 'tool_result', id: 'r1', output: 'x' }, // no toolCallId/toolName
        { type: 'user_message' }, // no text
        null,
        'nope',
        { type: 'tool_call', id: 'c1', toolCallId: 't1', toolName: 'read', input: { path: 'a' } },
        { type: 'tool_result', id: 'r2', toolCallId: 't1', toolName: 'read', output: 'ok' },
      ],
      makeId
    );
    expect(items).toHaveLength(2); // the valid tool_call + tool_result pair
    expect(report.dropped).toBe(5);
    expect(report.unpaired).toBe(0);
  });

  it('coerces a non-string tool_result output to string', () => {
    const { items } = healHistory(
      [
        { type: 'tool_call', id: 'c', toolCallId: 't', toolName: 'read', input: {} },
        { type: 'tool_result', id: 'r', toolCallId: 't', toolName: 'read', output: 42 },
      ],
      makeId
    );
    expect(items[1]).toMatchObject({ type: 'tool_result', output: '42' });
  });

  it('prunes orphaned tool_call / tool_result to keep provider pairing valid', () => {
    const { items, report } = healHistory(
      [
        { type: 'tool_call', id: 'c1', toolCallId: 'lonely-call', toolName: 'read', input: {} },
        {
          type: 'tool_result',
          id: 'r1',
          toolCallId: 'lonely-result',
          toolName: 'read',
          output: 'x',
        },
        { type: 'tool_call', id: 'c2', toolCallId: 'paired', toolName: 'grep', input: {} },
        { type: 'tool_result', id: 'r2', toolCallId: 'paired', toolName: 'grep', output: 'ok' },
      ],
      makeId
    );
    // Both orphans removed; only the matched pair survives.
    expect(report.unpaired).toBe(2);
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.type !== 'tool_call' || i.toolCallId === 'paired')).toBe(true);
  });
});
