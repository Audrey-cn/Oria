import type { ModelPreferences } from '../../model-settings';
import type { RuntimeModelConfig } from '../../model-settings/types';
import type {
  CoreModelFilePart,
  CoreModelImagePart,
  ExecutionFailureMetadata,
} from '@oria/agent-core';
import type { AgentRunEventPayload } from '../types';
import type { WorkspaceContract } from '../../../shared/contracts/types';
import type { TaskExecutionProfile } from '../tool-policy';

export type { AgentWorkspaceMode, WorkspaceContract } from '../../../shared/contracts/types';

export interface AgentKernelCapabilities {
  streaming: boolean;
  structuredToolUse: boolean;
  nativeApproval: boolean;
  diff: boolean;
  terminal: boolean;
  browser: boolean;
  mcp: boolean;
  plan: boolean;
  resume: boolean;
  subAgent: boolean;
  usage: boolean;
  artifacts: boolean;
  memoryProposals: boolean;
  skillProposals: boolean;
}

export type AgentKernelConnectionKind = 'sdk';
export type AgentKernelStatus = 'ready' | 'not-configured' | 'missing' | 'invalid';

export interface AgentKernelDescriptor {
  id: string;
  displayName: string;
  description?: string;
  connectionKind: AgentKernelConnectionKind;
  status: AgentKernelStatus;
  active: boolean;
  capabilities: AgentKernelCapabilities;
}

export interface AgentKernelStartRequest {
  runId: string;
  sessionId: string;
  message: string;
  renderedContext?: string;
  projectContext?: {
    name: string;
    rootPath: string;
  };
  runtimeModelConfig?: RuntimeModelConfig;
  /** Resolved by the main process, never accepted from renderer input or persisted metadata. */
  fallbackModelConfigs?: RuntimeModelConfig[];
  /** Optional model ID override for the goal evaluator. Empty = use main model. */
  evaluatorModelId?: string;
  /** Store/path-backed image inputs already normalized for the native model client. */
  inputImages?: CoreModelImagePart[];
  /** Store/path-backed PDF inputs already normalized for the native model client. */
  inputFiles?: CoreModelFilePart[];
  modelPreferences?: ModelPreferences;
  permissionPolicy?: string;
  availableTools?: string[];
  workspaceContract?: WorkspaceContract;
  /** Deterministic run-bound profile shared by prompt, tool, and budget consumers. */
  taskExecutionProfile?: TaskExecutionProfile;
  metadata?: Record<string, unknown>;
}

export type AgentKernelInput =
  | { type: 'message'; content: string }
  | { type: 'steer'; content: string }
  | { type: 'append'; content: string }
  | { type: 'cancel'; reason?: string }
  | { type: 'approval'; toolUseId: string; approved: boolean; reason?: string }
  | {
      type: 'tool_output_delta';
      toolUseId: string;
      toolName?: string;
      outputDelta: string;
      stream?: 'stdout' | 'stderr' | 'system';
    }
  | {
      type: 'tool_result';
      toolUseId: string;
      toolName?: string;
      output?: unknown;
      error?: string;
    };

export interface AgentKernelResumeRequest {
  metadata?: Record<string, unknown>;
  /** Saved start request used to replay an interrupted run from its last known
   * context. No kernel here exposes true checkpointing, so resume re-issues a
   * fresh run from this snapshot rather than restoring in-flight state. */
  startRequest?: AgentKernelStartRequest;
}

export interface AgentKernelResult {
  status: 'complete' | 'limited' | 'cancelled' | 'error';
  text?: string;
  stopReason?: string;
  error?: string;
  failure?: ExecutionFailureMetadata;
  metadata?: Record<string, unknown>;
}

export interface AgentKernelRunHandle {
  runId: string;
  events: AsyncIterable<AgentKernelEvent>;
  result: Promise<AgentKernelResult>;
}

export interface AgentKernelAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly connectionKind?: AgentKernelConnectionKind;
  getStatus?(): Promise<AgentKernelStatus>;
  listCapabilities(): Promise<AgentKernelCapabilities>;
  start(request: AgentKernelStartRequest): Promise<AgentKernelRunHandle>;
  sendInput(runId: string, input: AgentKernelInput): Promise<void>;
  cancel(runId: string): Promise<void>;
  resume?(runId: string, request?: AgentKernelResumeRequest): Promise<AgentKernelRunHandle>;
  dispose(): Promise<void>;
}

export interface KernelRuntimeEventMeta {
  runtimeEventMeta?: {
    seq?: number;
    at?: string;
    turnId?: string;
  };
}

export type AgentKernelEvent = (
  | { type: 'message:start'; content?: string }
  | { type: 'message:delta'; content: string }
  | { type: 'message:complete'; content?: string }
  | { type: 'reasoning:start'; content?: string }
  | { type: 'reasoning:delta'; content: string }
  | { type: 'reasoning:complete'; content?: string }
  | {
      type: 'tool_call:start';
      toolUseId: string;
      toolName: string;
      input?: Record<string, unknown>;
    }
  | { type: 'tool_call:update'; toolUseId: string; toolName: string; outputDelta?: string }
  | { type: 'tool_call:complete'; toolUseId: string; toolName: string; output?: string }
  | {
      type: 'tool_call:error';
      toolUseId?: string;
      toolName?: string;
      error: string;
      failure?: ExecutionFailureMetadata;
    }
  | {
      type: 'approval_request';
      toolUseId: string;
      toolName: string;
      risk: 'safe' | 'cautious' | 'dangerous' | 'blocked';
      reason: string;
      input?: Record<string, unknown>;
    }
  | {
      type: 'tool_gateway:request';
      toolUseId: string;
      toolName: string;
      input?: Record<string, unknown>;
      risk: 'safe' | 'cautious' | 'dangerous' | 'blocked';
      reason: string;
    }
  | {
      type: 'tool_gateway:cancel';
      toolUseId: string;
      toolName?: string;
      reason?: string;
    }
  | { type: 'diff'; diffSummary: AgentRunEventPayload['diffSummary'] }
  | { type: 'terminal'; command: string; output?: string }
  | { type: 'browser'; title: string; url?: string; summary?: string }
  | { type: 'artifact'; kind: 'file' | 'url' | 'preview' | 'report'; value: string; title?: string }
  | {
      type: 'memory_proposal';
      proposalId?: string;
      scope: 'user' | 'project' | 'kernel';
      content: string;
      reason: string;
    }
  | {
      type: 'skill_proposal';
      proposalId?: string;
      name: string;
      content: string;
      reason: string;
    }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      modelContextWindow?: number;
    }
  | { type: 'model_call:start'; modelCallId: string; attempt: number }
  | {
      type: 'model_call:complete';
      modelCallId: string;
      attempt: number;
      outcome: 'success' | 'error' | 'aborted';
    }
  | { type: 'error'; message: string }
  | {
      type: 'complete';
      text?: string;
      stopReason?: import('@oria/agent-core').StopReason;
    }
) &
  KernelRuntimeEventMeta;

export interface KernelRunEventMappingContext {
  kernelId?: string;
  runId: string;
  stepId: string;
  order: number;
}
