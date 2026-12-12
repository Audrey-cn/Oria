import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ambient = vi.hoisted(() => ({
  coordinator: {
    setParentSessionId: vi.fn(),
    getParentSessionId: vi.fn(() => undefined),
    subscribe: vi.fn(() => vi.fn()),
    cancelTasksForParentSession: vi.fn(async () => ({
      matched: 0,
      cancelledTasks: 0,
      runningCancelled: 0,
    })),
  },
  toolRegistry: {
    setActiveSessionId: vi.fn(),
    getActiveSessionId: vi.fn(() => null),
    setActiveWorkspaceContract: vi.fn(),
    classifyRisk: vi.fn(() => ({ risk: 'safe', category: 'read', reason: 'ambient' })),
    requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'auto' })),
    executeToolCallWithCallbacks: vi.fn(async () => 'ambient'),
  },
  commandExecutor: {
    setActiveWorkspaceContract: vi.fn(),
    cancelCommand: vi.fn(),
  },
  releaseCuaDriverRunSession: vi.fn(async () => undefined),
}));

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

vi.mock('@electron/modules/container', () => ({
  getChangeTrackerService: () => ({ capture: vi.fn() }),
  getContextEngineService: () => ({ buildContextPack: vi.fn(), renderContextPack: vi.fn() }),
  getDatabaseService: () => ({ createMessage: vi.fn() }),
  getUsageTrackerService: () => ({ record: vi.fn() }),
  getModelSettingsService: () => ({
    get: vi.fn(async () => ({
      modelProvider: 'ambient',
      modelName: 'ambient-model',
      providers: { ambient: { models: [{ id: 'ambient-model' }] } },
    })),
    getRuntimeConfig: vi.fn(async () => ({
      providerId: 'ambient',
      modelId: 'ambient-model',
    })),
  }),
}));

vi.mock('@electron/modules/agent-bridge/sub-agent/coordinator', () => ({
  subAgentCoordinator: ambient.coordinator,
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: ambient.toolRegistry,
}));

vi.mock('@electron/modules/command-executor', () => ({
  commandExecutorService: ambient.commandExecutor,
}));

vi.mock('@electron/modules/tool-registry/tool-builder', () => ({
  releaseCuaDriverRunSession: ambient.releaseCuaDriverRunSession,
}));

import { resolveNativeFallbackModels } from '@electron/modules/agent-bridge/run-orchestrator-run-config';
import { KernelManager } from '@electron/modules/agent-bridge/kernel-manager';
import {
  createUnavailableRunOrchestratorPorts,
  RunOrchestrator,
} from '@electron/modules/agent-bridge/run-orchestrator';
import type { AgentKernelRunHandle } from '@electron/modules/agent-bridge/kernel/types';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';
import type { PendingToolCall } from '@electron/modules/tool-registry/types';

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

function emptyContextPack(sessionId: string) {
  return {
    version: 1 as const,
    sessionId,
    createdAt: '2026-07-31T00:00:00.000Z',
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
    summary: 'Empty cancellation context',
  };
}

function createPendingApprovalRun(sessionId: string, isSubAgent: boolean) {
  let presented!: PendingToolCall;
  let releasePresented!: () => void;
  const presentedBarrier = new Promise<void>((resolve) => {
    releasePresented = resolve;
  });
  let abortObservedAt: number | undefined;
  let resolution:
    { sessionId: string; toolCallId: string; status: string; reason: string } | undefined;
  const presentedIds = new Set<string>();
  const sendToSession = vi.fn((_ownerSessionId: string, channel: string, payload: unknown) => {
    if (channel === 'tool:request-approval') {
      presented = payload as PendingToolCall;
      presentedIds.add(presented.toolCallId);
      releasePresented();
    } else if (channel === 'tool:approval-resolved') {
      resolution = payload as typeof resolution;
      presentedIds.delete((payload as { toolCallId: string }).toolCallId);
    }
    return { attempted: 1, delivered: 1, failed: 0 };
  });
  const approvalManager = new ApprovalManager({
    sendToSession,
    permissionEngine: promptPermissionEngine(),
  });
  const toolRegistry = {
    setActiveSessionId: vi.fn(),
    getActiveSessionId: vi.fn(() => null),
    setActiveWorkspaceContract: vi.fn(),
    classifyRisk: vi.fn(() => ({
      risk: 'dangerous' as const,
      category: 'shell' as const,
      reason: 'approval required',
    })),
    requestApprovalDetailed: vi.fn(),
    requestApprovalDetailedCancellable: vi.fn(
      (
        ownerSessionId: string,
        toolName: string,
        input: unknown,
        signal: AbortSignal,
        forcedRisk: { risk: 'dangerous'; category: 'shell'; reason: string },
        owner?: { runId: string; workspaceRoot?: string }
      ) => {
        signal.addEventListener('abort', () => {
          abortObservedAt = performance.now();
        });
        return approvalManager.requestApprovalDetailed(
          ownerSessionId,
          toolName,
          input,
          forcedRisk,
          signal,
          owner
        );
      }
    ),
    executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
  };
  const subAgents = {
    setParentSessionId: vi.fn(),
    getParentSessionId: vi.fn(() => undefined),
    getApprovalPresentationOwner: vi.fn((childSessionId: string) =>
      isSubAgent ? `parent-for-${childSessionId}` : childSessionId
    ),
    subscribe: vi.fn(() => vi.fn()),
    cancelTasksForParentSession: vi.fn(async () => ({
      matched: 0,
      cancelledTasks: 0,
      runningCancelled: 0,
    })),
  };
  const callbackSpies = callbacks();
  const database = { createMessage: vi.fn(async () => undefined) };
  const usageTracker = { record: vi.fn() };
  const orchestrator = new RunOrchestrator(callbackSpies, {
    ports: ports({
      contextEngine: {
        buildContextPack: vi.fn(async () => emptyContextPack(sessionId)),
        renderContextPack: vi.fn(() => 'Cancellation context'),
      },
      database,
      usageTracker,
      toolRegistry,
      subAgents,
    }),
  } as never);
  let kernelCancelObservedAt: number | undefined;
  vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockImplementation(
    async (request): Promise<AgentKernelRunHandle> => ({
      runId: request.runId,
      events: (async function* () {
        yield {
          type: 'approval_request' as const,
          toolUseId: `${sessionId}-tool-use`,
          toolName: 'shell.run',
          risk: 'dangerous' as const,
          reason: 'approval required',
          input: { command: 'printf pending' },
        };
        yield { type: 'message:complete' as const, content: 'cancelled' };
      })(),
      result: Promise.resolve({ status: 'cancelled', text: '' }),
    })
  );
  vi.spyOn(orchestrator.kernelManager.nativeKernel, 'sendInput').mockResolvedValue();
  vi.spyOn(orchestrator.kernelManager.nativeKernel, 'cancel').mockImplementation(async () => {
    kernelCancelObservedAt = performance.now();
  });
  const run = orchestrator.sendMessage({
    sessionId,
    message: 'wait for approval',
    runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
    ...(isSubAgent ? { subAgent: { taskId: `${sessionId}-task` } } : {}),
  });

  return {
    orchestrator,
    approvalManager,
    presentedBarrier,
    presentedIds,
    get presented() {
      return presented;
    },
    get resolution() {
      return resolution;
    },
    get abortObservedAt() {
      return abortObservedAt;
    },
    get kernelCancelObservedAt() {
      return kernelCancelObservedAt;
    },
    run,
    callbackSpies,
    database,
    usageTracker,
  };
}

function callbacks() {
  return {
    getConfig: vi.fn(() => null),
    sendToRenderer: vi.fn(),
    sendRunEvent: vi.fn(),
    flushRunEventCoalescer: vi.fn(),
    emitPatchUpdate: vi.fn(),
    sendChangeSummary: vi.fn(async () => undefined),
  };
}

function ports(overrides: Record<string, unknown> = {}) {
  return {
    changeTracker: { capture: vi.fn() },
    contextEngine: { buildContextPack: vi.fn(), renderContextPack: vi.fn() },
    database: { createMessage: vi.fn() },
    usageTracker: { record: vi.fn() },
    modelSettings: {
      get: vi.fn(),
      getRuntimeConfig: vi.fn(),
    },
    toolRegistry: {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => null),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({ risk: 'safe', category: 'read', reason: 'test' })),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'auto' })),
      executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
    },
    commandExecutor: {
      setActiveWorkspaceContract: vi.fn(),
      cancelCommand: vi.fn(),
    },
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
    ...overrides,
  };
}

const previousE2e = process.env.NEW_CC_E2E;
const previousAdvisoryOnly = process.env.NEW_CC_E2E_ADVISORY_ONLY;

afterEach(() => {
  process.env.NEW_CC_E2E = previousE2e;
  process.env.NEW_CC_E2E_ADVISORY_ONLY = previousAdvisoryOnly;
  vi.clearAllMocks();
});

describe('RunOrchestrator explicit dependencies', () => {
  it('does not terminally deny a legacy blocked label before permission evaluation', () => {
    const source = readFileSync('electron/modules/agent-bridge/run-orchestrator.ts', 'utf8');

    expect(source).not.toContain("if (event.risk === 'blocked')");
    expect(source).toContain('const approval = await requestRunApproval(');
  });

  it('projects a limited research result as partial instead of unqualified completion', async () => {
    const bridgeCallbacks = callbacks();
    const createMessage = vi.fn(async () => undefined);
    const recordUsage = vi.fn();
    const orchestrator = new RunOrchestrator(bridgeCallbacks, {
      ports: ports({
        contextEngine: {
          buildContextPack: vi.fn(async () => emptyContextPack('partial-research-session')),
          renderContextPack: vi.fn(() => 'Partial research context'),
        },
        database: { createMessage },
        usageTracker: { record: recordUsage },
      }),
    } as never);
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockResolvedValue({
      runId: 'run-partial-research',
      events: (async function* () {
        yield { type: 'message:complete' as const, content: 'Limited overview with caveats.' };
        yield {
          type: 'complete' as const,
          text: 'Limited overview with caveats.',
          stopReason: 'max_steps',
        };
      })(),
      result: Promise.resolve({
        status: 'limited' as const,
        text: 'Limited overview with caveats.',
        stopReason: 'max_steps',
        metadata: {
          executionStatus: 'completed',
          outcomeStatus: 'budget_limited',
          research: {
            depth: 'overview',
            receiptCount: 2,
            validationReady: false,
            correctiveAttempts: 1,
            issues: ['Missing implementation evidence.'],
          },
          usage: {
            inputTokens: 173_988,
            outputTokens: 6_658,
            totalTokens: 180_646,
            cacheReadTokens: 104_960,
            cacheWriteTokens: 0,
            steps: 16,
          },
        },
      }),
    });

    await orchestrator.sendMessage({
      sessionId: 'partial-research-session',
      message: '你去了解一下这个项目。',
      runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
    });

    expect(createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Limited overview with caveats.' })
    );
    expect(bridgeCallbacks.sendRunEvent).toHaveBeenCalledWith(
      'partial-research-session',
      expect.objectContaining({
        eventType: 'run:complete',
        input: { stopReason: 'max_steps' },
        title: 'Partial response ready',
        executionStatus: 'completed',
        outcomeStatus: 'budget_limited',
      })
    );
    expect(
      bridgeCallbacks.sendRunEvent.mock.calls.filter(
        ([, event]) => event.eventType === 'run:complete'
      )
    ).toHaveLength(1);
    const limitedFinalIndex = bridgeCallbacks.sendRunEvent.mock.calls.findIndex(
      ([, event]) => event.eventType === 'run:complete'
    );
    expect(createMessage.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeCallbacks.sendChangeSummary.mock.invocationCallOrder[0]
    );
    expect(bridgeCallbacks.sendChangeSummary.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeCallbacks.sendRunEvent.mock.invocationCallOrder[limitedFinalIndex]
    );
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        inputTokens: 173_988,
        outputTokens: 6_658,
        cacheReadTokens: 104_960,
        status: 'success',
        error: null,
      })
    );
    expect(bridgeCallbacks.sendRunEvent).toHaveBeenCalledWith(
      'partial-research-session',
      expect.objectContaining({
        kind: 'evidence',
        title: 'Research evidence limited',
      })
    );
  });

  it('attributes native kernel failures to the native source instead of fallback', async () => {
    const bridgeCallbacks = callbacks();
    const createMessage = vi.fn(async () => undefined);
    const orchestrator = new RunOrchestrator(bridgeCallbacks, {
      ports: ports({
        contextEngine: {
          buildContextPack: vi.fn(async () => emptyContextPack('native-failure-session')),
          renderContextPack: vi.fn(() => 'Native failure context'),
        },
        database: { createMessage },
      }),
    } as never);
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockResolvedValue({
      runId: 'run-native-failure',
      events: (async function* () {
        yield { type: 'error' as const, message: 'Model transport HTTP 400: invalid request' };
      })(),
      result: Promise.resolve({
        status: 'error' as const,
        error: 'Model transport HTTP 400: invalid request',
        stopReason: 'error',
      }),
    });

    const response = await orchestrator.sendMessage({
      sessionId: 'native-failure-session',
      message: 'trigger native failure',
      messageIds: { user: 'user-native-failure', assistant: 'assistant-native-failure' },
      runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
    });

    expect(response).toMatchObject({
      source: 'newcc-native',
      content: expect.stringContaining('Model transport HTTP 400: invalid request'),
    });
    expect(createMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'assistant-native-failure',
        source: 'newcc-native',
      })
    );
    expect(bridgeCallbacks.sendRunEvent).toHaveBeenCalledWith(
      'native-failure-session',
      expect.objectContaining({
        eventType: 'run:complete',
        input: { stopReason: 'error' },
        status: 'error',
        executionStatus: 'failed',
        outcomeStatus: 'not_evaluated',
      })
    );
    expect(
      bridgeCallbacks.sendRunEvent.mock.calls.filter(
        ([, event]) => event.eventType === 'run:complete'
      )
    ).toHaveLength(1);
    const errorFinalIndex = bridgeCallbacks.sendRunEvent.mock.calls.findIndex(
      ([, event]) => event.eventType === 'run:complete'
    );
    expect(createMessage.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeCallbacks.sendChangeSummary.mock.invocationCallOrder[0]
    );
    expect(bridgeCallbacks.sendChangeSummary.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeCallbacks.sendRunEvent.mock.invocationCallOrder[errorFinalIndex]
    );
  });

  it('exposes a cancellable approval method on the unavailable port', async () => {
    const port = createUnavailableRunOrchestratorPorts().toolRegistry;

    await expect(
      port.requestApprovalDetailedCancellable(
        'session',
        'read_file',
        { path: 'README.md' },
        new AbortController().signal,
        { risk: 'dangerous', category: 'read', reason: 'kernel forced risk' }
      )
    ).rejects.toThrow('toolRegistry.requestApprovalDetailedCancellable');
  });

  it('names the injected runtime boundary as ports at the composition seam', () => {
    const orchestratorSource = readFileSync(
      'electron/modules/agent-bridge/run-orchestrator.ts',
      'utf8'
    );
    const service = readFileSync('electron/modules/agent-bridge/service.ts', 'utf8');
    const composition = readFileSync('electron/app/agent-runtime-composition.ts', 'utf8');

    expect(orchestratorSource).toContain('export interface RunOrchestratorPorts');
    expect(service).toContain('setRunOrchestratorPorts');
    expect(composition).toContain('configureAgentRuntimePorts');
  });

  it('keeps concrete runtime services outside the orchestrator and kernel manager', () => {
    const orchestratorSource = readFileSync(
      'electron/modules/agent-bridge/run-orchestrator.ts',
      'utf8'
    );
    const kernelManagerSource = readFileSync(
      'electron/modules/agent-bridge/kernel-manager.ts',
      'utf8'
    );

    expect(orchestratorSource).not.toMatch(/from ['"]\.\.\/container['"]/);
    expect(orchestratorSource).not.toMatch(/import\(['"]\.\/sub-agent\/coordinator['"]\)/);
    expect(orchestratorSource).not.toMatch(/import\(['"]\.\.\/tool-registry['"]\)/);
    expect(orchestratorSource).not.toMatch(/import\(['"]\.\.\/command-executor['"]\)/);
    expect(orchestratorSource).not.toMatch(/import\(['"]\.\.\/tool-registry\/tool-builder['"]\)/);
    expect(orchestratorSource).toContain('ports: RunOrchestratorPorts');
    expect(kernelManagerSource).not.toMatch(/import\(['"]\.\/sub-agent\/coordinator['"]\)/);
  });

  it('binds production dependencies from the Electron app composition layer', () => {
    const compositionPath = 'electron/app/agent-runtime-composition.ts';
    expect(existsSync(compositionPath)).toBe(true);
    if (!existsSync(compositionPath)) return;

    const composition = readFileSync(compositionPath, 'utf8');
    const lifecycle = readFileSync('electron/app/lifecycle.ts', 'utf8');
    const service = readFileSync('electron/modules/agent-bridge/service.ts', 'utf8');

    expect(composition).toContain('../modules/container');
    expect(composition).toContain('../modules/agent-bridge/sub-agent/coordinator');
    expect(composition).toContain('../modules/tool-registry/service');
    expect(composition).toContain('../modules/command-executor/service');
    expect(composition).toContain('releaseCuaDriverRunSession');
    expect(service).toContain('setRunOrchestratorPorts');
    expect(lifecycle).toContain('configureAgentRuntimePorts');
  });

  it('injects the request-specific research quality contract into model context', () => {
    const orchestratorSource = readFileSync(
      'electron/modules/agent-bridge/run-orchestrator.ts',
      'utf8'
    );

    expect(orchestratorSource).toContain('buildResearchQualityInstruction');
    expect(orchestratorSource).toContain('classifyTaskExecutionProfile(request)');
    expect(orchestratorSource).toMatch(
      /buildResearchQualityInstruction\(\s*request,\s*taskExecutionProfile\s*\)/
    );
    expect(orchestratorSource).toContain(
      'buildToolRoutingInstruction(request, taskExecutionProfile)'
    );
    expect(orchestratorSource).toMatch(/kernelAdapter\.start\(\{[\s\S]*taskExecutionProfile,/);
    expect(orchestratorSource).toContain('researchQualityInstruction');
  });

  it('resolves model selection through the injected settings port', async () => {
    const modelSettings = {
      get: vi.fn(async () => ({
        modelProvider: 'injected',
        modelName: 'injected-model',
        providers: { injected: { models: [{ id: 'injected-model' }] } },
      })),
      getRuntimeConfig: vi.fn(async () => ({
        providerId: 'injected',
        modelId: 'injected-model',
      })),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ modelSettings }),
    } as never);

    const result = await orchestrator.resolveRunConfig({
      sessionId: 'session-model',
      message: 'hello',
    });

    expect(modelSettings.get).toHaveBeenCalledTimes(1);
    expect(modelSettings.getRuntimeConfig).toHaveBeenCalledWith('injected', 'injected-model');
    expect(result.savedProviderId).toBe('injected');
    expect(result.runConfig).toMatchObject({
      providerId: 'injected',
      modelId: 'injected-model',
    });
  });

  it('keeps the primary isolated when the native fallback list is disabled, corrupt, or belongs to another provider', async () => {
    const primary = { providerId: 'openai-compatible', modelId: 'primary' };
    const settings = { get: vi.fn(), getRuntimeConfig: vi.fn() };
    for (const configured of [
      undefined,
      {},
      { second: ['other'] },
      { first: [] },
      { first: ['a', 'b', 'c', 'd'] },
    ]) {
      expect(await resolveNativeFallbackModels(settings, primary, 'first', configured)).toEqual([]);
    }
    expect(
      await resolveNativeFallbackModels(settings, primary, undefined, {
        'openai-compatible': ['a'],
      })
    ).toEqual([]);
    expect(settings.get).not.toHaveBeenCalled();
    settings.get.mockRejectedValueOnce(new Error('settings unavailable'));
    expect(await resolveNativeFallbackModels(settings, primary, 'first', { first: ['a'] })).toEqual(
      []
    );
    expect(settings.getRuntimeConfig).not.toHaveBeenCalled();
  });

  it('rejects changed endpoints, skips invalid candidates, and deduplicates actual wire model IDs', async () => {
    const primary = {
      providerId: 'openai-compatible',
      modelId: 'primary[1M]',
      baseUrl: 'http://local.test/v1',
      apiKey: 'bound',
      headers: { 'x-token': 'bound' },
    };
    const port = {
      get: vi.fn().mockResolvedValue({
        providers: {
          local: { models: ['primary', 'a', 'a[1M]', 'changed', 'stale'].map((id) => ({ id })) },
        },
      }),
      getRuntimeConfig: vi.fn(async (_provider: string, modelId: string) => {
        if (modelId === 'stale') throw new Error('config disappeared');
        return {
          ...primary,
          modelId,
          apiKey: 'unrelated',
          headers: { 'x-token': 'unrelated' },
          baseUrl: modelId === 'changed' ? 'https://other.test/v1' : primary.baseUrl,
        };
      }),
    };
    const resolve = (ids: string[]) =>
      resolveNativeFallbackModels(port, primary, 'local', { local: ids });
    expect(await resolve(['primary', 'a', 'a[1M]'])).toEqual([{ ...primary, modelId: 'a' }]);
    expect(port.getRuntimeConfig.mock.calls).toEqual([['local', 'a']]);
    expect(await resolve(['changed', 'stale', 'a'])).toEqual([{ ...primary, modelId: 'a' }]);
  });

  it('persists the unconfigured-model fallback through the injected writer', async () => {
    const createMessage = vi.fn(async () => undefined);
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({
        database: { createMessage },
        modelSettings: {
          get: vi.fn(async () => {
            throw new Error('settings unavailable');
          }),
          getRuntimeConfig: vi.fn(),
        },
      }),
    } as never);

    const response = await orchestrator.sendMessage({
      sessionId: 'fallback-session',
      message: '  hello  ',
      messageIds: { user: 'user-1', assistant: 'assistant-fixed' },
    });

    expect(createMessage).toHaveBeenCalledWith({
      id: 'assistant-fixed',
      session_id: 'fallback-session',
      role: 'assistant',
      content: expect.stringContaining('model is not configured yet'),
      source: 'fallback',
    });
    expect(response).toMatchObject({ id: 'assistant-fixed', source: 'fallback' });
  });

  it('uses injected root-session, workspace, and CUA cleanup ports', async () => {
    process.env.NEW_CC_E2E = '1';
    process.env.NEW_CC_E2E_ADVISORY_ONLY = '1';
    let activeSessionId: string | null = null;
    let parentSessionId: string | undefined;
    const toolRegistry = {
      setActiveSessionId: vi.fn((sessionId: string | null) => {
        activeSessionId = sessionId;
      }),
      getActiveSessionId: vi.fn(() => activeSessionId),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({ risk: 'safe' as const, category: 'read' as const, reason: '' })),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'auto' as const })),
      executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
    };
    const commandExecutor = {
      setActiveWorkspaceContract: vi.fn(),
      cancelCommand: vi.fn(),
    };
    const subAgents = {
      setParentSessionId: vi.fn((sessionId: string | undefined) => {
        parentSessionId = sessionId;
      }),
      getParentSessionId: vi.fn(() => parentSessionId),
      subscribe: vi.fn(() => vi.fn()),
    };
    const releaseCuaDriverRunSession = vi.fn(async () => undefined);
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({
        toolRegistry,
        commandExecutor,
        subAgents,
        releaseCuaDriverRunSession,
      }),
    } as never);

    await expect(
      orchestrator.sendMessage({
        sessionId: 'root-session',
        message: 'check dependencies',
        runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
      })
    ).resolves.toMatchObject({ source: 'newcc-native' });

    expect(subAgents.setParentSessionId.mock.calls).toEqual([['root-session'], [undefined]]);
    expect(toolRegistry.setActiveSessionId.mock.calls).toEqual([['root-session'], [null]]);
    expect(toolRegistry.setActiveWorkspaceContract).toHaveBeenCalledTimes(1);
    expect(commandExecutor.setActiveWorkspaceContract).toHaveBeenCalledTimes(1);
    expect(releaseCuaDriverRunSession).toHaveBeenCalledWith(expect.stringMatching(/^run-/));
    expect(ambient.coordinator.setParentSessionId).not.toHaveBeenCalled();
    expect(ambient.toolRegistry.setActiveSessionId).not.toHaveBeenCalled();
    expect(ambient.releaseCuaDriverRunSession).not.toHaveBeenCalled();
  });

  it('does not clear newer root-session owners during finalization', async () => {
    process.env.NEW_CC_E2E = '1';
    process.env.NEW_CC_E2E_ADVISORY_ONLY = '1';
    const toolRegistry = {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => 'newer-session'),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({ risk: 'safe' as const, category: 'read' as const, reason: '' })),
      requestApprovalDetailed: vi.fn(async () => ({ approved: true, reason: 'auto' as const })),
      executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
    };
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => 'newer-session'),
      subscribe: vi.fn(() => vi.fn()),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ toolRegistry, subAgents }),
    } as never);

    await orchestrator.sendMessage({
      sessionId: 'older-session',
      message: 'check ownership',
      runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
    });

    expect(toolRegistry.setActiveSessionId.mock.calls).toEqual([['older-session']]);
    expect(subAgents.setParentSessionId.mock.calls).toEqual([['older-session']]);
  });

  it('presents a child approval to its parent while returning the decision to the child tool call', async () => {
    const approvalInput = { command: 'printf child-approval' };
    const presentations: Array<{ ownerSessionId: string; pending: PendingToolCall }> = [];
    let approvalManager: ApprovalManager;
    const sendToSession = vi.fn(
      (ownerSessionId: string, channel: string, pending: PendingToolCall) => {
        if (channel === 'tool:request-approval') {
          presentations.push({ ownerSessionId, pending });
          queueMicrotask(() => approvalManager.resolveApproval(pending.toolCallId, 'allow-once'));
        }
        return { attempted: 1, delivered: 1, failed: 0 };
      }
    );
    approvalManager = new ApprovalManager({
      sendToSession,
      permissionEngine: promptPermissionEngine(),
    });
    const resolveApproval = vi.spyOn(approvalManager, 'resolveApproval');
    const forcedRisk = {
      risk: 'dangerous' as const,
      category: 'shell' as const,
      reason: 'Shell commands require confirmation.',
    };
    const requestApprovalDetailed = vi.fn(
      (ownerSessionId: string, toolName: string, input: unknown, risk = forcedRisk) =>
        approvalManager.requestApprovalDetailed(ownerSessionId, toolName, input, risk)
    );
    const requestApprovalDetailedCancellable = vi.fn(
      (
        ownerSessionId: string,
        toolName: string,
        input: unknown,
        signal: AbortSignal,
        risk?: typeof forcedRisk,
        owner?: { runId: string; workspaceRoot?: string }
      ) =>
        approvalManager.requestApprovalDetailed(
          ownerSessionId,
          toolName,
          input,
          risk,
          signal,
          owner
        )
    );
    const toolRegistry = {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => null),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({
        risk: 'dangerous' as const,
        category: 'shell' as const,
        reason: 'Shell commands require confirmation.',
      })),
      requestApprovalDetailed,
      requestApprovalDetailedCancellable,
      executeToolCallWithCallbacks: vi.fn(async () => 'ok'),
    };
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => undefined),
      getApprovalPresentationOwner: vi.fn((sessionId: string) =>
        sessionId === 'child-session' ? 'parent-session' : sessionId
      ),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(async () => ({
        matched: 0,
        cancelledTasks: 0,
        runningCancelled: 0,
      })),
    };
    const contextPack = {
      version: 1 as const,
      sessionId: 'child-session',
      createdAt: '2026-07-31T00:00:00.000Z',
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
        byBucket: {
          systemRules: {
            label: 'System rules',
            budgetTokens: 0,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
          projectInstructions: {
            label: 'Project instructions',
            budgetTokens: 0,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
          recentMessages: {
            label: 'Recent messages',
            budgetTokens: 0,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
          compactSummaries: {
            label: 'Compact summaries',
            budgetTokens: 0,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
          filesAndTools: {
            label: 'Files and tools',
            budgetTokens: 0,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
          reserved: {
            label: 'Reserved',
            budgetTokens: 1_000,
            usedTokens: 0,
            ratio: 0,
            overBudget: false,
          },
        },
      },
      summary: 'Empty child context',
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({
        changeTracker: { capture: vi.fn(async () => undefined) },
        contextEngine: {
          buildContextPack: vi.fn(async () => contextPack),
          renderContextPack: vi.fn(() => 'Rendered child context'),
        },
        modelSettings: {
          get: vi.fn(async () => ({
            modelProvider: 'test',
            modelName: 'test-model',
            providers: { test: { models: [{ id: 'test-model' }] } },
          })),
          getRuntimeConfig: vi.fn(async () => ({
            providerId: 'test',
            modelId: 'test-model',
          })),
        },
        toolRegistry,
        subAgents,
      }),
    } as never);
    let startedRunId = '';
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockImplementation(
      async (request): Promise<AgentKernelRunHandle> => {
        startedRunId = request.runId;
        return {
          runId: request.runId,
          events: (async function* () {
            yield {
              type: 'approval_request' as const,
              toolUseId: 'child-tool-use',
              toolName: 'read_file',
              risk: 'dangerous' as const,
              reason: 'Shell commands require confirmation.',
              input: approvalInput,
            };
            yield { type: 'message:complete' as const, content: 'Child completed.' };
          })(),
          result: Promise.resolve({ status: 'complete', text: 'Child completed.' }),
        };
      }
    );
    const sendInput = vi
      .spyOn(orchestrator.kernelManager.nativeKernel, 'sendInput')
      .mockResolvedValue();

    await orchestrator.sendMessage({
      sessionId: 'child-session',
      message: 'Run the child command',
      runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
      subAgent: { taskId: 'child-task' },
    });

    expect(presentations).toHaveLength(1);
    const [{ ownerSessionId, pending }] = presentations;
    expect.soft(ownerSessionId).toBe('parent-session');
    expect.soft(pending.sessionId).toBe('parent-session');
    expect.soft(requestApprovalDetailedCancellable).toHaveBeenCalledWith(
      'parent-session',
      'read_file',
      approvalInput,
      expect.any(AbortSignal),
      forcedRisk,
      expect.objectContaining({
        runId: expect.any(String),
        source: 'subagent',
        environment: 'local',
      })
    );
    expect(resolveApproval).toHaveBeenCalledWith(pending.toolCallId, 'allow-once');
    expect(approvalManager.getCall(pending.toolCallId)).toMatchObject({ status: 'approved' });
    expect(pending.risk).toBe('dangerous');
    expect(pending.toolCallId).toBe('child-tool-use');
    expect(sendInput).toHaveBeenCalledWith(
      startedRunId,
      expect.objectContaining({
        type: 'approval',
        toolUseId: 'child-tool-use',
        approved: true,
      })
    );
    approvalManager.clearAll();
  });

  it('inherits trusted automation identity for every scheduled Agent tool request', async () => {
    const requestApprovalDetailedCancellable = vi.fn(async () => ({
      approved: false,
      reason: 'rejected' as const,
      outcome: 'needs-authorization' as const,
    }));
    const toolRegistry = {
      setActiveSessionId: vi.fn(),
      getActiveSessionId: vi.fn(() => null),
      setActiveWorkspaceContract: vi.fn(),
      classifyRisk: vi.fn(() => ({
        risk: 'dangerous' as const,
        category: 'shell' as const,
        reason: 'Shell effect.',
      })),
      requestApprovalDetailed: vi.fn(),
      requestApprovalDetailedCancellable,
      executeToolCallWithCallbacks: vi.fn(),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({
        toolRegistry,
        contextEngine: {
          buildContextPack: vi.fn(async () => emptyContextPack('automation-session')),
          renderContextPack: vi.fn(() => 'Scheduled automation context'),
        },
        database: { createMessage: vi.fn(async () => undefined) },
        modelSettings: {
          get: vi.fn(async () => ({
            modelProvider: 'test',
            modelName: 'test-model',
            providers: { test: { models: [{ id: 'test-model' }] } },
          })),
          getRuntimeConfig: vi.fn(async () => ({ providerId: 'test', modelId: 'test-model' })),
        },
      }),
    } as never);
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'start').mockImplementation(
      async (request): Promise<AgentKernelRunHandle> => ({
        runId: request.runId,
        events: (async function* () {
          yield {
            type: 'approval_request' as const,
            toolUseId: 'scheduled-shell-effect',
            toolName: 'run_commands',
            risk: 'dangerous' as const,
            reason: 'Shell effect.',
            input: { commands: ['printf downstream'] },
          };
          yield { type: 'message:complete' as const, content: 'Needs authorization.' };
        })(),
        result: Promise.resolve({ status: 'complete', text: 'Needs authorization.' }),
      })
    );
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'sendInput').mockResolvedValue();

    await orchestrator.sendMessage(
      {
        sessionId: 'automation-session',
        message: 'Run the scheduled workflow.',
        projectContext: { name: 'Project', rootPath: '/canonical/project' },
        runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
      },
      { projectId: 'project-1', automationId: 'automation-1' }
    );

    expect(requestApprovalDetailedCancellable).toHaveBeenCalledWith(
      'automation-session',
      'run_commands',
      { commands: ['printf downstream'] },
      expect.any(AbortSignal),
      expect.objectContaining({ category: 'shell' }),
      expect.objectContaining({
        source: 'automation',
        projectId: 'project-1',
        automationId: 'automation-1',
        workspaceRoot: '/canonical/project',
        additionalTargets: [
          expect.objectContaining({
            kind: 'resource',
            normalizedValue: 'automation:automation-1',
          }),
        ],
      })
    );
    expect(toolRegistry.executeToolCallWithCallbacks).not.toHaveBeenCalled();
  });

  it('subscribes KernelManager through an injected replaceable event source', () => {
    const sendRunEvent = vi.fn();
    const manager = new KernelManager({
      sendRunEvent,
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    let listener: ((event: Record<string, unknown>) => void) | undefined;
    const firstUnsubscribe = vi.fn();
    const subscribe = vi.fn((next) => {
      listener = next;
      return firstUnsubscribe;
    });

    manager.subscribeToCoordinatorEvents(subscribe as never);
    expect(listener).toBeTypeOf('function');
    listener?.({
      type: 'started',
      task: {
        id: 'task-1',
        description: 'Inspect graph',
        parentSessionId: 'parent-session',
      },
    });

    expect(sendRunEvent).toHaveBeenCalledWith(
      'parent-session',
      expect.objectContaining({
        eventType: 'run:step:update',
        kind: 'tool',
        title: 'Sub-agent: Inspect graph',
      })
    );

    manager.subscribeToCoordinatorEvents(vi.fn(() => vi.fn()) as never);
    expect(firstUnsubscribe).toHaveBeenCalledTimes(1);
  });

  it('stops the root run and all active descendants without rolling back root cancellation', async () => {
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => 'root-session'),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(async () => ({
        matched: 3,
        cancelledTasks: 2,
        runningCancelled: 1,
      })),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ subAgents }),
    } as never);
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'cancel').mockResolvedValue();
    orchestrator.kernelManager.setActiveRun({
      runId: 'root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    await expect(orchestrator.cancelActiveRun('root-session')).resolves.toMatchObject({
      ok: true,
      cancelled: true,
      runId: 'root-run',
      kernelId: 'newcc-native',
    });
    expect(subAgents.cancelTasksForParentSession).toHaveBeenCalledOnce();
    expect(subAgents.cancelTasksForParentSession).toHaveBeenCalledWith('root-session');

    subAgents.cancelTasksForParentSession.mockRejectedValueOnce(new Error('child cleanup failed'));
    orchestrator.kernelManager.clearActiveRun('root-run');
    orchestrator.kernelManager.setActiveRun({
      runId: 'second-root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });
    await expect(orchestrator.cancelActiveRun('root-session')).resolves.toMatchObject({
      ok: true,
      cancelled: true,
      runId: 'second-root-run',
    });
  });

  it('rejects a stale owner-exact cancellation before touching the newer run or descendants', async () => {
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => 'root-session'),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(async () => ({
        matched: 1,
        cancelledTasks: 1,
        runningCancelled: 1,
      })),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ subAgents }),
    } as never);
    const kernelCancel = vi
      .spyOn(orchestrator.kernelManager.nativeKernel, 'cancel')
      .mockResolvedValue();
    orchestrator.kernelManager.setActiveRun({
      runId: 'newer-root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });
    const approvalController = new AbortController();
    (
      orchestrator as unknown as {
        approvalControllers: Map<string, { runId: string; controller: AbortController }>;
      }
    ).approvalControllers.set('root-session', {
      runId: 'newer-root-run',
      controller: approvalController,
    });

    await expect(
      orchestrator.cancelActiveRun('root-session', 'stale-root-run')
    ).resolves.toMatchObject({
      ok: false,
      cancelled: false,
      reason: 'run-mismatch',
      runId: 'newer-root-run',
    });
    expect(approvalController.signal.aborted).toBe(false);
    expect(subAgents.cancelTasksForParentSession).not.toHaveBeenCalled();
    expect(kernelCancel).not.toHaveBeenCalled();
  });

  it('does not let descendant cleanup delay a successful root cancellation', async () => {
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => 'root-session'),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(() => new Promise<never>(() => undefined)),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ subAgents }),
    } as never);
    vi.spyOn(orchestrator.kernelManager.nativeKernel, 'cancel').mockResolvedValue();
    orchestrator.kernelManager.setActiveRun({
      runId: 'root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    const outcome = await Promise.race([
      orchestrator.cancelActiveRun('root-session'),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 25)),
    ]);

    expect(outcome).not.toBe('timed-out');
    expect(outcome).toMatchObject({ ok: true, cancelled: true, runId: 'root-run' });
    expect(subAgents.cancelTasksForParentSession).toHaveBeenCalledWith('root-session');
  });

  it('reports cancellation when only descendants remain active', async () => {
    const subAgents = {
      setParentSessionId: vi.fn(),
      getParentSessionId: vi.fn(() => undefined),
      subscribe: vi.fn(() => vi.fn()),
      cancelTasksForParentSession: vi.fn(async () => ({
        matched: 2,
        cancelledTasks: 2,
        runningCancelled: 1,
      })),
    };
    const orchestrator = new RunOrchestrator(callbacks(), {
      ports: ports({ subAgents }),
    } as never);

    await expect(orchestrator.cancelActiveRun('root-session')).resolves.toMatchObject({
      ok: true,
      cancelled: true,
      reason: 'descendants-cancel-requested',
    });
  });

  it.each([
    ['root', false],
    ['child', true],
  ] as const)(
    'aborts a pending %s approval and invokes kernel cancellation within 500ms',
    async (_kind, isSubAgent) => {
      const sessionId = isSubAgent ? 'child-cancel-session' : 'root-cancel-session';
      const harness = createPendingApprovalRun(sessionId, isSubAgent);
      await harness.presentedBarrier;
      expect(harness.presentedIds).toEqual(new Set([harness.presented.toolCallId]));

      const cancelEntryAt = performance.now();
      if (isSubAgent) {
        const cancelSubAgentRun = (
          harness.orchestrator as unknown as {
            cancelSubAgentRun?: (targetSessionId: string) => Promise<unknown>;
          }
        ).cancelSubAgentRun;
        if (!cancelSubAgentRun) {
          await harness.approvalManager.resolveApproval(
            harness.presented.toolCallId,
            'deny-continue'
          );
          await harness.run;
          expect(cancelSubAgentRun).toBeTypeOf('function');
          return;
        }
        await cancelSubAgentRun.call(harness.orchestrator, sessionId);
      } else {
        await harness.orchestrator.cancelActiveRun(sessionId);
      }

      if (harness.approvalManager.getPendingCalls().length > 0) {
        await harness.approvalManager.resolveApproval(
          harness.presented.toolCallId,
          'deny-continue'
        );
      }
      await harness.run;
      expect(harness.approvalManager.getPendingCalls()).toEqual([]);
      expect(harness.presentedIds).toEqual(new Set());
      expect(harness.resolution).toEqual({
        sessionId: isSubAgent ? `parent-for-${sessionId}` : sessionId,
        runId: harness.presented.runId,
        toolCallId: harness.presented.toolCallId,
        status: 'rejected',
        reason: 'cancelled',
      });
      expect(harness.abortObservedAt).toBeTypeOf('number');
      expect(harness.kernelCancelObservedAt).toBeTypeOf('number');
      expect(harness.abortObservedAt!).toBeLessThanOrEqual(harness.kernelCancelObservedAt!);
      expect(harness.abortObservedAt! - cancelEntryAt).toBeLessThanOrEqual(500);
      expect(harness.kernelCancelObservedAt! - cancelEntryAt).toBeLessThanOrEqual(500);
      expect(harness.database.createMessage).not.toHaveBeenCalled();
      expect(harness.usageTracker.record).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'cancelled' })
      );
      expect(harness.callbackSpies.sendToRenderer).not.toHaveBeenCalledWith(
        'agent:finish',
        expect.anything()
      );
      expect(harness.callbackSpies.sendRunEvent).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({
          eventType: 'run:cancelled',
          executionStatus: 'interrupted',
          outcomeStatus: 'partial',
        })
      );
      expect(harness.callbackSpies.sendRunEvent).not.toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ eventType: 'run:complete', status: 'complete' })
      );
    }
  );

  it('keeps the first root approval cancellable after rejecting a concurrent root start', async () => {
    const sessionId = 'serialized-root-session';
    const harness = createPendingApprovalRun(sessionId, false);
    await harness.presentedBarrier;

    const rejectedStart = await harness.orchestrator.sendMessage({
      sessionId,
      message: 'this concurrent root must be rejected',
      runtimeModelConfig: { providerId: 'test', modelId: 'test-model' },
    });
    expect(rejectedStart.content).toContain('Another root task is already running');

    const cancelEntryAt = performance.now();
    await harness.orchestrator.cancelActiveRun(sessionId);
    if (harness.approvalManager.getPendingCalls().length > 0) {
      await harness.approvalManager.resolveApproval(harness.presented.toolCallId, 'deny-continue');
    }
    await harness.run;

    expect(harness.approvalManager.getPendingCalls()).toEqual([]);
    expect(harness.presentedIds).toEqual(new Set());
    expect(harness.resolution).toEqual({
      sessionId,
      runId: harness.presented.runId,
      toolCallId: harness.presented.toolCallId,
      status: 'rejected',
      reason: 'cancelled',
    });
    expect(harness.abortObservedAt).toBeTypeOf('number');
    expect(harness.abortObservedAt!).toBeLessThanOrEqual(harness.kernelCancelObservedAt!);
    expect(harness.abortObservedAt! - cancelEntryAt).toBeLessThanOrEqual(500);
  });
});
