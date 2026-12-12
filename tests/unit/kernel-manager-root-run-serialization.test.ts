import { beforeEach, describe, expect, it, vi } from 'vitest';

const kernelConfigStoreMock = vi.hoisted(() => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => kernelConfigStoreMock);

import { KernelManager } from '@electron/modules/agent-bridge/kernel-manager';
import { subscribeAppProtocolInvalidations } from '@electron/shared/app-protocol-signals';

describe('KernelManager root run serialization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({});
  });

  it('migrates a persisted active run into resumable metadata without occupying the live slot', async () => {
    let manager: KernelManager;
    const sendMessage = vi.fn(async () => {
      manager.setActiveRun({
        runId: 'run-resumed',
        sessionId: 'session-restart',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:05:00.000Z',
        cancelable: true,
        status: 'running',
      });
      return { id: 'run-resumed' };
    });
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({
      workspaceMode: 'guided',
      evaluatorModelId: 'evaluation-model',
      activeRun: {
        runId: 'run-before-restart',
        sessionId: 'session-restart',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:00:00.000Z',
        projectRoot: '/workspace/project',
        lastMessage: 'continue the interrupted task',
      },
    });

    manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: sendMessage as never,
    });

    expect(manager.getActiveRun()).toBeUndefined();
    expect(kernelConfigStoreMock.writeKernelSettings).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        evaluatorModelId: 'evaluation-model',
        activeRun: undefined,
        recoverableRun: expect.objectContaining({ runId: 'run-before-restart' }),
      })
    );
    await expect(manager.resumeActiveRun('session-restart')).resolves.toEqual({
      ok: true,
      resumed: true,
      runId: 'run-resumed',
    });
    expect(sendMessage).toHaveBeenCalledWith({
      sessionId: 'session-restart',
      message: 'continue the interrupted task',
      kernelId: 'newcc-native',
      projectContext: { rootPath: '/workspace/project', name: '' },
    });
    expect(manager.getActiveRun()?.runId).toBe('run-resumed');
    await expect(manager.resumeActiveRun('session-restart')).resolves.toEqual({
      ok: true,
      resumed: false,
      reason: 'no-resumable-run',
    });
  });

  it('keeps a recovered run retryable when replay fails before claiming the live slot', async () => {
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce({ id: 'run-retried' });
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({
      recoverableRun: {
        runId: 'run-before-retry',
        sessionId: 'session-retry',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:00:00.000Z',
        lastMessage: 'retry this request',
      },
    });
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: sendMessage as never,
    });

    await expect(manager.resumeActiveRun('session-retry')).rejects.toThrow('provider unavailable');
    await expect(manager.resumeActiveRun('session-retry')).resolves.toEqual({
      ok: true,
      resumed: true,
      runId: 'run-retried',
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('does not revive recovered metadata when replay claimed a newer live run before failing', async () => {
    let manager: KernelManager;
    const sendMessage = vi.fn(async () => {
      manager.setActiveRun({
        runId: 'run-new-live',
        sessionId: 'session-superseded',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:05:00.000Z',
        cancelable: true,
        status: 'running',
      });
      throw new Error('failed after claim');
    });
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({
      recoverableRun: {
        runId: 'run-old-recovered',
        sessionId: 'session-superseded',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:00:00.000Z',
        lastMessage: 'resume old run',
      },
    });
    manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: sendMessage as never,
    });

    await expect(manager.resumeActiveRun('session-superseded')).rejects.toThrow(
      'failed after claim'
    );
    expect(manager.getActiveRun()?.runId).toBe('run-new-live');
    await expect(manager.resumeActiveRun('session-superseded')).resolves.toEqual({
      ok: true,
      resumed: false,
      reason: 'no-resumable-run',
    });
  });

  it('keeps startup available and recovery metadata in memory when legacy migration cannot persist', async () => {
    const sendMessage = vi.fn(async () => ({ id: 'run-after-write-retry' }));
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({
      activeRun: {
        runId: 'run-write-failed',
        sessionId: 'session-write-failed',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:00:00.000Z',
        lastMessage: 'recover after write failure',
      },
    });
    kernelConfigStoreMock.writeKernelSettings.mockImplementationOnce(() => {
      throw new Error('disk read-only');
    });

    let manager: KernelManager | undefined;
    expect(() => {
      manager = new KernelManager({
        sendRunEvent: vi.fn(),
        sendToRenderer: vi.fn(),
        sendMessage: sendMessage as never,
      });
    }).not.toThrow();
    expect(manager?.getActiveRun()).toBeUndefined();
    await expect(manager?.resumeActiveRun('session-write-failed')).resolves.toEqual({
      ok: true,
      resumed: true,
      runId: 'run-after-write-retry',
    });
  });

  it('starts with defaults when reading persisted kernel settings throws', () => {
    kernelConfigStoreMock.readKernelSettings.mockImplementation(() => {
      throw new SyntaxError('invalid settings json');
    });

    expect(
      () =>
        new KernelManager({
          sendRunEvent: vi.fn(),
          sendToRenderer: vi.fn(),
          sendMessage: vi.fn(),
        })
    ).not.toThrow();
  });

  it('allows a new run in the same session to supersede recovered metadata', () => {
    kernelConfigStoreMock.readKernelSettings.mockReturnValue({
      activeRun: {
        runId: 'run-before-restart',
        sessionId: 'session-restart',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:00:00.000Z',
        lastMessage: 'old request',
      },
    });
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });

    expect(() =>
      manager.setActiveRun({
        runId: 'run-after-restart',
        sessionId: 'session-restart',
        kernelId: 'newcc-native',
        startedAt: '2026-08-04T08:05:00.000Z',
        cancelable: true,
        status: 'running',
      })
    ).not.toThrow();
    expect(manager.getActiveRun()?.runId).toBe('run-after-restart');
    expect(kernelConfigStoreMock.writeKernelSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeRun: expect.objectContaining({ runId: 'run-after-restart' }),
        recoverableRun: undefined,
      })
    );
  });

  it('does not let a second root run replace the active run', () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    manager.setActiveRun({
      runId: 'run-1',
      sessionId: 'session-1',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    expect(() =>
      manager.setActiveRun({
        runId: 'run-2',
        sessionId: 'session-2',
        kernelId: 'newcc-native',
        startedAt: new Date().toISOString(),
        cancelable: true,
        status: 'running',
      })
    ).toThrow('Another root task is already running');
    expect(manager.getActiveRun()?.runId).toBe('run-1');

    expect(manager.clearActiveRun('run-2')).toBe(false);
    expect(manager.getActiveRun()?.runId).toBe('run-1');
    expect(manager.clearActiveRun('run-1')).toBe(true);
    expect(manager.getActiveRun()).toBeUndefined();
  });

  it('rolls back the root slot when persisting the claim fails', () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    kernelConfigStoreMock.writeKernelSettings.mockImplementationOnce(() => {
      throw new Error('disk unavailable');
    });

    expect(() =>
      manager.setActiveRun({
        runId: 'run-failed',
        sessionId: 'session-failed',
        kernelId: 'newcc-native',
        startedAt: new Date().toISOString(),
        cancelable: true,
        status: 'running',
      })
    ).toThrow('disk unavailable');
    expect(manager.getActiveRun()).toBeUndefined();
  });

  it('invalidates the authoritative thread snapshot immediately after clearing a root run', () => {
    const invalidations: Array<{ kind: string; sessionId?: string }> = [];
    const unsubscribe = subscribeAppProtocolInvalidations((event) => invalidations.push(event));
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    manager.setActiveRun({
      runId: 'run-terminal',
      sessionId: 'session-terminal',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    expect(manager.clearActiveRun('different-run')).toBe(false);
    expect(invalidations).toEqual([]);
    expect(manager.clearActiveRun('run-terminal')).toBe(true);
    expect(invalidations).toEqual([{ kind: 'thread-data', sessionId: 'session-terminal' }]);
    expect(manager.clearActiveRun('run-terminal')).toBe(false);
    expect(invalidations).toEqual([{ kind: 'thread-data', sessionId: 'session-terminal' }]);
    unsubscribe();
  });

  it('rejects a child registration when cancellation arrived before the run was indexed', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = {
      cancel: vi.fn(async () => undefined),
    };

    await expect(manager.cancelSubAgentRun('subagent-task-a')).resolves.toEqual({
      ok: true,
      cancelled: true,
      pending: true,
    });
    expect(
      manager.addToSubAgentRuns('subagent-task-a', {
        runId: 'child-run-a',
        kernelId: 'newcc-native',
        adapter: adapter as never,
      })
    ).toBe(false);
    expect(manager.subAgentRuns.has('subagent-task-a')).toBe(false);
    expect(adapter.cancel).not.toHaveBeenCalled();

    manager.removeFromSubAgentRuns('subagent-task-a');
    expect(
      manager.addToSubAgentRuns('subagent-task-a', {
        runId: 'child-run-b',
        kernelId: 'newcc-native',
        adapter: adapter as never,
      })
    ).toBe(true);
    await expect(manager.markSubAgentRunStarted('subagent-task-a')).resolves.toBe(true);
    await expect(manager.cancelSubAgentRun('subagent-task-a')).resolves.toEqual({
      ok: true,
      cancelled: true,
      pending: false,
    });
    expect(adapter.cancel).toHaveBeenCalledOnce();
    expect(adapter.cancel).toHaveBeenCalledWith('child-run-b');
  });

  it('does not pre-cancel a future child when an exact expected run is missing', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = { cancel: vi.fn(async () => undefined) };

    await expect(manager.cancelSubAgentRun('subagent-missing', 'stale-child-run')).resolves.toEqual(
      {
        ok: false,
        cancelled: false,
        pending: false,
        reason: 'run-mismatch',
      }
    );
    expect(
      manager.addToSubAgentRuns('subagent-missing', {
        runId: 'future-child-run',
        kernelId: 'newcc-native',
        adapter: adapter as never,
      })
    ).toBe(true);
  });

  it('does not cancel a running child whose run id differs from the expected owner', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = { cancel: vi.fn(async () => undefined) };
    manager.addToSubAgentRuns('subagent-current', {
      runId: 'current-child-run',
      kernelId: 'newcc-native',
      adapter: adapter as never,
    });
    await manager.markSubAgentRunStarted('subagent-current');

    await expect(manager.cancelSubAgentRun('subagent-current', 'stale-child-run')).resolves.toEqual(
      {
        ok: false,
        cancelled: false,
        pending: false,
        reason: 'run-mismatch',
      }
    );
    expect(adapter.cancel).not.toHaveBeenCalled();
    expect(manager.subAgentRuns.get('subagent-current')?.runId).toBe('current-child-run');
  });

  it('holds a cancellation that arrives while the child adapter is still starting', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = {
      cancel: vi.fn(async () => undefined),
    };
    expect(
      manager.addToSubAgentRuns('subagent-starting', {
        runId: 'child-starting',
        kernelId: 'newcc-native',
        adapter: adapter as never,
      })
    ).toBe(true);

    const cancellation = manager.cancelSubAgentRun('subagent-starting');
    expect(adapter.cancel).not.toHaveBeenCalled();

    await expect(manager.markSubAgentRunStarted('subagent-starting')).resolves.toBe(false);
    await expect(cancellation).resolves.toEqual({
      ok: true,
      cancelled: true,
      pending: false,
    });
    expect(adapter.cancel).toHaveBeenCalledOnce();
    expect(adapter.cancel).toHaveBeenCalledWith('child-starting');
    expect(manager.subAgentRuns.has('subagent-starting')).toBe(false);
  });

  it('settles repeated starting-phase cancellation requests together', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = { cancel: vi.fn(async () => undefined) };
    manager.addToSubAgentRuns('subagent-repeated', {
      runId: 'child-repeated',
      kernelId: 'newcc-native',
      adapter: adapter as never,
    });

    const first = manager.cancelSubAgentRun('subagent-repeated');
    const second = manager.cancelSubAgentRun('subagent-repeated');
    await expect(manager.markSubAgentRunStarted('subagent-repeated')).resolves.toBe(false);
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, cancelled: true, pending: false },
      { ok: true, cancelled: true, pending: false },
    ]);
    expect(adapter.cancel).toHaveBeenCalledOnce();
  });

  it('deduplicates running cancellation and keeps a rejected run retryable', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    let rejectFirst: (error: Error) => void = () => undefined;
    const adapter = {
      cancel: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>((_, reject) => {
              rejectFirst = reject;
            })
        )
        .mockResolvedValueOnce(undefined),
    };
    manager.addToSubAgentRuns('subagent-running-retry', {
      runId: 'child-running-retry',
      kernelId: 'newcc-native',
      adapter: adapter as never,
    });
    await manager.markSubAgentRunStarted('subagent-running-retry');

    const first = manager.cancelSubAgentRun('subagent-running-retry');
    const duplicate = manager.cancelSubAgentRun('subagent-running-retry');
    expect(adapter.cancel).toHaveBeenCalledOnce();
    rejectFirst(new Error('adapter refused cancellation'));
    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      { ok: false, cancelled: false, pending: false },
      { ok: false, cancelled: false, pending: false },
    ]);
    expect(manager.subAgentRuns.get('subagent-running-retry')?.phase).toBe('running');

    await expect(manager.cancelSubAgentRun('subagent-running-retry')).resolves.toEqual({
      ok: true,
      cancelled: true,
      pending: false,
    });
    expect(adapter.cancel).toHaveBeenCalledTimes(2);
    expect(manager.subAgentRuns.has('subagent-running-retry')).toBe(false);
  });

  it('reports a starting-phase adapter cancellation failure and keeps the run tracked', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    const adapter = {
      cancel: vi.fn(async () => {
        throw new Error('adapter refused cancellation');
      }),
    };
    expect(
      manager.addToSubAgentRuns('subagent-starting-failure', {
        runId: 'child-starting-failure',
        kernelId: 'newcc-native',
        adapter: adapter as never,
      })
    ).toBe(true);

    let cancellationSettled = false;
    const cancellation = manager.cancelSubAgentRun('subagent-starting-failure').finally(() => {
      cancellationSettled = true;
    });
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);

    await expect(manager.markSubAgentRunStarted('subagent-starting-failure')).resolves.toBe(true);
    await expect(cancellation).resolves.toEqual({
      ok: false,
      cancelled: false,
      pending: false,
    });
    expect(adapter.cancel).toHaveBeenCalledWith('child-starting-failure');
    expect(manager.subAgentRuns.get('subagent-starting-failure')?.phase).toBe('running');
  });

  it('emits an interrupted cancellation outcome instead of a successful completion', async () => {
    const sendRunEvent = vi.fn();
    const manager = new KernelManager({
      sendRunEvent,
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    vi.spyOn(manager.nativeKernel, 'cancel').mockResolvedValue();
    manager.setActiveRun({
      runId: 'run-cancelled',
      sessionId: 'session-cancelled',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });

    await manager.cancelActiveRun('session-cancelled');

    expect(sendRunEvent).toHaveBeenCalledWith(
      'session-cancelled',
      expect.objectContaining({
        eventType: 'run:cancelled',
        executionStatus: 'interrupted',
        outcomeStatus: 'partial',
      })
    );
    expect(sendRunEvent).not.toHaveBeenCalledWith(
      'session-cancelled',
      expect.objectContaining({ eventType: 'run:complete', status: 'complete' })
    );
  });
});
