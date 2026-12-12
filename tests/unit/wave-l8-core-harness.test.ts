import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { OriaCoreGatewayEvent } from '@electron/modules/oria-engine/protocol';
import type { OriaCoreSupervisorPort } from '@electron/modules/oria-engine/service-types';
import { registerOriaCoreGatewayEvents } from '@electron/modules/oria-engine/service-gateway-events';
import { registerOriaCoreRuntimeIpc } from '@electron/modules/oria-engine/ipc';
import { windowRegistryService } from '@electron/modules/window-registry';
import * as toolRegistry from '@electron/modules/tool-registry/service';

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipc.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => ipc.handlers.delete(channel),
  },
  BrowserWindow: { fromWebContents: () => null },
  webContents: { fromId: () => undefined },
}));

describe('Oria Core execution policy', () => {
  it.each([
    ['safe', 'strict'],
    ['strict', 'strict'],
    ['balanced', 'standard'],
    ['trusted', 'free'],
    ['full-auto', 'full-auto'],
  ])('hydrates %s as Electron %s', async (policy, runMode) => {
    const service = toolRegistry.toolRegistryService;
    const previousMode = service.getRunMode().runMode;
    service.setRunModeWorkspaceCompatibilityPort(async (workspaceMode) => ({ workspaceMode }));
    try {
      await toolRegistry.syncRunModeFromExecutionPolicy(policy);
      expect(service.getRunMode().runMode).toBe(runMode);
    } finally {
      await service.setRunMode(previousMode);
    }
  });

  it('rejects an unknown policy without changing the current mode', async () => {
    const service = toolRegistry.toolRegistryService;
    const previousMode = service.getRunMode().runMode;
    service.setRunModeWorkspaceCompatibilityPort(async (workspaceMode) => ({ workspaceMode }));
    await expect(toolRegistry.syncRunModeFromExecutionPolicy('unknown')).rejects.toThrow(
      'Unsupported Oria Core execution policy.'
    );
    expect(service.getRunMode().runMode).toBe(previousMode);
  });
});

function gatewayHarness() {
  let onEvent: (event: OriaCoreGatewayEvent) => void = () => {};
  const request = vi.fn(async () => ({ status: 'interrupted' }));
  const readyStatus = { state: 'ready', version: 'test', commit: 'test' } as const;
  const supervisor: OriaCoreSupervisorPort = {
    start: async () => readyStatus,
    getStatus: () => readyStatus,
    request: request as OriaCoreSupervisorPort['request'],
    authorizeManagedWorktree: async () => undefined,
    stop: async () => {},
    onGatewayEvent(listener) {
      onEvent = listener;
      return () => {};
    },
    onStatus: () => () => {},
  };
  registerOriaCoreGatewayEvents({
    supervisor,
    vault: undefined,
    listeners: new Map(),
    liveSessionTargets: new Map(),
    sessionWorkspaceKinds: new Map(),
    sessionCwds: new Map(),
    owners: new Map([
      ['public-session', new Set([17])],
      ['other-session', new Set([17])],
    ]),
    liveSessionProfileParams: () => ({ profile: 'test-profile' }),
    liveToPublicSessions: new Map([['live-session', new Set(['public-session'])]]),
    getActiveSemanticOperation: () => null,
    publicToLiveSession: new Map([['public-session', 'live-session']]),
    modelConfirmations: new Map(),
    executionGenerations: new Map(),
    activeTurns: new Set(),
    listedManagedOwners: new Map(),
    sessionProfiles: new Map(),
    createdPublicToStoredSession: new Map(),
    invalidateProfileHandoff: () => {},
  });
  const emit = (
    type: string,
    execution_generation: number,
    payload: unknown = {},
    session_id = 'live-session'
  ) => onEvent({ type, execution_generation, payload, session_id });
  const tool = (
    id: number,
    generation: number,
    args = { path: 'notes.txt', limit: 1 },
    sessionId?: string
  ) => {
    const payload = { name: 'read_file', tool_id: String(id), args };
    emit('tool.start', generation, payload, sessionId);
    emit('tool.complete', generation, payload, sessionId);
  };
  return { request, emit, tool };
}

describe('Oria Core gateway tool storms', () => {
  it.each(['turn.complete', 'message.complete', 'session.end', 'session.error'])(
    'interrupts once per storm and resets on %s',
    async (terminalEvent) => {
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { request, emit, tool } = gatewayHarness();
        tool(1, 7);
        tool(2, 7, { limit: 1, path: 'notes.txt' });
        tool(1, 7, undefined, 'other-session');
        expect(request).not.toHaveBeenCalled();

        tool(3, 7);
        tool(4, 7);
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        expect(request).toHaveBeenCalledWith('session.interrupt', {
          session_id: 'live-session',
          execution_generation: 7,
          pause_desktop_queue: true,
          profile: 'test-profile',
        });
        expect(warning).toHaveBeenCalledOnce();
        expect(warning.mock.calls.flat().join(' ')).not.toContain('notes.txt');

        emit(terminalEvent, 7);
        tool(5, 7);
        tool(6, 7);
        expect(request).toHaveBeenCalledOnce();
        tool(7, 7);
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      } finally {
        warning.mockRestore();
      }
    }
  );

  it('counts completion-only tool calls', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { request, emit } = gatewayHarness();
      for (const tool_id of ['a', 'b', 'c']) {
        emit('tool.complete', 1, { tool_id, name: 'read_file', args: { path: 'notes.txt' } });
      }
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    } finally {
      warning.mockRestore();
    }
  });
});

function compatHarness() {
  const interrupt = vi.fn(async () => ({ accepted: true }));
  const steer = vi.fn(async () => ({ accepted: true, status: 'queued' }));
  const submitPrompt = vi.fn(async () => ({ accepted: true, admissionId: 'admission-1' }));
  const disposeRuntime = registerOriaCoreRuntimeIpc({
    interrupt,
    steer,
    submitPrompt,
    onStatus: () => () => {},
    onProfilesChanged: () => () => {},
    subscribeIpcEvents: () => ({ flush() {}, dispose() {} }),
    releaseOwner: async () => {},
    getStatus: () => ({ state: 'ready' }),
  } as unknown as Parameters<typeof registerOriaCoreRuntimeIpc>[0]);
  const sender = (id: number) =>
    Object.assign(new EventEmitter(), { id, isDestroyed: () => false });
  const owner = { sender: sender(17) };
  const other = { sender: sender(18) };
  const ownedWindow = windowRegistryService.register('owned', 17, 'thread', 'public-session');
  const otherWindow = windowRegistryService.register('other', 18, 'thread', 'other-session');
  ipc.handlers.get('oria-engine:get-status')!(owner);
  ipc.handlers.get('oria-engine:get-status')!(other);
  return {
    dispose() {
      disposeRuntime();
      ownedWindow.dispose();
      otherWindow.dispose();
    },
    interrupt,
    steer,
    submitPrompt,
    owner,
    other,
    unregistered: { sender: sender(19) },
  };
}

describe('Oria Core agent compatibility IPC', () => {
  it('routes cancellation, steering, and resume for the sender’s owned session', async () => {
    const { dispose, interrupt, steer, owner } = compatHarness();
    try {
      expect(await ipc.handlers.get('agent:cancel')!(owner, 'public-session')).toMatchObject({
        ok: true,
        cancelled: true,
      });
      expect(
        await ipc.handlers.get('agent:steer-active-run')!(owner, 'public-session', 'focus')
      ).toMatchObject({ ok: true, steered: true, queued: true });
      expect(
        await ipc.handlers.get('agent:resume-active-run')!(owner, 'public-session')
      ).toMatchObject({ ok: true, resumed: true });
      expect(interrupt).toHaveBeenCalledExactlyOnceWith(17, 'public-session');
      expect(steer.mock.calls).toEqual([
        [17, { sessionId: 'public-session', text: '[steer] focus' }],
        [17, { sessionId: 'public-session', text: '[resume]' }],
      ]);
    } finally {
      dispose();
    }
  });

  it('blocks unauthorized, unregistered, and rejected control requests', async () => {
    const { dispose, interrupt, steer, owner, other, unregistered } = compatHarness();
    try {
      expect(await ipc.handlers.get('agent:cancel')!(other, 'public-session')).toMatchObject({
        ok: false,
        error: expect.stringMatching(/authorized/),
      });
      expect(
        await ipc.handlers.get('agent:steer-active-run')!(unregistered, 'public-session', 'focus')
      ).toMatchObject({ ok: false, error: expect.stringMatching(/registered owner/) });
      expect(interrupt).not.toHaveBeenCalled();
      expect(steer).not.toHaveBeenCalled();

      steer.mockResolvedValueOnce({ accepted: false, status: 'rejected' });
      expect(
        await ipc.handlers.get('agent:resume-active-run')!(owner, 'public-session')
      ).toMatchObject({ ok: false });
    } finally {
      dispose();
    }
  });

  it('returns an accepted turn when prompt submission has no synchronous reply', async () => {
    const { dispose, submitPrompt, owner } = compatHarness();
    try {
      const response = await ipc.handlers.get('agent:send-message')!(owner, {
        sessionId: 'public-session',
        message: 'hello',
      });
      expect(submitPrompt).toHaveBeenCalledExactlyOnceWith(17, {
        sessionId: 'public-session',
        text: 'hello',
      });
      expect(response).toMatchObject({
        accepted: true,
        sessionId: 'public-session',
        admissionId: 'admission-1',
        content: '',
      });
    } finally {
      dispose();
    }
  });
});
