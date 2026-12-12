import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LaunchTaskDraftNotice, mergeLaunchTaskDraft } from './LaunchTaskDraftNotice';
import { oriaStarterRoutines } from '../lib/oriaStarterRoutines';

afterEach(() => cleanup());

const dailyBrief = oriaStarterRoutines.find((routine) => routine.id === 'daily-brief');
const topicRadar = oriaStarterRoutines.find((routine) => routine.id === 'deep-research');

function noop() {
  /* no-op for render-only assertions */
}

describe('mergeLaunchTaskDraft', () => {
  it('keeps original text and appends the prompt without duplicates', () => {
    const current = '我的草稿';
    const prompt = dailyBrief!.zhPrompt;
    const merged = mergeLaunchTaskDraft(current, prompt);
    expect(merged).toContain('我的草稿');
    expect(merged).toContain(prompt);
    expect(mergeLaunchTaskDraft(merged, prompt)).toBe(merged);
  });

  it('returns the prompt when the draft is empty and the draft when the prompt is empty', () => {
    const prompt = dailyBrief!.enPrompt;
    expect(mergeLaunchTaskDraft('', prompt)).toBe(prompt);
    expect(mergeLaunchTaskDraft('keep me', '')).toBe('keep me');
    expect(mergeLaunchTaskDraft('keep me', '   ')).toBe('keep me');
  });

  it('does not duplicate a prompt that is already inside a longer draft', () => {
    const prompt = topicRadar!.zhPrompt;
    const current = `开头说明\n${prompt}\n结尾说明`;
    expect(mergeLaunchTaskDraft(current, prompt)).toBe(current);
    expect(mergeLaunchTaskDraft(current, ` ${prompt} `)).toBe(current);
  });
});

describe('LaunchTaskDraftNotice', () => {
  it('shows the matched starter routine label for a zh prompt inside the draft', () => {
    const onAppend = vi.fn();
    const onKeep = vi.fn();
    const draft = `请帮我处理\n${dailyBrief!.zhPrompt}\n另外补充一点`;
    const { container } = render(
      <LaunchTaskDraftNotice language="zh" draft={draft} onAppend={onAppend} onKeep={onKeep} />
    );
    expect(screen.getByText('每日早报巡检 · 草稿，未开启')).toBeTruthy();
    expect(container.querySelector('[data-routine-id="daily-brief"]')).toBeTruthy();
    expect(onAppend).not.toHaveBeenCalled();
    expect(onKeep).not.toHaveBeenCalled();
  });

  it('matches the en prompt of the same routine and renders English copy', () => {
    render(
      <LaunchTaskDraftNotice
        language="en"
        draft={dailyBrief!.enPrompt}
        onAppend={noop}
        onKeep={noop}
      />
    );
    expect(screen.getByText('Daily Morning Brief · draft, not enabled')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Append to draft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep original' })).toBeNull();
  });

  it('hides itself for an empty draft or a draft that matches no routine prompt', () => {
    const { container: empty } = render(
      <LaunchTaskDraftNotice language="zh" draft="" onAppend={noop} onKeep={noop} />
    );
    expect(empty.querySelector('.launch-task-draft-notice')).toBeNull();

    const { container: unrelated } = render(
      <LaunchTaskDraftNotice
        language="zh"
        draft="聊聊今晚吃什么，别的话题都不重要"
        onAppend={noop}
        onKeep={noop}
      />
    );
    expect(unrelated.querySelector('.launch-task-draft-notice')).toBeNull();
  });

  it('shows the parent-supplied conflict even when the draft matches nothing', () => {
    const onAppend = vi.fn();
    const onKeep = vi.fn();
    render(
      <LaunchTaskDraftNotice
        language="zh"
        draft="完全无关的草稿"
        conflict={{ routineId: topicRadar!.id, prompt: topicRadar!.zhPrompt }}
        onAppend={onAppend}
        onKeep={onKeep}
      />
    );
    expect(screen.getByText('周期主题追踪 · 草稿，未开启')).toBeTruthy();
    expect(screen.getByText('你已经有一份草稿。要把这个任务加到末尾吗？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '追加到草稿' }));
    expect(onAppend).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '保留原稿' }));
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it('exposes accessible names and never auto-appends on its own', () => {
    const onAppend = vi.fn();
    const draft = dailyBrief!.zhPrompt;
    const { container } = render(
      <LaunchTaskDraftNotice language="zh" draft={draft} onAppend={onAppend} onKeep={noop} />
    );
    const region = container.querySelector('.launch-task-draft-notice');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(screen.queryByRole('button', { name: '追加到草稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保留原稿' })).toBeNull();
    expect(onAppend).not.toHaveBeenCalled();
  });
});
