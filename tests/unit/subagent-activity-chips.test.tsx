import { act, create, type RenderedTree } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';

import {
  SubagentActivityChips,
  subagentActivityCopy,
  subagentActivityGroupLabel,
  type SubagentActivityChipGroup,
} from '../../src/modules/chat-shell/components/SubagentActivityChips';

function renderChips(
  groups: SubagentActivityChipGroup[],
  language: 'zh' | 'en' = 'zh',
  onOpenSubagent?: (id: string, displayName: string) => void
): { renderer: RenderedTree; serialized: string } {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      <SubagentActivityChips groups={groups} language={language} onOpenSubagent={onOpenSubagent} />
    );
  });
  return { renderer: renderer!, serialized: JSON.stringify(renderer!.toJSON()) };
}

describe('subagentActivityGroupLabel (Codex status-label mirror)', () => {
  it.each([
    ['error', '失败'],
    ['timeout', '超时'],
  ] as const)('shows %s as a terminal group that needs attention', (status, label) => {
    const { serialized } = renderChips([{ items: [{ id: 'a', displayName: 'Worker', status }] }]);
    expect(serialized).toContain(label);
    expect(serialized).toContain('"data-subagent-activity-status":"needs-attention"');
  });

  it('uses interrupted when any doc was interrupted', () => {
    const copy = subagentActivityCopy.zh;
    const label = subagentActivityGroupLabel(
      [
        { id: 'a', displayName: 'A', status: 'done' },
        { id: 'b', displayName: 'B', status: 'interrupted' },
      ],
      copy
    );
    expect(label).toBe('已中断');
  });

  it('uses updated when any doc reports an update and none was interrupted', () => {
    const copy = subagentActivityCopy.zh;
    const label = subagentActivityGroupLabel(
      [
        { id: 'a', displayName: 'A', status: 'done' },
        { id: 'b', displayName: 'B', status: 'updated' },
      ],
      copy
    );
    expect(label).toBe('已更新');
  });

  it('uses finished when every doc is done', () => {
    const copy = subagentActivityCopy.en;
    const label = subagentActivityGroupLabel(
      [
        { id: 'a', displayName: 'A', status: 'done' },
        { id: 'b', displayName: 'B', status: 'done' },
      ],
      copy
    );
    expect(label).toBe('finished');
  });

  it('uses startedWorking when a doc is still active', () => {
    const copy = subagentActivityCopy.en;
    const label = subagentActivityGroupLabel(
      [{ id: 'a', displayName: 'A', status: 'active' }],
      copy
    );
    expect(label).toBe('started working');
  });
});

describe('SubagentActivityChips', () => {
  it('renders chips with names and a trailing group status label (zh)', () => {
    const { serialized } = renderChips([
      {
        items: [
          { id: 'sub-1', displayName: 'Fixtured worker', status: 'active' },
          { id: 'sub-2', displayName: 'Reviewing agent', status: 'updated' },
        ],
      },
    ]);
    expect(serialized).toContain('Fixtured worker');
    expect(serialized).toContain('Reviewing agent');
    expect(serialized).toContain('已更新');
  });

  it('renders the Chinese finished label for an all-done group', () => {
    const { serialized } = renderChips([
      {
        items: [
          { id: 'sub-1', displayName: 'Worker', status: 'done' },
          { id: 'sub-2', displayName: 'Reviewer', status: 'done' },
        ],
      },
    ]);
    expect(serialized).toContain('已完成');
  });

  it('compacts chips beyond three with the overflow label', () => {
    const { serialized } = renderChips([
      {
        items: [
          { id: 'a', displayName: 'A', status: 'active' },
          { id: 'b', displayName: 'B', status: 'active' },
          { id: 'c', displayName: 'C', status: 'active' },
          { id: 'd', displayName: 'D', status: 'active' },
          { id: 'e', displayName: 'E', status: 'active' },
        ],
      },
    ]);
    expect(serialized).toContain('及其他 2 个子智能体');
    expect(serialized).toContain('"data-subagent-activity-chip":"a"');
    expect(serialized).not.toContain('"data-subagent-activity-chip":"d"');
  });

  it('surfaces a late failure and lets the user reach every remaining branch', () => {
    const open = vi.fn();
    const { renderer } = renderChips(
      [
        {
          items: [
            { id: 'one', displayName: 'One', status: 'done' },
            { id: 'two', displayName: 'Two', status: 'active' },
            { id: 'three', displayName: 'Three', status: 'active' },
            { id: 'four', displayName: 'Four', status: 'error' },
          ],
        },
      ],
      'en',
      open
    );
    const chips = () =>
      renderer.root.findAll(
        (node) => node.type === 'button' && Boolean(node.props['data-subagent-activity-chip'])
      );
    expect(chips().map((node) => node.props['data-subagent-activity-chip'])).toEqual([
      'four',
      'two',
      'three',
    ]);
    act(() => chips()[0].props.onClick());
    expect(open).toHaveBeenCalledWith('four', 'Four');
    act(() => renderer.root.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(chips()).toHaveLength(4);
  });

  it('falls back to the default name when displayName is empty', () => {
    const zh = renderChips([{ items: [{ id: 'sub-1', displayName: '', status: 'active' }] }]);
    expect(zh.serialized).toContain('智能体');
    const en = renderChips([{ items: [{ id: 'sub-1', displayName: '', status: 'active' }] }], 'en');
    expect(en.serialized).toContain('Agent');
  });

  it('renders English copy and statuses', () => {
    const { serialized } = renderChips(
      [
        {
          items: [
            { id: 'sub-1', displayName: 'Worker', status: 'active' },
            { id: 'sub-2', displayName: 'Reviewer', status: 'done' },
          ],
        },
      ],
      'en'
    );
    expect(serialized).toContain('started working');
  });

  it('invokes onOpenSubagent with the id and resolved name on chip click', () => {
    const onOpenSubagent = vi.fn();
    const { renderer } = renderChips(
      [{ items: [{ id: 'sub-1', displayName: '', status: 'active' }] }],
      'zh',
      onOpenSubagent
    );
    const chip = renderer.root.findByProps({ 'data-subagent-activity-chip': 'sub-1' });
    expect(chip.props['aria-label']).toBe('打开子智能体 智能体');
    act(() => chip.props.onClick());
    expect(onOpenSubagent).toHaveBeenCalledWith('sub-1', '智能体');
  });

  it.each([
    '{"python_latest":"3.15.2","node_latest":"24"}',
    '[{"tool":"shell","args":["-lc"]}]',
    '/Users/dev/project/scripts/run.py',
    'x'.repeat(41),
  ])('never surfaces a dump-like displayName as a chip name: %s', (displayName) => {
    const { serialized } = renderChips([{ items: [{ id: 'sub-1', displayName, status: 'done' }] }]);
    expect(serialized).toContain('子代理 #1');
    expect(serialized).not.toContain(displayName);
  });

  it('falls back to an English indexed name for raw JSON', () => {
    const { serialized } = renderChips(
      [{ items: [{ id: 'sub-1', displayName: '{"python_latest":"3.15.2"}', status: 'done' }] }],
      'en'
    );
    expect(serialized).toContain('Subagent #1');
    expect(serialized).not.toContain('python_latest');
  });

  it('uses the 1-based index within the group and keeps clean names', () => {
    const { serialized } = renderChips([
      {
        items: [
          { id: 'sub-1', displayName: 'Fixtured worker', status: 'done' },
          { id: 'sub-2', displayName: '{"raw":"dump"}', status: 'done' },
        ],
      },
    ]);
    expect(serialized).toContain('Fixtured worker');
    expect(serialized).toContain('子代理 #2');
  });

  it('passes the sanitized name to onOpenSubagent', () => {
    const onOpenSubagent = vi.fn();
    const { renderer } = renderChips(
      [{ items: [{ id: 'sub-1', displayName: '{"python_latest":"3.15.2"}', status: 'done' }] }],
      'zh',
      onOpenSubagent
    );
    const chip = renderer.root.findByProps({ 'data-subagent-activity-chip': 'sub-1' });
    expect(chip.props['aria-label']).toBe('打开子智能体 子代理 #1');
    act(() => chip.props.onClick());
    expect(onOpenSubagent).toHaveBeenCalledWith('sub-1', '子代理 #1');
  });

  it('renders plain spans without a click handler or open label when onOpenSubagent is omitted', () => {
    const { renderer, serialized } = renderChips([
      { items: [{ id: 'sub-1', displayName: 'Worker', status: 'active' }] },
    ]);
    expect(serialized).toContain('"data-subagent-activity-chip":"sub-1"');
    expect(serialized).not.toContain('打开子智能体');
    const chip = renderer.root.findByProps({ 'data-subagent-activity-chip': 'sub-1' });
    expect(chip.props.onClick).toBeUndefined();
  });
});
