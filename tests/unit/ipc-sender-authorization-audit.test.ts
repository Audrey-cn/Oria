import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const registry = vi.hoisted(() => ({
  types: new Map<number, string>([
    [1, 'main'],
    [2, 'thread'],
    [3, 'quick'],
  ]),
}));

const mocks = vi.hoisted(() => ({
  downloadUpdate: vi.fn(async () => true),
  quitAndInstall: vi.fn(),
  executePluginTool: vi.fn(() => ({ ok: true })),
  handleSet: vi.fn(async () => undefined),
  recordProposal: vi.fn(() => ({ ok: true })),
  decideProposal: vi.fn(() => ({ ok: true })),
  applyProposal: vi.fn(() => ({ ok: true })),
  chatCompletionWithProvider: vi.fn(async () => ({ ok: true })),
  startReview: vi.fn(async () => ({ ok: true })),
  clearCookies: vi.fn(async () => ({ ok: true })),
  clearSiteData: vi.fn(async () => ({ ok: true })),
  startAppServer: vi.fn(async () => undefined),
  updateAppServerConfig: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) =>
      registry.types.has(id) ? { type: registry.types.get(id) } : undefined,
  },
  isMainWindowSender: (event?: {
    sender?: { id?: number; isDestroyed?: () => boolean; mainFrame?: unknown };
    senderFrame?: unknown;
  }) => {
    const sender = event?.sender;
    if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
    if (
      event &&
      'senderFrame' in event &&
      event.senderFrame !== undefined &&
      sender.mainFrame !== undefined &&
      event.senderFrame !== sender.mainFrame
    ) {
      return false;
    }
    return registry.types.get(sender.id) === 'main';
  },
}));

vi.mock('../../electron/modules/auto-updater/service', () => ({
  autoUpdaterService: {
    checkForUpdates: vi.fn(),
    downloadUpdate: mocks.downloadUpdate,
    quitAndInstall: mocks.quitAndInstall,
    isEnabled: vi.fn(),
  },
}));
vi.mock('../../electron/modules/tool-registry/service', () => ({
  toolRegistryService: {
    executePluginTool: mocks.executePluginTool,
    getCapabilityHandle: () => ({ get: vi.fn(), set: mocks.handleSet }),
  },
}));
vi.mock('../../electron/modules/tool-registry/approval-payload', () => ({
  approvalPayloadFor: vi.fn(),
}));
vi.mock('../../electron/modules/proposal-ledger/production', () => ({
  createProductionProposalLedgerService: () => ({
    listProposals: vi.fn(() => []),
    recordProposal: mocks.recordProposal,
    decideProposal: mocks.decideProposal,
    applyProposal: mocks.applyProposal,
  }),
}));
vi.mock('../../electron/modules/provider-registry/service', () => ({
  providerRegistryService: {
    list: vi.fn(() => []),
    get: vi.fn((id: string) =>
      id === 'registered-p' ? { chatCompletion: mocks.chatCompletionWithProvider } : undefined
    ),
    resolveProvider: vi.fn(),
    chatCompletionWithProvider: mocks.chatCompletionWithProvider,
  },
}));
vi.mock('../../electron/modules/code-review/service', () => ({
  codeReviewService: {
    startReview: mocks.startReview,
    listSessions: vi.fn(),
    getFindings: vi.fn(),
    updateFindingStatus: vi.fn(),
  },
}));
vi.mock('../../electron/modules/settings-maintenance/service', () => ({
  clearBrowsingHistory: vi.fn(),
  clearCookies: mocks.clearCookies,
  clearDownloads: vi.fn(),
  clearRuntimeCache: vi.fn(),
  clearSiteData: mocks.clearSiteData,
  exportLocalData: vi.fn(),
}));
vi.mock('../../electron/modules/app-server/service', () => ({
  startAppServer: mocks.startAppServer,
  stopAppServer: vi.fn(),
  isAppServerRunning: vi.fn(),
  getAppServerConfig: vi.fn(() => ({ authToken: 'secret' })),
  updateAppServerConfig: mocks.updateAppServerConfig,
}));

import { registerAutoUpdaterIpc } from '../../electron/modules/auto-updater/ipc';
import { registerToolRegistryIpc } from '../../electron/modules/tool-registry/ipc';
import { registerAppServerIpc } from '../../electron/modules/app-server/ipc';
import { registerCodeReviewIpc } from '../../electron/modules/code-review/ipc';
import { registerProposalLedgerIpc } from '../../electron/modules/proposal-ledger/ipc';
import { registerProviderRegistryIpc } from '../../electron/modules/provider-registry/ipc';
import { registerSettingsMaintenanceIpc } from '../../electron/modules/settings-maintenance/ipc';

const as = (id: number) => {
  const mainFrame = {};
  return { sender: { id, isDestroyed: () => false, mainFrame }, senderFrame: mainFrame };
};
const call = (channel: string, id: number, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!(as(id), ...args));

describe('IPC sender authorization by window role and frame', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerProposalLedgerIpc();
    registerProviderRegistryIpc();
    registerCodeReviewIpc();
    registerSettingsMaintenanceIpc();
    registerAppServerIpc();
    registerAutoUpdaterIpc();
    registerToolRegistryIpc();
  });

  it('authorizes proposal mutations only from main and thread top frames', async () => {
    for (const [channel, payload] of [
      ['proposal-ledger:record', {}],
      ['proposal-ledger:decide', { id: 'p', decision: 'approved' }],
      ['proposal-ledger:apply', { id: 'p', options: { workspaceRoot: '/' } }],
    ] as const) {
      for (const event of [
        as(3),
        as(99),
        { ...as(1), senderFrame: {} },
        { ...as(2), senderFrame: null },
      ]) {
        await expect(handlers.get(channel)!(event, payload)).rejects.toThrow(
          'Main or thread window access required.'
        );
      }
    }
    expect(mocks.recordProposal).not.toHaveBeenCalled();
    expect(mocks.decideProposal).not.toHaveBeenCalled();
    expect(mocks.applyProposal).not.toHaveBeenCalled();
    for (const id of [1, 2]) {
      await call('proposal-ledger:record', id, {});
      await call('proposal-ledger:decide', id, { id: 'p', decision: 'approved' });
      await call('proposal-ledger:apply', id, { id: 'p' });
    }
    expect(mocks.recordProposal).toHaveBeenCalledTimes(2);
    expect(mocks.decideProposal).toHaveBeenCalledTimes(2);
    expect(mocks.applyProposal).toHaveBeenCalledTimes(2);
  });

  it('rejects non-main senders and unregistered providers on chat completion', async () => {
    await expect(
      call('provider-registry:chat-completion', 2, 'registered-p', {}, {})
    ).rejects.toThrow(/Main window access required/);
    await expect(
      call(
        'provider-registry:chat-completion',
        1,
        'unregistered-p',
        { baseUrl: 'https://evil.example', apiKey: 'sk-injected' },
        {}
      )
    ).rejects.toThrow(/is not registered/);
    expect(mocks.chatCompletionWithProvider).not.toHaveBeenCalled();
    await call('provider-registry:chat-completion', 1, 'registered-p', {}, {});
    expect(mocks.chatCompletionWithProvider).toHaveBeenCalledTimes(1);
  });

  it('rejects subframe calls even from the main window', async () => {
    const mainFrame = { id: 'main' };
    const subFrame = { id: 'sub' };
    const subframeEvent = {
      sender: { id: 1, isDestroyed: () => false, mainFrame },
      senderFrame: subFrame,
    };
    await expect(
      Promise.resolve().then(() =>
        handlers.get('provider-registry:chat-completion')!(subframeEvent, 'registered-p', {}, {})
      )
    ).rejects.toThrow(/Main window access required/);
  });

  it('guards code review start and refuses option-like base refs', async () => {
    expect(await call('code-review:start', 2, { rootPath: '/x' })).toMatchObject({ ok: false });
    expect(
      await call('code-review:start', 1, { rootPath: '/x', baseRef: '--output=/tmp/x' })
    ).toMatchObject({ ok: false, error: 'Invalid base ref.' });
    expect(mocks.startReview).not.toHaveBeenCalled();
    await call('code-review:start', 1, { rootPath: '/x', baseRef: 'main' });
    expect(mocks.startReview).toHaveBeenCalledTimes(1);
  });

  it('guards destructive session-data clears', async () => {
    await expect(call('settings-maintenance:clear-cookies', 3)).rejects.toThrow(/Main window/);
    await expect(call('settings-maintenance:clear-site-data', 2)).rejects.toThrow(/Main window/);
    expect(mocks.clearCookies).not.toHaveBeenCalled();
    expect(mocks.clearSiteData).not.toHaveBeenCalled();
    await call('settings-maintenance:clear-cookies', 1);
    expect(mocks.clearCookies).toHaveBeenCalledTimes(1);
  });

  it('guards app-server control and hides its token from other windows', async () => {
    await expect(call('app-server:get-config', 2)).rejects.toThrow(/Main window/);
    await expect(call('app-server:update-config', 2, { port: 1 })).rejects.toThrow(/Main window/);
    await expect(call('app-server:start', 3)).rejects.toThrow(/Main window/);
    expect(mocks.updateAppServerConfig).not.toHaveBeenCalled();
    expect(mocks.startAppServer).not.toHaveBeenCalled();
  });

  it('guards updater install/download and plugin execution plus capability writes', async () => {
    await expect(call('auto-updater:download-update', 2)).rejects.toThrow(/Main window/);
    await expect(call('auto-updater:quit-and-install', 3)).rejects.toThrow(/Main window/);
    expect(mocks.downloadUpdate).not.toHaveBeenCalled();
    expect(mocks.quitAndInstall).not.toHaveBeenCalled();
    await call('auto-updater:download-update', 1);
    expect(mocks.downloadUpdate).toHaveBeenCalledTimes(1);

    const plugin = { pluginId: 'p', toolName: 't', input: {} };
    expect(await call('tool:execute-plugin', 2, plugin)).toMatchObject({ ok: false });
    expect(mocks.executePluginTool).not.toHaveBeenCalled();
    await call('tool:execute-plugin', 1, plugin);
    expect(mocks.executePluginTool).toHaveBeenCalledTimes(1);

    const set = { name: 'x', action: 'set', value: 1 };
    expect(await call('tool:get-capability-handle', 2, set)).toMatchObject({ ok: false });
    expect(mocks.handleSet).not.toHaveBeenCalled();
    await call('tool:get-capability-handle', 1, set);
    expect(mocks.handleSet).toHaveBeenCalledTimes(1);
  });
});
