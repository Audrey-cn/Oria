import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const harness = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), userData: '' }));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: Handler) => harness.handlers.set(name, handler) },
  app: { getPath: () => harness.userData },
}));

import { registerSessionStoreIpc } from '@electron/modules/session-store/ipc';
import { sessionStore } from '@electron/modules/session-store/service';
import { windowRegistryService } from '@electron/modules/window-registry';

const senderEvent = (id: number, destroyed = false) => ({
  sender: { id, isDestroyed: () => destroyed },
});
const main = senderEvent(1);
const thread1 = senderEvent(2);
const thread2 = senderEvent(3);
const quick = senderEvent(4);
const session = {
  id: 'conversation',
  title: 'Original',
  description: '',
  updatedAt: '2026-01-01',
  messages: [{ id: 'msg', role: 'user', content: 'Original message', timestamp: '2026-01-01' }],
};
const mutations: Array<[string, keyof typeof sessionStore, (id: string) => unknown[]]> = [
  [
    'store:sessions:save',
    'saveSession',
    (id) => [{ ...session, id, title: 'Replaced', ownerWindowId: 'thread-2' }],
  ],
  ['store:sessions:delete', 'deleteSession', (id) => [id]],
  ['session-store:update-message', 'updateMessage', (id) => [id, 0, 'Edited']],
  ['session-store:fork', 'forkSession', (id) => [id, 0]],
];

function invoke(channel: string, event: unknown, ...args: unknown[]) {
  const handler = harness.handlers.get(channel);
  if (!handler) throw new Error(`Missing handler for ${channel}`);
  return handler(event, ...args);
}

const storePath = () => join(harness.userData, 'store.json');
function diskSessions(): ReturnType<typeof sessionStore.getSessions> {
  return JSON.parse(readFileSync(storePath(), 'utf8')).sessions;
}

describe('session-store IPC ownership', () => {
  beforeAll(() => {
    registerSessionStoreIpc();
    windowRegistryService.register('primary', 1, 'main');
    windowRegistryService.register('thread-1', 2, 'thread');
    windowRegistryService.register('thread-2', 3, 'thread');
    windowRegistryService.register('quick', 4, 'quick');
  });
  afterAll(() => {
    for (const id of ['primary', 'thread-1', 'thread-2', 'quick']) {
      windowRegistryService.unregister(id);
    }
  });
  beforeEach(() => {
    harness.userData = mkdtempSync(join(tmpdir(), 'oria-session-ownership-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(harness.userData, { recursive: true, force: true });
  });

  it.each(mutations)('%s rejects cross-window writes', async (channel, _, args) => {
    const mainId = 'primary-session';
    await invoke('store:sessions:save', main, {
      ...session,
      id: mainId,
      ownerWindowId: 'thread-1',
    });
    await invoke('store:sessions:save', thread1, { ...session, ownerWindowId: 'main' });
    const before = readFileSync(storePath());
    await expect(invoke(channel, thread1, ...args(mainId))).rejects.toThrow(
      'Session ownership required.'
    );
    expect(readFileSync(storePath())).toEqual(before);
    for (const caller of [thread2, quick]) {
      await expect(invoke(channel, caller, ...args(session.id))).rejects.toThrow(
        'Session ownership required.'
      );
      expect(readFileSync(storePath())).toEqual(before);
    }
    const mainSession = diskSessions().find((s) => s.id === mainId);
    expect(mainSession).toBeDefined();
    expect([undefined, 'main']).toContain(mainSession?.ownerWindowId);
  });

  it('requires a string ID before looking up or persisting a session', async () => {
    await invoke('store:sessions:save', main, session);
    const before = readFileSync(storePath());
    await expect(
      invoke('store:sessions:save', thread1, { ...session, id: new Date(0) })
    ).rejects.toThrow('Session ID must be a string.');
    expect(readFileSync(storePath())).toEqual(before);
  });

  it.each([
    ['thread-1', thread1],
    ['quick', quick],
  ] as const)('lets %s manage its session and its fork', async (ownerWindowId, caller) => {
    await expect(
      invoke('store:sessions:save', caller, { ...session, ownerWindowId: 'main' })
    ).resolves.toEqual({ saved: true });
    expect(diskSessions()).toEqual([{ ...session, ownerWindowId }]);

    await invoke('store:sessions:save', caller, {
      ...session,
      title: 'Renamed',
      ownerWindowId: 'thread-2',
    });
    await invoke('session-store:update-message', caller, session.id, 0, 'Edited');
    const fork = await invoke('session-store:fork', caller, session.id, 0);
    const [forked, original] = diskSessions();
    expect(original).toMatchObject({
      id: session.id,
      title: 'Renamed',
      ownerWindowId,
      messages: [{ content: 'Edited' }],
    });
    expect(forked.id).not.toBe(session.id);
    expect(forked).toMatchObject({
      title: 'Renamed (fork)',
      ownerWindowId,
      messages: [{ content: 'Edited' }],
    });
    expect(fork).toEqual({ ok: true, data: forked });

    await invoke('store:sessions:delete', caller, session.id);
    expect(diskSessions()).toEqual([forked]);
    await invoke('store:sessions:delete', caller, forked.id);
    expect(diskSessions()).toEqual([]);
  });

  it.each([undefined, 'main', 'thread-1'])('preserves owner %s', async (ownerWindowId) => {
    const data = { sessions: [{ ...session, ownerWindowId }], settings: {} };
    writeFileSync(storePath(), JSON.stringify(data));
    const before = readFileSync(storePath());
    for (const [channel, , args] of mutations) {
      await expect(invoke(channel, thread2, ...args(session.id))).rejects.toThrow(
        'Session ownership required.'
      );
      expect(readFileSync(storePath())).toEqual(before);
    }

    await invoke('store:sessions:save', main, {
      ...session,
      title: 'Main edit',
      ownerWindowId: 'thread-2',
    });
    await invoke('session-store:update-message', main, session.id, 0, 'Main message');
    await invoke('session-store:fork', main, session.id);
    const [forked, original] = diskSessions();
    expect(original).toMatchObject({
      id: session.id,
      title: 'Main edit',
      messages: [{ content: 'Main message' }],
    });
    expect(original.ownerWindowId).toBe(ownerWindowId);
    expect([undefined, 'main']).toContain(forked.ownerWindowId);
    await invoke('store:sessions:delete', main, session.id);
    expect(diskSessions()).toEqual([forked]);
  });

  it('preserves an unreadable store when ownership cannot be determined', async () => {
    writeFileSync(storePath(), '{"sessions": [');
    const before = readFileSync(storePath());
    await expect(invoke('store:sessions:save', thread1, session)).rejects.toThrow();
    expect(readFileSync(storePath())).toEqual(before);
  });

  it.each([
    ['unregistered', senderEvent(99)],
    ['destroyed main', senderEvent(1, true)],
    ['destroyed thread', senderEvent(2, true)],
    ['missing sender', {}],
    ['unknown sender liveness', { sender: { id: 1 } }],
  ])('rejects %s before accessing the session store', async (_, event) => {
    for (const [channel, method, args] of mutations) {
      const call = vi.spyOn(sessionStore, method);
      await expect(invoke(channel, event, ...args(session.id))).rejects.toThrow(
        'Registered window access required.'
      );
      expect(call).not.toHaveBeenCalled();
    }
    expect(existsSync(storePath())).toBe(false);
  });
});
