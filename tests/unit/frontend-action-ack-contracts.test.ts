import { describe, expect, it, vi } from 'vitest';
import { cancelAgentAndAcknowledge } from '../../src/modules/chat-shell/components/ChatShell.utils';
import { assertTerminalKillAcknowledged } from '../../src/modules/chat-shell/hooks/useTerminalSessions';
import {
  clearGoalAndAcknowledge,
  setGoalAndAcknowledge,
} from '../../src/modules/chat-shell/hooks/useComposerBridge';
import {
  requiresUnattendedAuthorization,
  resolveAutomationEnabledForSave,
} from '../../src/features/automation-management/model/types';
import {
  createAutomationsApi,
  unwrapAutomationInvocation,
} from '../../electron/preload-api/automations';

describe('frontend action acknowledgement contracts', () => {
  it('releases the responding lock only after cancellation is acknowledged', async () => {
    const onCancelled = vi.fn();
    await expect(
      cancelAgentAndAcknowledge({
        sessionId: 'thread-1',
        cancelAgent: vi.fn(async () => ({ ok: false, cancelled: false, error: 'busy' })),
        onCancelled,
      })
    ).resolves.toBe(false);
    expect(onCancelled).not.toHaveBeenCalled();

    await expect(
      cancelAgentAndAcknowledge({
        sessionId: 'thread-1',
        cancelAgent: vi.fn(async () => ({ ok: true, cancelled: true })),
        onCancelled,
      })
    ).resolves.toBe(true);
    expect(onCancelled).toHaveBeenCalledOnce();
    expect(onCancelled).toHaveBeenCalledWith('thread-1');
  });

  it('keeps terminal state locked when kill is not acknowledged', () => {
    expect(() => assertTerminalKillAcknowledged({ ok: false, error: 'PTY still alive' })).toThrow(
      'PTY still alive'
    );
    expect(() => assertTerminalKillAcknowledged({ ok: true })).not.toThrow();
  });

  it('only updates goal state after the goal IPC acknowledges', async () => {
    await expect(clearGoalAndAcknowledge(undefined, 'thread-1')).resolves.toBe(false);
    await expect(
      clearGoalAndAcknowledge({ clearGoal: vi.fn(async () => ({ cleared: false })) }, 'thread-1')
    ).resolves.toBe(false);

    const goal = {
      threadId: 'thread-1',
      objective: 'Finish the audit',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    await expect(
      setGoalAndAcknowledge({ setGoal: vi.fn(async () => goal) }, 'thread-1', 'Finish the audit')
    ).resolves.toEqual(goal);
  });

  it('saves scheduled Agent definitions disabled until authorization and explicit enablement', () => {
    expect(
      requiresUnattendedAuthorization({ agentPrompt: 'Inspect repo', schedule: 'rrule' })
    ).toBe(true);
    expect(
      requiresUnattendedAuthorization({ agentPrompt: 'Inspect repo', schedule: 'manual' })
    ).toBe(false);
    expect(
      requiresUnattendedAuthorization({
        agentPrompt: '',
        schedule: 'cron',
        triggers: [],
      })
    ).toBe(true);
    expect(
      requiresUnattendedAuthorization({
        agentPrompt: '',
        schedule: 'manual',
        triggers: [{ kind: 'session-end' }],
      })
    ).toBe(true);
    expect(
      resolveAutomationEnabledForSave({
        agentPrompt: 'Inspect repo',
        schedule: 'rrule',
        enabled: true,
      })
    ).toBe(false);
    expect(
      resolveAutomationEnabledForSave({
        agentPrompt: 'Inspect repo',
        schedule: 'manual',
        enabled: true,
      })
    ).toBe(true);
  });

  it('turns automation soft failures into rejected renderer calls', async () => {
    expect(() => unwrapAutomationInvocation({ ok: false, error: 'denied' })).toThrow('denied');

    const ipcRenderer = {
      invoke: vi.fn(async () => ({ ok: false, error: 'not authorized' })),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createAutomationsApi(ipcRenderer as never);
    await expect(api.remove('automation-1')).rejects.toThrow('not authorized');
  });

  it('passes the owning task when manually running an automation', async () => {
    const automation = {
      id: 'automation-1',
      name: 'Review',
      description: '',
      command: 'echo ok',
      enabled: true,
      schedule: 'manual' as const,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      status: 'success' as const,
    };
    const ipcRenderer = {
      invoke: vi.fn(async () => automation),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createAutomationsApi(ipcRenderer as never);
    await expect(api.runNow('automation-1', 'thread-1')).resolves.toEqual(automation);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('automations:run', {
      id: 'automation-1',
      sessionId: 'thread-1',
    });
  });
});
