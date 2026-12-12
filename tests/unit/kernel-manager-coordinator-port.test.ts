import { describe, expect, it, vi } from 'vitest';

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

import { KernelManager } from '@electron/modules/agent-bridge/kernel-manager';

describe('KernelManager coordinator event port', () => {
  it('steers the exact running child session without targeting the root or a sibling', async () => {
    const sendRunEvent = vi.fn();
    const manager = new KernelManager({
      sendRunEvent,
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = { cancel: vi.fn(async () => undefined) };
    manager.setActiveRun({
      runId: 'root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });
    manager.addToSubAgentRuns('child-target', {
      runId: 'child-target-run',
      kernelId: 'newcc-native',
      adapter: adapter as never,
    });
    manager.addToSubAgentRuns('child-sibling', {
      runId: 'child-sibling-run',
      kernelId: 'newcc-native',
      adapter: adapter as never,
    });
    await manager.markSubAgentRunStarted('child-target');
    await manager.markSubAgentRunStarted('child-sibling');

    await expect(
      manager.steerActiveRun('child-target', 'Inspect the exact child')
    ).resolves.toEqual({
      ok: true,
      steered: true,
      queued: true,
      runId: 'child-target-run',
      kernelId: 'newcc-native',
    });
    expect(manager.drainPendingSteers('child-target')).toEqual(['Inspect the exact child']);
    expect(manager.drainPendingSteers('root-session')).toEqual([]);
    expect(manager.drainPendingSteers('child-sibling')).toEqual([]);
    expect(sendRunEvent).toHaveBeenCalledWith(
      'child-target',
      expect.objectContaining({
        runId: 'child-target-run',
        stepId: 'steer:child-target-run',
        title: 'Steer queued',
      })
    );
  });

  it('cancelling a steered child discards its queued follow-up before the run can restart', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const targetAdapter = { cancel: vi.fn(async () => undefined) };
    const siblingAdapter = { cancel: vi.fn(async () => undefined) };
    manager.addToSubAgentRuns('child-target', {
      runId: 'child-target-run',
      kernelId: 'newcc-native',
      adapter: targetAdapter as never,
    });
    manager.addToSubAgentRuns('child-sibling', {
      runId: 'child-sibling-run',
      kernelId: 'newcc-native',
      adapter: siblingAdapter as never,
    });
    await manager.markSubAgentRunStarted('child-target');
    await manager.markSubAgentRunStarted('child-sibling');
    await manager.steerActiveRun('child-target', 'Do not replay after Stop');
    await manager.steerActiveRun('child-sibling', 'Keep sibling follow-up');

    await expect(manager.cancelSubAgentRun('child-target')).resolves.toEqual({
      ok: true,
      cancelled: true,
      pending: false,
    });

    expect(targetAdapter.cancel).toHaveBeenCalledWith('child-target-run');
    expect(siblingAdapter.cancel).not.toHaveBeenCalled();
    expect(manager.drainPendingSteers('child-target')).toEqual([]);
    expect(manager.drainPendingSteers('child-sibling')).toEqual(['Keep sibling follow-up']);
  });

  it('keeps the current event binding when a replacement source cannot subscribe', () => {
    const sendRunEvent = vi.fn();
    const manager = new KernelManager({
      sendRunEvent,
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    let listener: ((event: Record<string, unknown>) => void) | undefined;
    const unsubscribe = vi.fn();

    manager.subscribeToCoordinatorEvents(((next: (event: Record<string, unknown>) => void) => {
      listener = next;
      return unsubscribe;
    }) as never);

    expect(() =>
      manager.subscribeToCoordinatorEvents((() => {
        throw new Error('coordinator unavailable');
      }) as never)
    ).not.toThrow();
    expect(unsubscribe).not.toHaveBeenCalled();

    listener?.({
      type: 'complete',
      task: {
        id: 'task-1',
        description: 'Inspect graph',
        parentSessionId: 'parent-session',
        result: 'No cycles remain.',
      },
    });

    expect(sendRunEvent).toHaveBeenCalledWith(
      'parent-session',
      expect.objectContaining({
        eventType: 'run:step:complete',
        kind: 'done',
        detail: 'No cycles remain.',
      })
    );
  });
});
