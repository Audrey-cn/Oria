import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '../../src/entities/session';
import type { AgentRunEvent } from '../../src/entities/run';
import { hydrateTaskRunEvents } from '../../src/features/run-activity';
import type { AppSettings } from '../../src/types';
import type { SidebarActivityFilter } from '../../src/widgets/codex-shell/model/sidebar-types';
import * as taskStatusModel from '../../src/widgets/codex-shell/model/sidebar-types';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

const controlledActivity = vi.hoisted(() => ({
  filter: 'all' as SidebarActivityFilter,
  open: false,
}));

vi.mock('../../src/widgets/codex-shell/model/useSidebarStore', () => ({
  useSidebarStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        organizeMode: 'projects',
        activityFilter: controlledActivity.filter,
        isActivityMode: controlledActivity.open,
        collapsedSections: {},
        chatSearchOpen: false,
        threadSortKey: 'updated_at',
        setOrganizeMode: vi.fn(),
        openActivity: vi.fn(),
        closeActivity: vi.fn(),
        setActivityFilter: vi.fn(),
        toggleSectionCollapsed: vi.fn(),
        setThreadSortKey: vi.fn(),
      }),
    {
      setState: (state: { activityFilter?: SidebarActivityFilter; isActivityMode?: boolean }) => {
        if (state.activityFilter) controlledActivity.filter = state.activityFilter;
        if (state.isActivityMode !== undefined) controlledActivity.open = state.isActivityMode;
      },
    }
  ),
}));

function session(messages: ChatSession['messages'] = []): ChatSession {
  return {
    id: 'session-1',
    title: 'Task',
    description: '',
    updatedAt: new Date('2026-07-28T00:00:00Z'),
    messages,
    mode: 'act',
    workspaceKind: 'projectless',
  };
}

describe('sidebar task status model', () => {
  it('keeps task status visible without restoring the retired permanent filter', () => {
    const renderStatus = (status: 'idle' | 'running' | 'failed') =>
      renderToStaticMarkup(
        createElement(SidebarContent, {
          sessions: [session()],
          projects: [],
          currentSessionId: 'session-1',
          settings: { language: 'en' } as AppSettings,
          taskStatusBySessionId: { 'session-1': status },
          onSelect: vi.fn(),
          onNew: vi.fn(),
          onContextMenu: vi.fn(),
          onProjectContextMenu: vi.fn(),
          onSelectProject: vi.fn(),
          onCreateProject: vi.fn(),
        })
      );

    expect(renderStatus('idle')).not.toContain('data-sidebar-task-filter');
    expect(renderStatus('running')).toContain('data-thread-task-status="running"');
    expect(renderStatus('failed')).toContain('data-thread-task-status="failed"');
  });

  it('aggregates the latest lifecycle state of each sub-agent under its parent task', () => {
    const build = (
      taskStatusModel as unknown as {
        buildSubagentActivityBySessionId?: (
          events: Readonly<Record<string, readonly AgentRunEvent[]>>
        ) => Record<
          string,
          {
            total: number;
            queued: number;
            running: number;
            needsAttention: number;
            finished: number;
          }
        >;
      }
    ).buildSubagentActivityBySessionId;
    if (!build) {
      expect(build).toBeTypeOf('function');
      return;
    }

    const summary = build({
      'parent-session': [
        {
          id: 'one-start',
          sessionId: 'parent-session',
          runId: 'subagent-task-one',
          stepId: 'subagent:task-one:started',
          eventType: 'run:step:update',
          kind: 'tool',
          title: 'Sub-agent: One',
          status: 'running',
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
        {
          id: 'one-done',
          sessionId: 'parent-session',
          runId: 'subagent-task-one',
          stepId: 'subagent:task-one:complete',
          eventType: 'run:step:complete',
          kind: 'done',
          title: 'Sub-agent: One',
          status: 'complete',
          timestamp: new Date('2026-07-28T00:00:01Z'),
        },
        {
          id: 'two-failed',
          sessionId: 'parent-session',
          runId: 'subagent-task-two',
          stepId: 'subagent:task-two:error',
          eventType: 'run:step:error',
          kind: 'error',
          title: 'Sub-agent: Two',
          status: 'error',
          timestamp: new Date('2026-07-28T00:00:02Z'),
        },
      ],
    });

    expect(summary['parent-session']).toEqual({
      total: 2,
      queued: 0,
      running: 0,
      needsAttention: 1,
      finished: 1,
    });
  });

  it('does not count the delegation call and coordinator lifecycle as two agents', () => {
    const summary = taskStatusModel.buildSubagentActivityBySessionId({
      'parent-session': [
        {
          id: 'delegation-call',
          sessionId: 'parent-session',
          stepId: 'tool:call-one',
          toolUseId: 'call-one',
          toolName: 'runSubagent',
          eventType: 'run:step:complete',
          kind: 'tool',
          title: 'Run subagent',
          input: { description: 'Inspect the sidebar' },
          status: 'complete',
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
        {
          id: 'coordinator-start',
          sessionId: 'parent-session',
          runId: 'subagent-task-one',
          stepId: 'subagent:task-one:started',
          eventType: 'run:step:update',
          kind: 'tool',
          title: 'Sub-agent: Inspect the sidebar',
          status: 'running',
          timestamp: new Date('2026-07-28T00:00:01Z'),
        },
        {
          id: 'coordinator-done',
          sessionId: 'parent-session',
          runId: 'subagent-task-one',
          stepId: 'subagent:task-one:complete',
          eventType: 'run:step:complete',
          kind: 'done',
          title: 'Sub-agent: Inspect the sidebar',
          status: 'complete',
          timestamp: new Date('2026-07-28T00:00:02Z'),
        },
      ],
    });

    expect(summary['parent-session']).toEqual({
      total: 1,
      queued: 0,
      running: 0,
      needsAttention: 0,
      finished: 1,
    });
  });

  it('uses the planned priority when multiple states apply', () => {
    expect(
      taskStatusModel.resolveTaskStatus([
        'idle',
        'completed',
        'running',
        'failed',
        'needs-input',
        'needs-approval',
      ])
    ).toBe('needs-approval');
  });

  it('derives persisted plan and run message states', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'plan',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            planSteps: [
              { id: 'step', description: 'Fix the regression', completed: false, failed: true },
            ],
            runBlocks: [
              { id: 'run', kind: 'tool', status: 'running', title: 'Run tests' },
              { id: 'summary', kind: 'summary', status: 'complete', title: 'Done' },
            ],
          },
        ]),
      })
    ).toBe('failed');
  });

  it('derives completion only when persisted plan work is complete', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'plan',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            planSteps: [
              { id: 'one', description: 'Implement', completed: true },
              { id: 'two', description: 'Verify', completed: true },
            ],
          },
        ]),
      })
    ).toBe('completed');
  });

  it('does not treat a persisted in-progress plan flag as a live execution lease', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'interrupted-plan',
            role: 'assistant',
            content: '',
            timestamp: new Date('2026-07-23T07:13:12.031Z'),
            planSteps: [
              { id: 'step', description: 'Interrupted before restart', inProgress: true },
            ],
          },
        ]),
      })
    ).toBe('idle');
  });

  it('derives approval needed from a persisted approval run block', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'approval',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [
              { id: 'approval', kind: 'approval', status: 'pending', title: 'Awaiting approval' },
            ],
          },
        ]),
      })
    ).toBe('needs-approval');
  });

  it('uses the latest structured message after an earlier pending approval', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'approval',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [
              { id: 'approval', kind: 'approval', status: 'pending', title: 'Awaiting approval' },
            ],
          },
          {
            id: 'complete',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            planSteps: [{ id: 'step', description: 'Completed later', completed: true }],
          },
        ]),
      })
    ).toBe('completed');
  });

  it('uses the latest structured message after an earlier failure', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'failed',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [{ id: 'run', kind: 'tool', status: 'error', title: 'Failed earlier' }],
          },
          {
            id: 'complete',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [
              { id: 'summary', kind: 'summary', status: 'complete', title: 'Completed later' },
            ],
          },
        ]),
      })
    ).toBe('completed');
  });

  it('uses a current live completion instead of older persisted attention', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session([
          {
            id: 'approval',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [
              { id: 'approval', kind: 'approval', status: 'pending', title: 'Awaiting approval' },
            ],
          },
          {
            id: 'failed',
            role: 'assistant',
            content: '',
            timestamp: new Date(),
            runBlocks: [{ id: 'run', kind: 'tool', status: 'error', title: 'Failed earlier' }],
          },
        ]),
        isCurrent: true,
        runSummary: { tone: 'complete' },
      })
    ).toBe('completed');
  });

  it('uses current-session approval and waiting digest over persisted status', () => {
    const completedSession = session([
      {
        id: 'plan',
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        planSteps: [{ id: 'step', description: 'Done', completed: true }],
      },
    ]);

    expect(
      taskStatusModel.deriveTaskStatus({
        session: completedSession,
        isCurrent: true,
        responding: true,
        runSummary: { tone: 'waiting', current: { kind: 'attention' } },
      })
    ).toBe('needs-input');

    expect(
      taskStatusModel.deriveTaskStatus({
        session: completedSession,
        isCurrent: true,
        responding: true,
        pendingApproval: true,
        runSummary: { tone: 'error' },
      })
    ).toBe('needs-approval');
  });

  it('uses owner-scoped live approval state but ignores another session run summary', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        isCurrent: false,
        responding: true,
        pendingApproval: true,
        runSummary: { tone: 'error' },
      })
    ).toBe('needs-approval');
  });

  it('keeps a non-current task running when the renderer has a live backend response lease', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        isCurrent: false,
        responding: true,
      })
    ).toBe('running');
  });

  it('does not treat an orphaned persisted run start as live after restart', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents: [
          {
            id: 'orphaned-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'orphaned-run',
            stepId: 'start',
            order: 1,
            kind: 'run',
            title: 'Started before restart',
            status: 'running',
            timestamp: new Date('2026-07-23T07:09:44.707Z'),
          },
        ],
      })
    ).toBe('idle');
  });

  it('does not restore a non-current task as running from historical step events', () => {
    const persistedRunEvents: AgentRunEvent[] = [
      {
        id: 'run-start',
        sessionId: 'background-session',
        eventType: 'run:start',
        runId: 'run-1',
        stepId: 'start',
        order: 1,
        kind: 'run',
        title: 'Started',
        status: 'running',
        timestamp: new Date('2026-07-28T01:00:00Z'),
      },
      {
        id: 'tool-running',
        sessionId: 'background-session',
        eventType: 'run:step:update',
        runId: 'run-1',
        stepId: 'tool-1',
        order: 2,
        kind: 'tool',
        title: 'Run tests',
        status: 'running',
        timestamp: new Date('2026-07-28T01:00:01Z'),
      },
    ];

    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents,
      })
    ).toBe('idle');
  });

  it('does not restore a non-current task as running from a historical run start', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents: [
          {
            id: 'latest-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'latest-run',
            stepId: 'start',
            order: 1,
            kind: 'run',
            title: 'Started',
            status: 'running',
            timestamp: new Date('2026-07-28T01:00:00Z'),
          },
        ],
      })
    ).toBe('idle');
  });

  it('does not let an earlier running start override a later terminal run', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents: [
          {
            id: 'older-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'older-run',
            kind: 'run',
            title: 'Older run started',
            status: 'running',
            timestamp: new Date('2026-07-28T01:00:00Z'),
          },
          {
            id: 'latest-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'latest-run',
            kind: 'run',
            title: 'Latest run started',
            status: 'running',
            timestamp: new Date('2026-07-28T02:00:00Z'),
          },
          {
            id: 'latest-run-complete',
            sessionId: 'background-session',
            eventType: 'run:complete',
            runId: 'latest-run',
            kind: 'done',
            title: 'Latest run complete',
            status: 'complete',
            timestamp: new Date('2026-07-28T02:00:01Z'),
          },
        ],
      })
    ).toBe('completed');
  });

  it('does not let an earlier running start override a later failed run', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents: [
          {
            id: 'older-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'older-run',
            kind: 'run',
            title: 'Older run started',
            status: 'running',
            timestamp: new Date('2026-07-28T01:00:00Z'),
          },
          {
            id: 'latest-run-start',
            sessionId: 'background-session',
            eventType: 'run:start',
            runId: 'latest-run',
            kind: 'run',
            title: 'Latest run started',
            status: 'running',
            timestamp: new Date('2026-07-28T02:00:00Z'),
          },
          {
            id: 'latest-run-error',
            sessionId: 'background-session',
            eventType: 'run:complete',
            runId: 'latest-run',
            kind: 'error',
            title: 'Latest run failed',
            status: 'error',
            timestamp: new Date('2026-07-28T02:00:01Z'),
          },
        ],
      })
    ).toBe('failed');
  });

  it('restores a non-current approval request from its persisted run events', () => {
    expect(
      taskStatusModel.deriveTaskStatus({
        session: session(),
        persistedRunEvents: [
          {
            id: 'approval',
            sessionId: 'background-session',
            eventType: 'run:step:update',
            runId: 'run-approval',
            stepId: 'approval-1',
            order: 1,
            kind: 'approval',
            title: 'Awaiting approval',
            status: 'running',
            timestamp: new Date('2026-07-28T01:00:00Z'),
          },
        ],
      })
    ).toBe('needs-approval');
  });

  it('hydrates persisted run events for every session before building sidebar statuses', async () => {
    const getRunEvents = vi.fn(async (sessionId: string) => [
      {
        id: `${sessionId}-event`,
        sessionId,
        kind: 'tool',
        title: 'Persisted tool',
        status: 'complete' as const,
        timestamp: new Date('2026-07-28T01:00:00Z'),
      },
    ]);
    const loaded = await hydrateTaskRunEvents(
      [{ id: 'first' } as ChatSession, { id: 'second' } as ChatSession],
      { getRunEvents }
    );

    expect(getRunEvents).toHaveBeenCalledWith('first');
    expect(getRunEvents).toHaveBeenCalledWith('second');
    expect(Object.keys(loaded)).toEqual(['first', 'second']);
    expect(loaded.second[0]).toMatchObject({ id: 'second-event', sessionId: 'second' });
  });

  it('builds statuses for every session while preferring owner-scoped live state', () => {
    const current = { ...session(), id: 'current' };
    const persistedFailure = {
      ...session([
        {
          id: 'run',
          role: 'assistant' as const,
          content: '',
          timestamp: new Date(),
          runBlocks: [
            { id: 'failed', kind: 'tool' as const, status: 'error' as const, title: 'Failed' },
          ],
        },
      ]),
      id: 'persisted-failure',
    };

    expect(
      taskStatusModel.buildTaskStatusBySessionId({
        sessions: [current, persistedFailure],
        currentSessionId: 'current',
        respondingSessionIds: new Set(['current', 'persisted-failure']),
        pendingApprovalSessionId: 'current',
        runSummary: { tone: 'running' },
      })
    ).toEqual({
      current: 'needs-approval',
      'persisted-failure': 'running',
    });
  });

  it('projects a pending approval onto its non-current owner without marking the current task', () => {
    const statuses = taskStatusModel.buildTaskStatusBySessionId({
      sessions: [
        { ...session(), id: 'A' },
        { ...session(), id: 'B' },
      ],
      currentSessionId: 'A',
      respondingSessionIds: new Set(),
      pendingApprovalSessionId: 'B',
    });

    expect(statuses.A).not.toBe('needs-approval');
    expect(statuses.B).toBe('needs-approval');
  });

  it('keeps immediate renderer-owned activity visible while the backend snapshot catches up', () => {
    const idleSnapshot = {
      schemaVersion: 1 as const,
      id: 'A',
      title: 'A',
      description: '',
      mode: 'agent',
      updatedAt: '2026-08-02T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      status: { type: 'idle' as const },
      pendingApprovalCount: 0,
      subagents: [],
    };

    expect(
      taskStatusModel.buildTaskStatusBySessionId({
        sessions: [
          { ...session(), id: 'A' },
          { ...session(), id: 'B' },
        ],
        currentSessionId: 'A',
        respondingSessionIds: new Set(['A']),
        pendingApprovalSessionIds: new Set(['B']),
        authoritativeSnapshotsBySessionId: {
          A: idleSnapshot,
          B: { ...idleSnapshot, id: 'B', title: 'B' },
        },
      })
    ).toEqual({ A: 'running', B: 'needs-approval' });
  });

  it('filters task records by all, running, and needs-attention semantics', () => {
    const tasks = [
      { id: 'idle', status: 'idle' },
      { id: 'running', status: 'running' },
      { id: 'input', status: 'needs-input' },
      { id: 'approval', status: 'needs-approval' },
      { id: 'failed', status: 'failed' },
      { id: 'completed', status: 'completed' },
    ] as const;

    expect(taskStatusModel.filterTaskStatuses(tasks, 'all').map((task) => task.id)).toEqual([
      'idle',
      'running',
      'input',
      'approval',
      'failed',
      'completed',
    ]);
    expect(taskStatusModel.filterTaskStatuses(tasks, 'running').map((task) => task.id)).toEqual([
      'running',
    ]);
    expect(
      taskStatusModel.filterTaskStatuses(tasks, 'needs-attention').map((task) => task.id)
    ).toEqual(['input', 'approval', 'failed']);
  });
});
