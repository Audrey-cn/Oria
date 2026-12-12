import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompanionMissionSnapshot } from '../../electron/shared/companion';
import type { TurnOutcome } from '../../src/entities/run';
import { CompanionMicroPanel } from '../../src/companion/CompanionMicroPanel';
import { useMissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';

const snapshot: CompanionMissionSnapshot = {
  chiefBotAppearance: { name: 'Oria', silhouette: 'paper-boat', accentColor: '#fff' },
  runningCount: 0,
  pendingApprovalCount: 0,
  deliveredCount: 0,
  items: [],
  engineStatus: 'ready',
  activeTargetId: 'chief',
  activeTargetSessionId: 's',
  targets: [
    { id: 'chief', ref: { kind: 'chief' }, name: 'Oria' },
    { id: 'group:room', ref: { kind: 'group', roomId: 'room' }, name: '项目组' },
  ],
};
const bubble = {
  id: 'n',
  text: '把周报里反复出现的事项单独列出来。',
  actionPrompt: '列出连续两周未完成的事项和负责人。',
};
const draw = (props: Partial<Parameters<typeof CompanionMicroPanel>[0]> = {}) => (
  <CompanionMicroPanel snapshot={snapshot} expanded onRestore={vi.fn()} {...props} />
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it('focuses only keyboard openings, preserves a draft, and lets the target menu consume Escape first', () => {
  const onClose = vi.fn();
  const { rerender } = render(draw({ onClose, quickShortcut: null }));
  const field = screen.getByRole('textbox');
  expect(field).not.toHaveFocus();
  const close = screen.getByRole('button', { name: '收起小窗' });
  expect(close.title).toContain('快捷键不可用');
  rerender(draw({ onClose, focusRequest: 1, quickShortcut: 'Alt + Space' }));
  expect(field).toHaveFocus();
  expect(close.title).toContain('Alt + Space');
  fireEvent.change(field, { target: { value: '草稿' } });
  expect(screen.queryByTestId('companion-screen-hint')).not.toBeInTheDocument();
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
  fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
  fireEvent.keyDown(field, { key: 'Escape', keyCode: 229 });
  expect(onClose).not.toHaveBeenCalled();
  const target = screen.getByRole('button', { name: /切换对话对象/ });
  fireEvent.click(target);
  expect(screen.getByRole('listbox')).toHaveFocus();
  rerender(draw({ onClose, focusRequest: 1, snapshot: { ...snapshot } }));
  expect(screen.getByRole('listbox')).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(target).toHaveFocus();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(target, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
  rerender(draw({ expanded: false }));
  rerender(draw({ focusRequest: 2 }));
  expect(field).toHaveFocus();
  expect(field).toHaveValue('草稿');
});
it('shows a readable idea and inserts its real action prompt without submitting or restoring the main window', () => {
  const sendQuickMessageWithContext = vi.fn();
  vi.stubGlobal('electronAPI', {
    companion: { surface: 'companion', sendQuickMessageWithContext },
  });
  const onRestore = vi.fn();
  render(draw({ dreamBubble: bubble, onRestore }));
  expect(screen.getByText(bubble.text)).toBeInTheDocument();
  fireEvent.click(screen.getByText('填入输入框'));
  expect(screen.getByRole('textbox')).toHaveValue(bubble.actionPrompt);
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(screen.queryByText(bubble.text)).not.toBeInTheDocument();
  expect(sendQuickMessageWithContext).not.toHaveBeenCalled();
  expect(onRestore).not.toHaveBeenCalled();
});
it('uses an explicit idea click even with an existing draft and earlier delivery, then restores the delivery', () => {
  const { rerender } = render(draw());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '原来的内容' } });
  const result = {
    ...snapshot,
    deliveredCount: 1,
    items: [{ id: 'output:1', status: 'delivered' as const, title: '报告.md' }],
  };
  rerender(draw({ snapshot: result, dreamBubble: bubble, ideaRequested: true }));
  expect(screen.queryByText('报告.md')).toBeNull();
  fireEvent.click(screen.getByText('追加到草稿'));
  expect(screen.getByRole('textbox')).toHaveValue('原来的内容\n' + bubble.actionPrompt);
  fireEvent.click(screen.getByText('报告.md'));
  expect(screen.getByText('在工作台打开')).toBeInTheDocument();
});
it('does not expose a private idea in a group or while quiet mode is on', () => {
  const { rerender } = render(
    draw({ snapshot: { ...snapshot, activeTargetId: 'group:room' }, dreamBubble: bubble })
  );
  expect(screen.queryByText(bubble.text)).toBeNull();
  rerender(draw({ dreamBubble: bubble }));
  fireEvent.click(screen.getByRole('button', { name: '免打扰' }));
  expect(screen.queryByText(bubble.text)).toBeNull();
});
it('publishes only identified completed outputs and opens the exact path or registered artifact', async () => {
  const onOpenOutput = vi.fn();
  const outcome: TurnOutcome = {
    sessionId: 's',
    id: 'turn-5',
    status: 'complete',
    startedAt: new Date(),
    updatedAt: new Date(),
    outputs: [
      { id: 'a', kind: 'file', title: '周报', value: '/work/周报.md', source: 'structured' },
      { id: 'b', kind: 'file', title: '复制', value: '/work/周报.md', source: 'structured' },
      { id: 'c', kind: 'file', title: '文字提及', value: '/other/假设.md', source: 'legacy-text' },
      { id: 'd', kind: 'code', title: '结果面板', value: 'registry-id', source: 'registry' },
      {
        id: 'e',
        kind: 'file',
        title: '链接',
        value: 'https://example.invalid',
        source: 'structured',
      },
    ],
  };
  const { result, rerender } = renderHook(
    (latestOutcome: TurnOutcome) =>
      useMissionControlState({
        sessionId: 's',
        activity: { open: [], groups: [] },
        approvals: [],
        worktrees: [],
        taskStatuses: {},
        drawerOpen: false,
        language: 'zh',
        onApproval: vi.fn(),
        onInspectSession: vi.fn(),
        onInspectAgent: vi.fn(),
        onOpenOutput,
        latestOutcome,
      }),
    { initialProps: outcome }
  );
  expect(result.current.delivered.map((item) => item.title)).toEqual(['周报.md', '结果面板']);
  for (const item of result.current.delivered) await item.openArtifact?.();
  expect(onOpenOutput.mock.calls).toEqual([
    ['file', '/work/周报.md'],
    ['registry', 'registry-id'],
  ]);
  rerender({ ...outcome, sessionId: 'other' });
  expect(result.current.delivered).toEqual([]);
  rerender({ ...outcome, status: 'running' });
  expect(result.current.delivered).toEqual([]);
});
