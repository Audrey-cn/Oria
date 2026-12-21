import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  main: true,
  registered: true,
  getSettings: vi.fn(),
}));
vi.mock('../../electron/modules/session-store/service', () => ({
  sessionStore: { getSettings: mocks.getSettings },
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler),
    removeHandler: (name: string) => mocks.handlers.delete(name),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: () =>
      mocks.registered ? { type: mocks.main ? 'main' : 'quick' } : undefined,
  },
}));
import {
  registerOriaCoreInitializationIpc,
  INITIALIZATION_CHANNELS,
} from '../../electron/modules/oria-engine/initialization-ipc';
import { createOriaCoreInitializationApi } from '../../electron/preload-api/oria-initialization';
import { INVOKE_CHANNELS } from '../../electron/shared/ipc-channels';

describe('initialization IPC', () => {
  const event = { sender: { id: 1, isDestroyed: () => false } };
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.main = true;
    mocks.registered = true;
  });
  it('validates selections and rejects renderer supplied paths and secrets', async () => {
    const initialize = vi.fn(async () => ({ ok: true }));
    const cleanup = registerOriaCoreInitializationIpc({ status: vi.fn(), initialize });
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.initialize)!;
    expect(() =>
      handler(event, { mode: 'import', sourceHome: '/native', token: 'secret' })
    ).toThrow('Invalid');
    expect(() => handler(event, { mode: 'import', credentials: 'yes' })).toThrow('Invalid');
    await handler(event, { mode: 'import', credentials: false, reimport: true });
    expect(initialize).toHaveBeenCalledWith({ mode: 'import', credentials: false, reimport: true });
    cleanup();
    expect(mocks.handlers.size).toBe(0);
  });
  it('accepts only UUID selection and restarts only after a committed switch', async () => {
    const initialize = vi.fn(async () => ({ ok: true, restartRequired: true }));
    const restart = vi.fn();
    registerOriaCoreInitializationIpc({ status: vi.fn(), initialize }, restart);
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.initialize)!;
    const instanceId = '12345678-1234-4123-8123-123456789abc';
    for (const input of [
      { mode: 'switch' },
      { mode: 'switch', instanceId: '../hermes' },
      { mode: 'switch', instanceId, home: '/tmp' },
      { mode: 'switch', instanceId, credentials: true },
    ])
      expect(() => handler(event, input)).toThrow('Invalid');
    await handler(event, { mode: 'switch', instanceId });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(initialize).toHaveBeenCalledWith({ mode: 'switch', instanceId });
  });
  it('initialize 仅限主窗口；status 对注册窗口放开（首启门在 thread/quick 窗口也要读状态）', async () => {
    const status = vi.fn(async () => ({ initialized: true }));
    registerOriaCoreInitializationIpc({ status, initialize: vi.fn() });
    const statusHandler = mocks.handlers.get(INITIALIZATION_CHANNELS.status)!;
    const initializeHandler = mocks.handlers.get(INITIALIZATION_CHANNELS.initialize)!;
    // thread/quick 窗口：status 可读（首启门需要），initialize 仍拒绝
    mocks.main = false;
    await expect(statusHandler(event)).resolves.toEqual({ initialized: true });
    await statusHandler(event, 'launch');
    expect(status).toHaveBeenLastCalledWith('launch');
    await statusHandler(event, 'other');
    expect(status).toHaveBeenLastCalledWith();
    expect(() => initializeHandler(event, { mode: 'fresh' })).toThrow('Main window');
    // 未注册 sender：两者都拒绝
    mocks.registered = false;
    expect(() => statusHandler(event)).toThrow('Window access');
    expect(() => statusHandler(event, 'launch')).toThrow('Window access');
    expect(() => initializeHandler(event, { mode: 'fresh' })).toThrow('Main window');
  });
  it('only projects a boolean onboarding checkpoint on launch', async () => {
    const status = vi.fn(async () => ({ initialized: true }));
    registerOriaCoreInitializationIpc({ status, initialize: vi.fn() });
    const read = mocks.handlers.get(INITIALIZATION_CHANNELS.status)!;
    for (const pending of [false, true, 'invalid']) {
      mocks.getSettings.mockReturnValueOnce({ onboardingPending: pending, modelName: 'unrelated' });
      await expect(read(event, 'launch')).resolves.toEqual({
        initialized: true,
        ...(typeof pending === 'boolean' ? { onboardingPending: pending } : {}),
      });
      await expect(read(event)).resolves.toEqual({ initialized: true });
    }
  });
  it('passes the import report with skipped entries through unchanged', async () => {
    const report = {
      copiedFiles: 2,
      archivedFiles: 1,
      keptConflicts: 0,
      omittedCategories: ['oauth'],
      skipped: [
        { path: 'memories/cloud', reason: 'SYMLINK_OUTSIDE_ROOT' },
        { path: 'memories/stall', reason: 'SPECIAL_FILE' },
      ],
      skippedTotal: 3,
    };
    const initialize = vi.fn(async () => ({ ok: true, report }));
    registerOriaCoreInitializationIpc({ status: vi.fn(), initialize });
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.initialize)!;
    await expect(handler(event, { mode: 'import' })).resolves.toEqual({ ok: true, report });
  });
  it('preload exposes the same fixed channels', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>();
    const ipc = {
      invoke,
      on: (name: string, handler: (event: unknown, payload: unknown) => void) => {
        const set = listeners.get(name) ?? new Set();
        set.add(handler);
        listeners.set(name, set);
      },
      removeListener: (name: string, handler: (event: unknown, payload: unknown) => void) => {
        listeners.get(name)?.delete(handler);
      },
    };
    const api = createOriaCoreInitializationApi(ipc as any);
    await api.status();
    await api.status('launch');
    await api.initialize({ mode: 'fresh' });
    await api.cancel();
    await api.setBackupPinned({ backupId: '12345678-1234-4123-8123-123456789abc', pinned: true });
    await api.startGateway();
    expect(invoke.mock.calls).toEqual([
      [INITIALIZATION_CHANNELS.status],
      [INITIALIZATION_CHANNELS.status, 'launch'],
      [INITIALIZATION_CHANNELS.initialize, { mode: 'fresh' }],
      [INITIALIZATION_CHANNELS.cancel],
      [
        INITIALIZATION_CHANNELS.setBackupPinned,
        { backupId: '12345678-1234-4123-8123-123456789abc', pinned: true },
      ],
      [INITIALIZATION_CHANNELS.startGateway],
    ]);
    const seen: unknown[] = [];
    const unsubscribe = api.onProgress((progress) => seen.push(progress));
    const channel = INITIALIZATION_CHANNELS.progress;
    for (const handler of listeners.get(channel) ?? []) handler({}, { processedFiles: 1 });
    expect(seen).toEqual([{ processedFiles: 1 }]);
    unsubscribe();
    expect(listeners.get(channel)?.size ?? 0).toBe(0);
  });
  it('cancel is main-window only and idempotent', async () => {
    const cancel = vi.fn(async () => ({ ok: true, cancelled: true }));
    const cleanup = registerOriaCoreInitializationIpc({
      status: vi.fn(),
      initialize: vi.fn(),
      cancel,
    });
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.cancel)!;
    await expect(handler(event)).resolves.toEqual({ ok: true, cancelled: true });
    await expect(handler(event)).resolves.toEqual({ ok: true, cancelled: true });
    expect(cancel).toHaveBeenCalledTimes(2);
    // Thread/quick windows can read status but never cancel a main-window import.
    mocks.main = false;
    expect(() => handler(event)).toThrow('Main window');
    cleanup();
    expect(mocks.handlers.size).toBe(0);
  });
  it('start-gateway is a fixed no-payload main-window channel with a structured result', async () => {
    const startGateway = vi.fn(async () => ({
      ok: false,
      code: 'BUSY',
      error: '维护正在进行中。',
    }));
    const cleanup = registerOriaCoreInitializationIpc({
      status: vi.fn(),
      initialize: vi.fn(),
      startGateway,
    });
    // Whitelist: the channel name and its zero-parameter preload contract.
    expect(INITIALIZATION_CHANNELS.startGateway).toBe('oria-core-initialization:start-gateway');
    expect(INVOKE_CHANNELS[INITIALIZATION_CHANNELS.startGateway]).toMatchObject({
      type: 'invoke',
      preloadParamCount: 0,
    });
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.startGateway)!;
    // No payload; the structured { ok, code, error } result passes through
    // unchanged — the handler never forwards raw spawn output.
    await expect(handler(event)).resolves.toEqual({
      ok: false,
      code: 'BUSY',
      error: '维护正在进行中。',
    });
    expect(startGateway).toHaveBeenCalledWith();
    // Non-main and unregistered windows never reach the gateway start.
    mocks.main = false;
    expect(() => handler(event)).toThrow('Main window');
    mocks.main = true;
    mocks.registered = false;
    expect(() => handler(event)).toThrow('Main window');
    cleanup();
    expect(mocks.handlers.size).toBe(0);
  });
  it('set-backup-pinned is main-window only with a strict UUID schema', async () => {
    const setBackupPinned = vi.fn(async () => ({ ok: true }));
    const cleanup = registerOriaCoreInitializationIpc({
      status: vi.fn(),
      initialize: vi.fn(),
      setBackupPinned,
    });
    const handler = mocks.handlers.get(INITIALIZATION_CHANNELS.setBackupPinned)!;
    const backupId = '12345678-1234-4123-8123-123456789abc';
    for (const input of [
      { backupId, pinned: 'yes' },
      { backupId, pinned: 1 },
      { backupId: '../evil', pinned: true },
      { backupId, pinned: true, extra: 'key' },
      { backupId },
      { pinned: true },
      {},
    ])
      expect(() => handler(event, input)).toThrow('Invalid');
    expect(setBackupPinned).not.toHaveBeenCalled();
    await handler(event, { backupId, pinned: true });
    expect(setBackupPinned).toHaveBeenCalledWith({ backupId, pinned: true });
    // zod checks UUID syntax; the canonical-lowercase rule is enforced by the
    // Python helper (see oria-core-backup-pin.test.ts), so uppercase passes here.
    await handler(event, { backupId: backupId.toUpperCase(), pinned: false });
    expect(setBackupPinned).toHaveBeenCalledWith({
      backupId: backupId.toUpperCase(),
      pinned: false,
    });
    // Non-main windows never reach the pin mutation.
    mocks.main = false;
    expect(() => handler(event, { backupId, pinned: false })).toThrow('Main window');
    cleanup();
    expect(mocks.handlers.size).toBe(0);
  });
});
