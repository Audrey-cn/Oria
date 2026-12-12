import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfigFromFile, resolveConfig as resolveElectronConfig } from 'electron-vite';
import { build as viteBuild } from 'vite';

const electronHarness = vi.hoisted(() => ({
  loadURL: vi.fn(),
  loadFile: vi.fn(),
  close: vi.fn(),
  openExternal: vi.fn(),
  windowListeners: new Map<string, (...args: unknown[]) => void>(),
  webContents: {
    id: 73,
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  },
}));

const registryHarness = vi.hoisted(() => ({
  dispose: vi.fn(),
  register: vi.fn(() => ({ id: 'quick', generation: 1, dispose: registryHarness.dispose })),
  unregister: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getAppPath: vi.fn(() => '/tmp/newcc-app') },
  BrowserWindow: class MockBrowserWindow {
    readonly webContents = electronHarness.webContents;

    constructor(_options: unknown) {}

    loadURL = electronHarness.loadURL;
    loadFile = electronHarness.loadFile;
    close = electronHarness.close;
    isDestroyed = vi.fn(() => false);
    isVisible = vi.fn(() => false);
    hide = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    setPosition = vi.fn();
    on = vi.fn((eventName: string, listener: (...args: unknown[]) => void) => {
      electronHarness.windowListeners.set(eventName, listener);
    });
  },
  globalShortcut: {
    register: vi.fn(),
    unregister: vi.fn(),
  },
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 10, y: 20 })),
    getDisplayNearestPoint: vi.fn(() => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
    })),
  },
  shell: {
    openExternal: electronHarness.openExternal,
  },
}));

vi.mock('../../electron/app/environment', () => ({
  isDevelopment: true,
  rendererDevUrl: 'http://127.0.0.1:6123',
}));

vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: registryHarness,
}));

import { createQuickApi } from '../../electron/preload-api/quick';
import { globalShortcut } from 'electron';
import {
  closeQuickWindow,
  toggleQuickWindow,
  registerQuickWindowShortcut,
  unregisterQuickWindowShortcut,
} from '../../electron/modules/quick-window/window';

const repoRoot = path.resolve(__dirname, '../..');

function createIpcRendererHarness() {
  const listeners = new Map<string, (event: unknown, data: unknown) => void>();
  const invoke = vi.fn(async (channel: string) => `${channel}:ok`);
  const send = vi.fn();
  const on = vi.fn((channel: string, listener: (event: unknown, data: unknown) => void) => {
    listeners.set(channel, listener);
  });
  const removeListener = vi.fn(
    (channel: string, listener: (event: unknown, data: unknown) => void) => {
      if (listeners.get(channel) === listener) listeners.delete(channel);
    }
  );

  return {
    ipcRenderer: { invoke, send, on, removeListener },
    invoke,
    send,
    listeners,
    removeListener,
  };
}

describe('Quick Window renderer artifact contract', () => {
  it('declares both application HTML documents as renderer build inputs', async () => {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'test' },
      path.join(repoRoot, 'electron.vite.config.ts'),
      repoRoot
    );
    const input = loaded.config.renderer?.build?.rolldownOptions?.input;

    expect(input).toMatchObject({
      index: path.join(repoRoot, 'index.html'),
      quick: path.join(repoRoot, 'quick.html'),
    });
  });
});

describe('sandbox preload artifact contract', () => {
  it('checks main preload imports and runs the built Quick Entry bridge with only electron', async () => {
    const outputRoot = await mkdtemp(path.join(tmpdir(), 'newcc-preload-contract-'));
    // electron-vite's resolveConfig mutates NODE_ENV (set to 'development');
    // capture it so the test can restore it and avoid leaking the mutation
    // into later test files sharing the same vmThreads worker.
    const originalNodeEnv = process.env.NODE_ENV;

    try {
      const resolved = await resolveElectronConfig(
        {
          root: repoRoot,
          configFile: path.join(repoRoot, 'electron.vite.config.ts'),
          build: { outDir: outputRoot },
          logLevel: 'silent',
        },
        'build'
      );
      const preloadConfig = resolved.config?.preload;
      expect(preloadConfig).toBeDefined();
      await viteBuild({ ...preloadConfig, configFile: false, logLevel: 'silent' });

      const preloadOutput = path.join(outputRoot, 'preload');
      const main = await readFile(path.join(preloadOutput, 'index.js'), 'utf8');
      const mainDependencies = Array.from(
        main.matchAll(/(?:require\(|from\s+|import\s*)["'](\.[^"']+)["']/g),
        (match) => match[1]
      );
      expect(mainDependencies.length).toBeLessThanOrEqual(1);
      expect(mainDependencies.every((dep) => dep.includes('ipc-channels'))).toBe(true);

      const quick = await readFile(path.join(preloadOutput, 'quick-preload.js'), 'utf8');
      const { ipcRenderer, invoke, listeners } = createIpcRendererHarness();
      const exposeInMainWorld = vi.fn();
      const sandbox = {
        require(id: string) {
          if (id !== 'electron') throw new Error(`Unexpected sandbox preload import: ${id}`);
          return { contextBridge: { exposeInMainWorld }, ipcRenderer };
        },
      };
      runInNewContext(quick, { ...sandbox, process: { argv: [] } });
      expect(exposeInMainWorld).toHaveBeenCalledWith('electronAPI', expect.any(Object));
      const [, api] = exposeInMainWorld.mock.calls[0];
      await expect(api.ping()).resolves.toBe('ping:ok');
      expect(api.companion).toBeUndefined();

      runInNewContext(quick, { ...sandbox, process: { argv: ['--oria-desktop-companion'] } });
      const [, companionApi] = exposeInMainWorld.mock.calls[1];
      expect(companionApi.companion.surface).toBe('companion');
      await expect(companionApi.companion.getMissionState()).resolves.toBe(
        'companion:get-mission-state:ok'
      );
      listeners.get('companion:trigger-screen-lookup')!(undefined, undefined);
      const triggered = vi.fn();
      const unsubscribe = companionApi.companion.onTriggerScreenLookup(triggered);
      expect(triggered).toHaveBeenCalledOnce();
      unsubscribe();

      const position = { x: -40, y: 75 };
      const message = { message: 'What is this?', imageTitle: 'Editor' };
      await companionApi.companion.movePosition(position);
      await companionApi.companion.showContextMenu();
      await companionApi.companion.getLayoutState();
      await companionApi.companion.sendQuickMessageWithContext(message);
      expect(invoke).toHaveBeenCalledWith('companion:move-position', position);
      expect(invoke).toHaveBeenCalledWith('companion:show-context-menu');
      expect(invoke).toHaveBeenCalledWith('companion:get-layout-state');
      expect(invoke).toHaveBeenCalledWith('companion:send-quick-message', message);
      const onLayout = vi.fn();
      const disposeLayout = companionApi.companion.onLayoutState(onLayout);
      const layout = {
        dock: { edge: 'right', yRatio: 0.78 },
        expanded: true,
        verticalAlign: 'up',
        orbOffsetY: 384,
      };
      listeners.get('companion:layout-state')?.({}, layout);
      expect(onLayout).toHaveBeenCalledWith(layout);
      disposeLayout();
      expect(listeners.has('companion:layout-state')).toBe(false);
    } finally {
      // Restore NODE_ENV before any async cleanup so the env mutation cannot
      // leak to later test files even if the rm below throws.
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
      await rm(outputRoot, { recursive: true, force: true });
    }
  });
});

describe('Quick Window preload behavior', () => {
  it('exposes the Quick Window commands through their registered IPC channels', async () => {
    const harness = createIpcRendererHarness();
    const api = createQuickApi(harness.ipcRenderer as never);

    await expect(api.sendQuickMessage('hello')).resolves.toBe('quick:send-message:ok');
    api.toggleQuickWindow();

    expect(harness.invoke).toHaveBeenCalledWith('quick:send-message', 'hello');
    expect(harness.send).toHaveBeenCalledWith('toggle:quick-window');
  });

  it('forwards agent lifecycle events and removes the exact subscribed listeners', () => {
    const harness = createIpcRendererHarness();
    const api = createQuickApi(harness.ipcRenderer as never);
    const onDelta = vi.fn();
    const onFinish = vi.fn();
    const onError = vi.fn();

    const unsubscribe = [
      api.agent.onDelta(onDelta),
      api.agent.onFinish(onFinish),
      api.agent.onError(onError),
    ];
    const delta = { sessionId: 'quick', delta: 'A', accumulated: 'A' };
    const finish = { sessionId: 'quick', content: 'Answer' };
    const error = { sessionId: 'quick', error: 'Failed' };

    harness.listeners.get('agent:delta')?.({}, delta);
    harness.listeners.get('agent:finish')?.({}, finish);
    harness.listeners.get('agent:error')?.({}, error);

    expect(onDelta).toHaveBeenCalledWith(delta);
    expect(onFinish).toHaveBeenCalledWith(finish);
    expect(onError).toHaveBeenCalledWith(error);

    unsubscribe.forEach((dispose) => dispose());
    expect(harness.removeListener).toHaveBeenCalledTimes(3);
    expect(harness.listeners.size).toBe(0);
  });
});

describe('Quick Window runtime behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    electronHarness.windowListeners.clear();
    electronHarness.webContents.on.mockImplementation(
      (eventName: string, listener: (...args: unknown[]) => void) => {
        electronHarness.windowListeners.set(eventName, listener);
      }
    );
  });

  afterEach(() => {
    closeQuickWindow();
  });

  it('only releases a shortcut that this process actually registered', () => {
    vi.stubEnv('ORIA_E2E', '1');
    try {
      registerQuickWindowShortcut();
      unregisterQuickWindowShortcut();
      expect(globalShortcut.register).not.toHaveBeenCalled();
      expect(globalShortcut.unregister).not.toHaveBeenCalled();
      vi.stubEnv('ORIA_E2E', '0');
      vi.mocked(globalShortcut.register).mockReturnValueOnce(false).mockReturnValueOnce(true);
      expect(registerQuickWindowShortcut()).toBeNull();
      unregisterQuickWindowShortcut();
      expect(globalShortcut.unregister).not.toHaveBeenCalled();
      const label = process.platform === 'darwin' ? '⌥ Space' : 'Alt + Space';
      expect(registerQuickWindowShortcut()).toBe(label);
      expect(registerQuickWindowShortcut()).toBe(label);
      expect(globalShortcut.register).toHaveBeenCalledTimes(2);
      unregisterQuickWindowShortcut();
      expect(globalShortcut.unregister).toHaveBeenCalledExactlyOnceWith('Alt+Space');
    } finally {
      vi.unstubAllEnvs();
      unregisterQuickWindowShortcut();
    }
  });

  it('keeps the tray entry usable when the OS rejects shortcut registration', () => {
    vi.stubEnv('ORIA_E2E', '0');
    try {
      vi.mocked(globalShortcut.register).mockImplementationOnce(() => {
        throw new Error('Reserved shortcut');
      });
      expect(registerQuickWindowShortcut()).toBeNull();
      unregisterQuickWindowShortcut();
      expect(globalShortcut.unregister).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('loads quick.html from the renderer URL selected by electron-vite', () => {
    toggleQuickWindow();

    expect(electronHarness.loadURL).toHaveBeenCalledWith('http://127.0.0.1:6123/quick.html');
  });

  it('uses the shared URL policy for navigation, redirects, and window.open', () => {
    toggleQuickWindow();

    expect(electronHarness.windowListeners.has('will-navigate')).toBe(true);
    expect(electronHarness.windowListeners.has('will-redirect')).toBe(true);

    const trustedEvent = { preventDefault: vi.fn() };
    electronHarness.windowListeners.get('will-navigate')?.(
      trustedEvent,
      'http://127.0.0.1:6123/quick.html?draft=1#composer'
    );
    expect(trustedEvent.preventDefault).not.toHaveBeenCalled();

    const spoofedLocalhostEvent = { preventDefault: vi.fn() };
    electronHarness.windowListeners.get('will-navigate')?.(
      spoofedLocalhostEvent,
      'http://localhost.attacker.example/quick.html'
    );
    expect(spoofedLocalhostEvent.preventDefault).toHaveBeenCalledOnce();
    expect(electronHarness.openExternal).toHaveBeenCalledWith(
      'http://localhost.attacker.example/quick.html'
    );

    const fileRedirectEvent = { preventDefault: vi.fn() };
    electronHarness.windowListeners.get('will-redirect')?.(fileRedirectEvent, 'file:///etc/passwd');
    expect(fileRedirectEvent.preventDefault).toHaveBeenCalledOnce();
    expect(electronHarness.openExternal).not.toHaveBeenCalledWith('file:///etc/passwd');

    const handler = electronHarness.webContents.setWindowOpenHandler.mock.calls[0][0] as (details: {
      url: string;
    }) => { action: 'allow' | 'deny' };

    expect(handler({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    expect(electronHarness.openExternal).not.toHaveBeenCalledWith('javascript:alert(1)');
    expect(electronHarness.openExternal).not.toHaveBeenCalledWith('file:///etc/passwd');
  });

  it('routes only the quick session events to the Quick Window lifetime', () => {
    toggleQuickWindow();

    expect(registryHarness.register).toHaveBeenCalledWith('quick', 73, 'quick', 'quick');

    electronHarness.windowListeners.get('closed')?.();
    expect(registryHarness.dispose).toHaveBeenCalledOnce();
    expect(registryHarness.unregister).not.toHaveBeenCalled();
  });
});
