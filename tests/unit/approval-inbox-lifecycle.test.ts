import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';
import type { PermissionDecision } from '@electron/modules/execution-policy';

vi.mock('@electron/modules/sandbox', () => ({
  sandboxService: { validateCommand: () => ({ allowed: true }) },
}));

describe('approval durable inbox lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('publishes pending and terminal lifecycle callbacks once for a user decision', async () => {
    const pending = vi.fn();
    const resolved = vi.fn();
    const manager = new ApprovalManager({
      permissionEngine: {
        evaluate: async (): Promise<PermissionDecision> => ({
          decision: 'prompt',
          ruleId: 'mode.strict',
          risk: 'dangerous',
          reason: 'Approval required.',
          decisionSource: 'mode',
          recoverable: true,
          recoveryAction: 'request-approval',
        }),
        resolvePrompt: async (_request, resolution): Promise<PermissionDecision> => ({
          decision: 'allow',
          ruleId: `user.${resolution.action}`,
          risk: 'dangerous',
          reason: 'User approved.',
          decisionSource: 'user',
          grantScope: 'once',
          recoverable: false,
        }),
      },
      sendToSession: () => ({ delivered: 1 }),
      onApprovalPending: pending,
      onApprovalResolved: resolved,
    });

    const decisionPromise = manager.requestApprovalDetailed('session-1', 'shell.run', {
      command: 'pwd',
    });
    await vi.waitFor(() => expect(manager.getPendingCalls()).toHaveLength(1));
    const call = manager.getPendingCalls()[0];
    expect(pending).toHaveBeenCalledOnce();
    expect(pending).toHaveBeenCalledWith(call);

    await manager.resolveApproval(call.toolCallId, 'allow-once');
    await expect(decisionPromise).resolves.toMatchObject({ approved: true, reason: 'user' });
    expect(resolved).toHaveBeenCalledOnce();
    expect(resolved).toHaveBeenCalledWith(call, {
      sessionId: 'session-1',
      runId: 'session-1',
      toolCallId: call.toolCallId,
      status: 'approved',
      reason: 'user',
      action: 'allow-once',
    });
    manager.clearAll();
  });
});
