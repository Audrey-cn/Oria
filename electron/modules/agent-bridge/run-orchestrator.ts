import { hasOriaEnvFlag } from '../../shared/oria-env';
import type { AgentMessageRequest, AgentMessageResponse, AgentRunEventPayload } from './types';
import type {
  AgentBridgeConfig,
  AgentRunResultLike,
  AutomationPermissionOwner,
} from './types-internal';
import type { ChangeSnapshot } from '../change-tracker';
import { loggerService } from '../logger';
import type { BuildContextPackRequest, ContextPack } from '../context-engine';
import type { ModelSettings } from '../model-settings';
import type { UsageRecord } from '../usage-tracker/types';
import type { WorkspaceContract } from '../../shared/contracts';
import type { CommandExecutionCallbacks } from '../command-executor/service';
import type { AuthorizedExecution, AuthorizedExecutionClaims } from '../execution-policy';
import type { SubAgentCancellationResult } from './sub-agent/coordinator';
import type { SubAgentTaskEvent } from './sub-agent/types';
import { issueSubagentApprovalPresentationOwner } from './sub-agent/approval-presentation-owner';
import type { ToolRisk, ToolRiskCategory } from '@oria/agent-core';
import { buildOutputPolicyInstruction } from '../response-policy';
import {
  normalizeCanonicalAssistantText,
  persistCanonicalAssistantMessage,
} from './canonical-assistant-response';
import { buildModelPreferenceInstruction } from './model-preferences';
import { contextPackToRunMetadata } from './mappers';
import { delay } from './utils';
import { createStreamingContext } from './streaming';
import { ChatCompletionFallback } from './chat-completion-fallback';
import {
  buildAnswerQualityInstruction,
  buildEvidenceDisciplineInstruction,
  buildPlanningInstruction,
  buildSelfReviewInstruction,
  buildSkillInstruction,
  buildVerificationInstruction,
  buildWorkspaceOperationInstruction,
} from './instructions';
import { recordMemoryProposalFromText } from '../memory/service';
import { beginDreamSensitiveTurn } from '../memory/dream-scheduler';
import type { VaultInjectionTurn } from '../memory/vault';
import { collectLocalAttachmentFileParts, collectLocalAttachmentImageParts } from '../attachments';
import { proposalItemToRunEvent } from '../proposal-ledger';
import { buildPresetInstruction } from '../preset-agents';
import {
  readRunUsage,
  toAssistantUsageMetadata,
  type AssistantUsageMetadata,
} from './usage-capture';
import {
  buildResearchQualityInstruction,
  buildToolRoutingInstruction,
  classifyTaskExecutionProfile,
} from './tool-policy';
import {
  buildWorkspaceContract,
  createKernelStepIdResolver,
  KernelRuntimeError,
  runKernelHandle,
} from './kernel';
import { readKernelSettings } from './kernel/kernel-config-store';
import {
  AdvisoryRouter,
  renderAdvisoryEvidenceEnvelope,
  type AdvisoryExecutionPort,
} from './advisory-router';
import { doesFinalAnswerReferenceAdviserReport } from './advisory/dogfood-metrics';
import type { AdvisoryReport } from './advisory/report';
import { KernelManager } from './kernel-manager';
import { GoalService } from './goal-service';
import { readRunOutcomeProjection } from './run-outcome-projection';
import { extractTextFromResult as extractTextFromResultImpl } from './run-orchestrator-text';
import { createRunEventEmitters as createRunEventEmittersImpl } from './run-orchestrator-emitters';
import { createUnavailableRunOrchestratorPorts as createUnavailablePorts } from './run-orchestrator-ports';
import {
  resolveNativeFallbackModels,
  resolveRunConfig as resolveRunConfigFromPorts,
} from './run-orchestrator-run-config';
import { createPreRunCheckpoint as createPreRunCheckpointImpl } from './run-orchestrator-checkpoint';

export { createUnavailableRunOrchestratorPorts } from './run-orchestrator-ports';

const log = loggerService.createModuleLogger('agent-bridge');

type AssistantRunResponse = AgentMessageResponse & { metadata?: AssistantUsageMetadata };

// ── Callbacks provided by the facade ────────────────────────────────────────

export interface RunOrchestratorCallbacks {
  getConfig: () => AgentBridgeConfig | null;
  sendToRenderer: (channel: string, payload: Record<string, unknown>) => void;
  sendRunEvent: (sessionId: string, event: AgentRunEventPayload) => void;
  flushRunEventCoalescer: () => void;
  emitPatchUpdate: (
    sessionId: string,
    snapshot: ChangeSnapshot | undefined,
    runContext: { runId: string; stepId: string; order: number }
  ) => void;
  sendChangeSummary: (
    sessionId: string,
    snapshot: ChangeSnapshot | undefined,
    runContext?: { runId: string; stepId: string; order: number }
  ) => Promise<void>;
}

export interface ChangeTrackerRunPort {
  capture(rootPath: string): Promise<ChangeSnapshot | undefined>;
}

export interface ContextEngineRunPort {
  buildContextPack(request: BuildContextPackRequest): Promise<ContextPack>;
  renderContextPack(pack: ContextPack): string;
  recordMemoryInjection?(pack: ContextPack, turn: VaultInjectionTurn): Promise<void>;
}

export interface AssistantMessageWriterPort {
  createMessage(message: {
    id: string;
    session_id: string;
    role: 'assistant';
    content: string;
    source?: string;
  }): Promise<void>;
}

export interface UsageTrackerRunPort {
  record(record: Omit<UsageRecord, 'id' | 'costUsd' | 'createdAt'>): unknown;
}

export interface ModelSettingsRunPort {
  get(): Promise<ModelSettings>;
  getRuntimeConfig(providerId: string, modelId: string): Promise<AgentBridgeConfig>;
}

export interface ToolRegistryRunPort {
  setActiveSessionId(sessionId: string | null): void;
  getActiveSessionId(): string | null;
  setActiveWorkspaceContract(contract: WorkspaceContract | null): void;
  classifyRisk(
    toolName: string,
    input: unknown
  ): { risk: ToolRisk; category: ToolRiskCategory; reason: string };
  requestApprovalDetailed(
    sessionId: string,
    toolName: string,
    input: unknown,
    forcedRisk?: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
    owner?: {
      runId: string;
      requestId?: string;
      toolCallId?: string;
      workspaceRoot?: string;
      source?: 'interactive' | 'automation' | 'subagent';
      environment?: 'local' | 'container' | 'remote';
      cancellationOwner?: {
        kind: 'root' | 'subagent';
        sessionId: string;
        runId: string;
      };
    }
  ): Promise<{
    approved: boolean;
    reason: 'auto' | 'allowlist' | 'user' | 'timeout' | 'rejected';
    authorizedExecution?: AuthorizedExecution;
    authorizationClaims?: AuthorizedExecutionClaims;
  }>;
  requestApprovalDetailedCancellable(
    sessionId: string,
    toolName: string,
    input: unknown,
    signal: AbortSignal,
    forcedRisk?: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
    owner?: {
      runId: string;
      requestId?: string;
      toolCallId?: string;
      workspaceRoot?: string;
      source?: 'interactive' | 'automation' | 'subagent';
      environment?: 'local' | 'container' | 'remote';
      cancellationOwner?: {
        kind: 'root' | 'subagent';
        sessionId: string;
        runId: string;
      };
    }
  ): Promise<{
    approved: boolean;
    reason: 'auto' | 'allowlist' | 'user' | 'timeout' | 'rejected';
    authorizedExecution?: AuthorizedExecution;
    authorizationClaims?: AuthorizedExecutionClaims;
  }>;
  executeToolCallWithCallbacks(
    toolName: string,
    input: Record<string, unknown>,
    callbacks?: CommandExecutionCallbacks,
    authorization?: AuthorizedExecution,
    authorizationClaims?: AuthorizedExecutionClaims
  ): Promise<string>;
}

export interface CommandExecutorRunPort {
  setActiveWorkspaceContract(contract: WorkspaceContract | null): void;
  cancelCommand(executionId: string): boolean;
}

export interface SubAgentRunPort {
  setParentSessionId(sessionId: string | undefined): void;
  getParentSessionId(): string | undefined;
  getApprovalPresentationOwner?(childSessionId: string): string;
  resolveApprovalPresentationOwner?(childSessionId: string): Promise<string | undefined>;
  subscribe(listener: (event: SubAgentTaskEvent) => void): () => void;
  cancelTasksForParentSession(parentSessionId: string): Promise<SubAgentCancellationResult>;
}

export interface RunOrchestratorPorts {
  changeTracker: ChangeTrackerRunPort;
  contextEngine: ContextEngineRunPort;
  database: AssistantMessageWriterPort;
  usageTracker: UsageTrackerRunPort;
  modelSettings: ModelSettingsRunPort;
  toolRegistry: ToolRegistryRunPort;
  commandExecutor: CommandExecutorRunPort;
  subAgents: SubAgentRunPort;
  releaseCuaDriverRunSession(runId: string): Promise<void>;
}

export interface RunOrchestratorOptions {
  advisoryService?: AdvisoryExecutionPort;
  ports?: RunOrchestratorPorts;
}

// ── RunOrchestrator ─────────────────────────────────────────────────────────

export class RunOrchestrator {
  private readonly callbacks: RunOrchestratorCallbacks;
  private ports: RunOrchestratorPorts;
  readonly kernelManager: KernelManager;
  readonly advisoryRouter: AdvisoryRouter;
  readonly goalService: GoalService;
  private readonly approvalControllers = new Map<
    string,
    { runId: string; controller: AbortController }
  >();

  constructor(callbacks: RunOrchestratorCallbacks, options: RunOrchestratorOptions = {}) {
    const initialPorts = options.ports;
    this.callbacks = callbacks;
    this.ports = initialPorts ?? createUnavailablePorts();
    this.advisoryRouter = new AdvisoryRouter({
      advisoryService: options?.advisoryService,
    });
    this.kernelManager = new KernelManager({
      sendRunEvent: (sessionId, event) => callbacks.sendRunEvent(sessionId, event),
      sendToRenderer: (channel, payload) => callbacks.sendToRenderer(channel, payload),
      sendMessage: (request) => this.sendMessage(request),
    });
    this.goalService = new GoalService();
    if (initialPorts) {
      this.kernelManager.subscribeToCoordinatorEvents((listener) =>
        initialPorts.subAgents.subscribe(listener)
      );
    }
  }

  setPorts(ports: RunOrchestratorPorts): void {
    this.ports = ports;
    this.kernelManager.subscribeToCoordinatorEvents((listener) =>
      ports.subAgents.subscribe(listener)
    );
  }

  async cancelActiveRun(sessionId: string, expectedRunId?: string) {
    const activeRun = this.kernelManager.getActiveRun();
    if (
      expectedRunId &&
      (!activeRun || activeRun.sessionId !== sessionId || activeRun.runId !== expectedRunId)
    ) {
      return {
        ok: false,
        cancelled: false,
        ...(activeRun ? { runId: activeRun.runId, kernelId: activeRun.kernelId } : {}),
        reason: 'run-mismatch',
      };
    }
    const approval = this.approvalControllers.get(sessionId);
    if (expectedRunId && approval && approval.runId !== expectedRunId) {
      return {
        ok: false,
        cancelled: false,
        runId: activeRun?.runId,
        kernelId: activeRun?.kernelId,
        reason: 'run-mismatch',
      };
    }
    this.abortPendingApprovals(sessionId, expectedRunId);
    const { cancelled: advisoryCancelled } = this.advisoryRouter.cancelForSession(sessionId);
    const descendantCancellation = this.ports.subAgents
      .cancelTasksForParentSession(sessionId)
      .then((result) => ({ result, error: '' }))
      .catch((error: unknown) => ({
        result: undefined,
        error: error instanceof Error ? error.message : String(error),
      }));
    const kernelResult = await this.kernelManager.cancelActiveRun(sessionId, expectedRunId);

    if (kernelResult.cancelled) return kernelResult;
    if (advisoryCancelled) return { ok: true, cancelled: true, reason: 'adviser-cancel-requested' };
    const descendants = await descendantCancellation;
    if (descendants.result?.cancelledTasks) {
      return { ok: true, cancelled: true, reason: 'descendants-cancel-requested' };
    }
    if (descendants.error) {
      return {
        ok: false,
        cancelled: false,
        reason: 'descendant-cancel-failed',
        error: descendants.error,
      };
    }
    return kernelResult;
  }

  async cancelSubAgentRun(sessionId: string, expectedRunId?: string) {
    if (!expectedRunId) this.abortPendingApprovals(sessionId);
    const result = await this.kernelManager.cancelSubAgentRun(sessionId, expectedRunId);
    if (result.reason !== 'run-mismatch') {
      this.abortPendingApprovals(sessionId, expectedRunId);
    }
    return result;
  }

  private abortPendingApprovals(sessionId: string, expectedRunId?: string): void {
    const pending = this.approvalControllers.get(sessionId);
    if (!pending || (expectedRunId && pending.runId !== expectedRunId)) return;
    pending.controller.abort();
  }

  // ── Config resolution ────────────────────────────────────────────────

  async resolveRunConfig(request: AgentMessageRequest): Promise<{
    runConfig: AgentBridgeConfig | null;
    savedProviderId?: string;
    modelSelectionSource: AgentMessageRequest['modelSelectionSource'];
    trimmed: string;
  }> {
    return resolveRunConfigFromPorts(this.callbacks, this.ports, request);
  }

  // ── Run-event emitter factory ────────────────────────────────────────

  createRunEventEmitters(sessionId: string, runId: string) {
    return createRunEventEmittersImpl(this.callbacks, sessionId, runId);
  }

  // ── Text extraction ──────────────────────────────────────────────────

  extractTextFromResult(result: AgentRunResultLike, accumulatedText: string): string {
    return extractTextFromResultImpl(result, accumulatedText);
  }

  // ── Public entry points ──────────────────────────────────────────────

  async sendMessage(
    request: AgentMessageRequest,
    permissionOwner?: AutomationPermissionOwner
  ): Promise<AssistantRunResponse> {
    const endDreamTurn = beginDreamSensitiveTurn();
    try {
      let response = await this.runMessage(request, permissionOwner);
      const maxFollowUps = this.kernelManager.getMaxSteerFollowUps();
      for (let i = 0; i < maxFollowUps; i += 1) {
        const queued = this.kernelManager.drainPendingSteers(request.sessionId);
        if (queued.length === 0) break;
        const steerText = queued.join('\n\n');
        this.kernelManager.emitSteerFollowUpNotice(request.sessionId, steerText);
        response = await this.runMessage(
          {
            ...request,
            message: steerText,
            originalUserMessage: steerText,
          },
          permissionOwner
        );
      }
      return response;
    } finally {
      endDreamTurn();
    }
  }

  // ── Core run orchestration ───────────────────────────────────────────

  private async runMessage(
    request: AgentMessageRequest,
    permissionOwner?: AutomationPermissionOwner
  ): Promise<AssistantRunResponse> {
    const ports = this.ports;
    const {
      message,
      sessionId,
      projectContext,
      modelPreferences,
      mode,
      parentSessionId,
      parentTitle,
      attachmentPaths,
      recentFilePaths,
      contextControls,
    } = request;
    const { runConfig, savedProviderId, modelSelectionSource, trimmed } =
      await this.resolveRunConfig(request);

    log.info('Sending message', { sessionId, messageLength: message.length });

    if (!trimmed) {
      throw new Error('Message is required. Please enter a message to send to the agent.');
    }

    let contextPack: ContextPack | undefined;
    let runtimeMessage = trimmed;
    let advisoryReport: AdvisoryReport | undefined;
    let changeSnapshot: ChangeSnapshot | undefined;
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const canonicalAssistantMessageId =
      request.messageIds?.assistant ??
      `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const persistAssistant = async (content: string, source: 'newcc-native' | 'fallback') => {
      const persisted = await persistCanonicalAssistantMessage(
        ports.database,
        {
          id: canonicalAssistantMessageId,
          session_id: sessionId,
          role: 'assistant',
          content,
          source,
        },
        delay
      );
      if (!persisted) {
        log.warn('Canonical assistant persistence failed after retry', {
          sessionId,
          messageId: canonicalAssistantMessageId,
        });
      }
    };
    const isSubAgent = Boolean(request.subAgent);
    const {
      runStartTime,
      emitRunEvent,
      emitNamedStep,
      emitPlanFromToolInput,
      getNamedStepId,
      nextStepId,
      getRunOrder,
    } = this.createRunEventEmitters(sessionId, runId);

    if (!runConfig) {
      const content =
        `Received your message: ${trimmed}\n\n` +
        'The model is not configured yet. Please connect a provider in Settings > Models, then retry.';
      await persistAssistant(content, 'fallback');
      return {
        id: canonicalAssistantMessageId,
        role: 'assistant',
        content,
        createdAt: new Date().toISOString(),
        source: 'fallback',
      };
    }

    const kernelSettings = readKernelSettings();
    const fallbackModelConfigs = await resolveNativeFallbackModels(
      ports.modelSettings,
      runConfig,
      savedProviderId,
      kernelSettings.fallbackModelIdsByProvider
    );
    const approvalController = new AbortController();
    const runFallback = new ChatCompletionFallback(() => runConfig);
    const kernelAdapter = request.kernelId
      ? (this.kernelManager.getKernelById(request.kernelId) ?? this.kernelManager.nativeKernel)
      : this.kernelManager.nativeKernel;
    const kernelSource = 'newcc-native' as const;
    let ownsRootRun = false;
    let approvalOwnerSessionId = sessionId;
    if (isSubAgent) {
      const resolvedApprovalOwner = ports.subAgents.resolveApprovalPresentationOwner
        ? await ports.subAgents.resolveApprovalPresentationOwner(sessionId)
        : ports.subAgents.getApprovalPresentationOwner?.(sessionId);
      if (!resolvedApprovalOwner || resolvedApprovalOwner === sessionId) {
        throw new Error('Subagent approval presentation owner is unavailable.');
      }
      approvalOwnerSessionId = resolvedApprovalOwner;
    }
    const subagentApprovalPresentationOwner = isSubAgent
      ? issueSubagentApprovalPresentationOwner({
          presentationSessionId: approvalOwnerSessionId,
          childSessionId: sessionId,
          childRunId: runId,
        })
      : undefined;

    try {
      if (!isSubAgent) {
        this.kernelManager.setActiveRun({
          runId,
          sessionId,
          kernelId: kernelAdapter.id,
          startedAt: new Date(runStartTime).toISOString(),
          ...(projectContext?.rootPath ? { projectRoot: projectContext.rootPath } : {}),
          cancelable: true,
          status: 'running',
          lastMessage: trimmed,
        });
        ownsRootRun = true;
        this.approvalControllers.set(sessionId, { runId, controller: approvalController });
        await this.recordAdviserDogfoodEligibleTurnIfNeeded(request);
        ports.subAgents.setParentSessionId(sessionId);
      }
      const toolRegistryService = ports.toolRegistry;
      const activeRootRun = this.kernelManager.getActiveRun();
      const approvalOwnerRunId =
        permissionOwner?.runId ??
        (isSubAgent
          ? runId
          : activeRootRun && activeRootRun.sessionId === approvalOwnerSessionId
            ? activeRootRun.runId
            : runId);
      const requestRunApproval = (
        toolName: string,
        input: unknown,
        forcedRisk: { risk: ToolRisk; category: ToolRiskCategory; reason: string },
        toolCallId: string
      ) =>
        toolRegistryService.requestApprovalDetailedCancellable(
          approvalOwnerSessionId,
          toolName,
          input,
          approvalController.signal,
          forcedRisk,
          {
            runId: approvalOwnerRunId,
            requestId: `permission:${approvalOwnerRunId}:${toolCallId}`,
            toolCallId,
            source: permissionOwner ? 'automation' : isSubAgent ? 'subagent' : 'interactive',
            environment: 'local',
            ...(isSubAgent
              ? {
                  cancellationOwner: {
                    kind: 'subagent' as const,
                    sessionId,
                    runId,
                  },
                }
              : {}),
            ...(permissionOwner
              ? {
                  projectId: permissionOwner.projectId,
                  automationId: permissionOwner.automationId,
                  additionalTargets: [
                    {
                      kind: 'resource' as const,
                      value: `automation:${permissionOwner.automationId}`,
                      normalizedValue: `automation:${permissionOwner.automationId}`,
                      access: 'execute' as const,
                    },
                  ],
                }
              : {}),
            ...(projectContext?.rootPath ? { workspaceRoot: projectContext.rootPath } : {}),
          }
        );
      if (!isSubAgent) toolRegistryService.setActiveSessionId(sessionId);
      const workspaceContract = projectContext
        ? buildWorkspaceContract(projectContext.rootPath, this.kernelManager.getWorkspaceMode())
        : undefined;
      this.kernelManager.setActiveWorkspaceContract(
        workspaceContract ??
          buildWorkspaceContract(process.cwd(), this.kernelManager.getWorkspaceMode())
      );
      toolRegistryService.setActiveWorkspaceContract(workspaceContract ?? null);
      const commandExecutorService = ports.commandExecutor;
      commandExecutorService.setActiveWorkspaceContract(workspaceContract ?? null);
      emitRunEvent({
        eventType: 'run:start',
        stepId: getNamedStepId('run:start', 'start'),
        kind: 'thinking',
        title: 'Starting run',
        detail: projectContext?.rootPath || runConfig.providerId,
        status: 'running',
      });

      this.callbacks.sendToRenderer('agent:start', { sessionId, runId, source: kernelSource });

      if (mode === 'code' && projectContext?.rootPath && !isSubAgent) {
        const orderRef = { value: getRunOrder() };
        await this.createPreRunCheckpoint(
          projectContext.rootPath,
          trimmed,
          sessionId,
          runId,
          getNamedStepId,
          orderRef
        );
      }

      if (projectContext?.rootPath && !isSubAgent) {
        import('../hooks')
          .then(({ runUserPromptSubmit }) => runUserPromptSubmit(projectContext.rootPath, trimmed))
          .catch(() => undefined);
      }

      advisoryReport = await this.advisoryRouter.execute(request, emitNamedStep, persistAssistant);
      if (advisoryReport?.status === 'cancelled') {
        return {
          id: canonicalAssistantMessageId,
          role: 'assistant',
          content: 'Agent run cancelled.',
          createdAt: new Date().toISOString(),
          source: 'newcc-native',
        };
      }
      if (
        process.env.NODE_ENV === 'test' &&
        hasOriaEnvFlag('E2E') &&
        process.env.NEW_CC_E2E_ADVISORY_ONLY === '1'
      ) {
        // Test-only seam: advisory boundary flows end before context/model/provider execution.
        return {
          id: canonicalAssistantMessageId,
          role: 'assistant',
          content: advisoryReport
            ? renderAdvisoryEvidenceEnvelope(advisoryReport)
            : 'Test-only advisory boundary run complete.',
          createdAt: new Date().toISOString(),
          source: 'newcc-native',
        };
      }

      changeSnapshot = projectContext
        ? await ports.changeTracker.capture(projectContext.rootPath)
        : undefined;
      const changedFiles =
        changeSnapshot?.backend === 'git'
          ? Array.from(changeSnapshot.files.entries())
              .slice(0, 16)
              .map((entry) => ({ path: entry[0], status: entry[1] }))
          : undefined;

      contextPack = await ports.contextEngine.buildContextPack({
        sessionId,
        userMessage: trimmed,
        mode,
        // Agent Core owns canonical ThreadItem history for ordinary turns.
        // Side chat still needs the parent thread as inherited reference context.
        includeSessionHistory: mode === 'side-chat',
        // The active request is passed separately as the model user message.
        includeActiveRequest: false,
        parentSessionId,
        parentTitle,
        projectContext,
        memoryPolicy: workspaceContract?.memoryPolicy,
        changedFiles,
        attachmentPaths,
        recentFilePaths,
        contextControls,
        model: {
          providerId: runConfig.providerId,
          modelId: runConfig.modelId,
          contextWindowTokens: runConfig.contextWindowTokens,
          contextWindowSource: runConfig.contextWindowSource,
        },
      });
      const [modelInputImages, modelInputFiles] = await Promise.all([
        collectLocalAttachmentImageParts(attachmentPaths),
        collectLocalAttachmentFileParts(attachmentPaths),
      ]);

      const responsePolicyMode =
        mode === 'side-chat' || mode === 'code' || mode === 'plan' ? mode : 'chat';
      const outputPolicyInstruction = buildOutputPolicyInstruction({
        mode: responsePolicyMode,
        providerId: runConfig.providerId,
        modelId: runConfig.modelId,
      });
      const modelPreferenceInstruction = buildModelPreferenceInstruction(
        modelPreferences,
        runConfig.modelCapabilities
      );
      const skillInstruction = await buildSkillInstruction();
      const selfReviewInstruction = mode === 'code' ? buildSelfReviewInstruction() : '';
      const planningInstruction =
        mode === 'code' || mode === 'plan' ? buildPlanningInstruction() : '';
      const verificationInstruction = mode === 'code' ? buildVerificationInstruction() : '';
      const evidenceDisciplineInstruction = buildEvidenceDisciplineInstruction();
      const answerQualityInstruction = buildAnswerQualityInstruction(modelPreferences);
      const taskExecutionProfile = classifyTaskExecutionProfile(request);
      const toolRoutingInstruction = buildToolRoutingInstruction(request, taskExecutionProfile);
      const researchQualityInstruction = buildResearchQualityInstruction(
        request,
        taskExecutionProfile
      );
      const originalUserMessage = request.originalUserMessage?.trim();
      const memorySourceText = originalUserMessage || trimmed;
      const canUseMemorySource = mode !== 'plan' || Boolean(originalUserMessage);
      if (canUseMemorySource && workspaceContract) {
        const memoryProposals = await recordMemoryProposalFromText(memorySourceText, {
          memoryPolicy: workspaceContract.memoryPolicy,
          projectId: workspaceContract.projectRoot,
          sessionId,
          runId,
        });
        for (const proposal of memoryProposals) {
          const stepId = nextStepId('memory-proposal');
          emitRunEvent(
            proposalItemToRunEvent(proposal, {
              order: getRunOrder(),
              stepId,
            })
          );
        }
      }
      const presetInstruction = buildPresetInstruction(request.presetAgentId);
      const workspaceOperationInstruction = buildWorkspaceOperationInstruction(projectContext);
      const behaviorInstructions = [
        presetInstruction,
        workspaceOperationInstruction,
        outputPolicyInstruction,
        modelPreferenceInstruction,
        skillInstruction,
        planningInstruction,
        verificationInstruction,
        answerQualityInstruction,
        evidenceDisciplineInstruction,
        toolRoutingInstruction,
        researchQualityInstruction,
        selfReviewInstruction,
      ]
        .filter(Boolean)
        .join('\n\n');
      runtimeMessage = [
        behaviorInstructions,
        ports.contextEngine.renderContextPack(contextPack),
        advisoryReport ? renderAdvisoryEvidenceEnvelope(advisoryReport) : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      emitNamedStep('thinking:context', 'thinking', {
        eventType: 'run:step:complete',
        kind: 'thinking',
        title: 'Context loaded',
        detail: contextPack.summary,
        summary: `${contextPack.budget.itemCount} item(s), ~${contextPack.budget.estimatedTokens} tokens`,
        contextPack: contextPackToRunMetadata(contextPack),
        status: 'complete',
      });

      if (contextPack.compaction && contextPack.compaction.status !== 'skipped') {
        const isError = contextPack.compaction.status === 'error';
        const tokenSummary =
          contextPack.compaction.tokensBefore !== undefined &&
          contextPack.compaction.tokensAfter !== undefined
            ? `${contextPack.compaction.tokensBefore}->${contextPack.compaction.tokensAfter} tokens`
            : 'token estimate unavailable';
        emitNamedStep('thinking:context-compact', 'thinking', {
          eventType: isError ? 'run:step:error' : 'run:step:complete',
          kind: 'thinking',
          title: isError ? 'Context compaction failed' : 'Context compacted',
          detail: isError
            ? contextPack.compaction.error || 'Compaction could not complete.'
            : `Compressed ${contextPack.compaction.compressedMessageCount} earlier message(s). Reason: ${contextPack.compaction.reason}.`,
          summary: isError
            ? contextPack.compaction.error || 'Compaction failed.'
            : [
                tokenSummary,
                `${contextPack.compaction.decisionsCount ?? 0} decisions`,
                `${contextPack.compaction.todosCount ?? 0} todos`,
                `${contextPack.compaction.filesCount ?? 0} files`,
              ].join(', '),
          status: isError ? 'error' : 'complete',
        });
      }

      emitNamedStep('thinking:prepare', 'thinking', {
        eventType: 'run:step:start',
        kind: 'thinking',
        title: 'Preparing request',
        detail: projectContext?.rootPath || runConfig.providerId,
        status: 'running',
      });

      if (isSubAgent) {
        const accepted = this.kernelManager.addToSubAgentRuns(sessionId, {
          runId,
          kernelId: kernelAdapter.id,
          adapter: kernelAdapter,
        });
        if (!accepted) {
          throw new Error('Sub-agent run cancelled before kernel start.');
        }
        this.approvalControllers.set(sessionId, { runId, controller: approvalController });
      }

      emitNamedStep('thinking:prepare', 'thinking', {
        eventType: 'run:step:complete',
        kind: 'thinking',
        title: 'Request prepared',
        status: 'complete',
      });

      let accumulatedText = '';
      const streamCtx = createStreamingContext(responsePolicyMode, sessionId, (channel, payload) =>
        this.callbacks.sendToRenderer(channel, payload)
      );
      const { sendSanitizedStream, streamRendererSuffix, awaitBackfill } = streamCtx;
      const kernelStepIdFor = createKernelStepIdResolver({
        getStableStepId: getNamedStepId,
        nextStepId,
      });
      let result: AgentRunResultLike;
      let toolCallCount = 0;

      const activeShellExecutions = new Map<string, string>();
      const pendingShellCancellations = new Set<string>();
      const kernelHandle = await kernelAdapter.start({
        runId,
        sessionId,
        message: trimmed,
        renderedContext: runtimeMessage,
        projectContext,
        workspaceContract,
        runtimeModelConfig: runConfig,
        fallbackModelConfigs,
        evaluatorModelId: kernelSettings.evaluatorModelId || undefined,
        inputImages: modelInputImages,
        inputFiles: modelInputFiles,
        modelPreferences,
        taskExecutionProfile,
        metadata: {
          mode,
          modelSelectionSource,
          selectedProviderId: request.modelProvider,
          selectedModelId: request.modelName,
          userMessageId: request.messageIds?.user,
          assistantMessageId: canonicalAssistantMessageId,
          ...(subagentApprovalPresentationOwner ? { subagentApprovalPresentationOwner } : {}),
          ...(permissionOwner ? { automationPermissionOwner: permissionOwner } : {}),
        },
      });
      if (isSubAgent && !(await this.kernelManager.markSubAgentRunStarted(sessionId))) {
        throw new Error('Sub-agent run cancelled during kernel start.');
      }
      result = await runKernelHandle(kernelHandle, {
        runId,
        artifactBasePath: projectContext?.rootPath,
        stepIdFor: kernelStepIdFor,
        order: getRunOrder,
        emitRunEvent: (event) => this.callbacks.sendRunEvent(sessionId, event),
        streamText: (text, accumulated) => {
          accumulatedText = accumulated;
          sendSanitizedStream(text);
        },
        executeToolGatewayRequest: async (event, context) => {
          const input = event.input ?? {};
          const classifiedRisk = toolRegistryService.classifyRisk(event.toolName, input);
          const approval = await requestRunApproval(
            event.toolName,
            input,
            {
              risk:
                event.risk === 'safe'
                  ? 'safe'
                  : event.risk === 'cautious'
                    ? 'cautious'
                    : 'dangerous',
              category: classifiedRisk.category,
              reason: event.reason || classifiedRisk.reason,
            },
            event.toolUseId
          );

          if (!approval.approved) {
            return {
              error: `Tool execution was not approved (${approval.reason}).`,
            };
          }
          if (!approval.authorizedExecution || !approval.authorizationClaims) {
            return { error: 'Tool approval did not produce an authorized execution token.' };
          }

          const output = await toolRegistryService.executeToolCallWithCallbacks(
            event.toolName,
            input,
            event.toolName === 'shell.run'
              ? {
                  onStart: ({ executionId }) => {
                    activeShellExecutions.set(event.toolUseId, executionId);
                    if (pendingShellCancellations.delete(event.toolUseId)) {
                      commandExecutorService.cancelCommand(executionId);
                    }
                  },
                  onOutput: ({ stream, data }) => {
                    void context.onOutputDelta(data, stream);
                  },
                }
              : undefined,
            approval.authorizedExecution,
            approval.authorizationClaims
          );
          if (event.toolName === 'shell.run') {
            activeShellExecutions.delete(event.toolUseId);
          }
          if (/(?:write|edit|patch|create|delete|move|rename|mkdir)/i.test(event.toolName)) {
            void this.callbacks.emitPatchUpdate(sessionId, changeSnapshot, {
              runId,
              stepId: getNamedStepId('diff:workspace', 'diff'),
              order: getRunOrder(),
            });
          }
          emitPlanFromToolInput(event.toolName, input as Record<string, unknown>);
          return { output };
        },
        executeApprovalRequest: async (event) => {
          const input = event.input ?? {};
          const classifiedRisk = toolRegistryService.classifyRisk(event.toolName, input);
          const approval = await requestRunApproval(
            event.toolName,
            input,
            {
              risk:
                event.risk === 'safe'
                  ? 'safe'
                  : event.risk === 'cautious'
                    ? 'cautious'
                    : 'dangerous',
              category: classifiedRisk.category,
              reason: event.reason || classifiedRisk.reason,
            },
            event.toolUseId
          );
          return { approved: approval.approved, reason: approval.reason };
        },
        cancelToolGatewayRequest: async (event) => {
          const executionId = activeShellExecutions.get(event.toolUseId);
          if (!executionId) {
            pendingShellCancellations.add(event.toolUseId);
            return;
          }
          commandExecutorService.cancelCommand(executionId);
          activeShellExecutions.delete(event.toolUseId);
          pendingShellCancellations.delete(event.toolUseId);
        },
        sendKernelInput: (input) => kernelAdapter.sendInput(runId, input),
        onTelemetry: (telemetry) => {
          toolCallCount = telemetry.toolCallCount;
        },
      });
      await awaitBackfill();

      let responseContent = this.extractTextFromResult(result, accumulatedText);
      let usedFallback = false;
      const finishReason = (result as { finishReason?: string }).finishReason;
      const wasCancelled = finishReason === 'cancelled';

      if (wasCancelled) {
        const partialContent = (responseContent || accumulatedText).trim();
        emitNamedStep('summary:cancelled', 'summary', {
          eventType: 'run:cancelled',
          kind: 'cancelled',
          title: 'Agent run cancelled',
          detail: partialContent
            ? `Interrupted with ${partialContent.length} characters of partial output.`
            : 'Interrupted before a final response was produced.',
          turnItem: {
            itemId: 'outcome:cancelled',
            type: 'outcome',
            phase: 'error',
            status: 'error',
            title: 'Agent run cancelled',
            ...(partialContent
              ? { summary: 'Partial output was not saved as a final answer.' }
              : {}),
          },
          status: 'error',
          executionStatus: 'interrupted',
          outcomeStatus: partialContent ? 'partial' : 'not_evaluated',
        });
        try {
          const runUsage = readRunUsage(result.metadata);
          ports.usageTracker.record({
            sessionId,
            runId,
            providerId: runConfig.providerId,
            modelId: runConfig.modelId,
            inputTokens: runUsage.inputTokens,
            outputTokens: runUsage.outputTokens,
            cacheReadTokens: runUsage.cacheReadTokens,
            cacheWriteTokens: runUsage.cacheWriteTokens,
            latencyMs: Date.now() - runStartTime,
            status: 'cancelled',
            error: 'Agent run cancelled by user.',
          });
        } catch {
          /* non-blocking */
        }
        await this.callbacks.sendChangeSummary(sessionId, changeSnapshot, {
          runId,
          stepId: getNamedStepId('diff:workspace', 'diff'),
          order: getRunOrder(),
        });
        this.callbacks.flushRunEventCoalescer();
        return {
          id: canonicalAssistantMessageId,
          role: 'assistant',
          content: partialContent,
          createdAt: new Date().toISOString(),
          source: kernelSource,
        };
      }

      const runOutcome = readRunOutcomeProjection(result.metadata);
      if (runOutcome.research) {
        const researchReady = runOutcome.research.validationReady === true;
        const receiptCount = Number(runOutcome.research.receiptCount) || 0;
        const issues = Array.isArray(runOutcome.research.issues)
          ? runOutcome.research.issues.filter((issue) => typeof issue === 'string')
          : [];
        emitNamedStep('research:evidence', 'evidence', {
          eventType: 'run:step:complete',
          kind: 'evidence',
          title:
            researchReady || runOutcome.outcomeStatus === 'satisfied'
              ? 'Research evidence verified'
              : 'Research evidence limited',
          detail:
            issues.join(' ') ||
            `${receiptCount} host-verified source receipt${receiptCount === 1 ? '' : 's'}.`,
          summary: `${String(runOutcome.research.depth ?? 'research')} · ${receiptCount} source receipt${receiptCount === 1 ? '' : 's'}`,
          input: {
            receiptCount,
            validationReady: researchReady,
            correctiveAttempts: Number(runOutcome.research.correctiveAttempts) || 0,
          },
          status: 'complete',
          executionStatus: runOutcome.executionStatus,
          outcomeStatus: runOutcome.outcomeStatus,
        });
      }

      if (accumulatedText || responseContent) {
        emitNamedStep('model:response', 'model', {
          eventType: responseContent || accumulatedText ? 'run:step:complete' : 'run:step:error',
          kind: 'model',
          title:
            responseContent || accumulatedText ? 'Response generated' : 'No response generated',
          detail: `${(responseContent || accumulatedText).length} characters`,
          turnItem: {
            itemId: 'assistant:response',
            type: 'assistant-message',
            phase: responseContent || accumulatedText ? 'complete' : 'error',
            status: responseContent || accumulatedText ? 'complete' : 'error',
            title: 'Assistant response',
            content: responseContent || accumulatedText,
          },
          status: responseContent || accumulatedText ? 'complete' : 'error',
        });
      }

      if (!responseContent && !wasCancelled && runFallback.canUse()) {
        emitNamedStep('fallback:chat-completion', 'fallback', {
          eventType: 'run:step:start',
          kind: 'fallback',
          title: 'Using direct chat completion',
          detail: `${runConfig.providerId}/${runConfig.modelId}`,
          status: 'running',
        });
        responseContent = await runFallback.run(runtimeMessage, sessionId, modelPreferences);
        usedFallback = Boolean(responseContent);
        emitNamedStep('fallback:chat-completion', 'fallback', {
          eventType: 'run:step:complete',
          kind: 'fallback',
          title: 'Direct chat completion',
          detail: usedFallback ? 'Response received' : 'No additional text from fallback',
          status: 'complete',
        });
      }

      if (contextPack && responseContent) {
        void ports.contextEngine
          .recordMemoryInjection?.(contextPack, {
            sessionId,
            turnId: runId,
            contextTokens: contextPack.budget.estimatedTokens,
          })
          .catch(() => undefined);
      }

      const canonical = normalizeCanonicalAssistantText(
        responseContent,
        responsePolicyMode,
        wasCancelled
      );
      const { structured, sanitizer: finalSanitizer } = canonical;
      responseContent = canonical.content;

      if (structured.changed || finalSanitizer.changed) {
        emitNamedStep('summary:output-policy', 'summary', {
          eventType: 'run:step:complete',
          kind: 'summary',
          title: 'Output policy applied',
          detail:
            [structured.changed ? `structured-${structured.kind}` : '', ...finalSanitizer.reasons]
              .filter(Boolean)
              .join(', ') || 'Assistant text normalized',
          summary: `${finalSanitizer.originalLength}->${finalSanitizer.sanitizedLength} characters`,
          status: 'complete',
        });
      }

      if (responseContent) {
        await streamRendererSuffix(responseContent);
        await delay(80);
      }

      console.info('[AgentBridge] Run completed', {
        providerId: runConfig.providerId,
        modelId: runConfig.modelId,
        modelSelectionSource,
        fallbackProviderModelId: usedFallback ? runFallback.modelId() : undefined,
        usedFallback,
        modelPreferences,
        finishReason,
        textLength: result.text?.length ?? 0,
        outputTextLength: result.outputText?.length ?? 0,
        accumulatedLength: accumulatedText.length,
        messageCount: result.messages?.length ?? 0,
        toolCallCount,
        responseLength: responseContent.length,
        contextTokens: contextPack?.budget.estimatedTokens,
        contextItemCount: contextPack?.budget.itemCount,
      });

      const finalContent =
        responseContent ||
        'The agent completed its actions, but the model did not return a text reply.';
      const runU = readRunUsage(result.metadata);
      const metadata = usedFallback ? undefined : toAssistantUsageMetadata(runU);
      await this.recordAdviserDogfoodAnswerImpactIfNeeded(advisoryReport, finalContent);
      await persistAssistant(finalContent, usedFallback ? 'fallback' : kernelSource);

      try {
        const hasTokenUsage =
          runU.inputTokens > 0 ||
          runU.outputTokens > 0 ||
          runU.cacheReadTokens > 0 ||
          runU.cacheWriteTokens > 0;
        ports.usageTracker.record({
          sessionId,
          runId,
          providerId: runConfig.providerId,
          modelId: runConfig.modelId,
          inputTokens: runU.inputTokens,
          outputTokens: runU.outputTokens,
          cacheReadTokens: runU.cacheReadTokens,
          cacheWriteTokens: runU.cacheWriteTokens,
          latencyMs: Date.now() - runStartTime,
          status: 'success',
          error: hasTokenUsage
            ? null
            : 'Usage telemetry missing: successful run reported zero token usage.',
        });
      } catch {
        /* non-blocking */
      }
      await this.callbacks.sendChangeSummary(sessionId, changeSnapshot, {
        runId,
        stepId: getNamedStepId('diff:workspace', 'diff'),
        order: getRunOrder(),
      });
      emitNamedStep('summary:final', 'summary', {
        eventType: 'run:complete',
        kind: 'done',
        input: result.stopReason ? { stopReason: result.stopReason } : undefined,
        title:
          runOutcome.outcomeStatus === 'partial' || runOutcome.outcomeStatus === 'budget_limited'
            ? 'Partial response ready'
            : responseContent
              ? 'Response ready'
              : 'Completed without a text reply',
        detail: responseContent ? `${responseContent.length} characters` : undefined,
        turnItem: {
          itemId: 'outcome:final',
          type: 'outcome',
          phase: 'complete',
          status: 'complete',
          title:
            runOutcome.outcomeStatus === 'partial' || runOutcome.outcomeStatus === 'budget_limited'
              ? 'Partial task response ready'
              : responseContent
                ? 'Task response ready'
                : 'Completed without a text reply',
          summary: responseContent ? `${responseContent.length} characters` : undefined,
        },
        status: 'complete',
        executionStatus: runOutcome.executionStatus,
        outcomeStatus: runOutcome.outcomeStatus,
      });

      this.callbacks.flushRunEventCoalescer();
      this.callbacks.sendToRenderer('agent:finish', {
        sessionId,
        content: finalContent,
        source: usedFallback ? 'fallback' : kernelSource,
        ...(metadata ? { metadata } : {}),
      });

      return {
        id: canonicalAssistantMessageId,
        role: 'assistant',
        content: finalContent,
        createdAt: new Date().toISOString(),
        source: usedFallback ? 'fallback' : kernelSource,
        ...(metadata ? { metadata } : {}),
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Agent execution failed.';
      log.error('sendMessage failed', { sessionId, error: errorMessage.slice(0, 200) });
      try {
        ports.usageTracker.record({
          sessionId,
          runId,
          providerId: runConfig?.providerId ?? 'unknown',
          modelId: runConfig?.modelId ?? 'unknown',
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          latencyMs: Date.now() - runStartTime,
          status: 'error',
          error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        });
      } catch {
        /* non-blocking */
      }

      const failureContent = `Agent execution failed: ${errorMessage}`;
      await persistAssistant(failureContent, kernelSource);

      await this.callbacks.sendChangeSummary(sessionId, changeSnapshot, {
        runId,
        stepId: getNamedStepId('diff:workspace', 'diff'),
        order: getRunOrder(),
      });
      emitNamedStep('summary:error', 'summary', {
        eventType: 'run:complete',
        kind: 'error',
        input:
          error instanceof KernelRuntimeError && error.stopReason
            ? { stopReason: error.stopReason }
            : undefined,
        title: 'Agent execution failed',
        detail: errorMessage,
        turnItem: {
          itemId: 'outcome:final',
          type: 'outcome',
          phase: 'error',
          status: 'error',
          title: 'Agent execution failed',
          summary: errorMessage,
        },
        status: 'error',
        executionStatus: 'failed',
        outcomeStatus: 'not_evaluated',
      });
      this.callbacks.flushRunEventCoalescer();
      this.callbacks.sendToRenderer('agent:error', { sessionId, error: errorMessage });
      return {
        id: canonicalAssistantMessageId,
        role: 'assistant',
        content: failureContent,
        createdAt: new Date().toISOString(),
        source: kernelSource,
      };
    } finally {
      approvalController.abort();
      if (this.approvalControllers.get(sessionId)?.controller === approvalController) {
        this.approvalControllers.delete(sessionId);
      }
      try {
        await ports.releaseCuaDriverRunSession(runId);
      } catch {
        // Session cleanup is best-effort; CUA Driver also reclaims idle sessions by TTL.
      }
      if (isSubAgent) {
        this.kernelManager.removeFromSubAgentRuns(sessionId);
      } else if (ownsRootRun) {
        const toolRegistryService = ports.toolRegistry;
        if (toolRegistryService.getActiveSessionId() === sessionId) {
          toolRegistryService.setActiveSessionId(null);
        }
        if (ports.subAgents.getParentSessionId() === sessionId) {
          ports.subAgents.setParentSessionId(undefined);
        }
        this.kernelManager.clearActiveRun(runId);
      }
    }
  }

  private async recordAdviserDogfoodEligibleTurnIfNeeded(
    request: AgentMessageRequest
  ): Promise<void> {
    if (!request.projectContext?.rootPath || request.subAgent) return;
    try {
      await this.advisoryRouter.recordDogfoodEligibleTurn();
    } catch {
      // Dogfood counters are local, privacy-safe, and never gate the agent run itself.
    }
  }

  private async recordAdviserDogfoodAnswerImpactIfNeeded(
    report: AdvisoryReport | undefined,
    finalContent: string
  ): Promise<void> {
    if (report?.status !== 'completed') return;
    const referenced = doesFinalAnswerReferenceAdviserReport({
      answer: finalContent,
      agentId: report.agentId,
      summary: report.summary,
      findingTitles: report.findings.map((finding) => finding.title),
    });
    if (!referenced) return;
    try {
      await this.advisoryRouter.recordDogfoodAnswerImpact();
    } catch {
      // Dogfood counters are local, privacy-safe, and never gate the agent run itself.
    }
  }

  // ── Checkpoint helper ────────────────────────────────────────────────

  private async createPreRunCheckpoint(
    projectRoot: string,
    trimmedMessage: string,
    sessionId: string,
    runId: string,
    getNamedStepId: (key: string, prefix: string) => string,
    runOrderRef: { value: number }
  ): Promise<void> {
    await createPreRunCheckpointImpl(this.callbacks, {
      projectRoot,
      trimmedMessage,
      sessionId,
      runId,
      getNamedStepId,
      runOrderRef,
    });
  }
}
