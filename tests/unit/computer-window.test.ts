import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindowConstructorOptions } from 'electron';
import { createComputerWindowApi, createSandboxApi } from '@electron/preload-api/sandbox';
import { companionScreenManager } from '@electron/modules/sandbox/companion-screen';
import { windowRegistryService } from '@electron/modules/window-registry';
import {
  closeComputerWindow,
  computerWindowStatus,
  openComputerWindow,
  setComputerWindowMode,
  setComputerWindowConnection,
} from '@electron/modules/sandbox/computer-window';

const harness = vi.hoisted(() => ({
  windows: [] as MockWindow[],
  load: vi.fn<() => Promise<void>>(),
  parent: { id: 1 },
  main: { send: vi.fn(), isDestroyed: () => false },
  expose: vi.fn(),
}));
class MockWindow extends EventEmitter {
  static fromWebContents() {
    return harness.parent;
  }
  readonly webContents = Object.assign(new EventEmitter(), {
    id: 20 + harness.windows.length,
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  });
  readonly loadURL = vi.fn((_url: string) => harness.load());
  readonly isMinimized = vi.fn(() => true);
  readonly show = vi.fn();
  readonly focus = vi.fn();
  readonly restore = vi.fn();
  readonly close = vi.fn(() => this.destroy());
  private destroyed = false;
  readonly destroy = vi.fn(() => {
    this.destroyed = true;
    this.emit('closed');
  });
  isDestroyed() {
    return this.destroyed;
  }
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    harness.windows.push(this);
  }
}
vi.mock('electron', () => ({
  app: { getAppPath: () => '/app' },
  contextBridge: { exposeInMainWorld: harness.expose },
  ipcRenderer: {},
  get BrowserWindow() {
    return MockWindow;
  },
  webContents: { fromId: (id: number) => (id === 7 ? harness.main : undefined) },
}));
vi.mock('@electron/app/environment', () => ({
  isDevelopment: true,
  rendererDevUrl: 'http://localhost:4188/?previous=secret#old-fragment',
}));

const options = { takeover: false, language: 'zh' as const, title: '工作电脑 & Studio' };

describe('native computer window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.windows.length = 0;
    harness.load.mockResolvedValue(undefined);
    windowRegistryService.register('main', 7, 'main');
  });
  afterEach(async () => {
    await closeComputerWindow();
    windowRegistryService.unregister('main');
  });

  it('loads only the display parameters on the trusted entry with a sandboxed viewer preload', async () => {
    await expect(openComputerWindow(options)).resolves.toEqual({ open: true, takeover: false });
    const [viewer] = harness.windows;
    expect(viewer.options).toMatchObject({
      parent: harness.parent,
      width: 1180,
      height: 780,
      minWidth: 760,
      minHeight: 520,
      backgroundColor: '#111214',
      autoHideMenuBar: true,
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webviewTag: false,
        preload: '/app/out/preload/index.js',
        additionalArguments: ['--oria-computer-window'],
      },
    });
    expect(windowRegistryService.getById('computer')).toMatchObject({
      webContentsId: viewer.webContents.id,
      type: 'computer',
    });
    const url = new URL(viewer.loadURL.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('http://localhost:4188/');
    expect(url.hash).toBe('');
    expect([...url.searchParams.entries()]).toEqual([
      ['computer', '1'],
      ['mode', 'view'],
      ['lang', 'zh'],
      ['title', options.title],
    ]);
    expect(harness.main.send).toHaveBeenCalledExactlyOnceWith('sandbox:computer-window-state', {
      open: true,
    });

    for (const name of ['will-navigate', 'will-redirect']) {
      for (const target of [
        'file:///elsewhere',
        'https://example.com/',
        url.origin + '/?sessionId=a',
      ]) {
        const event = { preventDefault: vi.fn() };
        viewer.webContents.emit(name, event, target);
        expect(event.preventDefault).toHaveBeenCalledOnce();
      }
      const trusted = { preventDefault: vi.fn() };
      viewer.webContents.emit(name, trusted, url.href);
      expect(trusted.preventDefault).not.toHaveBeenCalled();
    }
    const [denyPopup] = viewer.webContents.setWindowOpenHandler.mock.calls[0];
    expect(denyPopup({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    const guest = { preventDefault: vi.fn() };
    viewer.webContents.emit('will-attach-webview', guest, {});
    expect(guest.preventDefault).toHaveBeenCalledOnce();
  });

  it('focuses the singleton, keeps the latest mode during load and clears ownership on native close', async () => {
    let finishLoad!: () => void;
    harness.load.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLoad = resolve;
      })
    );
    const opening = openComputerWindow(options);
    const [viewer] = harness.windows;
    const refocus = openComputerWindow({ ...options, takeover: true });
    expect(harness.windows).toHaveLength(1);
    expect(viewer.loadURL).toHaveBeenCalledOnce();
    expect(viewer.restore).toHaveBeenCalledOnce();
    expect(viewer.show).toHaveBeenCalledOnce();
    expect(viewer.focus).toHaveBeenCalledOnce();
    expect(viewer.webContents.send).not.toHaveBeenCalled();
    finishLoad();
    expect(await refocus).toEqual({ open: true, takeover: true });
    expect(viewer.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'sandbox:computer-window-mode',
      { takeover: true }
    );
    expect(await opening).toEqual({ open: true, takeover: true });
    expect(setComputerWindowMode(false)).toEqual({ open: true, takeover: false });
    expect(computerWindowStatus()).toEqual({ open: true, takeover: false });
    viewer.close();
    expect(computerWindowStatus()).toEqual({ open: false, takeover: false });
    expect(windowRegistryService.getById('computer')).toBeUndefined();
    expect(harness.main.send).toHaveBeenLastCalledWith('sandbox:computer-window-state', {
      open: false,
      hadTakeover: true,
      connected: false,
    });
    await openComputerWindow({ language: 'en', takeover: true });
    const url = new URL(harness.windows[1].loadURL.mock.calls[0][0]);
    expect(url.searchParams.get('title')).toBe('Computer');
    expect(url.searchParams.get('mode')).toBe('takeover');
    expect(harness.windows[1].webContents.id).not.toBe(viewer.webContents.id);
  });

  it('resolves an IPC close only after the native window has finished closing', async () => {
    await openComputerWindow(options);
    const [viewer] = harness.windows;
    viewer.close.mockImplementationOnce(() => {});
    const closing = closeComputerWindow();
    expect(computerWindowStatus()).toEqual({ open: true, takeover: false });
    viewer.destroy();
    expect(await closing).toEqual({ open: false, takeover: false });
    expect(windowRegistryService.getById('computer')).toBeUndefined();
  });

  it('closes the viewer on a plain platform close shortcut and leaves main registered', async () => {
    await openComputerWindow(options);
    const [viewer] = harness.windows;
    const chord = {
      key: 'W',
      type: 'keyDown',
      [process.platform === 'darwin' ? 'meta' : 'control']: true,
    };
    const event = { preventDefault: vi.fn() };
    viewer.webContents.emit('before-input-event', event, { ...chord, shift: true });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(viewer.close).not.toHaveBeenCalled();
    viewer.webContents.emit('before-input-event', event, chord);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(windowRegistryService.getById('main')?.webContentsId).toBe(7);
    expect(windowRegistryService.getById('computer')).toBeUndefined();
  });

  it('reports connected takeover only when the tunnel and viewer agree and resets between windows', async () => {
    const status = vi.spyOn(companionScreenManager, 'status').mockReturnValue({
      state: 'connected',
      host: 'companion',
      remoteOs: 'linux',
      wsUrl: 'ws://127.0.0.1:5900',
      vncPassword: null,
    });
    try {
      for (const connected of [false, true]) {
        await openComputerWindow({ takeover: true });
        setComputerWindowConnection(connected);
        await closeComputerWindow();
        expect(harness.main.send).toHaveBeenLastCalledWith('sandbox:computer-window-state', {
          open: false,
          hadTakeover: true,
          connected,
        });
      }
      await openComputerWindow({ takeover: true });
      setComputerWindowConnection(true);
      status.mockReturnValue({ state: 'disconnected' });
      await closeComputerWindow();
      expect(harness.main.send).toHaveBeenLastCalledWith('sandbox:computer-window-state', {
        open: false,
        hadTakeover: true,
        connected: false,
      });
    } finally {
      status.mockRestore();
    }
  });

  it('releases a failed first load and can retry without leaking the original error or state', async () => {
    harness.load.mockRejectedValueOnce(new Error('sensitive URL'));
    await expect(openComputerWindow(options)).rejects.toThrow(
      /^Could not open the computer window\.$/
    );
    expect(computerWindowStatus()).toEqual({ open: false, takeover: false });
    expect(harness.main.send.mock.calls).toEqual([
      ['sandbox:computer-window-state', { open: true }],
      ['sandbox:computer-window-state', { open: false }],
    ]);
    expect(windowRegistryService.getById('computer')).toBeUndefined();
    await expect(openComputerWindow(options)).resolves.toEqual({ open: true, takeover: false });
  });
});

it('limits the viewer preload and returns removable event subscriptions without the raw IPC event', async () => {
  const ipc = Object.assign(new EventEmitter(), { invoke: vi.fn() });
  const viewer = createComputerWindowApi(ipc as never);
  expect(Object.keys(viewer).sort()).toEqual([
    'companionScreenClearCredential',
    'companionScreenConnect',
    'companionScreenSaveCredential',
    'companionScreenStatus',
    'computerWindowClose',
    'computerWindowSetConnection',
    'computerWindowSetMode',
    'computerWindowStatus',
    'onComputerWindowMode',
  ]);
  const main = createSandboxApi(ipc as never);
  await main.computerWindowOpen(options);
  await viewer.computerWindowStatus();
  await viewer.computerWindowSetConnection(true);
  await viewer.computerWindowSetMode({ takeover: true });
  const endpoint = { host: 'desktop.example.invalid' };
  const credential = { ...endpoint, password: 'fixture', remember: true };
  await viewer.companionScreenConnect(endpoint);
  await viewer.companionScreenSaveCredential(credential);
  await viewer.companionScreenClearCredential(endpoint);
  await viewer.companionScreenStatus();
  await viewer.computerWindowClose();
  expect(ipc.invoke.mock.calls).toEqual([
    ['sandbox:computer-window-open', options],
    ['sandbox:computer-window-status'],
    ['sandbox:computer-window-set-connection', true],
    ['sandbox:computer-window-set-mode', { takeover: true }],
    ['sandbox:companion-screen-connect', endpoint],
    ['sandbox:companion-screen-save-credential', credential],
    ['sandbox:companion-screen-clear-credential', endpoint],
    ['sandbox:companion-screen-status'],
    ['sandbox:computer-window-close'],
  ]);
  const onState = vi.fn();
  const onMode = vi.fn();
  const offState = main.onComputerWindowState(onState);
  const offMode = viewer.onComputerWindowMode(onMode);
  for (let turn = 0; turn < 2; turn++) {
    ipc.emit('sandbox:computer-window-state', { sender: ipc }, { open: true });
    ipc.emit('sandbox:computer-window-mode', { sender: ipc }, { takeover: false });
    offState();
    offMode();
  }
  expect(onState).toHaveBeenCalledExactlyOnceWith({ open: true });
  expect(onMode).toHaveBeenCalledExactlyOnceWith({ takeover: false });
});

it('selects the restricted bridge from the native preload argument at the actual entry point', async () => {
  const argv = process.argv;
  try {
    process.argv = [...argv, '--oria-computer-window'];
    await import('@electron/preload');
    expect(harness.expose).toHaveBeenCalledExactlyOnceWith('electronAPI', {
      sandbox: {
        companionScreenClearCredential: expect.any(Function),
        companionScreenConnect: expect.any(Function),
        companionScreenSaveCredential: expect.any(Function),
        companionScreenStatus: expect.any(Function),
        computerWindowClose: expect.any(Function),
        computerWindowStatus: expect.any(Function),
        computerWindowSetConnection: expect.any(Function),
        computerWindowSetMode: expect.any(Function),
        onComputerWindowMode: expect.any(Function),
      },
    });
  } finally {
    process.argv = argv;
  }
});
