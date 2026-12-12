import type { IpcRenderer } from 'electron';
import type {
  AgentMessageRequest,
  AgentKernelDiagnostics,
  AgentKernelDescriptor,
  AgentWorkspaceMode,
  AgentRunContextPack,
  AgentRunEventStatus,
  AgentRunEventType,
} from '../modules/agent-bridge/types';
import type { SubAgentRole, SubAgentTask } from '../modules/agent-bridge/sub-agent/types';
import type { TeamFanOutRequest, TeamResult } from '../modules/agent-bridge/sub-agent/types';
import type { StrategyCostEstimate } from '../modules/agent-bridge/cost-estimator';
import type { StrategyKey, StrategyModelResolution } from '../modules/agent-bridge/model-router';
import type {
  AdvisoryAgentId,
  AdvisoryManagementResult,
  SubAgentDiagnostic,
} from '../modules/agent-bridge/advisory';
import type { ThreadTodoList } from '../shared/thread-todo-store';
import { onIpcEvent } from './helpers';
import { INVOKE_CHANNELS, ON_CHANNELS } from '../shared/ipc-channels';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;
type OnChannelName = keyof typeof ON_CHANNELS;

export interface ThreadTodosChangedEvent {
  sessionId: string;
  todos: ThreadTodoList;
}

export interface StrategyCostEstimateRequest {
  modelId?: string;
  inputTokens?: number;
  inputText?: string;
  baseMaxTokens?: number;
}

export interface ResolveStrategyModelRequest {
  strategy: StrategyKey;
  availableModels?: string[];
  currentModelId: string;
  overrides?: Partial<Record<StrategyKey, string>>;
}

export interface AgentConfigureRequest {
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

export type ThreadGoalStatus =
  'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';

export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

/** AgentBridge IPC contract: lifecycle events for agent streaming responses */
export interface AgentStartEvent {
  sessionId: string;
  runId: string;
  source?: 'newcc-native' | 'fallback';
}

export interface AgentDeltaEvent {
  sessionId: string;
  delta: string;
  accumulated: string;
}

export interface AgentFinishEvent {
  sessionId: string;
  content: string;
  source?: 'newcc-native' | 'fallback';
}

export interface AgentErrorEvent {
  sessionId: string;
  error: string;
}

export interface AgentRunEvent {
  schemaVersion?: 1;
  /** Whether the main process durably wrote this event before broadcasting it. */
  mainPersistence?: 'persisted' | 'fallback';
  sessionId: string;
  id: string;
  eventType: AgentRunEventType;
  runId: string;
  stepId: string;
  order: number;
  kind: string;
  title: string;
  detail?: string;
  summary?: string;
  input?: Record<string, unknown>;
  result?: string;
  contextPack?: AgentRunContextPack;
  diffSummary?: {
    rootPath?: string;
    backend?: 'git' | 'filesystem';
    fileCount: number;
    additions: number;
    deletions: number;
    hasChanges: boolean;
    files: Array<{
      path: string;
      kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
      additions?: number;
      deletions?: number;
    }>;
  };
  error?: string;
  status: AgentRunEventStatus;
  executionStatus?: 'completed' | 'interrupted' | 'failed';
  outcomeStatus?:
    'satisfied' | 'partial' | 'waiting' | 'blocked' | 'budget_limited' | 'not_evaluated';
  timestamp: string;
  toolUseId?: string;
  toolName?: string;
}

export function createAgentApi(ipcRenderer: IpcRenderer) {
  return {
    sendMessage: (request: AgentMessageRequest) =>
      ipcRenderer.invoke(ch('agent:send-message') satisfies InvokeChannelName, request),
    configure: (config: AgentConfigureRequest) =>
      ipcRenderer.invoke(ch('agent:configure') satisfies InvokeChannelName, config),
    // Model-strategy helpers (cost preview + cross-model routing).
    estimateStrategyCosts: (req: StrategyCostEstimateRequest) =>
      ipcRenderer.invoke(
        ch('agent:estimate-strategy-costs') satisfies InvokeChannelName,
        req
      ) as Promise<StrategyCostEstimate[]>,
    resolveStrategyModel: (req: ResolveStrategyModelRequest) =>
      ipcRenderer.invoke(
        ch('agent:resolve-strategy-model') satisfies InvokeChannelName,
        req
      ) as Promise<StrategyModelResolution>,
    classifyModelTier: (modelId: string) =>
      ipcRenderer.invoke(
        ch('agent:classify-model-tier') satisfies InvokeChannelName,
        modelId
      ) as Promise<'fast' | 'balanced' | 'deep'>,
    listKernels: () =>
      ipcRenderer.invoke(ch('agent:list-kernels') satisfies InvokeChannelName) as Promise<{
        activeKernelId: string;
        kernels: AgentKernelDescriptor[];
      }>,
    listAdvisers: (options: { refresh?: boolean } = {}) =>
      ipcRenderer.invoke(
        ch('agent:list-advisers') satisfies InvokeChannelName,
        options
      ) as Promise<{
        advisers: SubAgentDiagnostic[];
      }>,
    connectAdviser: (agentId: AdvisoryAgentId) =>
      ipcRenderer.invoke(
        ch('agent:connect-adviser') satisfies InvokeChannelName,
        agentId
      ) as Promise<AdvisoryManagementResult>,
    chooseAdviserPath: (request: { agentId: AdvisoryAgentId; executablePath: string }) =>
      ipcRenderer.invoke(
        ch('agent:choose-adviser-path') satisfies InvokeChannelName,
        request
      ) as Promise<AdvisoryManagementResult>,
    acknowledgeAdviser: (agentId: AdvisoryAgentId) =>
      ipcRenderer.invoke(
        ch('agent:acknowledge-adviser') satisfies InvokeChannelName,
        agentId
      ) as Promise<AdvisoryManagementResult>,
    getKernelDiagnostics: () =>
      ipcRenderer.invoke(
        ch('agent:get-kernel-diagnostics') satisfies InvokeChannelName
      ) as Promise<AgentKernelDiagnostics>,
    setWorkspaceMode: (mode: AgentWorkspaceMode) =>
      ipcRenderer.invoke(
        ch('agent:set-workspace-mode') satisfies InvokeChannelName,
        mode
      ) as Promise<AgentKernelDiagnostics>,
    onStart: (callback: (data: AgentStartEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:start' satisfies OnChannelName, callback),
    onDelta: (callback: (data: AgentDeltaEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:delta' satisfies OnChannelName, callback),
    onFinish: (callback: (data: AgentFinishEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:finish' satisfies OnChannelName, callback),
    onError: (callback: (data: AgentErrorEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:error' satisfies OnChannelName, callback),
    onRunEvent: (callback: (data: AgentRunEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:run-event' satisfies OnChannelName, callback),
    createSubTask: (
      role: SubAgentRole,
      description: string,
      prompt: string,
      parentTaskId?: string,
      projectContext?: string,
      parentSessionId?: string
    ) =>
      ipcRenderer.invoke(
        ch('agent:create-sub-task') satisfies InvokeChannelName,
        role,
        description,
        prompt,
        parentTaskId,
        projectContext,
        parentSessionId
      ) as Promise<SubAgentTask>,
    startSubTask: (taskId: string) =>
      ipcRenderer.invoke(
        ch('agent:start-sub-task') satisfies InvokeChannelName,
        taskId
      ) as Promise<SubAgentTask>,
    cancelSubTask: (taskId: string) =>
      ipcRenderer.invoke(
        ch('agent:cancel-sub-task') satisfies InvokeChannelName,
        taskId
      ) as Promise<{
        cancelled: boolean;
      }>,
    getSubTasks: (parentTaskId: string) =>
      ipcRenderer.invoke(
        ch('agent:get-sub-tasks') satisfies InvokeChannelName,
        parentTaskId
      ) as Promise<SubAgentTask[]>,
    getSessionSubTasks: (parentSessionId: string) =>
      ipcRenderer.invoke(
        ch('agent:get-session-sub-tasks') satisfies InvokeChannelName,
        parentSessionId
      ) as Promise<SubAgentTask[]>,
    cancelAgent: (sessionId: string) =>
      ipcRenderer.invoke(ch('agent:cancel') satisfies InvokeChannelName, sessionId) as Promise<{
        ok: boolean;
        cancelled?: boolean;
        runId?: string;
        kernelId?: string;
        reason?: string;
        error?: string;
      }>,
    steerActiveRun: (sessionId: string, message: string) =>
      ipcRenderer.invoke(
        ch('agent:steer-active-run') satisfies InvokeChannelName,
        sessionId,
        message
      ) as Promise<{
        ok: boolean;
        steered?: boolean;
        queued?: boolean;
        runId?: string;
        kernelId?: string;
        reason?: string;
        error?: string;
      }>,
    resumeActiveRun: (sessionId: string, message?: string) =>
      ipcRenderer.invoke(
        ch('agent:resume-active-run') satisfies InvokeChannelName,
        sessionId,
        message
      ) as Promise<{
        ok: boolean;
        resumed?: boolean;
        runId?: string;
        reason?: string;
        error?: string;
      }>,
    setGoal: (
      sessionId: string,
      patch: { objective?: string; status?: ThreadGoalStatus; tokenBudget?: number | null }
    ) =>
      ipcRenderer.invoke(
        ch('agent:goal-set') satisfies InvokeChannelName,
        sessionId,
        patch
      ) as Promise<ThreadGoal>,
    getGoal: (sessionId: string) =>
      ipcRenderer.invoke(
        ch('agent:goal-get') satisfies InvokeChannelName,
        sessionId
      ) as Promise<ThreadGoal | null>,
    clearGoal: (sessionId: string) =>
      ipcRenderer.invoke(ch('agent:goal-clear') satisfies InvokeChannelName, sessionId) as Promise<{
        cleared: boolean;
      }>,
    setEvaluatorModel: (modelId: string | { providerId: string; modelId: string }) =>
      ipcRenderer.invoke(
        ch('agent:set-evaluator-model') satisfies InvokeChannelName,
        modelId
      ) as Promise<{ ok: boolean }>,
    getEvaluatorModel: () =>
      ipcRenderer.invoke(ch('agent:get-evaluator-model') satisfies InvokeChannelName) as Promise<{
        modelId: string;
      }>,
    getThreadTodos: (threadId: string) =>
      ipcRenderer.invoke(
        ch('agent:get-thread-todos') satisfies InvokeChannelName,
        threadId
      ) as Promise<{
        items: Array<{
          id: string;
          content: string;
          status: 'pending' | 'in_progress' | 'completed';
        }>;
        updatedAt: string;
      }>,
    onThreadTodosChanged: (callback: (event: ThreadTodosChangedEvent) => void) =>
      onIpcEvent(ipcRenderer, 'agent:thread-todos-changed' satisfies OnChannelName, callback),
    replaceThreadTodos: (
      threadId: string,
      items: Array<{ id: string; content: string; status: 'pending' | 'in_progress' | 'completed' }>
    ) =>
      ipcRenderer.invoke(
        ch('agent:replace-thread-todos') satisfies InvokeChannelName,
        threadId,
        items
      ) as Promise<{
        items: Array<{
          id: string;
          content: string;
          status: 'pending' | 'in_progress' | 'completed';
        }>;
        updatedAt: string;
      }>,
    getActiveSubTasks: () =>
      ipcRenderer.invoke(ch('agent:get-active-sub-tasks') satisfies InvokeChannelName) as Promise<
        SubAgentTask[]
      >,
    teamFanOut: (request: TeamFanOutRequest) =>
      ipcRenderer.invoke(
        ch('agent:team-fan-out') satisfies InvokeChannelName,
        request
      ) as Promise<TeamResult>,
    teamStatus: (teamId?: string) =>
      ipcRenderer.invoke(ch('agent:team-status') satisfies InvokeChannelName, teamId) as Promise<
        TeamResult | TeamResult[]
      >,
  };
}
