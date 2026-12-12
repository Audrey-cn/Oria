import type { AgentMessageRequest } from '../agent-bridge/types';
import type { ResolvedSessionWorkspace, SessionWorkspaceStartupLease } from './service';

export interface AgentWorkspaceAuthority {
  resolve(sessionId: string): Promise<ResolvedSessionWorkspace>;
  acquireStartupLease?(sessionId: string): Promise<SessionWorkspaceStartupLease>;
}

function workspaceName(rootPath: string): string {
  return rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath;
}

/** Renderer projectContext is advisory metadata only; the main process always
 * replaces its root with the persisted session authority before execution. */
export function authoritySessionIdForAgentRequest(request: AgentMessageRequest): string {
  return request.mode === 'side-chat' && request.parentSessionId
    ? request.parentSessionId
    : request.sessionId;
}

export function applyResolvedWorkspaceToAgentRequest(
  request: AgentMessageRequest,
  resolved: ResolvedSessionWorkspace
): AgentMessageRequest {
  if (!resolved.workspaceRoot) {
    const { projectContext: _projectContext, ...projectlessRequest } = request;
    return projectlessRequest;
  }

  return {
    ...request,
    projectContext: {
      name: request.projectContext?.name || workspaceName(resolved.workspaceRoot),
      rootPath: resolved.workspaceRoot,
    },
  };
}

export async function applyAuthoritativeWorkspaceToAgentRequest(
  request: AgentMessageRequest,
  authority: AgentWorkspaceAuthority
): Promise<AgentMessageRequest> {
  const resolved = await authority.resolve(authoritySessionIdForAgentRequest(request));
  return applyResolvedWorkspaceToAgentRequest(request, resolved);
}
