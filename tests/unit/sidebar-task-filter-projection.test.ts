import { describe, expect, it } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import {
  buildSidebarProjection,
  buildTaskFilterCounts,
} from '../../src/widgets/codex-shell/model/sidebar-projection';

function session(
  id: string,
  options: Pick<ChatSession, 'pinned' | 'projectId' | 'workspaceKind'> = {}
): ChatSession {
  return {
    id,
    title: id,
    description: '',
    updatedAt: new Date('2026-07-28T00:00:00Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...options,
  };
}

const projects: ProjectItem[] = [
  {
    id: 'project-a',
    name: 'Project A',
    rootPath: '/project-a',
    description: '',
    createdAt: new Date('2026-07-01T00:00:00Z'),
    updatedAt: new Date('2026-07-28T00:00:00Z'),
  },
];

describe('sidebar task filter projection', () => {
  it('counts actionable root tasks and standalone automations without double counting threads', () => {
    const child = Object.assign(session('child-task'), {
      kind: 'subagent' as const,
      parentSessionId: 'running-task',
    }) as ChatSession;

    expect(
      buildTaskFilterCounts({
        sessions: [session('idle-task'), session('running-task'), session('failed-task'), child],
        automations: [
          {
            id: 'running-automation',
            name: 'Running automation',
            schedule: 'Every hour',
            status: 'running',
            threadId: 'running-task',
          },
          {
            id: 'failed-automation',
            name: 'Failed automation',
            schedule: 'Every day',
            status: 'error',
            threadId: 'standalone-automation-thread',
          },
          {
            id: 'paused-automation',
            name: 'Paused automation',
            schedule: 'Every week',
            status: 'paused',
            threadId: 'paused-automation-thread',
          },
        ],
        taskStatusBySessionId: {
          'idle-task': 'idle',
          'running-task': 'running',
          'failed-task': 'failed',
        },
      })
    ).toEqual({
      all: 3,
      running: 1,
      'needs-attention': 2,
    });
  });

  // Production break caught: applying Activity filters before ordinary partitioning destroys the
  // pinned/project/Recent presentation that Back must restore exactly.
  it('filters Activity items without filtering ordinary sidebar partitions', () => {
    const projection = buildSidebarProjection({
      sessions: [
        session('pinned-idle', { pinned: true }),
        session('project-running', { projectId: 'project-a', workspaceKind: 'project' }),
        session('project-failed', { projectId: 'project-a', workspaceKind: 'project' }),
        session('projectless-input'),
      ],
      projects,
      activityFilter: 'needs-attention',
      taskStatusBySessionId: {
        'pinned-idle': 'idle',
        'project-running': 'running',
        'project-failed': 'failed',
        'projectless-input': 'needs-input',
      },
    });

    expect(projection.pinnedSessions.map((item) => item.id)).toEqual(['pinned-idle']);
    expect(projection.projectGroups[0].sessions.map((item) => item.id)).toEqual([
      'project-running',
      'project-failed',
    ]);
    expect(projection.recentSessions.map((item) => item.id)).toEqual(['projectless-input']);
    expect(
      projection.activityItems.map((item) =>
        item.kind === 'session' ? item.session.id : item.item.id
      )
    ).toEqual(['project-failed', 'projectless-input']);
  });

  it('filters Activity automations with the same running and attention semantics as tasks', () => {
    const automations = [
      {
        id: 'automation-running',
        name: 'Running automation',
        schedule: 'Every hour',
        status: 'running' as const,
        threadId: 'running-thread',
      },
      {
        id: 'automation-error',
        name: 'Failed automation',
        schedule: 'Every day',
        status: 'error' as const,
        threadId: 'failed-thread',
      },
      {
        id: 'automation-paused',
        name: 'Paused automation',
        schedule: 'Every week',
        status: 'paused' as const,
        threadId: 'paused-thread',
      },
    ];

    const running = buildSidebarProjection({
      sessions: [],
      projects: [],
      automations,
      activityFilter: 'running',
    });
    const attention = buildSidebarProjection({
      sessions: [],
      projects: [],
      automations,
      activityFilter: 'needs-attention',
    });

    expect(
      running.activityItems.map((item) => (item.kind === 'automation' ? item.item.id : 'session'))
    ).toEqual(['automation-running']);
    expect(
      attention.activityItems.map((item) => (item.kind === 'automation' ? item.item.id : 'session'))
    ).toEqual(['automation-error']);
  });

  // Production break caught: projecting a live automation beside the session backing its thread
  // renders two top-level rows for the same unit of work.
  it('prefers the root session row when an automation points at that session thread', () => {
    const projection = buildSidebarProjection({
      sessions: [session('automation-thread')],
      projects: [],
      automations: [
        {
          id: 'automation-running',
          name: 'Running automation',
          schedule: 'Every hour',
          status: 'running',
          threadId: 'automation-thread',
        },
      ],
      activityFilter: 'all',
      taskStatusBySessionId: { 'automation-thread': 'running' },
    });

    expect(
      projection.activityItems.map((item) =>
        item.kind === 'session' ? `session:${item.session.id}` : `automation:${item.item.id}`
      )
    ).toEqual(['session:automation-thread']);
  });

  // Production break caught: deduplicating against every root ID drops the automation even when
  // the idle/completed session is not itself an Activity candidate.
  it('keeps automations whose linked idle or completed session does not survive into Activity', () => {
    const idle = session('idle-automation-thread');
    const completed = session('completed-automation-thread');
    const automations = [
      {
        id: 'running-over-idle',
        name: 'Running over idle',
        schedule: 'Every hour',
        status: 'running' as const,
        threadId: idle.id,
      },
      {
        id: 'failed-over-completed',
        name: 'Failed over completed',
        schedule: 'Every day',
        status: 'error' as const,
        threadId: completed.id,
      },
    ];
    const input = {
      sessions: [idle, completed],
      automations,
      taskStatusBySessionId: {
        [idle.id]: 'idle' as const,
        [completed.id]: 'completed' as const,
      },
    };
    const projection = buildSidebarProjection({ ...input, projects: [], activityFilter: 'all' });

    expect(
      projection.activityItems.map((item) =>
        item.kind === 'session' ? `session:${item.session.id}` : `automation:${item.item.id}`
      )
    ).toEqual(['automation:running-over-idle', 'automation:failed-over-completed']);
    expect(buildTaskFilterCounts(input)).toEqual({
      all: 2,
      running: 1,
      'needs-attention': 1,
    });
  });

  it('never promotes sub-agent execution sessions to top-level sidebar threads', () => {
    const root = session('root-task');
    const typedChild = Object.assign(session('child-task'), {
      kind: 'subagent' as const,
      parentSessionId: root.id,
    }) as ChatSession;

    const projection = buildSidebarProjection({
      sessions: [typedChild, session('subagent-sub-task-legacy'), root],
      projects: [],
    });

    expect(projection.filteredSessions.map((item) => item.id)).toEqual([root.id]);
    expect(projection.recentSessions.map((item) => item.id)).toEqual([root.id]);
  });

  // Production break caught: deriving the task switcher from the filtered sidebar duplicates
  // pinned roots or omits queued roots and children are then exposed as selectable root tasks.
  it('keeps every root task exactly once in the global switcher with its queue state', () => {
    const pinnedRoot = session('pinned-root', { pinned: true });
    const queuedRoot = session('queued-root');
    const attentionRoot = session('attention-root');
    const child = Object.assign(session('child-of-queued-root'), {
      kind: 'subagent' as const,
      parentSessionId: queuedRoot.id,
    }) as ChatSession;
    const taskStatusBySessionId = {
      [pinnedRoot.id]: 'idle' as const,
      [queuedRoot.id]: 'idle' as const,
      [attentionRoot.id]: 'needs-input' as const,
      [child.id]: 'running' as const,
    };

    const projectionFor = (activityFilter: 'all' | 'running' | 'needs-attention') =>
      buildSidebarProjection({
        sessions: [pinnedRoot, child, queuedRoot, attentionRoot],
        projects: [],
        activityFilter,
        taskStatusBySessionId,
        queuedTurnCountBySessionId: { [queuedRoot.id]: 4 },
        pausedTurnQueueBySessionId: { [queuedRoot.id]: true },
      } as Parameters<typeof buildSidebarProjection>[0]) as ReturnType<
        typeof buildSidebarProjection
      > & {
        taskSwitcherSessions: Array<{
          id: string;
          queuedTurnCount: number;
          queuePaused: boolean;
        }>;
      };

    const all = projectionFor('all');
    const running = projectionFor('running');
    const needsAttention = projectionFor('needs-attention');
    const expectedSwitcherSessions = [
      { id: pinnedRoot.id, queuedTurnCount: 0, queuePaused: false },
      { id: queuedRoot.id, queuedTurnCount: 4, queuePaused: true },
      { id: attentionRoot.id, queuedTurnCount: 0, queuePaused: false },
    ];

    expect(all.filteredSessions.map((item) => item.id)).toEqual([
      pinnedRoot.id,
      queuedRoot.id,
      attentionRoot.id,
    ]);
    expect(running.filteredSessions.map((item) => item.id)).toEqual([
      pinnedRoot.id,
      queuedRoot.id,
      attentionRoot.id,
    ]);
    expect(needsAttention.filteredSessions.map((item) => item.id)).toEqual([
      pinnedRoot.id,
      queuedRoot.id,
      attentionRoot.id,
    ]);
    expect(all.taskSwitcherSessions).toEqual(expectedSwitcherSessions);
    expect(running.taskSwitcherSessions).toEqual(expectedSwitcherSessions);
    expect(needsAttention.taskSwitcherSessions).toEqual(expectedSwitcherSessions);
    expect(
      all.activityItems.map((item) =>
        item.kind === 'session' ? `${item.status}:${item.session.id}` : `automation:${item.item.id}`
      )
    ).toEqual(['queued:queued-root', 'needs-input:attention-root']);
    expect(running.activityItems).toEqual([]);
    expect(
      needsAttention.activityItems.map((item) =>
        item.kind === 'session' ? item.session.id : item.item.id
      )
    ).toEqual([attentionRoot.id]);
    expect(
      buildTaskFilterCounts({
        sessions: [pinnedRoot, child, queuedRoot, attentionRoot],
        taskStatusBySessionId,
        queuedTurnCountBySessionId: { [queuedRoot.id]: 4 },
      })
    ).toEqual({ all: 2, running: 0, 'needs-attention': 1 });
  });

  // Production break caught: indexing queue state by a raw stored-session id leaks
  // one profile's queue badge onto another profile's renderer row.
  it('projects queue state by exact profile-qualified renderer session identity', () => {
    const launchSession = session('oria-core-profile:launch:shared-public-id');
    const workSession = session('oria-core-profile:work:shared-public-id');

    const projection = buildSidebarProjection({
      sessions: [launchSession, workSession],
      projects: [],
      queuedTurnCountBySessionId: {
        'shared-public-id': 99,
        [workSession.id]: 3,
      },
      pausedTurnQueueBySessionId: {
        'shared-public-id': true,
        [launchSession.id]: true,
      },
    } as Parameters<typeof buildSidebarProjection>[0]);

    expect(projection.taskSwitcherSessions).toEqual([
      { id: launchSession.id, queuedTurnCount: 0, queuePaused: true },
      { id: workSession.id, queuedTurnCount: 3, queuePaused: false },
    ]);
  });
});
