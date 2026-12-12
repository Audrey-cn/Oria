import {
  AgentLoop,
  SteeringQueue,
  DEFAULT_MAX_STEPS,
  resolveModelContextProfile,
  HookEngine,
  createDesignQualityHook,
} from '@oria/agent-core';
import type {
  AgentMailboxBus,
  ApiWireFormat,
  DeclaredModelCapabilities,
  EventBus,
  ThreadStore,
  SessionStore,
  GoalStore,
} from '@oria/agent-core';
import type { RuntimeModelConfig } from '../../modules/model-settings/types';
import { getProvider, inferProviderKind } from '../../modules/provider-catalog';
import type {
  TaskExecutionProfile,
  ToolRoutingRequest,
} from '../../modules/agent-bridge/tool-policy';
import type { WorkspaceContract } from '../../shared/contracts';
import type { ApprovalOwnerContext } from '../../modules/tool-registry/approval-manager';
import {
  SystemClock,
  UuidIdGenerator,
  InMemoryEventBus,
  ToolRegistryHost,
  DbSessionStore,
  DbThreadStore,
  DbGoalStore,
  NewCcModelClient,
  ModuleLogger,
  ModelSummarizer,
  SkillProviderAdapter,
} from '../adapters';

export interface NativeCoreRequest {
  runtimeModelConfig?: RuntimeModelConfig;
  /** Ordered fallback configs tried when the primary model transport fails. */
  fallbackModelConfigs?: RuntimeModelConfig[];
  maxSteps?: number;
  synthesisReserveSteps?: number;
  toolPolicyRequest?: ToolRoutingRequest;
  taskExecutionProfile?: TaskExecutionProfile;
  allowedTools?: readonly string[];
  workspaceContract?: WorkspaceContract;
  permissionOwner?: Omit<ApprovalOwnerContext, 'requestId' | 'toolCallId' | 'workspaceRoot'>;
  /** Mailbox bus for inter-agent messages delivered into running turns. */
  mailbox?: AgentMailboxBus;
  /** This run's mailbox identity (must match the `to` peers/send_message use). */
  agentId?: string;
}

/**
 * Resolve the API wire format from declared provider metadata and endpoint path —
 * never from vendor model names. Custom gateways are recognized by their path.
 */
export function resolveApiWireFormat(config?: RuntimeModelConfig): ApiWireFormat {
  if (!config) return 'unknown';
  const endpoint = `${config.chatCompletionPath ?? ''} ${config.baseUrl ?? ''}`.toLowerCase();
  if (endpoint.includes('/messages')) return 'anthropic-messages';
  if (endpoint.includes('/responses')) return 'openai-responses';
  if (endpoint.includes('generatecontent')) return 'google-gemini';
  const catalog = getProvider(inferProviderKind(config.providerId));
  if (catalog?.wireFormat === 'anthropic') return 'anthropic-messages';
  if (catalog?.wireFormat === 'openai') return 'openai-chat-completions';
  if (endpoint.includes('/chat/completions')) return 'openai-chat-completions';
  return 'unknown';
}

/** Layer-2 capabilities declared by the runtime model config (catalog falls back to layer-1). */
export function deriveDeclaredCapabilities(config?: RuntimeModelConfig): DeclaredModelCapabilities {
  if (!config) return {};
  const nativeToolCalling = config.modelCapabilities?.nativeToolCalling;
  return {
    ...(config.contextWindowTokens && config.contextWindowSource !== 'fallback'
      ? { contextWindowTokens: config.contextWindowTokens }
      : {}),
    ...(nativeToolCalling === false
      ? { toolCallingTier: 'assisted' as const, supportsParallelToolCalls: false }
      : nativeToolCalling === true
        ? { toolCallingTier: 'strict' as const }
        : {}),
  };
}

export interface NativeCore {
  loop: AgentLoop;
  eventBus: EventBus;
  threadStore: ThreadStore;
  goalStore: GoalStore;
  sessionStore: SessionStore;
  /** Per-run steering channel: push mid-turn user messages here. */
  steeringQueue: SteeringQueue;
}

/**
 * Composition root — the single place where ports meet adapters. Assembles the
 * model client, the tool-registry
 * ToolHost, the SQLite-backed stores, an in-memory event bus, a model-backed
 * summarizer (for context compaction), and a steering queue, then constructs the
 * owned AgentLoop.
 */
export function createNativeCore(request: NativeCoreRequest = {}): NativeCore {
  const eventBus = new InMemoryEventBus();
  const sessionStore = new DbSessionStore();
  const threadStore = new DbThreadStore();
  const goalStore = new DbGoalStore();
  const steeringQueue = new SteeringQueue();
  // Lifecycle hooks: built-in frontend design-quality feedback after writes.
  const hooks = new HookEngine();
  hooks.register(createDesignQualityHook());
  const model = new NewCcModelClient(
    request.runtimeModelConfig,
    request.fallbackModelConfigs ?? []
  );
  // Per-model context window → compaction threshold (multi-provider aware).
  const profile = resolveModelContextProfile(
    request.runtimeModelConfig?.modelId,
    request.runtimeModelConfig?.contextWindowSource === 'fallback'
      ? undefined
      : request.runtimeModelConfig?.contextWindowTokens
  );
  const loop = new AgentLoop({
    model,
    toolHost: new ToolRegistryHost({
      request: request.taskExecutionProfile
        ? { ...request.toolPolicyRequest, taskExecutionProfile: request.taskExecutionProfile }
        : request.toolPolicyRequest,
      allowedTools: request.allowedTools,
      workspaceContract: request.workspaceContract,
      permissionOwner: request.permissionOwner,
    }),
    sessionStore,
    threadStore,
    eventBus,
    clock: new SystemClock(),
    ids: new UuidIdGenerator(),
    logger: new ModuleLogger(),
    maxSteps: request.maxSteps ?? DEFAULT_MAX_STEPS,
    synthesisReserveSteps: request.synthesisReserveSteps,
    wireFormat: resolveApiWireFormat(request.runtimeModelConfig),
    declaredCapabilities: deriveDeclaredCapabilities(request.runtimeModelConfig),
    mailbox: request.mailbox,
    agentId: request.agentId,
    // Context compaction is live but only triggers on long histories; a
    // summarizer failure degrades gracefully (loop continues uncompacted).
    summarizer: new ModelSummarizer(model),
    compaction: {
      maxMessagesBeforeCompact: profile.compactAtMessages,
      // Script-aware token budget (CJK/emoji weighted) fires before the message
      // count when a few heavy turns fill the window.
      maxTokensBeforeCompact: profile.compactAtTokens,
    },
    skillProvider: new SkillProviderAdapter(),
    hooks,
  });
  return { loop, eventBus, threadStore, goalStore, sessionStore, steeringQueue };
}
