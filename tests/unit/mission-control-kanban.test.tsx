import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { useMissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';
import { MissionControlPill } from '../../src/modules/oria-shell/components/MissionControlPill';
import { MissionKanbanDrawer } from '../../src/modules/oria-shell/components/MissionKanbanDrawer';
import type {
  OriaCoreApprovalView,
  OriaCoreSubagentActivityProjection,
} from '../../src/modules/oria-shell/model/types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const empty: OriaCoreSubagentActivityProjection = { open: [], groups: [] };
const approval: OriaCoreApprovalView = {
  approvalId: 'a',
  sessionId: 's',
  command: 'build',
  description: 'Review build',
  choices: ['once', 'deny'],
  createdAt: 1,
  expiresAt: 2,
  status: 'pending',
};
function Fixture({
  active = false,
  review = false,
  language = 'zh',
  onApproval = vi.fn(),
  onInspect = vi.fn(),
}: {
  active?: boolean;
  review?: boolean;
  language?: 'zh' | 'en';
  onApproval?: () => void;
  onInspect?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const activity: OriaCoreSubagentActivityProjection = active
    ? {
        open: [
          { id: '1', displayName: 'Research', status: 'active' },
          { id: '2', displayName: 'Finished', status: 'done' },
        ],
        groups: [],
      }
    : empty;
  const state = useMissionControlState({
    activity,
    approvals: review ? [approval] : [],
    worktrees: [],
    taskStatuses: {},
    drawerOpen: open,
    onApproval,
    onInspectAgent: onInspect,
    onInspectSession: onInspect,
    language,
  });
  return (
    <>
      <MissionControlPill
        state={state}
        language={language}
        open={open}
        onToggle={() => setOpen(!open)}
      />
      <MissionKanbanDrawer state={state} language={language} open={open} />
    </>
  );
}
describe('mission control', () => {
  it('has no presence or polling while idle', () => {
    const getKanbanBoard = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getKanbanBoard, getKanbanStats: vi.fn() } });
    const { container } = render(<Fixture />);
    expect(container).toBeEmptyDOMElement();
    expect(getKanbanBoard).not.toHaveBeenCalled();
  });
  it('opens three columns and invokes approval and inspection', async () => {
    const approve = vi.fn(),
      inspect = vi.fn();
    render(<Fixture active review onApproval={approve} onInspect={inspect} />);
    fireEvent.click(screen.getByRole('button', { name: /子智能体并行/ }));
    expect(screen.getByText('进行中')).toHaveTextContent('进行中 1');
    expect(screen.getByText('待你审批')).toHaveTextContent('待你审批 1');
    expect(screen.getByText('已交付')).toHaveTextContent('已交付 1');
    fireEvent.click(screen.getByText('一键批准'));
    expect(approve).toHaveBeenCalled();
    fireEvent.click(screen.getAllByText('检视')[0]);
    expect(inspect).toHaveBeenCalled();
  });
  it('supports a review-only English pill without internal branding', () => {
    const { container } = render(<Fixture review language="en" />);
    fireEvent.click(screen.getByRole('button', { name: /awaiting review/ }));
    expect(screen.getByText('Needs Review')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Hermes|NewCC/i);
  });
  it('loads the board during agent activity', async () => {
    const getKanbanBoard = vi.fn().mockResolvedValue({
      columns: [
        { name: 'in_progress', tasks: [{ id: 't', title: 'Board task', status: 'in_progress' }] },
      ],
    });
    const getKanbanStats = vi.fn().mockResolvedValue({ byStatus: { in_progress: 1 } });
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getKanbanBoard, getKanbanStats } });
    render(<Fixture active />);
    await waitFor(() => expect(getKanbanBoard).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /子智能体并行/ }));
    expect(await screen.findByText('Board task')).toBeInTheDocument();
  });
});
