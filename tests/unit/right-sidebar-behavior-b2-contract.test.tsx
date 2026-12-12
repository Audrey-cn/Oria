import { readFileSync } from 'node:fs';
import { act, renderHook } from '@testing-library/react';
import { useOriaCoreRightPanel } from '../../src/modules/oria-shell/hooks/useOriaCoreRightPanel';
import { describe, expect, it } from 'vitest';

import {
  closeOriaCoreSubagentActivity,
  emptyOriaCoreSubagentActivityProjection,
  projectOriaCoreSubagentActivity,
  shouldAutoOpenSubagentsPanel,
} from '../../src/modules/oria-shell/model/projectOriaCoreSubagentActivity';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';

function event(type: string, payload: Record<string, unknown>): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt: 1, type, payload, session_id: 'session-1' };
}

function startEvent(id: string): OriaCoreHostEventView {
  return event('subagent.start', { subagent_id: id, task_index: 0, text: `Run ${id}` });
}

describe('right-sidebar b2（Round 5）契约 · shouldAutoOpenSubagentsPanel（B3-1 跃迁判定）', () => {
  it('空→非空 且面板关闭：唯一自动打开组合', () => {
    expect(shouldAutoOpenSubagentsPanel(0, 1, false)).toBe(true);
    expect(shouldAutoOpenSubagentsPanel(0, 3, false)).toBe(true);
  });

  it('面板已开：空→非空 不触发', () => {
    expect(shouldAutoOpenSubagentsPanel(0, 1, true)).toBe(false);
    expect(shouldAutoOpenSubagentsPanel(0, 3, true)).toBe(false);
  });

  it('非空期间的任何变化不触发（用户手动关闭后不被抢夺）', () => {
    expect(shouldAutoOpenSubagentsPanel(1, 2, false)).toBe(false);
    expect(shouldAutoOpenSubagentsPanel(1, 1, false)).toBe(false);
    expect(shouldAutoOpenSubagentsPanel(2, 1, false)).toBe(false);
  });

  it('空→空 不触发', () => {
    expect(shouldAutoOpenSubagentsPanel(0, 0, false)).toBe(false);
    expect(shouldAutoOpenSubagentsPanel(0, 0, true)).toBe(false);
  });
});

describe('right-sidebar b2 契约 · 真实事件链（projectOriaCoreSubagentActivity + 跃迁判定）', () => {
  it('subagent.start → open 空→非空 → 自动打开；thinking 更新不重复触发', () => {
    let state = emptyOriaCoreSubagentActivityProjection();
    state = projectOriaCoreSubagentActivity(state, startEvent('sub-1'));
    expect(state.open).toHaveLength(1);
    let previous = 0;
    expect(shouldAutoOpenSubagentsPanel(previous, state.open.length, false)).toBe(true);
    previous = state.open.length;
    state = projectOriaCoreSubagentActivity(
      state,
      event('subagent.thinking', { subagent_id: 'sub-1' })
    );
    expect(state.open).toHaveLength(1);
    expect(shouldAutoOpenSubagentsPanel(previous, state.open.length, false)).toBe(false);
  });

  it('批内清空（message 收口）后再次 0→非空：重新触发', () => {
    let state = emptyOriaCoreSubagentActivityProjection();
    state = projectOriaCoreSubagentActivity(state, startEvent('sub-1'));
    state = closeOriaCoreSubagentActivity(state, 'msg-1');
    expect(state.open).toHaveLength(0);
    let previous = 0;
    state = projectOriaCoreSubagentActivity(state, startEvent('sub-2'));
    expect(state.open).toHaveLength(1);
    expect(shouldAutoOpenSubagentsPanel(previous, state.open.length, false)).toBe(true);
  });

  it('面板已开 + 批内更新：全程不触发', () => {
    let state = emptyOriaCoreSubagentActivityProjection();
    state = projectOriaCoreSubagentActivity(state, startEvent('sub-1'));
    expect(shouldAutoOpenSubagentsPanel(0, state.open.length, true)).toBe(false);
    state = projectOriaCoreSubagentActivity(
      state,
      event('subagent.thinking', { subagent_id: 'sub-1' })
    );
    expect(shouldAutoOpenSubagentsPanel(1, state.open.length, true)).toBe(false);
  });

  it('subagent.text 不改变 open：无跃迁', () => {
    let state = emptyOriaCoreSubagentActivityProjection();
    state = projectOriaCoreSubagentActivity(state, startEvent('sub-1'));
    const before = state.open.length;
    state = projectOriaCoreSubagentActivity(
      state,
      event('subagent.text', { subagent_id: 'sub-1' })
    );
    expect(state.open).toHaveLength(before);
    expect(shouldAutoOpenSubagentsPanel(before, state.open.length, false)).toBe(false);
  });
});

describe('right-sidebar b2 契约 · 静态断言（OriaCoreChatShell 逐字落点）', () => {
  const shell = readFileSync('src/modules/oria-shell/components/OriaCoreChatShell.tsx', 'utf8');

  it('closes the extracted right-panel hook without recursion and resets full-width state', () => {
    const { result, unmount } = renderHook(() => useOriaCoreRightPanel());
    act(() => {
      result.current.setIsRightPanelOpen(true);
      result.current.toggleRightPanelFullWidth();
    });
    expect(result.current.isRightPanelOpen).toBe(true);
    expect(result.current.isRightPanelFullWidth).toBe(true);
    act(() => result.current.closeRightPanel());
    expect(result.current.isRightPanelOpen).toBe(false);
    expect(result.current.isRightPanelFullWidth).toBe(false);
    act(() => result.current.handleToggleWorkspace());
    expect(result.current.isRightPanelOpen).toBe(true);
    expect(result.current.isRightPanelFullWidth).toBe(false);
    unmount();
  });

  it('restores the persisted open state across remounts (reload / view switch)', () => {
    window.localStorage.setItem('new-cc:right-panel-open:v1', 'true');
    const first = renderHook(() => useOriaCoreRightPanel());
    expect(first.result.current.isRightPanelOpen).toBe(true);
    act(() => first.result.current.closeRightPanel());
    expect(window.localStorage.getItem('new-cc:right-panel-open:v1')).toBe('false');
    first.unmount();
    const second = renderHook(() => useOriaCoreRightPanel());
    expect(second.result.current.isRightPanelOpen).toBe(false);
    act(() => second.result.current.handleToggleWorkspace());
    expect(window.localStorage.getItem('new-cc:right-panel-open:v1')).toBe('true');
    second.unmount();
    window.localStorage.removeItem('new-cc:right-panel-open:v1');
  });

  it('自动打开链路已移除：subagents 不再作为标签页自动打开', () => {
    // digest/subagents 已从右侧边栏标签系统移除，自动打开链路不再存在
    expect(shell).not.toContain('desktopEnsureSubagentsTab();');
    expect(shell).not.toContain('shouldAutoOpenSubagentsPanel');
  });

  it('自动打开链路已移除：行为契约注释随之退役（勘误三）', () => {
    // 链路删除后，「openSubagentsPanel 仅用户点击/路由恢复两源」的如实标注
    // 不再有锚定对象，随死代码一并清除。
    expect(shell).not.toContain('openSubagentsPanel 仅用户点击/路由恢复两源');
    expect(shell).not.toContain('previousSubagentOpenCountRef');
  });
});

describe('Workbench single right-panel chrome', () => {
  it('removes the radar surface and content pushback', () => {
    const frame = readFileSync(
      'src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx',
      'utf8'
    );
    const shell = readFileSync('src/modules/oria-shell/components/OriaCoreChatShell.tsx', 'utf8');
    expect(frame).not.toContain('<CodexProgressDock');
    expect(frame).not.toContain('<CodexProgressPopover');
    expect(shell).not.toContain('resolveSummaryPanelContentInset(');
    expect(shell).toContain('runningProcessCount={runningProcesses.length}');
  });
});
