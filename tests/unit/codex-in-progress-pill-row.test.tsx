import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CodexInProgressPillRow,
  diffSummaryFromRunBlocks,
  planStepsFromRunBlocks,
} from '../../src/modules/chat-shell/components/CodexInProgressPillRow';
import type { DiffSummary, RunBlock } from '../../src/entities/run';

function block(overrides: Partial<RunBlock>): RunBlock {
  return {
    id: 'block-1',
    kind: 'tool',
    status: 'complete',
    title: 'tool',
    ...overrides,
  };
}

const diff: DiffSummary = {
  fileCount: 1,
  additions: 5,
  deletions: 2,
  hasChanges: true,
  files: [{ path: 'src/a.ts', kind: 'modified', additions: 5, deletions: 2 }],
};

describe('planStepsFromRunBlocks / diffSummaryFromRunBlocks (契约 §6.5 数据提取)', () => {
  const plan = [
    { id: 's1', description: 'a', completed: true },
    { id: 's2', description: 'b', completed: false, inProgress: true },
  ];

  it('takes the last block carrying steps', () => {
    const blocks = [
      block({ id: 'first', steps: [{ id: 'x', description: '老计划', completed: false }] }),
      block({ id: 'last', steps: plan }),
    ];
    expect(planStepsFromRunBlocks(blocks)).toBe(plan);
  });

  it('returns [] when no block carries steps (宿主未发 plan → 缺口标注)', () => {
    expect(planStepsFromRunBlocks([block({})])).toEqual([]);
  });

  it('takes the last diff with hasChanges and ignores stale ones', () => {
    const stale: DiffSummary = { ...diff, files: [{ path: 'stale.ts', kind: 'added' }] };
    const blocks = [
      block({ id: 'a', diffSummary: { ...diff, hasChanges: true } }),
      block({
        id: 'b',
        diffSummary: { fileCount: 0, additions: 0, deletions: 0, hasChanges: false, files: [] },
      }),
      block({ id: 'c', diffSummary: stale }),
    ];
    expect(diffSummaryFromRunBlocks(blocks)).toBe(stale);
  });
});

describe('CodexInProgressPillRow (Ma 固定内容行锚点)', () => {
  it('renders nothing when neither plan steps nor a live diff exist (渲染门)', () => {
    const html = renderToStaticMarkup(<CodexInProgressPillRow runBlocks={[]} language="zh" />);
    expect(html).toBe('');
  });

  it('renders the fixed-content row geometry verbatim (契约 §6.3/§6.4)', () => {
    const blocks = [
      block({ steps: [{ id: 's1', description: '执行', completed: false, inProgress: true }] }),
    ];
    const html = renderToStaticMarkup(<CodexInProgressPillRow runBlocks={blocks} language="zh" />);
    expect(html).toContain('data-in-progress-fixed-content');
    expect(html).toContain('relative h-8');
    expect(html).toContain(
      'absolute inset-x-0 bottom-1 flex min-h-7 items-center justify-center gap-2 pb-1'
    );
  });

  it('renders only the plan pill when no diff exists (no leading `·`)', () => {
    const blocks = [block({ steps: [{ id: 's1', description: '执行', completed: false }] })];
    const html = renderToStaticMarkup(<CodexInProgressPillRow runBlocks={blocks} language="zh" />);
    expect(html).toContain('第 1 / 1 步');
    expect(html).not.toContain('·');
    expect(html).not.toContain('文件已更改');
  });

  it('renders plan + diff pills with the `·` separator when both exist (Ma 逐字)', () => {
    const blocks = [
      block({ id: 'plan', steps: [{ id: 's1', description: '执行', completed: false }] }),
      block({ id: 'diff', diffSummary: diff }),
    ];
    const html = renderToStaticMarkup(<CodexInProgressPillRow runBlocks={blocks} language="zh" />);
    expect(html).toContain('第 1 / 1 步');
    expect(html).toContain('·');
    expect(html).toContain('1 个文件已更改');
    expect(html).toContain('data-diff-stat-badge');
  });

  it('renders only the diff pill when no plan exists (no separator)', () => {
    const blocks = [block({ id: 'diff', diffSummary: diff })];
    const html = renderToStaticMarkup(<CodexInProgressPillRow runBlocks={blocks} language="zh" />);
    expect(html).not.toContain('·');
    expect(html).toContain('1 个文件已更改');
  });

  it('applies the 150ms donut mount delay when delayMount (Ma Ia=0.15)', () => {
    const blocks = [block({ steps: [{ id: 's1', description: '执行', completed: false }] })];
    const html = renderToStaticMarkup(
      <CodexInProgressPillRow runBlocks={blocks} language="zh" delayMount />
    );
    expect(html).toContain('animation-delay:150ms');
  });
});
