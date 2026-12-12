import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { AutoUpdaterService } from '@electron/modules/auto-updater/service';
import { gateOriaCoreInitialization } from '@electron/modules/oria-engine/initialization-gate';
import { registerOriaCoreRuntimeIpc } from '@electron/modules/oria-engine/ipc';
import type { OriaCoreGatewayEvent } from '@electron/modules/oria-engine/protocol';
import { createOriaCoreRuntimeService } from '@electron/modules/oria-engine/service';
import { registerOriaCoreGatewayEvents } from '@electron/modules/oria-engine/service-gateway-events';
import type { OriaCoreSupervisorPort } from '@electron/modules/oria-engine/service-types';
import { windowRegistryService } from '@electron/modules/window-registry';

const mocks = vi.hoisted(() => ({
  getVersion: vi.fn<() => string>(),
  handlers: new Map<string, (event: { sender: EventEmitter }) => unknown>(),
  renderers: new Map<number, EventEmitter>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/tmp', getVersion: mocks.getVersion },
  ipcMain: {
    handle: (channel: string, handler: (event: { sender: EventEmitter }) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => mocks.handlers.delete(channel),
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  webContents: { fromId: (id: number) => mocks.renderers.get(id) },
}));

function gatewayHarness() {
  let emit: (event: OriaCoreGatewayEvent) => void = () => {};
  const request = vi.fn(async () => ({ status: 'interrupted' }));
  const status = { state: 'ready', version: 'test', commit: 'test' } as const;
  const supervisor: OriaCoreSupervisorPort = {
    start: async () => status,
    getStatus: () => status,
    request: request as OriaCoreSupervisorPort['request'],
    authorizeManagedWorktree: async () => undefined,
    stop: async () => {},
    onGatewayEvent(listener) {
      emit = listener;
      return () => {};
    },
    onStatus: () => () => {},
  };
  return { supervisor, request, emit: (event: OriaCoreGatewayEvent) => emit(event) };
}

describe('desktop update availability', () => {
  it.each([
    ['1.0.0-beta.2', '1.0.0-beta.3', true],
    ['1.0.0-beta.2', '1.0.0-beta.10', true],
    ['1.0.0-beta.2', '1.0.0', true],
    ['1.0.0-beta.2', '1.0.0-beta.1', false],
    ['1.0.0-beta.2', '0.9.9', false],
    ['1.0.0', '1.0.0-beta.3', false],
    ['1.0.0', '1.0.0+build.2', false],
  ])('with %s installed, reports %s available = %s', async (current, candidate, available) => {
    mocks.getVersion.mockReturnValue(current);
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      json: async () => [
        { tag_name: 'v' + candidate, draft: false },
        { tag_name: 'v' + current, draft: false },
      ],
    }));
    try {
      const updater = new AutoUpdaterService();
      updater.initialize();
      await expect(updater.checkForUpdates()).resolves.toMatchObject({
        available,
        status: available ? 'available' : 'current',
        version: available ? candidate : expect.any(String),
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Oria Core gateway events', () => {
  it.each(['main', 'thread', 'quick'] as const)(
    'forwards a global skills change to the %s renderer without a session owner',
    async (windowType) => {
      const { supervisor, emit } = gatewayHarness();
      const service = createOriaCoreRuntimeService(supervisor);
      const disposeIpc = registerOriaCoreRuntimeIpc(
        gateOriaCoreInitialization(service, { status: async () => ({ initialized: true }) })
      );
      const ownerId = 17;
      const send = vi.fn();
      const sender = Object.assign(new EventEmitter(), {
        id: ownerId,
        isDestroyed: () => false,
        send,
      });
      mocks.renderers.set(ownerId, sender);
      const registration = windowRegistryService.register(windowType, ownerId, windowType);
      try {
        mocks.handlers.get('oria-engine:get-status')!({ sender });
        emit({ type: 'skills.changed', session_id: '', payload: {} });

        expect(send).toHaveBeenCalledExactlyOnceWith('oria-engine:event', {
          ownerId,
          type: 'skills.changed',
          payload: {},
          receivedAt: expect.any(Number),
        });
      } finally {
        disposeIpc();
        registration.dispose();
        mocks.renderers.delete(ownerId);
        await service.shutdown();
      }
    }
  );

  it('pauses the profiled desktop queue on a storm without an execution generation', () => {
    const { supervisor, request, emit } = gatewayHarness();
    registerOriaCoreGatewayEvents({
      supervisor,
      vault: undefined,
      listeners: new Map(),
      liveSessionTargets: new Map(),
      sessionWorkspaceKinds: new Map(),
      sessionCwds: new Map(),
      owners: new Map([['public-session', new Set([17])]]),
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
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const tool_id of ['a', 'b', 'c']) {
        emit({
          type: 'tool.complete',
          session_id: 'live-session',
          payload: { tool_id, name: 'read_file', args: { path: 'notes.txt' } },
        });
      }
      expect(request).toHaveBeenCalledExactlyOnceWith('session.interrupt', {
        session_id: 'live-session',
        pause_desktop_queue: true,
        profile: 'test-profile',
      });
    } finally {
      warning.mockRestore();
    }
  });
});
