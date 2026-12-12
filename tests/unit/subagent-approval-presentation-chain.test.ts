import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SteeringQueue } from '@oria/agent-core';

const nativeHarness = vi.hoisted(() => ({
  approvals: [] as Array<{
    sessionId: string;
    owner: Record<string, unknown>;
    childSessionId: string;
    toolCallId: string;
  }>,
  approvalHandler: undefined as
    | undefined
    | ((request: {
        sessionId: string;
        toolName: string;
        input: Record<string, unknown>;
        owner: Record<string, unknown>;
        signal?: AbortSignal;
      }) => Promise<{ approved: boolean; reason: string }>),
}));

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

vi.mock('@electron/core/composition/create-native-core', () => ({
  createNativeCore: (request: { permissionOwner?: Record<string, unknown> }) => ({
    loop: {
      runTurn: async (turn: { threadId: string; turnId: string }) => {
        const { ToolRegistryHost } = await import('@electron/core/adapters/tool-registry-host');
        const host = new ToolRegistryHost({
          permissionOwner: request.permissionOwner,
          dependencies: {
            classifyRisk: vi.fn(() => ({
              risk: 'dangerous' as const,
              category: 'shell' as const,
              reason: 'approval required',
            })),
            getActiveSessionId: vi.fn(() => null),
            requestApprovalDetailed: vi.fn(),
            requestApprovalForExecution: vi.fn(
              async (
                sessionId: string,
                toolName: string,
                input: Record<string, unknown>,
                owner: Record<string, unknown>,
                signal?: AbortSignal
              ) => {
                if (nativeHarness.approvalHandler) {
                  return nativeHarness.approvalHandler({
                    sessionId,
                    toolName,
                    input,
                    owner,
                    signal,
                  });
                }
                nativeHarness.approvals.push({
                  sessionId,
                  owner,
                  childSessionId: turn.threadId,
                  toolCallId: String(owner.toolCallId),
                });
                return { approved: false, reason: 'user' as const };
              }
            ),
            consumeAuthorizedExecution: vi.fn(),
            consumeVerifiedExecution: vi.fn(() => false),
            executeToolCall: vi.fn(async () => 'not reached'),
          },
        });
        await host.execute(
          {
            toolCallId: `tool-${turn.threadId}`,
            toolName: 'shell.run',
            input: { command: 'printf test' },
          },
          {
            agentId: 'newcc-native',
            sessionId: turn.threadId,
            conversationId: turn.threadId,
            runId: turn.turnId,
            iteration: 1,
            toolCallId: `tool-${turn.threadId}`,
          }
        );
        return {
          turnId: turn.turnId,
          status: 'completed' as const,
          text: `done:${turn.threadId}`,
          stopReason: 'stop' as const,
        };
      },
    },
    eventBus: { subscribe: vi.fn(() => vi.fn()) },
    threadStore: { ensure: vi.fn(async () => undefined) },
    goalStore: { get: vi.fn(async () => null) },
    steeringQueue: new SteeringQueue(),
  }),
}));

import type { ChatSessionDB } from '@electron/services/database-types';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';
import { RunOrchestrator } from '@electron/modules/agent-bridge/run-orchestrator';
import type { RunOrchestratorPorts } from '@electron/modules/agent-bridge/run-orchestrator';
import {
  SubAgentCoordinator,
  subAgentSessionId,
} from '@electron/modules/agent-bridge/sub-agent/coordinator';
import {
  issueSubagentApprovalPresentationOwner,
  readSubagentApprovalPresentationOwner,
} from '@electron/modules/agent-bridge/sub-agent/approval-presentation-owner';

function rootSession(id: string): ChatSessionDB {
  return {
    id,
    title: id,
    description: '',
    updated_at: '2026-08-04T00:00:00.000Z',
    mode: 'agent',
    project_id: null,
    workspace_root: null,
    workspace_kind: 'projectless',
    session_kind: 'root',
    parent_session_id: null,
  };
}

function emptyContextPack(sessionId: string) {
  return {
    version: 1 as const,
    sessionId,
    createdAt: '2026-08-04T00:00:00.000Z',
    items: [],
    budget: {
      budgetTokens: 1_000,
      estimatedTokens: 0,
      remainingTokens: 1_000,
      usageRatio: 0,
      warningThreshold: 0.8,
      compactThreshold: 0.9,
      pressure: 'normal' as const,
      itemCount: 0,
      truncatedItemCount: 0,
      byKind: {},
      byBucket: {},
    },
    summary: 'subagent approval presentation test',
  };
}

function createHarness(rootIds: string[], options: { persistence?: boolean } = {}) {
  const sessions = new Map<string, ChatSessionDB>(rootIds.map((id) => [id, rootSession(id)]));
  let orchestrator!: RunOrchestrator;
  const coordinator = new SubAgentCoordinator({
    config: { maxConcurrentWorkers: 5, timeout: 5_000 },
    loadAgentBridge: async () => ({
      sendMessage: async (request) =>
        orchestrator.sendMessage({
          ...request,
          runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
        }),
      cancelSubAgentRun: async () => undefined,
    }),
    loadPersistence: async () =>
      options.persistence === false
        ? undefined
        : {
            createSession: vi.fn(async (session) => {
              sessions.set(session.id, {
                ...session,
                updated_at: '2026-08-04T00:00:00.000Z',
              });
            }),
            getSessionById: vi.fn(async (sessionId) => sessions.get(sessionId)),
            upsertSubAgentTask: vi.fn(async () => undefined),
            getSubAgentTasksByParentSession: vi.fn(async () => []),
          },
  });
  const ports = {
    changeTracker: { capture: vi.fn(async () => undefined) },
    contextEngine: {
      buildContextPack: vi.fn(async ({ sessionId }: { sessionId: string }) =>
        emptyContextPack(sessionId)
      ),
      renderContextPack: vi.fn(() => 'context'),
    },
    database: { createMessage: vi.fn(async () => undefined) },
    usageTracker: { record: vi.fn() },
    modelSettings: {
      get: vi.fn(),
      getRuntimeConfig: vi.fn(),
    },
    toolRegistry: {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => null),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({
        risk: 'dangerous' as const,
        category: 'shell' as const,
        reason: 'approval required',
      })),
      requestApprovalDetailed: vi.fn(),
      requestApprovalDetailedCancellable: vi.fn(),
      executeToolCallWithCallbacks: vi.fn(async () => 'unused'),
    },
    commandExecutor: {
      setActiveWorkspaceContract: vi.fn(),
      cancelCommand: vi.fn(() => false),
    },
    subAgents: coordinator,
    releaseCuaDriverRunSession: vi.fn(async () => undefined),
  } as unknown as RunOrchestratorPorts;
  orchestrator = new RunOrchestrator(
    {
      getConfig: () => null,
      sendToRenderer: vi.fn(),
      sendRunEvent: vi.fn(),
      flushRunEventCoalescer: vi.fn(),
      emitPatchUpdate: vi.fn(),
      sendChangeSummary: vi.fn(async () => undefined),
    },
    { ports }
  );
  return { coordinator, orchestrator, sessions };
}

describe('subagent approval presentation production chain', () => {
  beforeEach(() => {
    nativeHarness.approvals.length = 0;
    nativeHarness.approvalHandler = undefined;
  });

  it('accepts only process-issued presentation owner metadata', () => {
    const facts = {
      presentationSessionId: 'root-session',
      childSessionId: 'child-session',
      childRunId: 'child-run',
    };

    expect(readSubagentApprovalPresentationOwner({ ...facts })).toBeUndefined();
    expect(
      readSubagentApprovalPresentationOwner(issueSubagentApprovalPresentationOwner(facts))
    ).toEqual(facts);
  });

  it('routes concurrent child approvals to their persisted roots without crossing runs', async () => {
    const { coordinator } = createHarness(['root-a', 'root-b']);
    const [taskA, taskB] = await Promise.all([
      coordinator.createTaskDurable(
        'worker',
        'child a',
        'approve a',
        undefined,
        undefined,
        'root-a'
      ),
      coordinator.createTaskDurable(
        'worker',
        'child b',
        'approve b',
        undefined,
        undefined,
        'root-b'
      ),
    ]);

    const completed = await Promise.all([
      coordinator.startTask(taskA.id),
      coordinator.startTask(taskB.id),
    ]);

    expect(completed.map((task) => task.status)).toEqual(['complete', 'complete']);
    expect(nativeHarness.approvals).toHaveLength(2);
    expect(
      new Map(
        nativeHarness.approvals.map((approval) => [approval.childSessionId, approval.sessionId])
      )
    ).toEqual(
      new Map([
        [subAgentSessionId(taskA.id), 'root-a'],
        [subAgentSessionId(taskB.id), 'root-b'],
      ])
    );
    for (const approval of nativeHarness.approvals) {
      expect(approval.owner.runId).toMatch(/^run-/);
      expect(approval.owner.toolCallId).toBe(`tool-${approval.childSessionId}`);
    }
  });

  it('routes a nested child approval to the persisted root rather than its direct parent', async () => {
    const { coordinator } = createHarness(['root-session']);
    const child = await coordinator.createTaskDurable(
      'worker',
      'child',
      'prepare nested task',
      undefined,
      undefined,
      'root-session'
    );
    const grandchild = await coordinator.createTaskDurable(
      'worker',
      'grandchild',
      'request approval',
      child.id
    );

    const completed = await coordinator.startTask(grandchild.id);

    expect(completed.status).toBe('complete');
    expect(nativeHarness.approvals).toEqual([
      expect.objectContaining({
        sessionId: 'root-session',
        childSessionId: subAgentSessionId(grandchild.id),
        toolCallId: `tool-${subAgentSessionId(grandchild.id)}`,
      }),
    ]);
  });

  it.each([
    ['missing ancestry', {}],
    ['unavailable persistence', { persistence: false }],
  ] as const)(
    'fails a rootless child with %s before enqueueing an approval',
    async (_label, options) => {
      const { coordinator } = createHarness([], options);
      const task = await coordinator.createTaskDurable('worker', 'orphan', 'request approval');

      const completed = await coordinator.startTask(task.id);

      expect(completed).toMatchObject({
        status: 'error',
        error: 'Subagent approval presentation owner is unavailable.',
      });
      expect(nativeHarness.approvals).toEqual([]);
    }
  );

  it('uses the active coordinator owner when persistence is temporarily unavailable', async () => {
    const { coordinator } = createHarness([], { persistence: false });
    const task = await coordinator.createTaskDurable(
      'worker',
      'live child',
      'request approval',
      undefined,
      undefined,
      'live-root'
    );

    const completed = await coordinator.startTask(task.id);

    expect(completed.status).toBe('complete');
    expect(nativeHarness.approvals).toEqual([
      expect.objectContaining({
        sessionId: 'live-root',
        childSessionId: subAgentSessionId(task.id),
      }),
    ]);
  });

  it('uses the child session and run for deny-stop while presenting approval on the root', async () => {
    const { coordinator, orchestrator } = createHarness(['root-session']);
    const cancelRoot = vi.spyOn(orchestrator, 'cancelActiveRun');
    const cancelChild = vi.spyOn(orchestrator, 'cancelSubAgentRun');
    const approvalManager = new ApprovalManager({
      permissionEngine: {
        evaluate: vi.fn(async () => ({
          decision: 'prompt' as const,
          ruleId: 'mode.strict',
          risk: 'dangerous' as const,
          reason: 'Approval required.',
          decisionSource: 'mode' as const,
          recoverable: true,
          recoveryAction: 'request-approval' as const,
        })),
        resolvePrompt: vi.fn(async () => ({
          decision: 'deny' as const,
          ruleId: 'user.deny-stop',
          risk: 'dangerous' as const,
          reason: 'User denied and stopped the child.',
          decisionSource: 'user' as const,
          recoverable: false,
        })),
      },
      cancelOwnerRun: async (owner) =>
        (owner as { kind?: string }).kind === 'subagent'
          ? orchestrator.cancelSubAgentRun(owner.sessionId, owner.runId)
          : orchestrator.cancelActiveRun(owner.sessionId, owner.runId),
    });
    let releasePending!: () => void;
    const pendingPresented = new Promise<void>((resolve) => {
      releasePending = resolve;
    });
    nativeHarness.approvalHandler = async ({ sessionId, toolName, input, owner, signal }) => {
      const decision = approvalManager.requestApprovalDetailed(
        sessionId,
        toolName,
        input,
        undefined,
        signal,
        owner as never
      );
      releasePending();
      return decision;
    };
    const task = await coordinator.createTaskDurable(
      'worker',
      'cancellable child',
      'request approval',
      undefined,
      undefined,
      'root-session'
    );
    const childSessionId = subAgentSessionId(task.id);
    const running = coordinator.startTask(task.id);
    await pendingPresented;
    const pending = approvalManager.getPendingCalls()[0];

    expect(pending).toMatchObject({
      sessionId: 'root-session',
      toolCallId: `tool-${childSessionId}`,
    });
    const resolution = await approvalManager.resolveApproval(pending.toolCallId, 'deny-stop');
    await running;

    expect(resolution).not.toMatchObject({ outcome: 'owner-run-mismatch' });
    expect(cancelChild).toHaveBeenCalledWith(childSessionId, pending.runId);
    expect(cancelRoot).not.toHaveBeenCalled();
  });
});
