import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SteeringQueue } from '@oria/agent-core';
import type { AgentKernelEvent } from '@electron/modules/agent-bridge/kernel/types';

const kernelSettings = vi.hoisted(() => ({ read: vi.fn(() => ({})) }));
vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: kernelSettings.read,
  writeKernelSettings: vi.fn(),
}));

const nativeCore = vi.hoisted(() => {
  const listeners = new Set<(event: never) => void>();
  return {
    listeners,
    runTurn: vi.fn(),
    getGoal: vi.fn(),
    setGoal: vi.fn(),
    createOptions: [] as unknown[],
  };
});

const bridgeHarness = vi.hoisted(() => ({
  trace: [] as string[],
  records: [] as Array<{ event_json: string }>,
  appendRunEvents: vi.fn(async (_sessionId: string, records: Array<{ event_json: string }>) => {
    bridgeHarness.records.push(...records);
  }),
  sendToSession: vi.fn(() => ({ attempted: 1, delivered: 1, failed: 0 })),
  diff: vi.fn(async () => {
    bridgeHarness.trace.push('change-summary');
    return undefined;
  }),
}));

vi.mock('@electron/core/composition/create-native-core', () => ({
  createNativeCore: (options: unknown) => {
    nativeCore.createOptions.push(options);
    return {
      loop: { runTurn: nativeCore.runTurn },
      eventBus: {
        subscribe: (_threadId: string, listener: (event: never) => void) => {
          nativeCore.listeners.add(listener);
          return () => nativeCore.listeners.delete(listener);
        },
      },
      threadStore: { ensure: vi.fn(async () => undefined) },
      goalStore: { get: nativeCore.getGoal, set: nativeCore.setGoal },
      steeringQueue: new SteeringQueue(),
    };
  },
}));

vi.mock('@electron/services/database', () => ({
  databaseService: { appendRunEvents: bridgeHarness.appendRunEvents },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { sendToSession: bridgeHarness.sendToSession },
}));
vi.mock('@electron/modules/change-tracker', () => ({
  changeTrackerService: {
    diff: bridgeHarness.diff,
    getReviewStatuses: vi.fn(async () => ({})),
  },
}));
vi.mock('@electron/modules/context-engine', () => ({
  contextEngineService: { recordToolDigest: vi.fn(async () => undefined) },
}));

import { NativeKernelAdapter } from '@electron/modules/agent-bridge/kernel/native-kernel-adapter';
import { runKernelHandle } from '@electron/modules/agent-bridge/kernel/kernel-runtime';
import { AgentBridgeService } from '@electron/modules/agent-bridge/service';
import { subscribeAgentRunEvents } from '@electron/modules/agent-bridge/runEventSignals';

function serviceRunPorts() {
  return {
    changeTracker: {
      capture: vi.fn(() => ({
        rootPath: '/synthetic',
        backend: 'git' as const,
        capturedAt: '2026-08-09T00:00:00.000Z',
        files: new Map(),
      })),
    },
    contextEngine: {
      buildContextPack: vi.fn(async () => ({
        version: 1 as const,
        sessionId: 'session-terminal',
        createdAt: '2026-08-09T00:00:00.000Z',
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
        summary: 'Synthetic context',
      })),
      renderContextPack: vi.fn(() => 'Synthetic context'),
    },
    database: {
      createMessage: vi.fn(async () => {
        bridgeHarness.trace.push('assistant-persisted');
      }),
    },
    usageTracker: { record: vi.fn() },
    modelSettings: { get: vi.fn(), getRuntimeConfig: vi.fn() },
    toolRegistry: {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => null),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({ risk: 'safe', category: 'read', reason: 'synthetic' })),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'synthetic' })),
      executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
    },
    commandExecutor: { setActiveWorkspaceContract: vi.fn(), cancelCommand: vi.fn() },
    subAgents: {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => undefined),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(async () => ({
        matched: 0,
        cancelledTasks: 0,
        runningCancelled: 0,
      })),
    },
    releaseCuaDriverRunSession: vi.fn(async () => undefined),
  };
}

describe('NativeKernelAdapter failure terminal contract', () => {
  beforeEach(() => {
    kernelSettings.read.mockReturnValue({});
    nativeCore.listeners.clear();
    nativeCore.runTurn.mockReset();
    nativeCore.getGoal.mockReset().mockResolvedValue(null);
    nativeCore.setGoal.mockReset();
    nativeCore.createOptions.length = 0;
    bridgeHarness.trace.length = 0;
    bridgeHarness.records.length = 0;
  });

  it('does not add workspace content based only on file references in a submitted prompt', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'native-prompt-'));
    try {
      await writeFile(join(workspaceRoot, 'sensitive.ts'), 'private-value-must-stay-on-disk');
      nativeCore.runTurn.mockResolvedValue({
        status: 'completed',
        text: 'done',
        stopReason: 'stop',
      });
      const service = new AgentBridgeService({
        runPorts: serviceRunPorts() as never,
        workspaceAuthority: {
          resolve: vi.fn(async (sessionId: string) => ({
            sessionId,
            workspaceKind: 'project' as const,
            workspaceRoot,
          })),
        },
      });
      await service.sendMessage({
        sessionId: 'session-no-prefetch',
        message: 'Explain @sensitive.ts:1 and at run (sensitive.ts:1:2)',
        runtimeModelConfig: { providerId: 'local', modelId: 'primary' },
      });
      const input = nativeCore.runTurn.mock.calls[0][0];
      expect(input.cwd).toBe(workspaceRoot);
      expect(input.userMessage).toContain('sensitive.ts');
      expect(JSON.stringify(input)).not.toContain('private-value-must-stay-on-disk');
      expect(nativeCore.createOptions[0]).toMatchObject({ fallbackModelConfigs: [] });
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('resolves only authorized, same-endpoint native fallback models through the real run and kernel', async () => {
    kernelSettings.read.mockReturnValue({
      fallbackModelIdsByProvider: { local: ['unknown', 'first', 'second'] },
    });
    nativeCore.runTurn.mockResolvedValue({ status: 'completed', text: 'done', stopReason: 'stop' });
    const ports = serviceRunPorts();
    ports.modelSettings.get.mockResolvedValue({
      providers: { local: { models: [{ id: 'first' }, { id: 'second' }] } },
    });
    const primary = {
      providerId: 'openai-compatible',
      modelId: 'primary',
      baseUrl: 'http://local.test/v1',
      apiKey: 'native-secret',
    };
    ports.modelSettings.getRuntimeConfig.mockImplementation(async (_provider, modelId) => ({
      ...primary,
      modelId,
    }));
    const service = new AgentBridgeService({
      runPorts: ports as never,
      workspaceAuthority: {
        resolve: vi.fn(async (sessionId: string) => ({
          sessionId,
          workspaceKind: 'project' as const,
          workspaceRoot: '/synthetic',
        })),
      },
    });
    await service.sendMessage({
      sessionId: 'session-fallback',
      message: 'Explain the reference @sensitive.ts:1',
      modelProvider: 'local',
      runtimeModelConfig: primary,
    });
    expect(nativeCore.createOptions[0]).toMatchObject({
      runtimeModelConfig: primary,
      fallbackModelConfigs: [
        { ...primary, modelId: 'first' },
        { ...primary, modelId: 'second' },
      ],
    });
    expect(ports.modelSettings.getRuntimeConfig.mock.calls).toEqual([
      ['local', 'first'],
      ['local', 'second'],
    ]);
    expect(JSON.stringify(bridgeHarness.records)).not.toContain('native-secret');
  });

  it.each([
    {
      name: 'success',
      turn: { status: 'completed' as const, text: 'done', stopReason: 'stop' as const },
      terminal: {
        status: 'complete',
        executionStatus: 'completed',
        outcomeStatus: 'not_evaluated',
        stopReason: 'stop',
      },
    },
    {
      name: 'budget limited',
      turn: { status: 'failed' as const, text: 'partial', stopReason: 'max_steps' as const },
      terminal: {
        status: 'complete',
        executionStatus: 'completed',
        outcomeStatus: 'budget_limited',
        stopReason: 'max_steps',
      },
    },
    {
      name: 'error',
      turn: {
        status: 'failed' as const,
        text: '',
        stopReason: 'error' as const,
        error: 'synthetic provider failure',
      },
      terminal: {
        status: 'error',
        executionStatus: 'failed',
        outcomeStatus: 'not_evaluated',
        stopReason: 'error',
      },
    },
  ])(
    'persists one ordered final and emits one session-end through the full native $name chain',
    async ({ turn, terminal }) => {
      nativeCore.runTurn.mockResolvedValue(turn);
      const service = new AgentBridgeService({
        runPorts: serviceRunPorts() as never,
        workspaceAuthority: {
          resolve: vi.fn(async (sessionId: string) => ({
            sessionId,
            workspaceKind: 'project' as const,
            workspaceRoot: '/synthetic',
          })),
        },
      });
      const signals: Array<{ kind: string; sessionId?: string }> = [];
      const unsubscribe = subscribeAgentRunEvents((signal) => signals.push(signal));
      try {
        await service.sendMessage({
          sessionId: 'session-terminal',
          message: 'synthetic request',
          runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
        });
        await vi.waitFor(() => expect(signals).toHaveLength(1));
      } finally {
        unsubscribe();
      }

      const events = bridgeHarness.records.map((record) => JSON.parse(record.event_json));
      const finals = events.filter((event) => event.eventType === 'run:complete');
      expect(finals).toEqual([
        expect.objectContaining({
          status: terminal.status,
          executionStatus: terminal.executionStatus,
          outcomeStatus: terminal.outcomeStatus,
          input: { stopReason: terminal.stopReason },
        }),
      ]);
      expect(events.at(-1)).toEqual(finals[0]);
      expect(bridgeHarness.trace).toEqual(['assistant-persisted', 'change-summary']);
      expect(signals).toEqual([{ kind: 'session-end', sessionId: 'session-terminal' }]);
    }
  );

  it('returns the final successful stop reason without emitting a premature terminal', async () => {
    nativeCore.runTurn.mockImplementation(async () => {
      for (const listener of nativeCore.listeners) {
        listener({
          type: 'model_call.started',
          modelCallId: 'model-call-1',
          attempt: 1,
        } as never);
        listener({
          type: 'model_call.completed',
          modelCallId: 'model-call-1',
          attempt: 1,
          outcome: 'success',
        } as never);
        listener({
          type: 'turn.completed',
          turnId: 'run-terminal',
          text: 'done',
          stopReason: 'stop',
        } as never);
      }
      return {
        turnId: 'run-terminal',
        status: 'completed',
        text: 'done',
        stopReason: 'stop',
      };
    });
    const handle = await new NativeKernelAdapter().start({
      runId: 'run-terminal',
      sessionId: 'session-terminal',
      message: 'test',
      renderedContext: 'context',
    });
    const persisted: import('@electron/modules/agent-bridge/types').AgentRunEventPayload[] = [];
    const result = await runKernelHandle(handle, {
      runId: 'run-terminal',
      stepIdFor: (_event) => `step-${persisted.length}`,
      order: () => persisted.length,
      emitRunEvent: (event) => persisted.push(event),
    });
    const { validateNativeRunEvidence } = await import('../../tools/llm-e2e-cases.mjs');

    expect(result).toMatchObject({ text: 'done', stopReason: 'stop' });
    expect(persisted.filter((event) => event.kind === 'complete')).toEqual([]);
    expect(
      validateNativeRunEvidence(persisted, { expectedCalls: 1, expectedTerminals: 1 })
    ).toMatchObject({ ok: false, modelCalls: 1 });
  });

  it.each([
    {
      turnStatus: 'failed' as const,
      stopReason: 'error' as const,
      resultStatus: 'error' as const,
      error: 'Model transport HTTP 400: invalid request',
    },
    {
      turnStatus: 'aborted' as const,
      stopReason: 'aborted' as const,
      resultStatus: 'cancelled' as const,
      error: undefined,
    },
  ])('does not emit complete when the native turn is $turnStatus', async (testCase) => {
    nativeCore.runTurn.mockResolvedValue({
      turnId: 'run-1',
      status: testCase.turnStatus,
      text: '',
      stopReason: testCase.stopReason,
      error: testCase.error,
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-1',
      sessionId: 'session-1',
      message: 'test',
      renderedContext: 'context',
    });

    const events: AgentKernelEvent[] = [];
    for await (const event of handle.events) events.push(event);

    await expect(handle.result).resolves.toMatchObject({ status: testCase.resultStatus });
    expect(events).not.toContainEqual(expect.objectContaining({ type: 'complete' }));
  });

  it.each(['error', 'aborted', 'max_tokens', 'stop'] as const)(
    'does not grade or restart an interrupted goal on %s',
    async (stopReason) => {
      nativeCore.getGoal.mockResolvedValue({
        status: 'active',
        objective: 'complete verification',
      });
      nativeCore.setGoal.mockResolvedValue({ status: 'paused' });
      nativeCore.runTurn.mockResolvedValue({
        turnId: 'unfinished',
        status:
          stopReason === 'aborted' ? 'aborted' : stopReason === 'stop' ? 'completed' : 'failed',
        ...(stopReason === 'stop' && { incomplete: true }),
        stopReason,
        text: 'partial',
      });
      const fetch = vi.fn().mockRejectedValue(new Error('unexpected request'));
      vi.stubGlobal('fetch', fetch);
      try {
        const handle = await new NativeKernelAdapter().start({
          runId: 'unfinished',
          sessionId: 'session-1',
          message: 'test',
          renderedContext: 'context',
        });
        const result = await handle.result;
        if (stopReason === 'stop') expect(result.metadata?.outcomeStatus).toBe('partial');
        expect(nativeCore.runTurn).toHaveBeenCalledOnce();
        expect(fetch).not.toHaveBeenCalled();
        expect(nativeCore.setGoal).toHaveBeenCalledWith('session-1', { status: 'paused' });
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('does not auto-resume an ordinary turn that reaches the step cap without an active goal', async () => {
    nativeCore.runTurn.mockResolvedValue({
      turnId: 'run-1',
      status: 'failed',
      text: 'Partial research notes',
      stopReason: 'max_steps',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        steps: 16,
      },
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-1',
      sessionId: 'session-1',
      message: '研究一下本地的Codex。看看它在Agent的框架执行下有哪些优势。',
      renderedContext: 'context',
    });

    for await (const _event of handle.events) {
      // Drain the adapter event stream before awaiting the terminal result.
    }

    await expect(handle.result).resolves.toMatchObject({
      status: 'limited',
      text: 'Partial research notes',
      metadata: expect.objectContaining({
        executionStatus: 'completed',
        outcomeStatus: 'budget_limited',
        usage: expect.objectContaining({ totalTokens: 15, steps: 16 }),
        taskExecutionProfile: expect.objectContaining({
          taskKind: 'local_inspection',
          researchDepth: 'overview',
          terminalPolicy: 'partial_allowed',
        }),
      }),
    });
    expect(nativeCore.runTurn).toHaveBeenCalledTimes(1);
  });

  it('uses one precomputed task execution profile for routing and all run budgets', async () => {
    nativeCore.runTurn.mockResolvedValue({
      turnId: 'run-profile',
      status: 'completed',
      text: 'Profiled answer',
      stopReason: 'stop',
    });
    const taskExecutionProfile = {
      taskKind: 'research' as const,
      routingIntent: 'network' as const,
      researchDepth: 'lookup' as const,
      terminalPolicy: 'partial_allowed' as const,
      budget: { maxSteps: 7, synthesisReserve: 2, maxCorrectiveTurns: 0 },
    };
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-profile',
      sessionId: 'session-profile',
      message: 'A message that would otherwise classify as ordinary chat',
      renderedContext: 'context',
      taskExecutionProfile,
    });

    for await (const _event of handle.events) {
      // Drain events.
    }
    const result = await handle.result;

    expect(nativeCore.createOptions).toContainEqual(
      expect.objectContaining({
        taskExecutionProfile,
        maxSteps: 7,
        synthesisReserveSteps: 2,
      })
    );
    expect(result.metadata).toMatchObject({ taskExecutionProfile });
    expect(nativeCore.runTurn).toHaveBeenCalledTimes(1);
  });

  it('allows one bounded corrective turn when an overview stops before evidence validation', async () => {
    nativeCore.runTurn.mockResolvedValue({
      turnId: 'run-1',
      status: 'completed',
      text: 'Draft overview',
      stopReason: 'stop',
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-1',
      sessionId: 'session-1',
      message: '你去了解一下这个项目。',
      renderedContext: 'context',
    });

    for await (const _event of handle.events) {
      // Drain events.
    }
    const result = await handle.result;

    expect(nativeCore.runTurn).toHaveBeenCalledTimes(2);
    expect(nativeCore.runTurn.mock.calls[1]?.[0]).toMatchObject({
      userMessage: expect.stringContaining('validate_research_evidence'),
    });
    expect(result.metadata).toMatchObject({
      executionStatus: 'completed',
      outcomeStatus: 'partial',
      research: expect.objectContaining({ depth: 'overview', correctiveAttempts: 1 }),
    });
  });

  it('finishes a lookup without correction when a host receipt was produced', async () => {
    nativeCore.runTurn.mockImplementation(async () => {
      for (const listener of nativeCore.listeners) {
        listener({
          type: 'tool_call.finished',
          toolCallId: 'github-1',
          toolName: 'search_github_repositories',
          output: JSON.stringify({
            success: true,
            evidenceReceipts: [
              {
                sourceId: 'source_github',
                finalURL: 'https://github.com/NousResearch/hermes-agent',
                discoveryOnly: false,
              },
            ],
          }),
        } as never);
      }
      return {
        turnId: 'run-lookup',
        status: 'completed',
        text: 'NousResearch/hermes-agent',
        stopReason: 'stop',
      };
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-lookup',
      sessionId: 'session-lookup',
      message: '去 GitHub 上搜索 Hermes Agent',
      renderedContext: 'context',
    });

    for await (const _event of handle.events) {
      // Drain events.
    }
    const result = await handle.result;

    expect(nativeCore.runTurn).toHaveBeenCalledTimes(1);
    expect(result.metadata).toMatchObject({
      executionStatus: 'completed',
      outcomeStatus: 'satisfied',
      research: expect.objectContaining({ depth: 'lookup', receiptCount: 1 }),
    });
  });

  it('does not misclassify a code-mode workspace search as web research', async () => {
    nativeCore.runTurn.mockResolvedValue({
      turnId: 'run-code-search',
      status: 'completed',
      text: 'Found local matches.',
      stopReason: 'stop',
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'run-code-search',
      sessionId: 'session-code-search',
      message: '在当前项目里搜索 Hermes 相关代码',
      renderedContext: 'context',
      metadata: { mode: 'code' },
    });

    for await (const _event of handle.events) {
      // Drain events.
    }
    const result = await handle.result;

    expect(nativeCore.runTurn).toHaveBeenCalledTimes(1);
    expect(result.metadata).not.toHaveProperty('research');
  });
});
