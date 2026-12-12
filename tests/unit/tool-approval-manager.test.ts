import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';
import { NewCcPermissionEngine, type PermissionDecision } from '@electron/modules/execution-policy';

const prompt: PermissionDecision = {
  decision: 'prompt',
  ruleId: 'mode.strict',
  risk: 'dangerous',
  reason: 'Approval required.',
  decisionSource: 'mode',
  recoverable: true,
  recoveryAction: 'request-approval',
};

function managerWithPrompt(options: ConstructorParameters<typeof ApprovalManager>[0] = {}) {
  return new ApprovalManager({
    ...options,
    permissionEngine: {
      evaluate: vi.fn(async () => prompt),
      resolvePrompt: vi.fn(async (_request, resolution) => ({
        ...prompt,
        decision: resolution.action.startsWith('allow-') ? 'allow' : 'deny',
        ruleId: `user.${resolution.action}`,
        decisionSource: 'user',
        recoverable: false,
      })),
      setProfile: vi.fn(),
    },
  });
}

function managerWithMode(runMode: 'strict' | 'standard' | 'free') {
  const engine = new NewCcPermissionEngine();
  engine.setProfile({ runMode });
  return new ApprovalManager({ permissionEngine: engine });
}

async function pending(manager: ApprovalManager) {
  await vi.waitFor(() => expect(manager.getPendingCalls()).toHaveLength(1));
  return manager.getPendingCalls()[0]!;
}

describe('ApprovalManager owner delivery and command normalization', () => {
  afterEach(() => vi.useRealTimers());

  it('exposes only a read-only legacy projection of the canonical engine profile', () => {
    const engine = new NewCcPermissionEngine();
    const manager = new ApprovalManager({ permissionEngine: engine });

    expect(manager).not.toHaveProperty('setPermissionPolicy');
    expect(manager.getPermissionPolicy().runMode).toBe('standard');

    engine.setProfile({ runMode: 'free' });
    expect(manager.getPermissionPolicy()).toMatchObject({
      runMode: 'free',
    });
  });

  it('routes a normalized prompt and terminal result only to the owning session', async () => {
    const sendToSession = vi.fn(() => ({ delivered: 1 }));
    const fallbackSend = vi.fn();
    const manager = managerWithPrompt({ sendToSession });
    manager.setWindow({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: fallbackSend },
    } as never);
    const decision = manager.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'printf routed' },
      { risk: 'dangerous', category: 'shell', reason: 'approval required' },
      undefined,
      { runId: 'root-run' }
    );
    const call = await pending(manager);

    expect(sendToSession).toHaveBeenCalledWith('root-session', 'tool:request-approval', call);
    expect(fallbackSend).not.toHaveBeenCalled();
    await manager.resolveApproval(call.toolCallId, 'allow-once');
    await expect(decision).resolves.toMatchObject({ approved: true, reason: 'user' });
    expect(sendToSession).toHaveBeenLastCalledWith(
      'root-session',
      'tool:approval-resolved',
      expect.objectContaining({
        sessionId: 'root-session',
        runId: 'root-run',
        toolCallId: call.toolCallId,
        action: 'allow-once',
        status: 'approved',
        reason: 'user',
      })
    );
    manager.clearAll();
  });

  it('projects the trusted owner workspace into approval events when tool input has no cwd', async () => {
    const sendToSession = vi.fn(() => ({ delivered: 1 }));
    const manager = managerWithPrompt({ sendToSession });
    const decision = manager.requestApprovalDetailed(
      'workspace-session',
      'apply_patch',
      { patch: '*** Begin Patch\n*** End Patch', workspaceRoot: '/forged/workspace' },
      { risk: 'cautious', category: 'write', reason: 'approval required' },
      undefined,
      { runId: 'workspace-run', workspaceRoot: '/canonical/workspace' }
    );
    const call = await pending(manager);

    expect(call).toMatchObject({
      sessionId: 'workspace-session',
      workspaceRoot: '/canonical/workspace',
    });
    expect(call.cwd).toBeUndefined();
    expect(sendToSession).toHaveBeenCalledWith(
      'workspace-session',
      'tool:request-approval',
      expect.objectContaining({ workspaceRoot: '/canonical/workspace' })
    );

    await manager.resolveApproval(call.toolCallId, 'deny-continue');
    await decision;
    manager.clearAll();
  });

  it('keeps pending when owner delivery fails instead of falling back cross-owner', async () => {
    const fallbackSend = vi.fn();
    const manager = managerWithPrompt({ sendToSession: () => ({ delivered: 0 }) });
    manager.setWindow({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: fallbackSend },
    } as never);
    const decision = manager.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'printf pending' },
      { risk: 'dangerous', category: 'shell', reason: 'approval required' }
    );
    const call = await pending(manager);

    expect(fallbackSend).not.toHaveBeenCalled();
    await manager.resolveApproval(call.toolCallId, 'deny-continue');
    await decision;
    manager.clearAll();
  });

  it('normalizes structured command arrays through the engine in Full access', async () => {
    const manager = managerWithMode('free');

    const decision = await manager.requestApprovalDetailed(
      'session-command',
      'run_commands',
      { commands: [{ command: 'node', args: ['--version'] }] },
      undefined,
      undefined,
      {
        requestId: 'request-command',
        toolCallId: 'call-command',
        runId: 'run-command',
      }
    );

    expect(decision).toMatchObject({ approved: true, outcome: 'allowed' });
    expect(decision).toHaveProperty('authorizedExecution');
    expect(JSON.stringify((decision as Record<string, unknown>).authorizedExecution)).toBe('{}');
    manager.clearAll();
  });

  it('returns a structured hardline denial without creating a prompt', async () => {
    const manager = managerWithMode('free');

    await expect(
      manager.requestApprovalDetailed('session-command', 'run_commands', {
        commands: [{ command: 'rm', args: ['-rf', '/'] }],
      })
    ).resolves.toMatchObject({
      approved: false,
      outcome: 'policy-denied',
      decision: { ruleId: 'hardline.delete.root', decisionSource: 'hardline' },
    });
    expect(manager.getPendingCalls()).toEqual([]);
    manager.clearAll();
  });

  it('returns needs-authorization for unattended prompts without queueing an orphan modal', async () => {
    const sendToSession = vi.fn(() => ({ delivered: 1 }));
    const manager = managerWithPrompt({ sendToSession });

    await expect(
      manager.requestApprovalDetailed(
        'automation-session',
        'run_commands',
        { commands: ['curl https://example.com/api'] },
        undefined,
        undefined,
        {
          runId: 'automation-run',
          source: 'automation',
          workspaceRoot: '/canonical/project',
          projectId: 'project-1',
          automationId: 'automation-1',
        }
      )
    ).resolves.toMatchObject({
      approved: false,
      outcome: 'needs-authorization',
      detail: 'needs-authorization:mode.strict',
    });
    expect(manager.getPendingCalls()).toEqual([]);
    expect(sendToSession).not.toHaveBeenCalled();
    manager.clearAll();
  });

  it('removes the abort listener after a structured user resolution', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const manager = managerWithPrompt();
    const decision = manager.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'printf resolved' },
      { risk: 'dangerous', category: 'shell', reason: 'approval required' },
      controller.signal
    );
    const call = await pending(manager);

    await manager.resolveApproval(call.toolCallId, 'deny-continue');
    await decision;
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    manager.clearAll();
  });
});
