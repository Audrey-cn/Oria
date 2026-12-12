import { describe, expect, it, vi } from 'vitest';
import type { AgentMessageRequest } from '../../electron/modules/agent-bridge/types';
import { applyAuthoritativeWorkspaceToAgentRequest } from '../../electron/modules/workspace-authority/agent-request';

describe('Agent persisted workspace authority', () => {
  it('overrides a renderer-supplied root with the persisted session root', async () => {
    const authority = {
      resolve: vi.fn(async () => ({
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceKind: 'project' as const,
        workspaceRoot: '/managed/worktrees/task-1',
        worktreeBindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
      })),
    };
    const request: AgentMessageRequest = {
      sessionId: 'session-1',
      message: 'fix it',
      projectContext: { name: 'New CC', rootPath: '/renderer/forged-root' },
    };

    await expect(applyAuthoritativeWorkspaceToAgentRequest(request, authority)).resolves.toEqual({
      ...request,
      projectContext: { name: 'New CC', rootPath: '/managed/worktrees/task-1' },
    });
  });

  it('removes project context from a projectless persisted session', async () => {
    const authority = {
      resolve: vi.fn(async () => ({
        sessionId: 'session-1',
        workspaceKind: 'projectless' as const,
      })),
    };
    const request: AgentMessageRequest = {
      sessionId: 'session-1',
      message: 'hello',
      projectContext: { name: 'forged', rootPath: '/etc' },
    };

    await expect(applyAuthoritativeWorkspaceToAgentRequest(request, authority)).resolves.toEqual({
      sessionId: 'session-1',
      message: 'hello',
    });
  });

  it('uses the persisted parent session root for side chat', async () => {
    const authority = {
      resolve: vi.fn(async () => ({
        sessionId: 'session-parent',
        projectId: 'project-1',
        workspaceKind: 'project' as const,
        workspaceRoot: '/managed/worktrees/parent',
      })),
    };
    const request: AgentMessageRequest = {
      sessionId: 'side:session-parent',
      parentSessionId: 'session-parent',
      mode: 'side-chat',
      message: 'explain this file',
    };

    const result = await applyAuthoritativeWorkspaceToAgentRequest(request, authority);

    expect(authority.resolve).toHaveBeenCalledWith('session-parent');
    expect(result.projectContext).toEqual({
      name: 'parent',
      rootPath: '/managed/worktrees/parent',
    });
  });

  it('fails before execution when the binding is missing or orphaned', async () => {
    const authority = {
      resolve: vi.fn(async () => {
        throw new Error('Managed worktree is orphaned.');
      }),
    };

    await expect(
      applyAuthoritativeWorkspaceToAgentRequest(
        { sessionId: 'session-1', message: 'fix it' },
        authority
      )
    ).rejects.toThrow('Managed worktree is orphaned.');
  });
});
