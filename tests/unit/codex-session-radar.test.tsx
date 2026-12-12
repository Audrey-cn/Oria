import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import { CodexProgressPopover } from '../../src/widgets/codex-shell/ui/CodexProgressPopover';
import { countSessionRadarActivity } from '../../src/widgets/codex-shell/model/summary-panel-state';
import { useOriaCoreThreadHeader } from '../../src/modules/oria-shell/hooks/useOriaCoreThreadHeader';
import { buildOriaCoreSubagentSummaries } from '../../src/modules/oria-shell/model/oriaCoreSubagentSummaries';
import { buildOriaCoreSessionRadarEvents } from '../../src/modules/oria-shell/model/oriaCoreSessionRadar';
import type { AgentRunEvent } from '../../src/entities/run';

vi.mock('../../src/shared/hooks', () => ({ useInbox: () => ({ items: [], unreadCount: 0 }) }));
vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
}));
const headerProps: ComponentProps<typeof CodexHeader> = {
  title: 'Workbench',
  language: 'en',
  activityCount: 99,
  activityStatus: 'running',
  isWorkspaceOpen: false,
  isProgressOpen: false,
  activeView: null,
  isSidebarOpen: true,
  threadId: 's',
  onToggleSidebar: vi.fn(),
  onToggleProgress: vi.fn(),
};
const digest = {
  tone: 'idle' as const,
  title: 'Idle',
  highlights: [],
  hiddenCount: 0,
  hasActivity: false,
  hasActionRequired: false,
};
const agentProjection = {
  open: [
    {
      id: 'worker',
      displayName: 'Code reviewer',
      status: 'active' as const,
      objective: 'Review the diff',
    },
  ],
  groups: [],
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('electronAPI', { agent: { getSessionSubTasks: vi.fn(async () => []) } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Session radar', () => {
  it('counts only active background work, deduplicates identities, and ignores completed/error history', () => {
    expect(
      countSessionRadarActivity(
        [
          { id: 'start', name: 'Starting', status: 'starting' },
          { id: 'run', name: 'Build', status: 'running' },
          { id: 'run', name: 'Build duplicate', status: 'running' },
          { id: 'idle', name: 'Shell', status: 'idle' },
          { id: 'done', name: 'Done', status: 'exited' },
          { id: 'error', name: 'Error', status: 'error' },
        ],
        [
          { id: 'pending', displayName: 'Queued', status: 'pending' },
          ...buildOriaCoreSubagentSummaries(agentProjection),
          { id: 'old', displayName: 'Done', status: 'complete' },
          { id: 'bad', displayName: 'Error', status: 'error' },
        ]
      )
    ).toBe(4);
  });

  it('replaces the radar toggle with a running-process pill', () => {
    const openProcesses = vi.fn();
    const { container, rerender } = render(
      <CodexHeader
        {...headerProps}
        runningProcessCount={3}
        onOpenRunningProcesses={openProcesses}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '3 running' }));
    expect(openProcesses).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-shell-toggle-progress]')).toBeNull();
    rerender(
      <CodexHeader
        {...headerProps}
        runningProcessCount={0}
        onOpenRunningProcesses={openProcesses}
      />
    );
    expect(container.querySelector('[data-running-process-pill]')).toBeNull();
  });

  it('keeps full run logs in the title menu', () => {
    const onViewRunLog = vi.fn();
    const options = {
      chat: { branchSession: vi.fn() },
      projection: { activeSessionId: 's', sessions: [], messages: [] },
      sessions: [],
      activeSession: undefined,
      activeNewConversationDraft: null,
      settings: { language: 'en' },
      onViewRunLog,
      isRightPanelOpen: false,
      isRightPanelFullWidth: false,
      projects: [],
      taskStatusBySessionId: {},
    } as unknown as Parameters<typeof useOriaCoreThreadHeader>[0];
    const { result } = renderHook(() => useOriaCoreThreadHeader(options));
    render(
      <CodexHeader
        {...headerProps}
        messages={[{ id: 'm', role: 'user', content: 'hello', timestamp: new Date(0) }]}
        headerActions={result.current.threadHeaderActions}
        titleMenuGroups={result.current.threadTitleMenuGroups}
      />
    );
    expect(document.querySelector('[data-shell-toggle-progress]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: headerProps.title }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'View full run log' }));
    expect(onViewRunLog).toHaveBeenCalledOnce();
  });

  it('feeds Hermes delegation rows into the popover without invoking legacy polling or repeating the linear plan', () => {
    const subagents = buildOriaCoreSubagentSummaries(agentProjection);
    const { container } = render(
      <CodexProgressPopover
        isOpen
        language="en"
        anchorRef={{ current: null }}
        statusDigest={digest}
        sessionId="s"
        workspaceKind="projectless"
        subagents={subagents}
        taskProgress={
          {
            steps: [{ id: 'linear', title: 'Single-turn step', status: 'running' }],
            completedCount: 0,
            totalCount: 1,
            status: 'running',
          } as ComponentProps<typeof CodexProgressPopover>['taskProgress']
        }
        onClose={vi.fn()}
      />
    );
    const radar = screen.getByRole('region', { name: 'Session radar' });
    expect(within(radar).getByText('Code reviewer')).toBeTruthy();
    expect(within(radar).queryByText('Single-turn step')).toBeNull();
    expect(container.querySelector('[data-status-inspector-section="progress"]')).toBeNull();
    expect(window.electronAPI.agent.getSessionSubTasks).not.toHaveBeenCalled();
    fireEvent.click(within(radar).getByText('Code reviewer'));
    expect(screen.getByText('Review the diff')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cancel|Stop/ })).toBeNull();
  });

  it('retains earlier-turn activity and updates a live tool without duplication in the complete log', () => {
    const messages = Array.from({ length: 20 }, (_, index) => ({
      id: `answer-${index}`,
      role: 'assistant' as const,
      content: 'Done',
      timestamp: new Date(index),
      runBlocks: [
        {
          id: `tool-${index}`,
          kind: 'tool' as const,
          title: `Activity ${index}`,
          status: 'complete' as const,
        },
      ],
    }));
    const live: AgentRunEvent = {
      id: 'live',
      sessionId: 's',
      stepId: 'tool-19',
      title: 'Latest activity',
      kind: 'tool',
      status: 'running',
      timestamp: new Date(21),
    };
    const events = buildOriaCoreSessionRadarEvents('s', messages, [live]);
    expect(events).toHaveLength(20);
    expect(events.at(-1)).toMatchObject({ title: 'Latest activity', status: 'running' });
    render(
      <CodexProgressPopover
        isOpen
        language="en"
        anchorRef={{ current: null }}
        statusDigest={digest}
        workspaceKind="projectless"
        subagents={[]}
        runEvents={events}
        onClose={vi.fn()}
        onOpenTimeline={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /View full run log/ }));
    expect(document.querySelectorAll('[data-status-inspector-activity-row]')).toHaveLength(20);
    expect(
      document.querySelector('[data-status-inspector-activity-row="history:answer-0:tool-0"]')
    ).toBeTruthy();
    expect(document.querySelector('[data-status-inspector-activity-row="live"]')).toBeTruthy();
  });
});
