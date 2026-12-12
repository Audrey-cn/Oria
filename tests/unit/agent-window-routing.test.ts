import { beforeEach, describe, expect, it, vi } from 'vitest';

const registryHarness = vi.hoisted(() => ({
  sendToSession: vi.fn(() => ({ attempted: 1, delivered: 1, failed: 0 })),
}));
const databaseHarness = vi.hoisted(() => ({
  appendRunEvents: vi.fn(async () => undefined),
}));
const changeTrackerHarness = vi.hoisted(() => ({
  diff: vi.fn(async () => ({
    rootPath: '/managed/task-a',
    backend: 'git' as const,
    changedFiles: [{ path: 'value.txt', kind: 'modified' as const }],
    summaryText: '1 changed file',
  })),
  getReviewStatuses: vi.fn(async () => ({})),
}));
const contextHarness = vi.hoisted(() => ({
  recordToolDigest: vi.fn(async () => undefined),
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: registryHarness,
}));
vi.mock('@electron/services/database', () => ({ databaseService: databaseHarness }));
vi.mock('@electron/modules/change-tracker', () => ({
  changeTrackerService: changeTrackerHarness,
}));
vi.mock('@electron/modules/context-engine', () => ({ contextEngineService: contextHarness }));

import { AgentBridgeService } from '@electron/modules/agent-bridge/service';

function emitToRenderer(
  service: AgentBridgeService,
  channel: string,
  payload: Record<string, unknown>
): void {
  (
    service as unknown as {
      sendToRenderer: (targetChannel: string, targetPayload: Record<string, unknown>) => void;
    }
  ).sendToRenderer(channel, payload);
}

function streamingWindow(send: (...args: unknown[]) => void, destroyed = false) {
  return {
    isDestroyed: () => destroyed,
    webContents: { isDestroyed: () => destroyed, send },
  } as never;
}

describe('AgentBridgeService session window routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registryHarness.sendToSession.mockReturnValue({ attempted: 1, delivered: 1, failed: 0 });
    databaseHarness.appendRunEvents.mockResolvedValue(undefined);
  });

  it('reports root and sub-agent run activity for authoritative worktree delete guards', () => {
    const service = new AgentBridgeService();
    const kernelManager = (
      service as unknown as {
        orchestrator: {
          kernelManager: {
            getActiveRun: () => { sessionId: string } | undefined;
            subAgentRuns: Map<string, unknown>;
          };
        };
      }
    ).orchestrator.kernelManager;
    vi.spyOn(kernelManager, 'getActiveRun').mockReturnValue({ sessionId: 'root-session' });
    kernelManager.subAgentRuns.set('child-session', {});

    expect(service.hasActiveRunForAnySession(['root-session'])).toBe(true);
    expect(service.hasActiveRunForAnySession(['child-session'])).toBe(true);
    expect(service.hasActiveRunForAnySession(['idle-session'])).toBe(false);
  });

  it('routes child cancellation through the orchestrator cancellation boundary', async () => {
    const service = new AgentBridgeService();
    const orchestrator = (
      service as unknown as {
        orchestrator: {
          cancelSubAgentRun?: (sessionId: string) => Promise<unknown>;
          kernelManager: { cancelSubAgentRun: (sessionId: string) => Promise<unknown> };
        };
      }
    ).orchestrator;
    const routedCancellation = vi.fn(async () => ({
      ok: true,
      cancelled: true,
      pending: false,
    }));
    orchestrator.cancelSubAgentRun = routedCancellation;
    const directKernelCancellation = vi.spyOn(orchestrator.kernelManager, 'cancelSubAgentRun');

    await expect(service.cancelSubAgentRun('child-session')).resolves.toMatchObject({
      ok: true,
      cancelled: true,
    });

    expect(routedCancellation).toHaveBeenCalledWith('child-session');
    expect(directKernelCancellation).not.toHaveBeenCalled();
  });

  it('holds the authoritative workspace lease until Agent execution settles', async () => {
    let finishRun!: () => void;
    const runFinished = new Promise<void>((resolve) => {
      finishRun = resolve;
    });
    const release = vi.fn();
    const workspaceAuthority = {
      acquireStartupLease: vi.fn(async () => ({
        workspace: {
          sessionId: 'session-a',
          workspaceKind: 'project' as const,
          workspaceRoot: '/managed/task-a',
          worktreeBindingId: 'binding-a',
        },
        release,
      })),
    };
    const service = new AgentBridgeService({ workspaceAuthority });
    const sendMessage = vi.fn(async () => {
      await runFinished;
      return {
        id: 'assistant-1',
        role: 'assistant' as const,
        content: 'done',
        createdAt: '2026-07-29T00:00:00.000Z',
      };
    });
    (
      service as unknown as {
        orchestrator: { sendMessage: typeof sendMessage };
      }
    ).orchestrator.sendMessage = sendMessage;

    const pending = service.sendMessage({ sessionId: 'session-a', message: 'fix it' });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(release).not.toHaveBeenCalled();

    finishRun();
    await pending;
    expect(workspaceAuthority.acquireStartupLease).toHaveBeenCalledWith('session-a');
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        projectContext: { name: 'task-a', rootPath: '/managed/task-a' },
      })
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it('keeps sendMessage pending until ordered diff persistence and broadcast drain', async () => {
    let releaseFirstAppend!: () => void;
    let releaseSecondAppend!: () => void;
    const firstAppend = new Promise<void>((resolve) => (releaseFirstAppend = resolve));
    const secondAppend = new Promise<void>((resolve) => (releaseSecondAppend = resolve));
    databaseHarness.appendRunEvents
      .mockImplementationOnce(async () => firstAppend)
      .mockImplementationOnce(async () => secondAppend);
    const releaseLease = vi.fn();
    const service = new AgentBridgeService({
      workspaceAuthority: {
        acquireStartupLease: vi.fn(async () => ({
          workspace: {
            sessionId: 'session-a',
            workspaceKind: 'project' as const,
            workspaceRoot: '/managed/task-a',
            worktreeBindingId: 'binding-a',
          },
          release: releaseLease,
        })),
      },
    });
    const internals = service as unknown as {
      doSendRunEvent: (sessionId: string, event: Record<string, unknown>) => void;
      sendChangeSummary: (
        sessionId: string,
        snapshot: {
          rootPath: string;
          backend: 'git';
          capturedAt: string;
          files: Map<string, string>;
        },
        runContext: { runId: string; stepId: string; order: number }
      ) => Promise<void>;
      orchestrator: {
        sendMessage: (request: { sessionId: string }) => Promise<{
          id: string;
          role: 'assistant';
          content: string;
          createdAt: string;
        }>;
      };
    };
    internals.doSendRunEvent('session-a', {
      eventType: 'run:start',
      runId: 'run-a',
      stepId: 'start-a',
      order: 1,
      kind: 'system',
      title: 'Started',
      status: 'running',
    });
    internals.orchestrator.sendMessage = async () => {
      await internals.sendChangeSummary(
        'session-a',
        {
          rootPath: '/managed/task-a',
          backend: 'git',
          capturedAt: '2026-07-30T00:00:00.000Z',
          files: new Map(),
        },
        { runId: 'run-a', stepId: 'diff-a', order: 2 }
      );
      return {
        id: 'assistant-a',
        role: 'assistant',
        content: 'done',
        createdAt: '2026-07-30T00:00:01.000Z',
      };
    };

    let settled = false;
    const pending = service
      .sendMessage({ sessionId: 'session-a', message: 'change the file' })
      .finally(() => {
        settled = true;
      });
    await vi.waitFor(() => expect(databaseHarness.appendRunEvents).toHaveBeenCalledTimes(1));
    expect(registryHarness.sendToSession).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    releaseFirstAppend();
    await vi.waitFor(() => expect(databaseHarness.appendRunEvents).toHaveBeenCalledTimes(2));
    expect(registryHarness.sendToSession.mock.calls.map(([, , event]) => event.eventType)).toEqual([
      'run:start',
    ]);
    expect(settled).toBe(false);

    releaseSecondAppend();
    await expect(pending).resolves.toMatchObject({ content: 'done' });
    expect(registryHarness.sendToSession.mock.calls.map(([, , event]) => event.eventType)).toEqual([
      'run:start',
      'run:diff',
    ]);
    expect(releaseLease).toHaveBeenCalledOnce();
  });

  it.each([
    ['no snapshot', false],
    ['no summary', true],
  ])('drains pending run events when change tracking returns %s', async (_case, hasSnapshot) => {
    let releaseAppend!: () => void;
    const pendingAppend = new Promise<void>((resolve) => (releaseAppend = resolve));
    databaseHarness.appendRunEvents.mockImplementationOnce(async () => pendingAppend);
    if (hasSnapshot) {
      changeTrackerHarness.diff.mockImplementationOnce(async () => undefined as never);
    }
    const releaseLease = vi.fn();
    const service = new AgentBridgeService({
      workspaceAuthority: {
        acquireStartupLease: vi.fn(async () => ({
          workspace: {
            sessionId: 'session-a',
            workspaceKind: 'project' as const,
            workspaceRoot: '/managed/task-a',
            worktreeBindingId: 'binding-a',
          },
          release: releaseLease,
        })),
      },
    });
    const internals = service as unknown as {
      doSendRunEvent: (sessionId: string, event: Record<string, unknown>) => void;
      sendChangeSummary: (
        sessionId: string,
        snapshot:
          | {
              rootPath: string;
              backend: 'git';
              capturedAt: string;
              files: Map<string, string>;
            }
          | undefined
      ) => Promise<void>;
      orchestrator: {
        sendMessage: (request: { sessionId: string }) => Promise<{
          id: string;
          role: 'assistant';
          content: string;
          createdAt: string;
        }>;
      };
    };
    internals.doSendRunEvent('session-a', {
      eventType: 'run:complete',
      runId: 'run-a',
      stepId: 'complete-a',
      order: 3,
      kind: 'system',
      title: 'Completed',
      status: 'complete',
    });
    internals.orchestrator.sendMessage = async () => {
      await internals.sendChangeSummary(
        'session-a',
        hasSnapshot
          ? {
              rootPath: '/managed/task-a',
              backend: 'git',
              capturedAt: '2026-07-30T00:00:00.000Z',
              files: new Map(),
            }
          : undefined
      );
      return {
        id: 'assistant-a',
        role: 'assistant',
        content: 'done',
        createdAt: '2026-07-30T00:00:01.000Z',
      };
    };

    let settled = false;
    const pending = service
      .sendMessage({ sessionId: 'session-a', message: 'inspect the workspace' })
      .finally(() => {
        settled = true;
      });
    await vi.waitFor(() => expect(databaseHarness.appendRunEvents).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    expect(releaseLease).not.toHaveBeenCalled();

    releaseAppend();
    await expect(pending).resolves.toMatchObject({ content: 'done' });
    expect(registryHarness.sendToSession).toHaveBeenCalledOnce();
    expect(releaseLease).toHaveBeenCalledOnce();
  });

  it('does not duplicate a session event into the global fallback window', () => {
    const fallbackSend = vi.fn();
    const service = new AgentBridgeService();
    service.setStreamingWindow(streamingWindow(fallbackSend));

    emitToRenderer(service, 'agent:delta', { sessionId: 'session-a', delta: 'owned' });

    expect(registryHarness.sendToSession).toHaveBeenCalledWith('session-a', 'agent:delta', {
      sessionId: 'session-a',
      delta: 'owned',
    });
    expect(fallbackSend).not.toHaveBeenCalled();
  });

  it('falls back after owner loss and isolates a broken fallback window', () => {
    registryHarness.sendToSession.mockReturnValue({ attempted: 1, delivered: 0, failed: 1 });
    const brokenSend = vi.fn(() => {
      throw new Error('renderer closing');
    });
    const healthySend = vi.fn();
    const service = new AgentBridgeService();
    service.addStreamingWindow(streamingWindow(brokenSend));
    service.addStreamingWindow(streamingWindow(healthySend));

    expect(() =>
      emitToRenderer(service, 'agent:error', { sessionId: 'session-a', error: 'lost owner' })
    ).not.toThrow();
    expect(brokenSend).toHaveBeenCalledOnce();
    expect(healthySend).toHaveBeenCalledWith('agent:error', {
      sessionId: 'session-a',
      error: 'lost owner',
    });
  });

  it('keeps non-session events on the existing streaming fallback path', () => {
    const fallbackSend = vi.fn();
    const service = new AgentBridgeService();
    service.setStreamingWindow(streamingWindow(fallbackSend));

    emitToRenderer(service, 'agent:global-status', { ready: true });

    expect(registryHarness.sendToSession).not.toHaveBeenCalled();
    expect(fallbackSend).toHaveBeenCalledWith('agent:global-status', { ready: true });
  });
});
