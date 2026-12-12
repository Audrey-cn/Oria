import type { ModelPreferences } from '../../types';
import type { AdvisoryAgentId } from '../../shared/types/advisory';

export type {
  AdvisoryAgentId,
  AdvisoryManagementResult,
  SubAgentDiagnostic,
  SubAgentHealth,
} from '../../shared/types/advisory';

export interface ContextControlState {
  pinnedItemIds?: string[];
  excludedItemIds?: string[];
}

export interface DesktopRuntime {
  status: string;
  version: string;
  isElectron: boolean;
}

export interface SendAgentMessageInput {
  sessionId: string;
  message: string;
  originalUserMessage?: string;
  mode?: 'chat' | 'code' | 'side-chat' | 'plan';
  parentSessionId?: string;
  parentTitle?: string;
  attachmentPaths?: string[];
  recentFilePaths?: string[];
  projectContext?: {
    name: string;
    rootPath: string;
  };
  contextControls?: ContextControlState;
  modelPreferences?: ModelPreferences;
  modelProvider?: string;
  modelName?: string;
  kernelId?: string;
  messageIds?: {
    user: string;
    assistant: string;
  };
  advisory?: AdvisoryDelegationHint;
}

export interface AdvisoryDelegationHint {
  agentId: AdvisoryAgentId;
  mode: 'read-only-advisory';
  source: 'user-mention';
}

export type AgentWorkspaceMode = 'guided' | 'strict' | 'autonomous-sandbox';
export type AgentKernelConnectionKind = 'sdk';
export type AgentKernelStatus = 'ready' | 'not-configured' | 'missing' | 'invalid';

export interface AgentKernelDescriptor {
  id: string;
  displayName: string;
  description?: string;
  connectionKind: AgentKernelConnectionKind;
  status: AgentKernelStatus;
  active: boolean;
  capabilities: Record<string, boolean>;
}

export interface AgentKernelDiagnostics {
  activeKernelId: string;
  activeKernel?: AgentKernelDescriptor;
  workspaceMode: AgentWorkspaceMode;
  activeRun?: AgentActiveRunDiagnostics;
  workspaceContract: {
    projectRoot: string;
    instructionsFile: 'AGENTS.md';
    readablePaths: string[];
    writablePaths: string[];
    blockedPaths: string[];
    allowedTools: string[];
    memoryPolicy: string;
    writePolicy: string;
  };
}

export interface AgentActiveRunDiagnostics {
  runId: string;
  sessionId: string;
  kernelId: string;
  startedAt: string;
  projectRoot?: string;
  cancelable: boolean;
  status: 'running' | 'cancelled';
  recovered?: boolean;
}
