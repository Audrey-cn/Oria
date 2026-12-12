import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SubAgentCoordinator } from '@electron/modules/agent-bridge/sub-agent/coordinator';
import type { ChatSession } from '../../src/entities/session';
import type { AgentRunEvent } from '../../src/entities/run';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';
import * as supervisionModel from '../../src/widgets/codex-shell/model/sidebar-types';
import * as summarySubagentsModel from '../../src/widgets/codex-shell/model/useSummarySubagents';
import { buildProgressPopoverSections } from '../../src/widgets/codex-shell/ui/ProgressSteps';
import { taskStatusPresentation, ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';

type RawStatus = 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'timeout';

interface StructuredTask {
  id: string;
  role: 'worker';
  description: string;
  prompt: string;
  status: RawStatus;
  depth: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: string;
  error?: string;
}

const structuredTask = (
  id: string,
  status: RawStatus,
  timestamp: string,
  overrides: Partial<StructuredTask> = {}
): StructuredTask => ({
  id,
  role: 'worker',
  description: 'Same display name',
  prompt: 'Inspect the task',
  status,
  depth: 0,
  createdAt: timestamp,
  startedAt: status === 'running' ? timestamp : undefined,
  completedAt:
    status === 'complete' || status === 'error' || status === 'cancelled' || status === 'timeout'
      ? timestamp
      : undefined,
  ...overrides,
});

const session = (id: string, kind: ChatSession['kind'] = 'root'): ChatSession => ({
  id,
  title: id,
  description: '',
  updatedAt: new Date('2026-07-31T00:00:00.000Z'),
  messages: [],
  mode: 'act',
  workspaceKind: 'projectless',
  kind,
  parentSessionId: kind === 'subagent' ? 'root-session' : undefined,
});

const emptyStatusDigest = {
  tone: 'idle' as const,
  title: 'Idle',
  highlights: [],
  hiddenCount: 0,
  hasActivity: false,
  hasActionRequired: false,
};

describe('structured sub-agent supervision lifecycle', () => {
  it('inherits the root parent session for nested tasks', () => {
    const coordinator = new SubAgentCoordinator({
      loadAgentBridge: async () => ({
        sendMessage: vi.fn(async () => ({ content: 'done' })),
        cancelSubAgentRun: vi.fn(async () => ({})),
      }),
    });
    const parent = coordinator.createTask(
      'worker',
      'parent',
      'parent prompt',
      undefined,
      undefined,
      'root-session'
    );

    const nested = coordinator.createTask(
      'worker',
      'nested',
      'nested prompt',
      parent.id,
      undefined,
      'subagent-child-session'
    );

    expect(nested).toMatchObject({
      parentTaskId: parent.id,
      parentSessionId: 'root-session',
      depth: 1,
    });
  });

  it('classifies and stably sorts all six raw states without merging equal names', () => {
    const model = supervisionModel as unknown as {
      classifySubagentLifecycle?: (status: RawStatus) => string;
      sortSubagentTasks?: <T extends StructuredTask>(tasks: readonly T[]) => T[];
      buildSubagentSummaryBySessionId?: (
        tasks: Readonly<Record<string, readonly StructuredTask[]>>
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
    };

    expect(model.classifySubagentLifecycle).toBeTypeOf('function');
    expect(model.sortSubagentTasks).toBeTypeOf('function');
    expect(model.buildSubagentSummaryBySessionId).toBeTypeOf('function');
    if (
      !model.classifySubagentLifecycle ||
      !model.sortSubagentTasks ||
      !model.buildSubagentSummaryBySessionId
    ) {
      return;
    }

    expect(
      (['pending', 'running', 'error', 'timeout', 'complete', 'cancelled'] as const).map((status) =>
        model.classifySubagentLifecycle?.(status)
      )
    ).toEqual(['queued', 'running', 'needs-attention', 'needs-attention', 'finished', 'finished']);

    const tasks = [
      structuredTask('finished-b', 'cancelled', '2026-07-31T00:06:00.000Z'),
      structuredTask('queued-b', 'pending', '2026-07-31T00:05:00.000Z'),
      structuredTask('attention-b', 'timeout', '2026-07-31T00:04:00.000Z'),
      structuredTask('running-b', 'running', '2026-07-31T00:03:00.000Z'),
      structuredTask('attention-a', 'error', '2026-07-31T00:04:00.000Z'),
      structuredTask('queued-a', 'pending', '2026-07-31T00:05:00.000Z'),
      structuredTask('finished-a', 'complete', '2026-07-31T00:06:00.000Z'),
    ];

    expect(model.sortSubagentTasks(tasks).map((task) => task.id)).toEqual([
      'attention-a',
      'attention-b',
      'running-b',
      'queued-a',
      'queued-b',
      'finished-a',
      'finished-b',
    ]);
    expect(model.buildSubagentSummaryBySessionId({ root: tasks }).root).toEqual({
      total: 7,
      queued: 2,
      running: 1,
      needsAttention: 2,
      finished: 2,
    });
    expect(supervisionModel.buildSubagentActivityBySessionId({ root: tasks }).root).toEqual({
      total: 7,
      queued: 2,
      running: 1,
      needsAttention: 2,
      finished: 2,
    });
  });

  it('promotes child attention but keeps queued parents out of the running filter', () => {
    const summaries = {
      attention: { total: 1, queued: 0, running: 0, needsAttention: 1, finished: 0 },
      queued: { total: 1, queued: 1, running: 0, needsAttention: 0, finished: 0 },
      running: { total: 1, queued: 0, running: 1, needsAttention: 0, finished: 0 },
      finished: { total: 1, queued: 0, running: 0, needsAttention: 0, finished: 1 },
    };
    const statuses = supervisionModel.buildTaskStatusBySessionId({
      sessions: Object.keys(summaries).map((id) => session(id)),
      currentSessionId: '',
      respondingSessionIds: new Set(),
      subagentSummaryBySessionId: summaries,
    } as Parameters<typeof supervisionModel.buildTaskStatusBySessionId>[0] & {
      subagentSummaryBySessionId: typeof summaries;
    });

    expect(statuses).toEqual({
      attention: 'failed',
      queued: 'queued',
      running: 'running',
      finished: 'completed',
    });
    expect(
      supervisionModel
        .filterTaskStatuses(
          Object.entries(statuses).map(([id, status]) => ({ id, status })),
          'running'
        )
        .map(({ id }) => id)
    ).toEqual(['running']);
    expect(
      supervisionModel
        .filterTaskStatuses(
          Object.entries(statuses).map(([id, status]) => ({ id, status })),
          'needs-attention'
        )
        .map(({ id }) => id)
    ).toEqual(['attention']);
  });

  it('does not infer agents from misleading run ids, titles, or tool names', () => {
    const misleadingEvent: AgentRunEvent = {
      id: 'misleading',
      sessionId: 'root-session',
      runId: 'subagent-not-a-structured-task',
      stepId: 'subagent:not-real:started',
      toolName: 'runSubagent',
      eventType: 'run:step:update',
      kind: 'tool',
      title: 'Sub-agent: invented by a title',
      input: { description: 'Invented agent' },
      status: 'running',
      timestamp: new Date('2026-07-31T00:00:00.000Z'),
    };

    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [misleadingEvent],
      subagents: [],
      statusDigest: emptyStatusDigest,
    });

    expect(sections.some((section) => section.id === 'agents')).toBe(false);
  });

  it('redacts secret-like task input before it enters the renderer view model', () => {
    const model = summarySubagentsModel as unknown as {
      toProgressSubagentSummary?: (task: StructuredTask) => {
        displayName: string;
        objective?: string;
        result?: string;
        error?: string;
      };
    };
    expect(model.toProgressSubagentSummary).toBeTypeOf('function');
    if (!model.toProgressSubagentSummary) return;

    const view = model.toProgressSubagentSummary(
      structuredTask('secret-task', 'error', '2026-07-31T00:00:00.000Z', {
        description: 'Inspect /Users/alice/private',
        prompt: 'Authorization: Bearer abcdefghijklmnop',
        result: 'api_key=sk-live-secret-value',
        error: 'Failed under /home/alice/work',
      })
    );
    const html = renderToStaticMarkup(
      <pre>
        {view.displayName}
        {view.objective}
        {view.result}
        {view.error}
      </pre>
    );

    expect(html).toContain('[REDACTED]');
    expect(html).not.toContain('abcdefghijklmnop');
    expect(html).not.toContain('sk-live-secret-value');
    expect(html).not.toContain('/Users/alice');
    expect(html).not.toContain('/home/alice');
  });

  it('keeps queued labels on the row while sub-agent summaries stay in the radar', () => {
    expect(taskStatusPresentation('queued' as supervisionModel.TaskStatus, 'en').label).toBe(
      'Queued'
    );
    const queuedRow = (running: number) => (
      <ThreadRow
        session={session('queued-parent')}
        currentSessionId=""
        taskStatus="queued"
        subagentSummary={{
          total: 3 + running,
          queued: 1,
          running,
          needsAttention: 1,
          finished: 1,
        }}
        language="en"
        onSelect={() => undefined}
        onContextMenu={() => undefined}
      />
    );
    expect(renderToStaticMarkup(queuedRow(0))).toContain('aria-label="Task status: Queued"');
    const queuedHtml = renderToStaticMarkup(queuedRow(1));
    expect(queuedHtml).toContain('aria-label="Background process running"');
    // Thread rows stay decluttered; the radar popover below keeps the details.
    expect(queuedHtml).not.toContain('data-sidebar-subagent-summary');
    expect(queuedHtml).not.toContain('1 running');
    expect(queuedHtml).not.toContain('1 needs attention');
    expect(queuedHtml).not.toContain('1 finished');

    const sections = buildProgressPopoverSections({
      language: 'en',
      subagents: [
        {
          id: 'complete',
          displayName: 'Complete',
          status: 'complete',
          completedAt: '2026-07-31T00:01:00.000Z',
        },
        {
          id: 'cancelled',
          displayName: 'Cancelled',
          status: 'cancelled',
          completedAt: '2026-07-31T00:02:00.000Z',
        },
      ],
      statusDigest: emptyStatusDigest,
    });
    expect(sections[0].rows.map((row) => row.meta)).toEqual(['Cancelled', 'Done']);
  });

  it('keeps child execution sessions out of the top-level sidebar', () => {
    const projection = buildSidebarProjection({
      sessions: [session('root-session'), session('subagent-child', 'subagent')],
      projects: [],
    });

    expect(projection.filteredSessions.map(({ id }) => id)).toEqual(['root-session']);
  });
});
