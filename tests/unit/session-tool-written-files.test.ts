import { describe, expect, it } from 'vitest';
import type { TurnOutcomeIndex } from '../../src/entities/run';
import { buildSessionToolWrittenFiles } from '../../src/modules/oria-shell/model/sessionToolWrittenFiles';

function indexWith(
  turns: Array<{
    id: string;
    outputs: Array<{ id: string; kind: 'file' | 'image' | 'url'; value: string; title: string }>;
  }>
): TurnOutcomeIndex {
  const all = turns.map((turn, i) => ({
    id: turn.id,
    sessionId: 's1',
    runId: turn.id,
    status: 'complete' as const,
    startedAt: new Date(1_000 + i),
    updatedAt: new Date(2_000 + i),
    outputs: turn.outputs.map((o) => ({ ...o, source: 'structured' as const })),
  }));
  return {
    all,
    byRunId: Object.fromEntries(all.map((t) => [t.id, t])),
    latest: all.at(-1),
  };
}

describe('buildSessionToolWrittenFiles', () => {
  it('groups file/image outputs by turn and skips urls / duplicates', () => {
    const turns = buildSessionToolWrittenFiles(
      indexWith([
        {
          id: 'run-1',
          outputs: [
            { id: 'a', kind: 'file', value: 'a.md', title: 'a.md' },
            { id: 'b', kind: 'url', value: 'https://x.test', title: 'x' },
            { id: 'c', kind: 'file', value: 'a.md', title: 'a.md' },
          ],
        },
        {
          id: 'run-2',
          outputs: [{ id: 'd', kind: 'image', value: 'shot.png', title: 'shot.png' }],
        },
      ])
    );
    expect(turns).toHaveLength(2);
    expect(turns[0]?.files.map((f) => f.path)).toEqual(['a.md']);
    expect(turns[1]?.files.map((f) => f.path)).toEqual(['shot.png']);
    expect(turns[0]?.turnLabel).toBe('Turn 1');
    expect(turns[1]?.turnLabel).toBe('Turn 2');
  });

  it('ignores read-only / empty outcomes', () => {
    expect(buildSessionToolWrittenFiles(indexWith([{ id: 'empty', outputs: [] }]))).toEqual([]);
    expect(buildSessionToolWrittenFiles(null)).toEqual([]);
  });
});
