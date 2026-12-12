import { describe, it, expect, vi } from 'vitest';
import { SubAgentCoordinator } from '@electron/modules/agent-bridge/sub-agent/coordinator';

// ── Test helpers ──────────────────────────────────────────────────────────

/** Create a coordinator with a mock agent bridge that resolves after a delay. */
function createCoordinator(options?: {
  responseDelay?: number;
  responses?: Map<string, string>;
  failAfter?: number;
  persistence?: {
    upsertSubAgentTask: ReturnType<typeof vi.fn>;
    getSubAgentTasksByParentSession: ReturnType<typeof vi.fn>;
    createSession: ReturnType<typeof vi.fn>;
  };
}) {
  const delay = options?.responseDelay ?? 10;
  const responses = options?.responses ?? new Map<string, string>();
  const failAfter = options?.failAfter ?? Infinity;
  let callCount = 0;

  const coordinator = new SubAgentCoordinator({
    config: { maxConcurrentWorkers: 5, timeout: 5000, maxDepth: 2 },
    loadAgentBridge: async () => ({
      sendMessage: vi.fn(async (req: { message: string; sessionId: string }) => {
        callCount++;
        if (callCount > failAfter) {
          throw new Error('Simulated bridge failure');
        }
        await new Promise((r) => setTimeout(r, delay));
        const key = req.sessionId;
        return responses.get(key) ?? `result-for-${key}`;
      }),
      cancelSubAgentRun: vi.fn(async () => ({})),
    }),
    ...(options?.persistence ? { loadPersistence: async () => options.persistence } : {}),
  });

  return { coordinator, getCallCount: () => callCount };
}

// ── fanOut ────────────────────────────────────────────────────────────────

describe('SubAgentCoordinator.fanOut', () => {
  it('persists the parent link and creates a classified child execution session before running', async () => {
    const calls: string[] = [];
    const persistence = {
      upsertSubAgentTask: vi.fn(async () => {
        calls.push('task');
      }),
      getSubAgentTasksByParentSession: vi.fn(async () => []),
      createSession: vi.fn(async () => {
        calls.push('session');
      }),
    };
    const { coordinator } = createCoordinator({ persistence });
    const task = coordinator.createTask(
      'worker',
      'Inspect renderer',
      'Inspect the renderer tree',
      undefined,
      '/workspace',
      'parent-session'
    );

    await coordinator.startTask(task.id);

    expect(persistence.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `subagent-${task.id}`,
        title: 'Inspect renderer',
        session_kind: 'subagent',
        parent_session_id: 'parent-session',
      })
    );
    expect(persistence.upsertSubAgentTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: task.id,
        child_session_id: `subagent-${task.id}`,
        parent_session_id: 'parent-session',
        status: 'complete',
      })
    );
    expect(calls[0]).toBe('session');
  });

  it('merges durable completed tasks into the parent summary after restart', async () => {
    const persistence = {
      upsertSubAgentTask: vi.fn(async () => undefined),
      createSession: vi.fn(async () => undefined),
      getSubAgentTasksByParentSession: vi.fn(async () => [
        {
          id: 'persisted-task',
          role: 'worker',
          description: 'Recovered worker',
          prompt: 'Inspect recovered state',
          status: 'complete',
          result: 'Recovered result',
          parent_session_id: 'parent-session',
          child_session_id: 'subagent-persisted-task',
          depth: 0,
          created_at: '2026-07-28T00:00:00.000Z',
          completed_at: '2026-07-28T00:00:01.000Z',
        },
      ]),
    };
    const { coordinator } = createCoordinator({ persistence });

    const tasks = await coordinator.getTasksByParentSessionDurable('parent-session');

    expect(tasks).toEqual([
      expect.objectContaining({
        id: 'persisted-task',
        description: 'Recovered worker',
        status: 'complete',
        result: 'Recovered result',
      }),
    ]);
  });

  it('does not mark a matching live task as restart-interrupted during summary polling', async () => {
    let persistedRow: Record<string, unknown> | undefined;
    const persistence = {
      createSession: vi.fn(async () => undefined),
      upsertSubAgentTask: vi.fn(async (row: Record<string, unknown>) => {
        persistedRow = { ...row };
      }),
      getSubAgentTasksByParentSession: vi.fn(async () => (persistedRow ? [persistedRow] : [])),
    };
    const { coordinator } = createCoordinator({ responseDelay: 50, persistence });
    const task = coordinator.createTask(
      'worker',
      'Still working',
      'Keep working',
      undefined,
      '/workspace',
      'parent-session'
    );
    const running = coordinator.startTask(task.id);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const tasks = await coordinator.getTasksByParentSessionDurable('parent-session');

    expect(tasks[0]?.status).toBe('running');
    expect(persistedRow?.status).toBe('running');
    await running;
  });

  it.each(['pending', 'running'] as const)(
    'durably terminalizes a stale %s task once and preserves its completion time on later reads',
    async (status) => {
      let storedRow = {
        id: `stale-${status}`,
        role: 'worker' as const,
        description: `Stale ${status} worker`,
        prompt: 'Do not resume this in-memory run',
        status,
        result: null,
        error: null,
        parent_task_id: null,
        parent_session_id: 'parent-session',
        child_session_id: `subagent-stale-${status}`,
        project_context: null,
        depth: 0,
        created_at: '2026-07-31T00:00:00.000Z',
        started_at: status === 'running' ? '2026-07-31T00:00:01.000Z' : null,
        completed_at: null as string | null,
      };
      let releaseUpsert!: () => void;
      const upsertGate = new Promise<void>((resolve) => {
        releaseUpsert = resolve;
      });
      let notifyUpsertStarted!: () => void;
      const upsertStarted = new Promise<void>((resolve) => {
        notifyUpsertStarted = resolve;
      });
      const persistence = {
        createSession: vi.fn(async () => undefined),
        getSubAgentTasksByParentSession: vi.fn(async () => [{ ...storedRow }]),
        upsertSubAgentTask: vi.fn(async (row: typeof storedRow) => {
          notifyUpsertStarted();
          await upsertGate;
          storedRow = { ...row };
        }),
      };
      const { coordinator } = createCoordinator({ persistence });

      let firstReadSettled = false;
      const firstRead = coordinator.getTasksByParentSessionDurable('parent-session').finally(() => {
        firstReadSettled = true;
      });
      await upsertStarted;
      await Promise.resolve();
      expect.soft(firstReadSettled).toBe(false);

      releaseUpsert();
      const [terminalized] = await firstRead;
      expect(terminalized).toMatchObject({
        id: `stale-${status}`,
        status: 'error',
        error: 'Sub-agent run was interrupted by an application restart.',
      });
      expect(terminalized.completedAt).toBeTypeOf('string');
      expect(persistence.upsertSubAgentTask).toHaveBeenCalledTimes(1);

      const [readAgain] = await coordinator.getTasksByParentSessionDurable('parent-session');
      expect(readAgain.completedAt).toBe(terminalized.completedAt);
      expect(readAgain.status).toBe('error');
      expect(persistence.upsertSubAgentTask).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['pending', 'running'] as const)(
    'single-flights concurrent durable reads of the same stale %s task',
    async (status) => {
      let storedRow = {
        id: `concurrent-stale-${status}`,
        role: 'worker' as const,
        description: `Concurrent stale ${status} worker`,
        prompt: 'Terminalize once',
        status,
        result: null,
        error: null,
        parent_task_id: null,
        parent_session_id: 'parent-session',
        child_session_id: `subagent-concurrent-stale-${status}`,
        project_context: null,
        depth: 0,
        created_at: '2026-07-31T00:00:00.000Z',
        started_at: status === 'running' ? '2026-07-31T00:00:01.000Z' : null,
        completed_at: null as string | null,
      };
      let releaseUpsert!: () => void;
      const upsertGate = new Promise<void>((resolve) => {
        releaseUpsert = resolve;
      });
      let notifyUpsertStarted!: () => void;
      const upsertStarted = new Promise<void>((resolve) => {
        notifyUpsertStarted = resolve;
      });
      const persistence = {
        createSession: vi.fn(async () => undefined),
        getSubAgentTasksByParentSession: vi.fn(async () => [{ ...storedRow }]),
        upsertSubAgentTask: vi.fn(async (row: typeof storedRow) => {
          notifyUpsertStarted();
          await upsertGate;
          storedRow = { ...row };
        }),
      };
      const { coordinator } = createCoordinator({ persistence });

      const reads = Promise.all([
        coordinator.getTasksByParentSessionDurable('parent-session'),
        coordinator.getTasksByParentSessionDurable('parent-session'),
      ]);
      await upsertStarted;
      await Promise.resolve();
      expect.soft(persistence.upsertSubAgentTask).toHaveBeenCalledTimes(1);
      releaseUpsert();

      const [[first], [second]] = await reads;
      expect(first).toMatchObject({ status: 'error' });
      expect(second).toEqual(first);
      expect(first.completedAt).toBeTypeOf('string');
      expect(persistence.upsertSubAgentTask).toHaveBeenCalledTimes(1);
    }
  );

  it('clears a failed durable-read flight so restart terminalization can be retried', async () => {
    const row = {
      id: 'retry-stale-running',
      role: 'worker' as const,
      description: 'Retry stale running worker',
      prompt: 'Retry terminal persistence',
      status: 'running' as const,
      result: null,
      error: null,
      parent_task_id: null,
      parent_session_id: 'parent-session',
      child_session_id: 'subagent-retry-stale-running',
      project_context: null,
      depth: 0,
      created_at: '2026-07-31T00:00:00.000Z',
      started_at: '2026-07-31T00:00:01.000Z',
      completed_at: null,
    };
    const persistence = {
      createSession: vi.fn(async () => undefined),
      getSubAgentTasksByParentSession: vi.fn(async () => [{ ...row }]),
      upsertSubAgentTask: vi
        .fn()
        .mockRejectedValueOnce(new Error('restart terminal persistence failed'))
        .mockResolvedValueOnce(undefined),
    };
    const { coordinator } = createCoordinator({ persistence });

    await expect(coordinator.getTasksByParentSessionDurable('parent-session')).rejects.toThrow(
      'restart terminal persistence failed'
    );
    await expect(coordinator.getTasksByParentSessionDurable('parent-session')).resolves.toEqual([
      expect.objectContaining({ status: 'error' }),
    ]);
    expect(persistence.upsertSubAgentTask).toHaveBeenCalledTimes(2);
  });

  it('can scope a directly created task to its visible parent session', () => {
    const { coordinator } = createCoordinator();
    coordinator.createTask(
      'worker',
      'inspect-summary',
      'Inspect the summary',
      undefined,
      undefined,
      'session-direct'
    );

    expect(coordinator.getTasksByParentSession('session-direct')).toEqual([
      expect.objectContaining({ description: 'inspect-summary', status: 'pending' }),
    ]);
  });

  it('retains terminal and active tasks by parent session for the summary panel', async () => {
    const { coordinator } = createCoordinator();
    await coordinator.fanOut({
      parentSessionId: 'session-summary',
      subtasks: [
        { label: 'inspect-renderer', prompt: 'Inspect renderer' },
        { label: 'review-ipc', prompt: 'Review IPC' },
      ],
    });
    await coordinator.fanOut({
      parentSessionId: 'another-session',
      subtasks: [{ label: 'unrelated', prompt: 'Ignore me' }],
    });

    expect(
      coordinator.getTasksByParentSession('session-summary').map((task) => task.description)
    ).toEqual(['inspect-renderer', 'review-ipc']);
    expect(
      coordinator
        .getTasksByParentSession('session-summary')
        .every((task) => task.status === 'complete')
    ).toBe(true);
  });

  it('spawns all subtasks and returns a team with matching entries', async () => {
    const { coordinator } = createCoordinator();
    const result = await coordinator.fanOut({
      subtasks: [
        { label: 'task-a', prompt: 'Do A' },
        { label: 'task-b', prompt: 'Do B' },
        { label: 'task-c', prompt: 'Do C' },
      ],
    });

    expect(result.teamId).toBeTruthy();
    expect(result.status).toBe('complete');
    expect(result.subtasks).toHaveLength(3);
    expect(result.subtasks.map((s) => s.subtaskLabel)).toEqual(['task-a', 'task-b', 'task-c']);
    expect(result.subtasks.every((s) => s.status === 'complete')).toBe(true);
    expect(result.completedAt).toBeTruthy();
  });

  it('generates a teamId when none is provided', async () => {
    const { coordinator } = createCoordinator();
    const r1 = await coordinator.fanOut({ subtasks: [{ label: 'x', prompt: 'p' }] });
    const r2 = await coordinator.fanOut({ subtasks: [{ label: 'x', prompt: 'p' }] });
    expect(r1.teamId).not.toBe(r2.teamId);
  });

  it('uses the provided teamId', async () => {
    const { coordinator } = createCoordinator();
    const result = await coordinator.fanOut({
      teamId: 'my-team',
      subtasks: [{ label: 'x', prompt: 'p' }],
    });
    expect(result.teamId).toBe('my-team');
  });

  it('rejects when no subtasks are given', async () => {
    const { coordinator } = createCoordinator();
    await expect(coordinator.fanOut({ subtasks: [] })).rejects.toThrow(
      'fanOut requires at least one subtask'
    );
  });

  it('rejects when more than 5 subtasks are given', async () => {
    const { coordinator } = createCoordinator();
    const tooMany = Array.from({ length: 6 }, (_, i) => ({
      label: `t-${i}`,
      prompt: 'p',
    }));
    await expect(coordinator.fanOut({ subtasks: tooMany })).rejects.toThrow('at most 5 subtasks');
  });

  it('rejects a child-count budget before creating or starting any child', async () => {
    const { coordinator, getCallCount } = createCoordinator();

    await expect(
      coordinator.fanOut({
        parentSessionId: 'budget-parent',
        budget: { maxChildren: 1 },
        subtasks: [
          { label: 'first', prompt: 'Inspect first area' },
          { label: 'second', prompt: 'Inspect second area' },
        ],
      })
    ).rejects.toThrow('Delegation budget exceeded: 2 children requested, limit is 1.');

    expect(getCallCount()).toBe(0);
    expect(coordinator.getTasksByParentSession('budget-parent')).toEqual([]);
  });

  it.each([
    ['maxChildren', { maxChildren: 0 }],
    ['maxElapsedMs', { maxElapsedMs: 0 }],
  ] as const)('rejects an invalid %s budget before creating children', async (field, budget) => {
    const { coordinator, getCallCount } = createCoordinator();

    await expect(
      coordinator.fanOut({
        parentSessionId: 'invalid-budget-parent',
        budget,
        subtasks: [{ label: 'child', prompt: 'Inspect area' }],
      })
    ).rejects.toThrow(`Delegation budget ${field} must be a positive integer.`);

    expect(getCallCount()).toBe(0);
    expect(coordinator.getTasksByParentSession('invalid-budget-parent')).toEqual([]);
  });

  it('fails closed with verifiable usage when the team elapsed budget is exceeded', async () => {
    const { coordinator } = createCoordinator({ responseDelay: 100 });

    const result = await coordinator.fanOut({
      teamId: 'elapsed-budget',
      budget: { maxChildren: 2, maxElapsedMs: 10 },
      subtasks: [
        { label: 'first', prompt: 'Inspect first area' },
        { label: 'second', prompt: 'Inspect second area' },
      ],
    });

    expect(result).toMatchObject({
      teamId: 'elapsed-budget',
      status: 'error',
      error: 'Delegation budget exceeded: elapsed time exceeded the 10ms limit.',
      budget: {
        maxChildren: 2,
        maxElapsedMs: 10,
        childCount: 2,
        exceeded: 'maxElapsedMs',
      },
    });
    expect(result.budget?.elapsedMs).toBeGreaterThanOrEqual(10);
    expect(result.completedAt).toBeTruthy();
    expect(result.subtasks.every((subtask) => subtask.status === 'cancelled')).toBe(true);
  });

  it('restores the ambient parent when task creation fails', async () => {
    const { coordinator } = createCoordinator();
    coordinator.setParentSessionId('original-parent');

    await expect(
      coordinator.fanOut({
        parentSessionId: 'temporary-parent',
        subtasks: [{ label: 'invalid', prompt: '   ' }],
      })
    ).rejects.toThrow('Sub-agent prompt is required');
    expect(coordinator.getParentSessionId()).toBe('original-parent');
  });

  it('runs subtasks in parallel (wall-clock < serial sum)', async () => {
    const { coordinator } = createCoordinator({ responseDelay: 50 });
    const start = Date.now();
    await coordinator.fanOut({
      subtasks: [
        { label: 'a', prompt: 'p' },
        { label: 'b', prompt: 'p' },
        { label: 'c', prompt: 'p' },
      ],
    });
    const elapsed = Date.now() - start;
    // 3 tasks at 50ms each serial would be ~150ms; parallel should be well under 120ms.
    expect(elapsed).toBeLessThan(120);
  });

  it('sets parentSessionId on created tasks when provided', async () => {
    const { coordinator } = createCoordinator();
    const result = await coordinator.fanOut({
      subtasks: [{ label: 'x', prompt: 'p' }],
      parentSessionId: 'session-42',
    });
    const task = coordinator.getTask(result.subtasks[0].taskId);
    expect(task?.parentSessionId).toBe('session-42');
  });

  it('respects waitForAll: false (fire-and-forget)', async () => {
    const { coordinator } = createCoordinator({ responseDelay: 100 });
    const result = await coordinator.fanOut({
      subtasks: [{ label: 'x', prompt: 'p' }],
      waitForAll: false,
    });
    // Status should be 'running' since we didn't wait.
    expect(result.status).toBe('running');
    expect(result.completedAt).toBeUndefined();
  });
});

// ── fanIn ─────────────────────────────────────────────────────────────────

describe('SubAgentCoordinator.fanIn', () => {
  it('waits for all subtasks and returns complete status', async () => {
    const { coordinator } = createCoordinator();
    const team = await coordinator.fanOut({
      teamId: 'fin-test',
      subtasks: [
        { label: 'a', prompt: 'p' },
        { label: 'b', prompt: 'p' },
      ],
    });
    expect(team.status).toBe('complete');

    // fanIn on already-complete team returns immediately.
    const result = await coordinator.fanIn('fin-test');
    expect(result.status).toBe('complete');
    expect(result.subtasks.every((s) => s.status === 'complete')).toBe(true);
  });

  it('throws for a nonexistent team', async () => {
    const { coordinator } = createCoordinator();
    await expect(coordinator.fanIn('no-such-team')).rejects.toThrow('not found');
  });

  it('waits for a fire-and-forget team to finish', async () => {
    const { coordinator } = createCoordinator({ responseDelay: 30 });
    const team = await coordinator.fanOut({
      teamId: 'bg-team',
      subtasks: [{ label: 'a', prompt: 'p' }],
      waitForAll: false,
    });
    expect(team.status).toBe('running');

    const result = await coordinator.fanIn('bg-team');
    expect(result.status).toBe('complete');
    expect(result.subtasks[0].status).toBe('complete');
  });
});

// ── synthesize ────────────────────────────────────────────────────────────

describe('SubAgentCoordinator.synthesize', () => {
  it('produces a prompt containing all subtask results', async () => {
    const { coordinator } = createCoordinator();
    const team = await coordinator.fanOut({
      teamId: 'syn-test',
      subtasks: [
        { label: 'analysis', prompt: 'Analyze X' },
        { label: 'review', prompt: 'Review Y' },
      ],
    });

    const prompt = coordinator.synthesize('syn-test');
    expect(prompt).toContain('analysis');
    expect(prompt).toContain('review');
    expect(prompt).toContain('coordinator');
    // Each result should appear.
    for (const sub of team.subtasks) {
      expect(prompt).toContain(`result-for-subagent-${sub.taskId}`);
    }
  });

  it('throws for a nonexistent team', () => {
    const { coordinator } = createCoordinator();
    expect(() => coordinator.synthesize('nope')).toThrow('not found');
  });

  it('marks errors in the synthesis prompt', async () => {
    const { coordinator } = createCoordinator({ failAfter: 0 });
    const team = await coordinator.fanOut({
      teamId: 'err-team',
      subtasks: [{ label: 'will-fail', prompt: 'p' }],
    });
    // The task should have errored.
    expect(team.subtasks[0].status).toBe('error');

    const prompt = coordinator.synthesize('err-team');
    expect(prompt).toContain('ERROR');
  });
});

// ── getTeamStatus / getAllTeams ────────────────────────────────────────────

describe('SubAgentCoordinator.getTeamStatus', () => {
  it('returns undefined for unknown teamId', async () => {
    const { coordinator } = createCoordinator();
    expect(coordinator.getTeamStatus('nope')).toBeUndefined();
  });

  it('returns a snapshot that reflects current task statuses', async () => {
    const { coordinator } = createCoordinator();
    await coordinator.fanOut({
      teamId: 'snap',
      subtasks: [{ label: 'a', prompt: 'p' }],
    });
    const status = coordinator.getTeamStatus('snap');
    expect(status).toBeDefined();
    expect(status!.status).toBe('complete');
    expect(status!.subtasks[0].status).toBe('complete');
  });
});

describe('SubAgentCoordinator.getAllTeams', () => {
  it('lists all tracked teams', async () => {
    const { coordinator } = createCoordinator();
    await coordinator.fanOut({ teamId: 't1', subtasks: [{ label: 'a', prompt: 'p' }] });
    await coordinator.fanOut({ teamId: 't2', subtasks: [{ label: 'b', prompt: 'p' }] });
    const all = coordinator.getAllTeams();
    expect(all).toHaveLength(2);
    expect(all.map((t) => t.teamId).sort()).toEqual(['t1', 't2']);
  });
});

// ── Error handling ────────────────────────────────────────────────────────

describe('SubAgentCoordinator fan-out error resilience', () => {
  it('handles partial failures gracefully', async () => {
    let callNum = 0;
    const coordinator = new SubAgentCoordinator({
      config: { maxConcurrentWorkers: 5, timeout: 5000, maxDepth: 2 },
      loadAgentBridge: async () => ({
        sendMessage: vi.fn(async () => {
          callNum++;
          if (callNum === 2) throw new Error('Simulated failure');
          await new Promise((r) => setTimeout(r, 5));
          return `ok-${callNum}`;
        }),
        cancelSubAgentRun: vi.fn(async () => ({})),
      }),
    });

    const team = await coordinator.fanOut({
      teamId: 'partial',
      subtasks: [
        { label: 'ok-1', prompt: 'p' },
        { label: 'fail', prompt: 'p' },
        { label: 'ok-3', prompt: 'p' },
      ],
    });

    expect(team.status).toBe('partial');
    const statuses = team.subtasks.map((s) => s.status);
    expect(statuses.filter((s) => s === 'complete')).toHaveLength(2);
    expect(statuses.filter((s) => s === 'error')).toHaveLength(1);
  });
});
