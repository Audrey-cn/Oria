import { homedir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  owner: { isDestroyed: vi.fn(() => false) },
  showOpenDialog: vi.fn(),
  handlers: new Map<string, IpcHandler>(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  service: {
    get: vi.fn(),
    set: vi.fn(),
    getProviderConfig: vi.fn(),
    getModelContext: vi.fn(),
    setProviderConfig: vi.fn(),
    deleteProviderConfig: vi.fn(),
    listProviderModels: vi.fn(),
    pingProvider: vi.fn(),
    diagnoseProvider: vi.fn(),
    diagnoseProviderDraft: vi.fn(),
    refreshProviderModels: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => harness.owner },
  dialog: { showOpenDialog: harness.showOpenDialog },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/model-settings/service', () => ({
  modelSettingsService: harness.service,
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

// These channels persist model settings or make provider requests.
const guardedChannels: Array<[string, keyof typeof harness.service, unknown]> = [
  ['settings:set', 'set', { theme: 'dark' }],
  ['settings:provider:set', 'setProviderConfig', { providerId: 'openai' }],
  ['settings:provider:delete', 'deleteProviderConfig', 'openai'],
  ['settings:provider:models', 'listProviderModels', 'openai'],
  ['settings:provider:ping', 'pingProvider', 'openai'],
  ['settings:provider:diagnose', 'diagnoseProvider', 'openai'],
  ['settings:provider:diagnose-draft', 'diagnoseProviderDraft', { providerId: 'openai' }],
  ['settings:provider:refresh-models', 'refreshProviderModels', 'openai'],
];

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

describe('model settings IPC boundary', () => {
  beforeAll(async () => {
    const { registerModelSettingsIpc } = await import('@electron/modules/model-settings/ipc');
    registerModelSettingsIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each(guardedChannels)('%s', (channel, method, arg) => {
    it.each(nonMainEvents)('rejects a %s without touching the service', async (event) => {
      await expect(harness.handlers.get(channel)?.(event, arg)).rejects.toThrow(
        'Main window access required.'
      );
      expect(harness.service[method]).not.toHaveBeenCalled();
    });

    it('allows the main window through to the service', async () => {
      await harness.handlers.get(channel)?.(mainEvent, arg);
      expect(harness.service[method]).toHaveBeenCalledWith(arg);
    });
  });

  describe('native settings path picker', () => {
    const frame = {};
    const event = { sender: { ...mainEvent.sender, mainFrame: frame }, senderFrame: frame };
    const pick = (purpose: unknown, from: unknown = event) =>
      harness.handlers.get('settings:pick-local-path')!(from, purpose);

    it.each([...nonMainEvents, [{ ...event, senderFrame: {} }, 'subframe']])(
      'refuses an unauthorized sender before opening a dialog (%s)',
      async (from) => {
        await expect(pick('ssh-private-key', from)).rejects.toThrow('Main window');
        expect(harness.showOpenDialog).not.toHaveBeenCalled();
      }
    );

    it('rejects renderer-supplied dialog options and arbitrary purposes', async () => {
      await expect(pick({ properties: ['multiSelections'] })).rejects.toThrow('Unknown');
      await expect(pick('workspace')).rejects.toThrow('Unknown');
      expect(harness.showOpenDialog).not.toHaveBeenCalled();
    });

    it.each([
      [
        'ssh-private-key',
        { properties: ['openFile', 'showHiddenFiles'], defaultPath: join(homedir(), '.ssh') },
      ],
      ['plugin-source', { properties: ['openDirectory'] }],
    ] as const)(
      'returns only the selected %s path without updating settings',
      async (purpose, options) => {
        const path = '/sample/个人 工作/id_ed25519';
        harness.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
        await expect(pick(purpose)).resolves.toBe(path);
        expect(harness.showOpenDialog).toHaveBeenCalledExactlyOnceWith(harness.owner, options);
        expect(harness.service.set).not.toHaveBeenCalled();
      }
    );

    it('keeps cancellation and an empty result side-effect free', async () => {
      harness.showOpenDialog
        .mockResolvedValueOnce({ canceled: true, filePaths: ['/ignored'] })
        .mockResolvedValueOnce({ canceled: false, filePaths: [] });
      await expect(pick('ssh-private-key')).resolves.toBeNull();
      await expect(pick('plugin-source')).resolves.toBeNull();
    });

    it('discards paths if the original window closes during selection', async () => {
      harness.owner.isDestroyed.mockReturnValueOnce(false).mockReturnValueOnce(true);
      harness.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/ignored'] });
      await expect(pick('plugin-source')).resolves.toBeNull();
    });

    it('exposes both purposes through the same preload method', async () => {
      const { createModelSettingsApi } = await import('@electron/preload-api/model-settings');
      const invoke = vi.fn(async () => null);
      const api = createModelSettingsApi({ invoke } as unknown as Electron.IpcRenderer);
      await api.pickLocalPath('ssh-private-key');
      await api.pickLocalPath('plugin-source');
      expect(invoke.mock.calls).toEqual([
        ['settings:pick-local-path', 'ssh-private-key'],
        ['settings:pick-local-path', 'plugin-source'],
      ]);
    });
  });

  describe('provider base URL validation', () => {
    const setProvider = (baseUrl: unknown) =>
      harness.handlers.get('settings:provider:set')?.(mainEvent, { providerId: 'openai', baseUrl });

    it.each([
      'http://attacker.example.com/v1',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'not-a-url',
      '',
    ])('refuses to persist %s', async (baseUrl) => {
      await expect(setProvider(baseUrl)).rejects.toThrow('Provider base URL must use HTTPS');
      expect(harness.service.setProviderConfig).not.toHaveBeenCalled();
    });

    it('refuses a non-string base URL', async () => {
      await expect(setProvider(123)).rejects.toThrow();
      expect(harness.service.setProviderConfig).not.toHaveBeenCalled();
    });

    it.each([
      'https://api.openai.com/v1',
      'http://localhost:11434',
      'http://127.0.0.1:1234/v1',
      'http://[::1]:8000/v1',
    ])('accepts %s', async (baseUrl) => {
      await setProvider(baseUrl);
      expect(harness.service.setProviderConfig).toHaveBeenCalledWith({
        providerId: 'openai',
        baseUrl,
      });
    });

    it('leaves an omitted base URL to the service', async () => {
      await setProvider(undefined);
      expect(harness.service.setProviderConfig).toHaveBeenCalledWith({
        providerId: 'openai',
        baseUrl: undefined,
      });
    });
  });

  it('lets a thread read settings after the main window writes them', async () => {
    const threadEvent = { sender: { id: 2, isDestroyed: () => false } };

    await harness.handlers.get('settings:set')?.(mainEvent, { theme: 'dark' });
    await harness.handlers.get('settings:get')?.(threadEvent);
    await harness.handlers.get('settings:provider:get')?.(threadEvent, 'openai');
    await harness.handlers.get('settings:model:context')?.(threadEvent, 'openai', 'gpt-4o');

    expect(harness.service.get).toHaveBeenCalled();
    expect(harness.service.set).toHaveBeenCalledWith({ theme: 'dark' });
    expect(harness.service.getProviderConfig).toHaveBeenCalledWith('openai');
    expect(harness.service.getModelContext).toHaveBeenCalledWith('openai', 'gpt-4o');
  });
});
