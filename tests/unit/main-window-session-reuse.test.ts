import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const windowHarness = vi.hoisted(() => ({
  instances: [] as Array<{
    options: { icon?: string };
    webContents: { id: number; on: ReturnType<typeof vi.fn> };
    loadURL: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    isMinimized: ReturnType<typeof vi.fn>;
  }>,
  nextWebContentsId: 100,
  appReady: false,
  appPath: '/tmp/newcc-app',
  packaged: false,
}));

const registryHarness = vi.hoisted(() => ({
  register: vi.fn(() => ({ id: 'registration', generation: 1, dispose: vi.fn() })),
}));

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => windowHarness.appPath),
    get isPackaged() {
      return windowHarness.packaged;
    },
    isReady: vi.fn(() => windowHarness.appReady),
  },
  BrowserWindow: class MockBrowserWindow {
    readonly webContents = {
      id: windowHarness.nextWebContentsId++,
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn(),
      isLoadingMainFrame: vi.fn(() => false),
      setWindowOpenHandler: vi.fn(),
      openDevTools: vi.fn(),
    };
    readonly show = vi.fn();
    readonly focus = vi.fn();
    readonly restore = vi.fn();
    readonly isMinimized = vi.fn(() => true);
    readonly setMenuBarVisibility = vi.fn();
    readonly loadURL = vi.fn(async () => undefined);
    readonly on = vi.fn();
    readonly isDestroyed = vi.fn(() => false);

    constructor(readonly options: { icon?: string }) {
      windowHarness.instances.push(this);
    }
  },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({ workAreaSize: { width: 1680, height: 1050 } })),
  },
  shell: { openExternal: vi.fn() },
}));

vi.mock('@electron/modules/agent-bridge', () => ({
  agentBridgeService: { setStreamingWindow: vi.fn() },
}));
vi.mock('@electron/modules/window-state', () => ({
  applyWindowState: vi.fn(),
  trackWindowState: vi.fn(),
}));
vi.mock('@electron/modules/terminal', () => ({
  terminalService: { setWindow: vi.fn() },
}));
vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: { setWindow: vi.fn() },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: registryHarness,
}));
vi.mock('@electron/app/environment', () => ({
  isDevelopment: true,
  rendererDevUrl: 'http://127.0.0.1:4188',
}));
vi.mock('@electron/app/url-validator', () => ({
  attachAppWindowNavigationGuards: vi.fn(),
}));

describe('thread window session ownership', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    windowHarness.instances = [];
    windowHarness.nextWebContentsId = 100;
    windowHarness.appReady = false;
    windowHarness.appPath = '/tmp/newcc-app';
    windowHarness.packaged = false;
  });

  it.each([
    ['linux', 'appimage', true],
    ['linux', 'development', true],
    ['linux', 'out/main', true],
    ['linux', 'missing', false],
    ['darwin', 'appimage', false],
    ['win32', 'appimage', false],
  ] as const)('chooses the taskbar icon for %s / %s', async (platform, layout, expected) => {
    const root = mkdtempSync(join(tmpdir(), 'oria-window-icon-'));
    try {
      const resourcesPath = join(root, 'resources');
      windowHarness.packaged = layout === 'appimage' || layout === 'missing';
      windowHarness.appPath = windowHarness.packaged
        ? join(resourcesPath, 'app.asar')
        : join(root, layout === 'out/main' ? layout : '.');
      const icon = windowHarness.packaged ? join(root, 'oria.png') : join(root, 'build/icon.png');
      mkdirSync(join(root, 'build'));
      if (layout !== 'missing') writeFileSync(icon, 'test fixture');
      vi.stubGlobal(
        'process',
        Object.create(process, {
          platform: { value: platform },
          resourcesPath: { value: resourcesPath },
        })
      );
      const { createMainWindow, createThreadWindow } = await import('@electron/app/main-window');
      createMainWindow();
      createThreadWindow('icon-session');
      expect(windowHarness.instances).toHaveLength(2);
      for (const { options } of windowHarness.instances) {
        if (expected) expect(options.icon).toBe(icon);
        else expect(options).not.toHaveProperty('icon');
      }
    } finally {
      vi.unstubAllGlobals();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('guards compat webview attachments before loading either chat window', async () => {
    const { setSandboxMode } = await import('@electron/shared/sandbox-mode');
    setSandboxMode('compat');
    const { createMainWindow, createThreadWindow } = await import('@electron/app/main-window');
    createMainWindow();
    createThreadWindow('guarded-session');

    expect(windowHarness.instances).toHaveLength(2);
    for (const window of windowHarness.instances) {
      const { mock } = window.webContents.on;
      const guardIndex = mock.calls.findIndex(([event]) => event === 'will-attach-webview');
      expect(guardIndex).toBeGreaterThanOrEqual(0);
      expect(mock.invocationCallOrder[guardIndex]).toBeLessThan(
        window.loadURL.mock.invocationCallOrder[0]
      );
    }
  });

  it('reuses and focuses the existing window for the same session', async () => {
    const { createThreadWindow } = await import('@electron/app/main-window');

    const first = createThreadWindow('session-a');
    const second = createThreadWindow('session-a');

    expect(second).toBe(first);
    expect(windowHarness.instances).toHaveLength(1);
    expect(windowHarness.instances[0]?.show).toHaveBeenCalledOnce();
    expect(windowHarness.instances[0]?.focus).toHaveBeenCalledOnce();
    expect(registryHarness.register).toHaveBeenCalledTimes(1);
  });

  it('restores, shows, and focuses the existing primary window for a second instance', async () => {
    const { createMainWindow, restorePrimaryWindow, markMainWindowLifecycleReady } =
      await import('@electron/app/main-window');
    windowHarness.appReady = true;
    markMainWindowLifecycleReady();
    const primary = createMainWindow();

    const restored = restorePrimaryWindow();

    expect(restored).toBe(primary);
    expect(windowHarness.instances).toHaveLength(1);
    expect(windowHarness.instances[0]?.restore).toHaveBeenCalledOnce();
    expect(windowHarness.instances[0]?.show).toHaveBeenCalledOnce();
    expect(windowHarness.instances[0]?.focus).toHaveBeenCalledOnce();
  });

  it('switches the existing primary window to Bot Studio without reloading it', async () => {
    const { createMainWindow, restorePrimaryWindow, markMainWindowLifecycleReady } =
      await import('@electron/app/main-window');
    windowHarness.appReady = true;
    markMainWindowLifecycleReady();
    const primary = createMainWindow();
    const navigation = { kind: 'switch-mode', mode: 'bots' } as const;

    expect(restorePrimaryWindow(navigation)).toBe(primary);

    expect(primary.webContents.send).toHaveBeenCalledWith('notifications:navigate', navigation);
    expect(primary.loadURL).toHaveBeenCalledOnce();
  });

  it('delivers the Bot Studio request after a newly created main window loads', async () => {
    const { restorePrimaryWindow, markMainWindowLifecycleReady } =
      await import('@electron/app/main-window');
    expect(restorePrimaryWindow()).toBeUndefined();
    windowHarness.appReady = true;
    expect(restorePrimaryWindow()).toBeUndefined();
    markMainWindowLifecycleReady();
    const navigation = { kind: 'switch-mode', mode: 'bots' } as const;
    const primary = restorePrimaryWindow(navigation);
    const contents = windowHarness.instances[0]!.webContents;

    if (!primary) throw new Error('Expected ready primary window');
    expect(primary.webContents.send).not.toHaveBeenCalled();
    contents.once.mock.calls.find(([event]) => event === 'did-finish-load')?.[1]();
    expect(primary.webContents.send).toHaveBeenCalledWith('notifications:navigate', navigation);
  });

  it('navigates only the primary window to a trusted session URL and focuses it', async () => {
    const { createMainWindow, navigateMainWindowToSession } =
      await import('@electron/app/main-window');
    const primary = createMainWindow();

    await navigateMainWindowToSession('会话 1');

    expect(primary.loadURL).toHaveBeenLastCalledWith(
      'http://127.0.0.1:4188/?sessionId=%E4%BC%9A%E8%AF%9D+1'
    );
    expect(windowHarness.instances).toHaveLength(1);
    expect(primary.restore).toHaveBeenCalledOnce();
    expect(primary.show).toHaveBeenCalledOnce();
    expect(primary.focus).toHaveBeenCalledOnce();
  });

  it('queues cold-start navigation until the normal lifecycle creates the primary window', async () => {
    const { createMainWindow, navigateMainWindowToSession } =
      await import('@electron/app/main-window');

    await navigateMainWindowToSession('cold-session');
    expect(windowHarness.instances).toHaveLength(0);

    const primary = createMainWindow();
    expect(windowHarness.instances).toHaveLength(1);
    expect(primary.loadURL).toHaveBeenCalledWith('http://127.0.0.1:4188/?sessionId=cold-session');
  });

  it('recreates the primary window for a trusted URL after lifecycle startup', async () => {
    const { markMainWindowLifecycleReady, navigateMainWindowToSession } =
      await import('@electron/app/main-window');
    windowHarness.appReady = true;
    markMainWindowLifecycleReady();

    await navigateMainWindowToSession('reopen-session');

    expect(windowHarness.instances).toHaveLength(1);
    expect(windowHarness.instances[0]?.loadURL).toHaveBeenCalledWith(
      'http://127.0.0.1:4188/?sessionId=reopen-session'
    );
  });
});
