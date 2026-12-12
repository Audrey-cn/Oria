import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CompanionMissionStrip } from '../../src/companion/CompanionMissionStrip';
import { useCompanionBridge } from '../../src/modules/oria-shell/hooks/useCompanionBridge';
import { useOriaCorePromptResponses } from '../../src/modules/oria-shell/hooks/useOriaCorePromptActions';
import { MissionKanbanDrawer } from '../../src/modules/oria-shell/components/MissionKanbanDrawer';
import type { MissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';
import type {
  CompanionMissionSnapshot,
  CompanionMissionItem,
  CompanionMissionRequest,
} from '../../electron/shared/companion';

const approval: CompanionMissionItem = {
  id: 'approval:request',
  sessionId: 'thread-1',
  approvalId: 'request',
  status: 'pending-approval',
  title: 'Write file',
  detail: 'notes.md',
  decisions: ['approve'],
  restoreMode: 'workbench',
};
const delivery: CompanionMissionItem = {
  id: 'agent:1',
  sessionId: 'thread-1',
  title: 'Report',
  detail: 'Findings',
  status: 'delivered',
  restoreMode: 'workbench',
};

function state(...items: CompanionMissionItem[]): CompanionMissionSnapshot {
  return {
    items,
    runningCount: 0,
    pendingApprovalCount: items.filter((item) => item.status === 'pending-approval').length,
    deliveredCount: items.filter((item) => item.status === 'delivered').length,
    chiefBotAppearance: { silhouette: 'luma', accentColor: '#fff', name: 'Nova' },
  };
}

function quick() {
  const approvalAction = vi.fn();
  vi.stubGlobal('electronAPI', { companion: { surface: 'companion', approvalAction } });
  return approvalAction;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

it('pins only the first approval, collapses on Esc and disables missing decisions', () => {
  const { rerender } = render(
    <CompanionMissionStrip expanded snapshot={state(delivery, approval)} />
  );
  expect(screen.queryByText('Report')).toBeNull();
  const toggle = screen.getByRole('button', { name: /Write file/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  expect(screen.getByText(/notes.md/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '拒绝' })).toBeNull();
  expect(
    fireEvent.keyDown(screen.getByRole('button', { name: '仅允许这次' }), { key: 'Escape' })
  ).toBe(false);
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  rerender(
    <CompanionMissionStrip expanded snapshot={state({ ...approval, decisions: undefined })} />
  );
  expect(screen.queryByRole('button', { name: '仅允许这次' })).toBeNull();
  expect(screen.getByRole('button', { name: '细看' })).toBeEnabled();
  rerender(<CompanionMissionStrip expanded={false} snapshot={state(approval)} />);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

it('keeps one in-flight decision even when the snapshot disappears before acknowledgement', async () => {
  let complete!: (outcome: string) => void;
  const submit = quick().mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const { rerender } = render(<CompanionMissionStrip snapshot={state(approval)} />);
  fireEvent.click(screen.getByText('Write file'));
  const allow = screen.getByRole('button', { name: '仅允许这次' });
  fireEvent.click(allow);
  fireEvent.click(allow);
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    action: 'approve',
    itemId: approval.id,
    approvalId: 'request',
    sessionId: 'thread-1',
  });
  expect(allow).toBeDisabled();
  rerender(<CompanionMissionStrip snapshot={state()} />);
  expect(screen.getByText('处理中…')).toBeVisible();
  await act(async () => complete('succeeded'));
  expect(screen.getByText(/已允许这次/)).toBeVisible();
  rerender(<CompanionMissionStrip snapshot={state(approval, delivery)} />);
  fireEvent.click(screen.getByRole('button', { name: '关闭回执' }));
  expect(screen.getByText('Report')).toBeVisible();
  expect(screen.queryByText('Write file')).toBeNull();
});

it('allows an explicit retry after a failed response and treats ambiguous submission as read-only', async () => {
  const submit = quick()
    .mockRejectedValueOnce(new Error('closed'))
    .mockResolvedValueOnce('unknown');
  render(<CompanionMissionStrip snapshot={state(approval)} />);
  fireEvent.click(screen.getByText('Write file'));
  const allow = screen.getByRole('button', { name: '仅允许这次' });
  fireEvent.click(allow);
  expect(await screen.findByRole('alert')).toHaveTextContent('提交失败');
  expect(allow).toBeEnabled();
  fireEvent.click(allow);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未收到回执'));
  expect(allow).toBeDisabled();
  expect(screen.getByRole('button', { name: '细看' })).toBeEnabled();
  expect(submit).toHaveBeenCalledTimes(2);
});

it('keys dismissals and navigation by session and delivery ID, independent of title or digest', async () => {
  const submit = quick().mockResolvedValue('stale');
  const snapshot = { ...state(delivery), heartbeatDigest: { title: 'Report', count: 1 } };
  const { unmount } = render(<CompanionMissionStrip snapshot={snapshot} />);
  expect(screen.getAllByText('Report')).toHaveLength(1);
  fireEvent.click(screen.getByText('Report'));
  expect(screen.getByText(/Findings/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '打开任务' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('无法定位');
  expect(submit).toHaveBeenCalledWith({
    action: 'inspect',
    itemId: 'agent:1',
    sessionId: 'thread-1',
  });
  fireEvent.click(screen.getByRole('button', { name: '关闭摘要' }));
  unmount();
  const { rerender } = render(<CompanionMissionStrip snapshot={snapshot} />);
  expect(screen.queryByText('Report')).toBeNull();
  rerender(<CompanionMissionStrip snapshot={state({ ...delivery, sessionId: 'thread-2' })} />);
  expect(screen.getByText('Report')).toBeVisible();
});

it('only invokes the matching task after a claim, with no fallback to a different conversation', async () => {
  let listener!: (request: CompanionMissionRequest) => void;
  const ack = vi.fn().mockResolvedValue(true);
  const update = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', {
    companion: {
      surface: 'main',
      onGenieCollapse: () => () => {},
      onHomeDive: () => () => {},
      onApprovalAction: (fn: typeof listener) => {
        listener = fn;
        return () => {};
      },
      ackMissionAction: ack,
      updateMissionState: update,
    },
  });
  const inspect = vi.fn();
  const mission = {
    inProgress: [],
    needsReview: [],
    delivered: [{ ...delivery, kind: 'agent', summary: 'Findings', inspect }],
  } as unknown as MissionControlState;
  renderHook(() => useCompanionBridge(mission, true, true));
  expect(update.mock.calls[0][0].items).toContainEqual(
    expect.objectContaining({ id: 'agent:1', sessionId: 'thread-1', restoreMode: 'workbench' })
  );
  expect(update.mock.calls[0][0].heartbeatDigest).toBeUndefined();
  listener({ action: 'inspect', requestId: 'wrong', itemId: 'agent:1', sessionId: 'thread-2' });
  await waitFor(() => expect(ack).toHaveBeenCalledWith('wrong', 'stale'));
  ack.mockResolvedValueOnce(false);
  await act(async () =>
    listener({ action: 'inspect', requestId: 'late', itemId: 'agent:1', sessionId: 'thread-1' })
  );
  expect(inspect).not.toHaveBeenCalled();
  listener({ action: 'inspect', requestId: 'ok', itemId: 'agent:1', sessionId: 'thread-1' });
  await waitFor(() => expect(ack).toHaveBeenCalledWith('ok', 'succeeded'));
  expect(inspect).toHaveBeenCalledOnce();
});

it('falls back to the verified source if a linked artifact is no longer available', async () => {
  let listener!: (request: CompanionMissionRequest) => void;
  const ack = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('electronAPI', {
    companion: {
      surface: 'main',
      onGenieCollapse: () => () => {},
      onHomeDive: () => () => {},
      onApprovalAction: (fn: typeof listener) => {
        listener = fn;
        return () => {};
      },
      ackMissionAction: ack,
      updateMissionState: vi.fn().mockResolvedValue(undefined),
    },
  });
  const inspect = vi.fn();
  const openArtifact = vi.fn().mockRejectedValue(new Error('moved'));
  const mission = {
    inProgress: [],
    needsReview: [],
    delivered: [{ ...delivery, kind: 'agent', openArtifact, inspect }],
  } as unknown as MissionControlState;
  renderHook(() => useCompanionBridge(mission, true, true));
  listener({ action: 'inspect', requestId: 'fallback', itemId: 'agent:1', sessionId: 'thread-1' });
  await waitFor(() => expect(ack).toHaveBeenCalledWith('fallback', 'succeeded'));
  expect(openArtifact).toHaveBeenCalledOnce();
  expect(inspect).toHaveBeenCalledOnce();
});

it('focuses the requested Kanban card even when another task has the same name', () => {
  const state = {
    isVisible: true,
    inProgress: [],
    needsReview: [],
    delivered: [
      { id: 'kanban:1', title: 'Report', kind: 'kanban', summary: 'First' },
      { id: 'kanban:2', title: 'Report', kind: 'kanban', summary: 'Second' },
    ],
  } as unknown as MissionControlState;
  render(<MissionKanbanDrawer state={state} open language="en" focus={{ id: 'kanban:2' }} />);
  expect(screen.getByText('Second').closest('article')).toHaveFocus();
});

it('checks the actual workbench resolution, including stale and mismatched replies', async () => {
  const rpc = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ resolved: 0, approvalId: 'r', choice: 'once' })
    .mockResolvedValueOnce({ resolved: 1, approvalId: 'other', choice: 'once' })
    .mockResolvedValueOnce({ resolved: 1, approvalId: 'r', choice: 'once' });
  vi.stubGlobal('electronAPI', { oriaCore: { respondApproval: rpc } });
  const refresh = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    useOriaCorePromptResponses(
      {
        approvalsBySessionRef: { current: {} },
        setProjection: vi.fn(),
      },
      refresh
    )
  );
  const review = {
    sessionId: 'thread',
    approvalId: 'r',
    status: 'pending' as const,
    createdAt: 1,
    expiresAt: Date.now() + 60_000,
    command: 'list',
    description: 'list',
    choices: ['once' as const],
  };
  const respond = result.current.respondApprovalChecked;
  await expect(respond(review, 'deny')).resolves.toBe('stale');
  const first = respond(review, 'once');
  await expect(respond(review, 'once')).resolves.toBe('busy');
  await expect(first).resolves.toBe('failed');
  await expect(respond(review, 'once')).resolves.toBe('stale');
  await expect(respond(review, 'once')).resolves.toBe('stale');
  await expect(respond(review, 'once')).resolves.toBe('succeeded');
  expect(rpc).toHaveBeenCalledTimes(4);
  expect(refresh).toHaveBeenCalledTimes(2);
});
