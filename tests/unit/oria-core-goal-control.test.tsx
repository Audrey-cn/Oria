import type { ComponentProps } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';

import { GoalControl } from '../../src/modules/oria-shell/components/GoalControl';

const activeGoal = {
  sessionId: 'session-1',
  objective: 'ship native goal UI',
  status: 'active' as const,
  turnsUsed: 2,
  maxTurns: 20,
  pausedReason: null,
};

const pausedGoal = {
  sessionId: 'session-1',
  objective: 'ship native goal UI',
  status: 'paused' as const,
  turnsUsed: 2,
  maxTurns: 20,
  pausedReason: 'manual',
};

const renderGoal = async (props: Partial<ComponentProps<typeof GoalControl>>) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let renderer!: RenderedTree;
  await act(async () => {
    renderer = create(
      <GoalControl
        snapshot={null}
        pendingAction={null}
        language="zh"
        disabled={false}
        armed={false}
        onArm={vi.fn()}
        onCancelArm={vi.fn()}
        onSet={vi.fn(async () => '')}
        onPause={vi.fn(async () => true)}
        onResume={vi.fn(async () => true)}
        onClear={vi.fn(async () => true)}
        {...props}
      />
    );
  });
  return renderer;
};

const click = async (renderer: RenderedTree, props: Record<string, unknown>) => {
  await act(async () => {
    renderer.root.findByProps(props).props.onClick();
  });
};

const type = async (renderer: RenderedTree, props: Record<string, unknown>, value: string) => {
  await act(async () => {
    renderer.root.findByProps(props).props.onChange({ target: { value } });
  });
};

describe('GoalControl', () => {
  it('arms the main Hermes Composer instead of opening a goal popover', async () => {
    const onArm = vi.fn();
    const renderer = await renderGoal({ snapshot: null, language: 'en', iconOnly: true, onArm });

    expect(renderer.root.findAllByProps({ 'data-oria-core-goal-control': true })).toHaveLength(0);
    const selector = { 'data-oria-core-goal-trigger': true };
    const trigger = renderer.root.findByProps(selector);
    expect(trigger.props.title).toBe('Goal');
    await click(renderer, selector);
    expect(trigger.props['aria-label']).toBe('Goal');
    expect(trigger.props.title).toBeUndefined();
    await click(renderer, { 'data-oria-core-goal-control': true });

    expect(onArm).toHaveBeenCalledOnce();
    expect(trigger.props.title).toBe('Goal');
    expect(() => renderer.root.findByProps({ 'data-oria-core-goal-input': true })).toThrow();
  });

  it('cancels goal composer arming when the empty goal control is clicked again', async () => {
    const onCancelArm = vi.fn();
    const renderer = await renderGoal({ snapshot: null, language: 'zh', armed: true, onCancelArm });

    await click(renderer, { 'data-oria-core-goal-control': true });

    expect(onCancelArm).toHaveBeenCalledOnce();
    expect(JSON.stringify(renderer.toJSON())).toContain('取消目标模式');
  });

  it('shows the Codex edit dialog copy verbatim (zh)', async () => {
    const renderer = await renderGoal({ snapshot: activeGoal, language: 'zh' });

    await click(renderer, { 'data-oria-core-goal-control': true });

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('编辑目标'); // editDialog.title
    expect(json).toContain('描述你的目标，定义可衡量的成果，以获得最佳效果'); // composer.placeholder.goal
    const dialog = renderer.root.findByProps({ role: 'dialog' });
    expect(dialog.props['aria-label']).toBe('目标'); // editDialog.ariaLabel
    for (const label of ['保存', '取消', '还原']) {
      expect(json).toContain(label);
    }
    expect(renderer.root.findByProps({ 'data-oria-core-goal-revert': true }).props.disabled).toBe(
      true
    ); // draft equals saved objective
  });

  it('shows the Codex edit dialog copy verbatim (en)', async () => {
    const renderer = await renderGoal({ snapshot: activeGoal, language: 'en' });

    const selector = { 'data-oria-core-goal-control': true };
    const trigger = renderer.root.findByProps(selector);
    expect(trigger.props.title).toBe(activeGoal.objective);
    await click(renderer, selector);
    expect(trigger.props['aria-label']).toBe('Goal: ship native goal UI');
    expect(trigger.props.title).toBeUndefined();

    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('Edit goal');
    expect(json).toContain('Describe your goal, define measurable outcomes for best results');
    for (const label of ['Save', 'Cancel', 'Revert']) {
      expect(json).toContain(label);
    }
    await click(renderer, selector);
    expect(trigger.props.title).toBe(activeGoal.objective);
  });

  it('reverts a dirty draft to the saved objective', async () => {
    const renderer = await renderGoal({ snapshot: activeGoal, language: 'zh' });
    await click(renderer, { 'data-oria-core-goal-control': true });

    await type(renderer, { 'data-oria-core-goal-input': true }, 'polish native goal UI');
    expect(renderer.root.findByProps({ 'data-oria-core-goal-revert': true }).props.disabled).toBe(
      false
    );
    await click(renderer, { 'data-oria-core-goal-revert': true });
    expect(renderer.root.findByProps({ 'data-oria-core-goal-input': true }).props.value).toBe(
      'ship native goal UI'
    );
    expect(renderer.root.findByProps({ 'data-oria-core-goal-revert': true }).props.disabled).toBe(
      true
    );
  });

  it('edits an existing Hermes goal through the injected controller', async () => {
    const onSet = vi.fn(async () => 'polish native goal UI');
    const renderer = await renderGoal({ snapshot: activeGoal, language: 'en', onSet });

    await click(renderer, { 'data-oria-core-goal-control': true });
    await type(renderer, { 'data-oria-core-goal-input': true }, 'polish native goal UI');
    await click(renderer, { 'data-oria-core-goal-submit': true });

    expect(onSet).toHaveBeenCalledWith('polish native goal UI');
  });

  it('shows Codex tokenProgress spacing on the goal capsule', async () => {
    const renderer = await renderGoal({ snapshot: activeGoal, language: 'zh' });

    // tokenProgress {used} / {budget}: spaced slash between counters
    const badge = renderer.root.findByProps({ className: 'text-[10px] opacity-70' });
    expect(badge.props.children).toEqual([2, ' / ', 20]);
  });

  it('shows active goal controls with pause and clear actions', async () => {
    const onPause = vi.fn(async () => true);
    const onClear = vi.fn(async () => true);
    const renderer = await renderGoal({
      snapshot: activeGoal,
      language: 'en',
      onPause,
      onClear,
    });

    expect(JSON.stringify(renderer.toJSON())).toContain('ship native goal UI');
    const pause = renderer.root.findByProps({ 'data-oria-core-goal-action': 'pause' });
    expect(pause.props['aria-label']).toBe('Pause goal'); // threadGoal.pauseTooltip
    expect(
      renderer.root.findByProps({ 'data-oria-core-goal-action': 'clear' }).props['aria-label']
    ).toBe('Clear goal'); // threadGoal.clearTooltip
    await click(renderer, { 'data-oria-core-goal-action': 'pause' });
    await click(renderer, { 'data-oria-core-goal-action': 'clear' });

    expect(onPause).toHaveBeenCalledOnce();
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('shows the resume action with the Codex label on a paused goal', async () => {
    const onResume = vi.fn(async () => true);
    const renderer = await renderGoal({ snapshot: pausedGoal, language: 'zh', onResume });

    const resume = renderer.root.findByProps({ 'data-oria-core-goal-action': 'resume' });
    expect(resume.props['aria-label']).toBe('恢复目标'); // threadGoal.resumeTooltip
    expect(resume.props['title']).toBe('恢复目标');
    expect(() => renderer.root.findByProps({ 'data-oria-core-goal-action': 'pause' })).toThrow();
    await click(renderer, { 'data-oria-core-goal-action': 'resume' });
    expect(onResume).toHaveBeenCalledOnce();
  });
});
