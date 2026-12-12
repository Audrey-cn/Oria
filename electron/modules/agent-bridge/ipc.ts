import { ipcMain } from 'electron';
import { z } from 'zod';
import { agentBridgeService } from './service';
import type { AgentMessageRequest } from './types';
import type { AgentWorkspaceMode } from './kernel/types';
import type { GoalPatch } from './goal-service';
import { modelSettingsService } from '../model-settings';
import type { RuntimeModelConfig } from '../model-settings';
import { getDefaultModel } from '../provider-catalog';
import { databaseService } from '../../services/database';
import { persistCanonicalAssistantMessage } from './canonical-assistant-response';
import { readKernelSettings, writeKernelSettings } from './kernel/kernel-config-store';
import { wrapIpcHandler } from '../../ipc/ipc-logger';
import { threadTodoStore } from '../../shared/thread-todo-store';
import { isExplicitAdvisoryRequest } from './advisory-router';
import { isLocalAttachmentId } from '../attachments';
import { windowRegistryService } from '../window-registry';

/**
 * Full request-body validation for CHANNEL_SEND_MESSAGE. The renderer is
 * trusted, but the IPC boundary is the last line of defense: previously only
 * sessionId/message/attachmentPaths were checked and the rest flowed through
 * `as unknown as AgentMessageRequest`. Every optional field is now shape-checked
 * before it can reach the kernel path resolver.
 */
const sendMessageRequestSchema = z
  .object({
    sessionId: z.string({ error: 'Invalid session id in message request.' }).min(1),
    message: z.string({ error: 'Message must be a string.' }),
    originalUserMessage: z.string().optional(),
    mode: z.enum(['chat', 'code', 'side-chat', 'plan']).optional(),
    presetAgentId: z.string().optional(),
    parentSessionId: z.string().optional(),
    parentTitle: z.string().optional(),
    attachmentPaths: z
      .array(z.string())
      .max(20)
      .refine((paths) => paths.every(isLocalAttachmentId), {
        error: 'Invalid attachment reference. Attachments must use local store ids.',
      })
      .optional(),
    recentFilePaths: z.array(z.string()).max(100).optional(),
    projectContext: z
      .object({
        name: z.string(),
        rootPath: z.string(),
      })
      .optional(),
    contextControls: z
      .object({
        pinnedItemIds: z.array(z.string()).optional(),
        excludedItemIds: z.array(z.string()).optional(),
      })
      .optional(),
    modelPreferences: z.record(z.string(), z.unknown()).optional(),
    modelProvider: z.string().optional(),
    modelName: z.string().optional(),
    runtimeModelConfig: z.record(z.string(), z.unknown()).optional(),
    modelSelectionSource: z.enum(['request', 'settings', 'configured-runtime']).optional(),
    kernelId: z.string().optional(),
    messageIds: z
      .object({
        user: z.string(),
        assistant: z.string().optional(),
      })
      .optional(),
    advisory: z
      .object({
        agentId: z.string(),
        mode: z.literal('read-only-advisory'),
        source: z.literal('user-mention'),
      })
      .optional(),
    subAgent: z
      .object({
        taskId: z.string(),
      })
      .optional(),
  })
  .strict();

const CHANNEL_SEND_MESSAGE = 'agent:send-message';
const CHANNEL_CONFIGURE = 'agent:configure';
const CHANNEL_CANCEL = 'agent:cancel';
const CHANNEL_STEER = 'agent:steer-active-run';
const CHANNEL_RESUME = 'agent:resume-active-run';
const CHANNEL_LIST_KERNELS = 'agent:list-kernels';
const CHANNEL_KERNEL_DIAGNOSTICS = 'agent:get-kernel-diagnostics';
const CHANNEL_SET_WORKSPACE_MODE = 'agent:set-workspace-mode';
const CHANNEL_LIST_ADVISERS = 'agent:list-advisers';
const CHANNEL_CONNECT_ADVISER = 'agent:connect-adviser';
const CHANNEL_CHOOSE_ADVISER_PATH = 'agent:choose-adviser-path';
const CHANNEL_ACKNOWLEDGE_ADVISER = 'agent:acknowledge-adviser';
const CHANNEL_GOAL_SET = 'agent:goal-set';
const CHANNEL_GOAL_GET = 'agent:goal-get';
const CHANNEL_GOAL_CLEAR = 'agent:goal-clear';
const CHANNEL_SET_EVALUATOR_MODEL = 'agent:set-evaluator-model';
const CHANNEL_GET_EVALUATOR_MODEL = 'agent:get-evaluator-model';
const CHANNEL_GET_THREAD_TODOS = 'agent:get-thread-todos';
const CHANNEL_REPLACE_THREAD_TODOS = 'agent:replace-thread-todos';

const apiKeyRequiredProviders = new Set([
  'anthropic',
  'openai',
  'deepseek',
  'gemini',
  'openrouter',
]);

function assertSessionAuthorized(
  event: { sender?: { id?: number; isDestroyed?: () => boolean } } | null | undefined,
  sessionId: string
): void {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    !windowRegistryService.isSessionAuthorized(sender?.id ?? -1, sessionId)
  ) {
    throw new Error('Unauthorized session access.');
  }
}

async function configureAgentRuntime(config: {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  modelOptions?: Record<string, unknown>;
}): Promise<{ configured: boolean; reason?: string }> {
  const runtimeConfig = await modelSettingsService.getRuntimeConfig(
    config.providerId,
    config.modelId
  );
  const apiKey = config.apiKey ?? runtimeConfig.apiKey;

  if (apiKeyRequiredProviders.has(config.providerId) && !apiKey) {
    return {
      configured: false,
      reason: `API key is not configured for provider "${config.providerId}".`,
    };
  }

  const mergedHeaders = { ...runtimeConfig.headers, ...config.headers };
  const mergedModelOptions = { ...runtimeConfig.modelOptions, ...config.modelOptions };

  await agentBridgeService.configure({
    ...runtimeConfig,
    apiKey,
    baseUrl: config.baseUrl ?? runtimeConfig.baseUrl,
    chatCompletionPath: config.chatCompletionPath ?? runtimeConfig.chatCompletionPath,
    temperature: config.temperature ?? runtimeConfig.temperature,
    maxTokens: config.maxTokens ?? runtimeConfig.maxTokens,
    headers: mergedHeaders,
    modelOptions: mergedModelOptions,
  });
  return { configured: true };
}

async function resolveRunModelConfig(request: AgentMessageRequest): Promise<
  | {
      configured: true;
      runtimeConfig: RuntimeModelConfig;
      providerId: string;
      modelId: string;
      source: 'request' | 'settings';
    }
  | { configured: false; reason: string }
> {
  const settings = await modelSettingsService.get();
  const requestedProvider = request.modelProvider?.trim();
  const requestedModel = request.modelName?.trim();
  const providerId = requestedProvider || settings.modelProvider;
  const providerConfig = settings.providers[providerId];
  const modelId = requestedModel
    ? requestedModel
    : providerId === settings.modelProvider
      ? settings.modelName || providerConfig?.models?.[0]?.id
      : providerConfig?.models?.[0]?.id ||
        getDefaultModel(providerId, providerConfig?.providerType);

  if (!providerId || !modelId) {
    return {
      configured: false,
      reason: 'No model is selected. Choose a provider and model in Settings > Models.',
    };
  }

  const runtimeConfig = await modelSettingsService.getRuntimeConfig(providerId, modelId);
  const apiKey = runtimeConfig.apiKey;
  if (apiKeyRequiredProviders.has(providerId) && !apiKey) {
    return {
      configured: false,
      reason: `API key is not configured for provider "${providerId}".`,
    };
  }

  return {
    configured: true,
    runtimeConfig,
    providerId,
    modelId,
    source: requestedProvider || requestedModel ? 'request' : 'settings',
  };
}

export function registerAgentBridgeIpc() {
  ipcMain.handle(
    CHANNEL_LIST_KERNELS,
    wrapIpcHandler(CHANNEL_LIST_KERNELS, async () => {
      return agentBridgeService.listKernels();
    })
  );

  ipcMain.handle(
    CHANNEL_LIST_ADVISERS,
    wrapIpcHandler(CHANNEL_LIST_ADVISERS, async (_event, options?: { refresh?: boolean }) => {
      return agentBridgeService.listAdvisers(options);
    })
  );

  ipcMain.handle(
    CHANNEL_CONNECT_ADVISER,
    wrapIpcHandler(CHANNEL_CONNECT_ADVISER, async (_event, agentId: unknown) => {
      return agentBridgeService.connectAdviser(agentId);
    })
  );

  ipcMain.handle(
    CHANNEL_CHOOSE_ADVISER_PATH,
    wrapIpcHandler(
      CHANNEL_CHOOSE_ADVISER_PATH,
      async (_event, request: { agentId?: unknown; executablePath?: unknown }) => {
        return agentBridgeService.chooseAdviserPath(request?.agentId, request?.executablePath);
      }
    )
  );

  ipcMain.handle(
    CHANNEL_ACKNOWLEDGE_ADVISER,
    wrapIpcHandler(CHANNEL_ACKNOWLEDGE_ADVISER, async (_event, agentId: unknown) => {
      return agentBridgeService.acknowledgeAdviser(agentId);
    })
  );

  ipcMain.handle(
    CHANNEL_KERNEL_DIAGNOSTICS,
    wrapIpcHandler(CHANNEL_KERNEL_DIAGNOSTICS, async () => {
      return agentBridgeService.getKernelDiagnostics();
    })
  );

  ipcMain.handle(
    CHANNEL_SET_WORKSPACE_MODE,
    wrapIpcHandler(CHANNEL_SET_WORKSPACE_MODE, async (_event, mode: unknown) => {
      const validModes: AgentWorkspaceMode[] = ['guided', 'strict', 'autonomous-sandbox'];
      if (typeof mode !== 'string' || !validModes.includes(mode as AgentWorkspaceMode)) {
        throw new Error(`Invalid workspace mode. Must be one of: ${validModes.join(', ')}`);
      }
      return agentBridgeService.setWorkspaceMode(mode as AgentWorkspaceMode);
    })
  );

  ipcMain.handle(
    CHANNEL_CANCEL,
    wrapIpcHandler(CHANNEL_CANCEL, async (event, sessionId: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId.trim())
        throw new Error('Invalid session id.');
      assertSessionAuthorized(event, sessionId);
      return agentBridgeService.cancelActiveRun(sessionId);
    })
  );

  ipcMain.handle(
    CHANNEL_STEER,
    wrapIpcHandler(CHANNEL_STEER, async (event, sessionId: unknown, message: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId.trim())
        throw new Error('Invalid session id.');
      if (typeof message !== 'string' || !message.trim())
        throw new Error('Steer message must be a non-empty string.');
      assertSessionAuthorized(event, sessionId);
      return agentBridgeService.steerActiveRun(sessionId, message);
    })
  );

  ipcMain.handle(
    CHANNEL_RESUME,
    wrapIpcHandler(CHANNEL_RESUME, async (event, sessionId: unknown, message?: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId.trim())
        throw new Error('Invalid session id.');
      if (message !== undefined && typeof message !== 'string')
        throw new Error('Resume message must be a string.');
      assertSessionAuthorized(event, sessionId);
      return agentBridgeService.resumeActiveRun(sessionId, message);
    })
  );

  ipcMain.handle(
    CHANNEL_GOAL_SET,
    wrapIpcHandler(
      CHANNEL_GOAL_SET,
      async (
        event,
        sessionId: unknown,
        patch: { objective?: unknown; status?: unknown; tokenBudget?: unknown }
      ) => {
        if (typeof sessionId !== 'string' || !sessionId.trim())
          throw new Error('Invalid session id.');
        assertSessionAuthorized(event, sessionId);
        // Validate before delegating to preserve IPC-level error contracts.
        if (patch?.objective !== undefined) {
          if (typeof patch.objective !== 'string' || !patch.objective.trim())
            throw new Error('Goal objective is required.');
        }
        if (patch?.status !== undefined) {
          const statuses = [
            'active',
            'paused',
            'blocked',
            'usageLimited',
            'budgetLimited',
            'complete',
          ] as const;
          if (!statuses.includes(patch.status as (typeof statuses)[number]))
            throw new Error('Invalid goal status.');
        }
        if (patch?.tokenBudget !== undefined) {
          if (
            patch.tokenBudget !== null &&
            (!Number.isFinite(patch.tokenBudget) || Number(patch.tokenBudget) <= 0)
          )
            throw new Error('Token budget must be positive.');
        }
        const goalPatch: GoalPatch = {};
        if (patch.objective !== undefined) goalPatch.objective = patch.objective as string;
        if (patch.status !== undefined) goalPatch.status = patch.status as GoalPatch['status'];
        if (patch.tokenBudget !== undefined)
          goalPatch.tokenBudget = patch.tokenBudget as number | null;
        return agentBridgeService.setGoal(sessionId, goalPatch);
      }
    )
  );
  ipcMain.handle(
    CHANNEL_GOAL_GET,
    wrapIpcHandler(CHANNEL_GOAL_GET, async (event, sessionId: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId.trim())
        throw new Error('Invalid session id.');
      assertSessionAuthorized(event, sessionId);
      return agentBridgeService.getGoal(sessionId);
    })
  );
  ipcMain.handle(
    CHANNEL_GOAL_CLEAR,
    wrapIpcHandler(CHANNEL_GOAL_CLEAR, async (event, sessionId: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId.trim())
        throw new Error('Invalid session id.');
      assertSessionAuthorized(event, sessionId);
      return agentBridgeService.clearGoal(sessionId);
    })
  );
  ipcMain.handle(
    CHANNEL_SET_EVALUATOR_MODEL,
    wrapIpcHandler(CHANNEL_SET_EVALUATOR_MODEL, async (_event, modelId: unknown) => {
      if (typeof modelId !== 'string') throw new Error('Evaluator model ID must be a string.');
      if (modelId.length > 200) throw new Error('Evaluator model ID exceeds maximum length (200).');
      if (modelId && !/^[a-zA-Z0-9._:/-]+$/.test(modelId))
        throw new Error('Evaluator model ID contains invalid characters.');
      const current = readKernelSettings();
      writeKernelSettings({
        ...current,
        evaluatorModelId: modelId,
      });
      return { ok: true };
    })
  );
  ipcMain.handle(
    CHANNEL_GET_EVALUATOR_MODEL,
    wrapIpcHandler(CHANNEL_GET_EVALUATOR_MODEL, async () => {
      return { modelId: readKernelSettings().evaluatorModelId ?? '' };
    })
  );
  ipcMain.handle(
    CHANNEL_GET_THREAD_TODOS,
    wrapIpcHandler(CHANNEL_GET_THREAD_TODOS, async (event, threadId: unknown) => {
      if (typeof threadId !== 'string' || !threadId.trim()) throw new Error('Invalid thread id.');
      assertSessionAuthorized(event, threadId);
      return threadTodoStore.get(threadId);
    })
  );
  ipcMain.handle(
    CHANNEL_REPLACE_THREAD_TODOS,
    wrapIpcHandler(
      CHANNEL_REPLACE_THREAD_TODOS,
      async (event, threadId: unknown, items: unknown) => {
        if (typeof threadId !== 'string' || !threadId.trim()) throw new Error('Invalid thread id.');
        if (!Array.isArray(items)) throw new Error('Todo items must be an array.');
        assertSessionAuthorized(event, threadId);
        const todos = await threadTodoStore.replace(threadId, items);
        windowRegistryService.sendToSession(threadId, 'agent:thread-todos-changed', {
          sessionId: threadId,
          todos,
        });
        return todos;
      }
    )
  );

  ipcMain.handle(
    CHANNEL_SEND_MESSAGE,
    wrapIpcHandler(CHANNEL_SEND_MESSAGE, async (event, request: unknown) => {
      const parsed = sendMessageRequestSchema.safeParse(request);
      if (!parsed.success) {
        throw new Error(
          `Invalid message request: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.') || 'request'} ${issue.message}`)
            .join('; ')}`
        );
      }
      const req = parsed.data;
      const sessionId = req.sessionId;
      const message = req.message;
      assertSessionAuthorized(event, sessionId);
      if (req.advisory !== undefined && !isExplicitAdvisoryRequest(req as AgentMessageRequest)) {
        throw new Error('Advisory requests require one matching explicit leading mention.');
      }
      const messageIds = req.messageIds;
      const result = await resolveRunModelConfig(req as AgentMessageRequest);
      if (!result.configured) {
        const id = messageIds?.assistant ?? `assistant-${Date.now()}`;
        const content =
          `Received your message: ${message.trim()}\n\n` +
          ((result as { reason?: string }).reason ?? 'The selected model is not configured yet.');
        await persistCanonicalAssistantMessage(databaseService, {
          id,
          session_id: sessionId,
          role: 'assistant',
          content,
          source: 'fallback',
        });
        return {
          id,
          role: 'assistant',
          content,
          createdAt: new Date().toISOString(),
          source: 'fallback',
        };
      }

      await agentBridgeService.configure(result.runtimeConfig);

      return agentBridgeService.sendMessage({
        ...(req as AgentMessageRequest),
        modelProvider: result.providerId,
        modelName: result.modelId,
        runtimeModelConfig: result.runtimeConfig,
        modelSelectionSource: result.source,
      });
    })
  );

  ipcMain.handle(
    CHANNEL_CONFIGURE,
    wrapIpcHandler(
      CHANNEL_CONFIGURE,
      async (
        _event,
        config: {
          providerId: string;
          modelId: string;
          apiKey?: string;
          baseUrl?: string;
          chatCompletionPath?: string;
          temperature?: number;
          maxTokens?: number;
          headers?: Record<string, string>;
          modelOptions?: Record<string, unknown>;
        }
      ) => {
        return configureAgentRuntime(config);
      }
    )
  );
}
