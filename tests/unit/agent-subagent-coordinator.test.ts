import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kernelConfigStoreMock = vi.hoisted(() => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => kernelConfigStoreMock);

import {
  SubAgentCoordinator,
  subAgentSessionId,
} from '@electron/modules/agent-bridge/sub-agent/coordinator';
import type { SubAgentEventType } from '@electron/modules/agent-bridge/sub-agent/types';
import { AgentBridgeService } from '@electron/modules/agent-bridge/service';
import {
  createUnavailableRunOrchestratorPorts,
  RunOrchestrator,
} from '@electron/modules/agent-bridge/run-orchestrator';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';
import type { ChatSessionDB } from '@electron/services/database-types';

function promptPermissionEngine() {
  return {
    evaluate: vi.fn(async () => ({
      decision: 'prompt' as const,
      ruleId: 'mode.strict',
      risk: 'dangerous' as const,
      reason: 'Approval required.',
      decisionSource: 'mode' as const,
      recoverable: true,
      recoveryAction: 'request-approval' as const,
    })),
    resolvePrompt: vi.fn(async (_request: unknown, resolution: { action: string }) => ({
      decision: resolution.action.startsWith('allow-') ? ('allow' as const) : ('deny' as const),
      ruleId: `user.${resolution.action}`,
      risk: 'dangerous' as const,
      reason: 'User resolved approval.',
      decisionSource: 'user' as const,
      recoverable: false,
    })),
    setProfile: vi.fn(),
  };
}

interface BridgeCall {
  sessionId: string;
  message: string;
  subAgentTaskId?: string;
}

/** A controllable fake of the agent bridge for deterministic coordinator tests. */
function createFakeBridge(
  options: {
    /** Resolver per call; defaults to immediate `content` echo. */
    handler?: (call: BridgeCall) => Promise<string | { content: string }>;
  } = {}
) {
  const calls: BridgeCall[] = [];
  const cancelled: string[] = [];
  const bridge = {
    async sendMessage(request: {
      sessionId: string;
      message: string;
      subAgent?: { taskId: string };
    }) {
      const call: BridgeCall = {
        sessionId: request.sessionId,
        message: request.message,
        subAgentTaskId: request.subAgent?.taskId,
      };
      calls.push(call);
      if (options.handler) return options.handler(call);
      return { content: `done:${request.message}` };
    },
    async cancelSubAgentRun(sessionId: string) {
      cancelled.push(sessionId);
      return { ok: true, cancelled: true };
    },
  };
  return { bridge, calls, cancelled };
}

function makeCoordinator(
  bridge: ReturnType<typeof createFakeBridge>['bridge'],
  config?: Partial<{ maxConcurrentWorkers: number; timeout: number; maxDepth: number }>
) {
  return new SubAgentCoordinator({
    config,
    loadAgentBridge: async () => bridge,
  });
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SubAgentCoordinator', () => {
  it('runs a worker task and records its result through the bridge', async () => {
    const { bridge, calls } = createFakeBridge();
    const coordinator = makeCoordinator(bridge);

    const task = coordinator.createTask('worker', 'echo', 'hello');
    expect(task.depth).toBe(0);
    expect(task.status).toBe('pending');

    const finished = await coordinator.startTask(task.id);
    expect(finished.status).toBe('complete');
    expect(finished.result).toBe('done:hello');
    expect(calls).toHaveLength(1);
    expect(calls[0].sessionId).toBe(subAgentSessionId(task.id));
    expect(calls[0].subAgentTaskId).toBe(task.id);
  });

  it('routes approvals to the parent only while the child bridge run is active', async () => {
    let releaseRun: ((value: { content: string }) => void) | undefined;
    const { bridge } = createFakeBridge({
      handler: () =>
        new Promise((resolve) => {
          releaseRun = resolve;
        }),
    });
    const coordinator = makeCoordinator(bridge);
    const task = coordinator.createTask(
      'worker',
      'deferred',
      'deferred',
      undefined,
      undefined,
      'parent-session'
    );
    const childSessionId = subAgentSessionId(task.id);

    const running = coordinator.startTask(task.id);
    await vi.waitFor(() => expect(releaseRun).toBeTypeOf('function'));
    expect(coordinator.getApprovalPresentationOwner(childSessionId)).toBe('parent-session');

    releaseRun?.({ content: 'done' });
    await running;
    expect(coordinator.getApprovalPresentationOwner(childSessionId)).toBe(childSessionId);
  });

  it('rejects empty prompts before a sub-agent reaches the bridge', () => {
    const { bridge, calls } = createFakeBridge();
    const coordinator = makeCoordinator(bridge);

    expect(() => coordinator.createTask('worker', 'empty', '   ')).toThrow(
      /Sub-agent prompt is required/
    );
    expect(calls).toHaveLength(0);
  });

  it('emits a lifecycle event stream for a successful task', async () => {
    const { bridge } = createFakeBridge();
    const coordinator = makeCoordinator(bridge);
    const events: SubAgentEventType[] = [];
    coordinator.subscribe((event) => events.push(event.type));

    const task = coordinator.createTask('worker', 'echo', 'hi');
    await coordinator.startTask(task.id);

    expect(events).toEqual(['created', 'started', 'complete']);
  });

  it('wraps reviewer tasks with a critical-review framing', async () => {
    const { bridge, calls } = createFakeBridge();
    const coordinator = makeCoordinator(bridge);

    const task = coordinator.createTask('reviewer', 'review', 'the diff under review');
    await coordinator.startTask(task.id);

    expect(calls[0].message).toContain('reviewer sub-agent');
    expect(calls[0].message).toContain('the diff under review');
  });

  it('links nested delegations to their parent and enforces the depth limit', async () => {
    let nestedChildId: string | undefined;
    const { bridge } = createFakeBridge({
      handler: async (call) => {
        // Simulate the running parent delegating again from inside its run.
        if (call.message === 'parent') {
          const child = coordinator.createTask('worker', 'child', 'child-prompt');
          nestedChildId = child.id;
          expect(child.parentTaskId).toBe(call.subAgentTaskId);
          expect(child.depth).toBe(1);
        }
        return { content: 'ok' };
      },
    });
    const coordinator = makeCoordinator(bridge, { maxDepth: 1 });

    const parent = coordinator.createTask('worker', 'parent', 'parent');
    await coordinator.startTask(parent.id);

    expect(nestedChildId).toBeDefined();
    expect(coordinator.getTasksByParent(parent.id).map((t) => t.id)).toEqual([nestedChildId]);
  });

  it('throws when recursion would exceed the configured depth limit', async () => {
    const { bridge } = createFakeBridge({
      handler: async (call) => {
        if (call.message === 'depth-0') {
          // depth 1 is allowed (maxDepth 1)…
          const child = coordinator.createTask('worker', 'd1', 'depth-1');
          await coordinator.startTask(child.id);
        }
        if (call.message === 'depth-1') {
          // …but depth 2 must be rejected.
          expect(() => coordinator.createTask('worker', 'd2', 'depth-2')).toThrow(/depth 2/);
        }
        return { content: 'ok' };
      },
    });
    const coordinator = makeCoordinator(bridge, { maxDepth: 1 });

    const root = coordinator.createTask('worker', 'root', 'depth-0');
    await coordinator.startTask(root.id);
  });

  it('bounds concurrency to maxConcurrentWorkers', async () => {
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const { bridge } = createFakeBridge({
      handler: () =>
        new Promise((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          releases.push(() => {
            active -= 1;
            resolve({ content: 'ok' });
          });
        }),
    });
    const coordinator = makeCoordinator(bridge, { maxConcurrentWorkers: 2 });

    const tasks = [0, 1, 2, 3].map((n) => coordinator.createTask('worker', `t${n}`, `t${n}`));
    const running = tasks.map((t) => coordinator.startTask(t.id));

    // Let the scheduler admit the first batch.
    await new Promise((r) => setTimeout(r, 0));
    expect(active).toBe(2);

    // Drain in waves; never more than 2 in flight at once.
    while (releases.length > 0) {
      releases.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all(running);
    expect(peak).toBe(2);
  });

  it('times out a stuck task and cancels its underlying run', async () => {
    const { bridge, cancelled } = createFakeBridge({
      // Never resolves — forces the timeout path.
      handler: () => new Promise(() => undefined),
    });
    const coordinator = makeCoordinator(bridge, { timeout: 10 });

    const task = coordinator.createTask('worker', 'stuck', 'stuck');
    const finished = await coordinator.startTask(task.id);

    expect(finished.status).toBe('timeout');
    expect(finished.error).toMatch(/timed out/);
    expect(cancelled).toContain(subAgentSessionId(task.id));
  });

  it('cancels a running task and ignores its late completion', async () => {
    let resolveRun: ((value: { content: string }) => void) | undefined;
    const { bridge, cancelled } = createFakeBridge({
      handler: () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        }),
    });
    const coordinator = makeCoordinator(bridge);

    const task = coordinator.createTask(
      'worker',
      'cancel-me',
      'cancel-me',
      undefined,
      undefined,
      'parent-session'
    );
    const childSessionId = subAgentSessionId(task.id);
    const running = coordinator.startTask(task.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(coordinator.getApprovalPresentationOwner(childSessionId)).toBe('parent-session');

    await coordinator.cancelTask(task.id);
    expect(coordinator.getTask(task.id)?.status).toBe('cancelled');
    expect(cancelled).toContain(subAgentSessionId(task.id));
    expect(coordinator.getApprovalPresentationOwner(childSessionId)).toBe(childSessionId);

    // A completion that lands after the cancel must not resurrect the task.
    resolveRun?.({ content: 'late' });
    await running;
    expect(coordinator.getTask(task.id)?.status).toBe('cancelled');
    expect(coordinator.getTask(task.id)?.result).toBeUndefined();
  });

  it('cancels a child pending approval through root orchestrator, coordinator, and service', async () => {
    let childService!: AgentBridgeService;
    let approvalDecision!: Promise<unknown>;
    let notifyChildStarted!: () => void;
    const childStarted = new Promise<void>((resolve) => {
      notifyChildStarted = resolve;
    });
    const coordinator = new SubAgentCoordinator({
      loadAgentBridge: async () => ({
        sendMessage: async () => {
          notifyChildStarted();
          await approvalDecision;
          return { content: 'cancelled child' };
        },
        cancelSubAgentRun: (sessionId) => childService.cancelSubAgentRun(sessionId),
      }),
    });
    const task = coordinator.createTask(
      'worker',
      'pending approval child',
      'wait for parent approval',
      undefined,
      undefined,
      'root-session'
    );
    const childSessionId = subAgentSessionId(task.id);
    let presentedToolCallId = '';
    let resolution: Record<string, unknown> | undefined;
    const approvalManager = new ApprovalManager({
      permissionEngine: promptPermissionEngine(),
      sendToSession: (_sessionId, channel, payload) => {
        if (channel === 'tool:request-approval') presentedToolCallId = payload.toolCallId;
        if (channel === 'tool:approval-resolved') {
          resolution = payload as unknown as Record<string, unknown>;
        }
        return { delivered: 1 };
      },
    });
    const approvalController = new AbortController();
    approvalDecision = approvalManager.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'printf child' },
      { risk: 'dangerous', category: 'shell', reason: 'approval required' },
      approvalController.signal
    );

    const callbacks = {
      getConfig: vi.fn(() => null),
      sendToRenderer: vi.fn(),
      sendRunEvent: vi.fn(),
      flushRunEventCoalescer: vi.fn(),
      emitPatchUpdate: vi.fn(),
      sendChangeSummary: vi.fn(async () => undefined),
    };
    const childOrchestrator = new RunOrchestrator(callbacks, {
      ports: createUnavailableRunOrchestratorPorts(),
    });
    const childKernelCancel = vi.fn(async () => undefined);
    childOrchestrator.kernelManager.subAgentRuns.set(childSessionId, {
      runId: 'child-run',
      kernelId: 'child-kernel',
      adapter: { cancel: childKernelCancel } as never,
      phase: 'running',
    });
    (
      childOrchestrator as unknown as {
        approvalControllers: Map<string, { runId: string; controller: AbortController }>;
      }
    ).approvalControllers.set(childSessionId, {
      runId: 'child-run',
      controller: approvalController,
    });
    childService = new AgentBridgeService();
    (
      childService as unknown as {
        orchestrator: RunOrchestrator;
      }
    ).orchestrator = childOrchestrator;

    const childRun = coordinator.startTask(task.id);
    await childStarted;
    await vi.waitFor(() => expect(approvalManager.getPendingCalls()).toHaveLength(1));

    const rootPorts = createUnavailableRunOrchestratorPorts();
    rootPorts.subAgents = coordinator;
    const rootOrchestrator = new RunOrchestrator(callbacks, { ports: rootPorts });
    const rootKernelCancel = vi
      .spyOn(rootOrchestrator.kernelManager.nativeKernel, 'cancel')
      .mockResolvedValue();
    rootOrchestrator.kernelManager.setActiveRun({
      runId: 'root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    await expect(rootOrchestrator.cancelActiveRun('root-session')).resolves.toMatchObject({
      ok: true,
      cancelled: true,
    });
    await childRun;

    expect(rootKernelCancel).toHaveBeenCalledWith('root-run');
    expect(childKernelCancel).toHaveBeenCalledWith('child-run');
    expect(approvalManager.getPendingCalls()).toEqual([]);
    expect(resolution).toEqual({
      sessionId: 'root-session',
      runId: 'root-session',
      toolCallId: presentedToolCallId,
      status: 'rejected',
      reason: 'cancelled',
    });
    expect(coordinator.getTask(task.id)).toMatchObject({ status: 'cancelled' });
    approvalManager.clearAll();
  });

  it('cancels a task subtree durably while preserving terminal descendants', async () => {
    const deferred = new Map<string, (value: { content: string }) => void>();
    const cancelled: string[] = [];
    const persisted: Array<{ id: string; status: string; completed_at?: string | null }> = [];
    const coordinator = new SubAgentCoordinator({
      config: { maxConcurrentWorkers: 2, timeout: 5000, maxDepth: 3 },
      loadAgentBridge: async () => ({
        sendMessage: async ({ sessionId, message }) => {
          if (message === 'complete') return { content: 'terminal-result' };
          if (message === 'fail') throw new Error('terminal-error');
          return new Promise<{ content: string }>((resolve) => {
            deferred.set(sessionId, resolve);
          });
        },
        cancelSubAgentRun: async (sessionId) => {
          cancelled.push(sessionId);
          return { ok: true, cancelled: true };
        },
      }),
      loadPersistence: async () => ({
        createSession: vi.fn(async () => undefined),
        getSubAgentTasksByParentSession: vi.fn(async () => []),
        upsertSubAgentTask: vi.fn(async (row) => {
          persisted.push({
            id: row.id,
            status: row.status,
            completed_at: row.completed_at,
          });
        }),
      }),
    });

    const root = coordinator.createTask(
      'worker',
      'root',
      'hold-root',
      undefined,
      undefined,
      'session-a'
    );
    const activeChild = coordinator.createTask(
      'worker',
      'active',
      'hold-child',
      root.id,
      undefined,
      'session-a'
    );
    const queuedGrandchild = coordinator.createTask(
      'worker',
      'queued',
      'hold-queued',
      activeChild.id,
      undefined,
      'session-a'
    );
    const completedChild = coordinator.createTask(
      'worker',
      'completed',
      'complete',
      root.id,
      undefined,
      'session-a'
    );
    const failedChild = coordinator.createTask(
      'worker',
      'failed',
      'fail',
      root.id,
      undefined,
      'session-a'
    );
    await coordinator.startTask(completedChild.id);
    await coordinator.startTask(failedChild.id);
    const completedBefore = { ...coordinator.getTask(completedChild.id)! };
    const failedBefore = { ...coordinator.getTask(failedChild.id)! };

    const rootRun = coordinator.startTask(root.id);
    const childRun = coordinator.startTask(activeChild.id);
    await vi.waitFor(() => expect(deferred.size).toBe(2));
    const queuedRun = coordinator.startTask(queuedGrandchild.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(coordinator.getTask(queuedGrandchild.id)?.status).toBe('pending');

    const cancelledEvents: string[] = [];
    coordinator.subscribe((event) => {
      if (event.type === 'cancelled') cancelledEvents.push(event.task.id);
    });

    const first = await coordinator.cancelTask(root.id);
    const completedAt = new Map(
      [root, activeChild, queuedGrandchild].map((task) => [
        task.id,
        coordinator.getTask(task.id)?.completedAt,
      ])
    );
    const persistenceCount = persisted.length;
    const second = await coordinator.cancelTask(root.id);

    expect(first).toEqual({ matched: 5, cancelledTasks: 3, runningCancelled: 2 });
    expect(second).toEqual({ matched: 5, cancelledTasks: 0, runningCancelled: 0 });
    expect(cancelledEvents.sort()).toEqual([root.id, activeChild.id, queuedGrandchild.id].sort());
    expect(cancelled.sort()).toEqual(
      [subAgentSessionId(root.id), subAgentSessionId(activeChild.id)].sort()
    );
    expect(persisted).toHaveLength(persistenceCount);

    for (const task of [root, activeChild, queuedGrandchild]) {
      expect(coordinator.getTask(task.id)).toMatchObject({
        status: 'cancelled',
        error: 'Cancelled',
        completedAt: completedAt.get(task.id),
      });
      expect(persisted.some((row) => row.id === task.id && row.status === 'cancelled')).toBe(true);
    }
    expect(coordinator.getTask(completedChild.id)).toEqual(completedBefore);
    expect(coordinator.getTask(failedChild.id)).toEqual(failedBefore);
    expect(cancelled).not.toContain(subAgentSessionId(queuedGrandchild.id));

    deferred.get(subAgentSessionId(root.id))?.({ content: 'late-root' });
    deferred.get(subAgentSessionId(activeChild.id))?.({ content: 'late-child' });
    await Promise.all([rootRun, childRun, queuedRun]);
    expect(coordinator.getTask(root.id)?.result).toBeUndefined();
    expect(coordinator.getTask(activeChild.id)?.result).toBeUndefined();
    expect(coordinator.getTask(queuedGrandchild.id)?.startedAt).toBeUndefined();
  });

  it('acknowledges durable pending tasks and parents nested child sessions to their direct child thread', async () => {
    const createdSessions: Array<{ id: string; parent_session_id?: string | null }> = [];
    const persisted: Array<{ id: string; status: string }> = [];
    const coordinator = new SubAgentCoordinator({
      loadAgentBridge: async () => createFakeBridge().bridge,
      loadPersistence: async () => ({
        createSession: vi.fn(async (session) => {
          createdSessions.push({ id: session.id, parent_session_id: session.parent_session_id });
        }),
        getSessionById: vi.fn(async () => undefined),
        getSubAgentTasksByParentSession: vi.fn(async () => []),
        upsertSubAgentTask: vi.fn(async (row) => {
          persisted.push({ id: row.id, status: row.status });
        }),
      }),
    });

    const parent = await coordinator.createTaskDurable(
      'worker',
      'parent',
      'inspect parent',
      undefined,
      undefined,
      'root-session'
    );
    const child = await coordinator.createTaskDurable(
      'reviewer',
      'child',
      'inspect child',
      parent.id,
      undefined,
      'root-session'
    );

    expect(parent).toMatchObject({
      status: 'pending',
      childSessionId: subAgentSessionId(parent.id),
    });
    expect(child).toMatchObject({ status: 'pending', parentSessionId: 'root-session' });
    expect(createdSessions).toEqual([
      { id: subAgentSessionId(parent.id), parent_session_id: 'root-session' },
      { id: subAgentSessionId(child.id), parent_session_id: subAgentSessionId(parent.id) },
    ]);
    expect(persisted).toEqual([
      { id: parent.id, status: 'pending' },
      { id: child.id, status: 'pending' },
    ]);
  });

  it('inherits project identity through nested child sessions while preserving direct parents', async () => {
    const workspaceRoot = '/persisted/project-root';
    const sessions = new Map<string, ChatSessionDB>([
      [
        'root-session',
        {
          id: 'root-session',
          title: 'Root',
          description: '',
          updated_at: '2026-08-04T00:00:00.000Z',
          mode: 'agent',
          project_id: 'project-1',
          workspace_root: workspaceRoot,
          workspace_kind: 'project',
          session_kind: 'root',
          parent_session_id: null,
        },
      ],
    ]);
    const coordinator = new SubAgentCoordinator({
      loadAgentBridge: async () => createFakeBridge().bridge,
      loadPersistence: async () => ({
        createSession: vi.fn(async (session) => {
          sessions.set(session.id, {
            ...session,
            updated_at: '2026-08-04T00:00:00.000Z',
          });
        }),
        getSessionById: vi.fn(async (sessionId) => sessions.get(sessionId)),
        getSubAgentTasksByParentSession: vi.fn(async () => []),
        upsertSubAgentTask: vi.fn(async () => undefined),
      }),
    });

    const child = await coordinator.createTaskDurable(
      'worker',
      'project child',
      'inspect project',
      undefined,
      workspaceRoot,
      'root-session'
    );
    const grandchild = await coordinator.createTaskDurable(
      'worker',
      'nested project child',
      'inspect nested project',
      child.id
    );

    expect(sessions.get(subAgentSessionId(child.id))).toMatchObject({
      project_id: 'project-1',
      workspace_root: workspaceRoot,
      workspace_kind: 'project',
      session_kind: 'subagent',
      parent_session_id: 'root-session',
    });
    expect(sessions.get(subAgentSessionId(grandchild.id))).toMatchObject({
      project_id: 'project-1',
      workspace_root: workspaceRoot,
      workspace_kind: 'project',
      session_kind: 'subagent',
      parent_session_id: subAgentSessionId(child.id),
    });
  });

  it('cancels only the selected subtree and can separately cancel one parent session', async () => {
    const { bridge, cancelled } = createFakeBridge();
    const coordinator = makeCoordinator(bridge, { maxDepth: 3 });
    const rootA = coordinator.createTask(
      'worker',
      'root-a',
      'root-a',
      undefined,
      undefined,
      'session-a'
    );
    const childA = coordinator.createTask(
      'worker',
      'child-a',
      'child-a',
      rootA.id,
      undefined,
      'session-a'
    );
    const grandchildA = coordinator.createTask(
      'worker',
      'grandchild-a',
      'grandchild-a',
      childA.id,
      undefined,
      'session-a'
    );
    const siblingA = coordinator.createTask(
      'worker',
      'sibling-a',
      'sibling-a',
      rootA.id,
      undefined,
      'session-a'
    );
    const independentA = coordinator.createTask(
      'worker',
      'independent-a',
      'independent-a',
      undefined,
      undefined,
      'session-a'
    );
    const rootB = coordinator.createTask(
      'worker',
      'root-b',
      'root-b',
      undefined,
      undefined,
      'session-b'
    );

    await expect(coordinator.cancelTask(childA.id)).resolves.toEqual({
      matched: 2,
      cancelledTasks: 2,
      runningCancelled: 0,
    });
    expect(coordinator.getTask(childA.id)?.status).toBe('cancelled');
    expect(coordinator.getTask(grandchildA.id)?.status).toBe('cancelled');
    for (const task of [rootA, siblingA, independentA, rootB]) {
      expect(coordinator.getTask(task.id)?.status).toBe('pending');
    }

    await expect(coordinator.cancelTasksForParentSession('session-a')).resolves.toEqual({
      matched: 5,
      cancelledTasks: 3,
      runningCancelled: 0,
    });
    expect(coordinator.getTask(rootA.id)?.status).toBe('cancelled');
    expect(coordinator.getTask(siblingA.id)?.status).toBe('cancelled');
    expect(coordinator.getTask(independentA.id)?.status).toBe('cancelled');
    expect(coordinator.getTask(rootB.id)?.status).toBe('pending');
    expect(cancelled).toEqual([]);
  });

  it('fences late descendants until a new root run explicitly reopens the session', async () => {
    const { bridge } = createFakeBridge();
    const coordinator = makeCoordinator(bridge, { maxDepth: 3 });
    const root = coordinator.createTask(
      'worker',
      'root',
      'root',
      undefined,
      undefined,
      'session-a'
    );

    await coordinator.cancelTask(root.id);
    expect(() => coordinator.createTask('worker', 'late-child', 'late-child', root.id)).toThrow(
      /cancelled parent/
    );

    await coordinator.cancelTasksForParentSession('session-a');
    expect(() =>
      coordinator.createTask('worker', 'late-root', 'late-root', undefined, undefined, 'session-a')
    ).toThrow(/parent session .* is cancelled/);

    coordinator.setParentSessionId('session-a');
    expect(
      coordinator.createTask('worker', 'next-run', 'next-run', undefined, undefined, 'session-a')
    ).toMatchObject({ status: 'pending', parentSessionId: 'session-a' });
  });

  it('fails cancellation when the durable store cannot be loaded', async () => {
    const coordinator = new SubAgentCoordinator({
      loadPersistence: async () => {
        throw new Error('durable store unavailable');
      },
    });
    const task = coordinator.createTask(
      'worker',
      'durability failure',
      'durability failure',
      undefined,
      undefined,
      'session-a'
    );

    await expect(coordinator.cancelTask(task.id)).rejects.toThrow('durable store unavailable');
  });

  it('keeps the task creation fence after the active kernel rejects cancellation', async () => {
    const coordinator = new SubAgentCoordinator({
      loadAgentBridge: async () => ({
        sendMessage: vi.fn(),
        cancelSubAgentRun: vi.fn(async () => ({ ok: false })),
      }),
      loadPersistence: async () => undefined,
    });
    const parent = coordinator.createTask(
      'worker',
      'uncancelled kernel parent',
      'uncancelled kernel parent',
      undefined,
      undefined,
      'session-a'
    );
    parent.status = 'running';

    await expect(coordinator.cancelTask(parent.id)).rejects.toThrow(
      'active sub-agent run(s) rejected cancellation'
    );
    expect(parent.status).toBe('error');
    expect(() => coordinator.createTask('worker', 'late child', 'late child', parent.id)).toThrow(
      /cancelled parent/
    );
  });
});
