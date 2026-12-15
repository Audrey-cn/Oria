import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreRightPanelWidth } from '../../src/modules/oria-shell/hooks/useOriaCoreRightPanel';
import {
  clampRightPanelWidth,
  DEFAULT_RIGHT_PANEL_WIDTH,
  MAX_RIGHT_PANEL_RATIO,
  MIN_RIGHT_PANEL_WIDTH,
} from '../../src/modules/oria-shell/layout/rightPanelLayout';
import { ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

const browserHarness = vi.hoisted(() => ({
  launch: vi.fn(),
  connectOverCDP: vi.fn(),
  startComputerUse: vi.fn(),
  stopComputerUse: vi.fn(),
  window: null as unknown,
  userData: undefined as string | undefined,
  nonMainOwnerIds: new Set<number>(),
}));

vi.mock('playwright', () => ({
  chromium: {
    executablePath: () => '/wave4a-missing-playwright-chromium',
    launch: browserHarness.launch,
    connectOverCDP: browserHarness.connectOverCDP,
  },
}));
vi.mock('../../electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  },
}));
vi.mock('../../electron/modules/computer-use/service', () => ({
  startComputerUse: browserHarness.startComputerUse,
  stopComputerUse: browserHarness.stopComputerUse,
  updateScreenshot: vi.fn(),
}));
vi.mock('../../electron/modules/browser/readiness', () => ({
  checkBrowserReadiness: vi.fn(async () => ({
    playwrightAvailable: true,
    chromiumAvailable: false,
    cuaDriverHealthy: false,
    summary: 'fixture',
  })),
}));
vi.mock('electron', () => {
  const BrowserWindow = { getFocusedWindow: () => browserHarness.window };
  const app = {
    getPath: () => {
      if (!browserHarness.userData) throw new Error('No store for this test.');
      return browserHarness.userData;
    },
  };
  return { app, BrowserWindow, default: { BrowserWindow } };
});
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) =>
      browserHarness.nonMainOwnerIds.has(id) ? { type: 'thread' } : { type: 'main' },
  },
}));

const roots: string[] = [];

afterEach(async () => {
  cleanup();
  localStorage.removeItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  browserHarness.userData = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function nativeTarget(ownerId = 4440) {
  let attached = false;
  let current = true;
  let url = 'https://example.com/';
  const debuggerApi = {
    isAttached: vi.fn(() => attached),
    attach: vi.fn(() => {
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
    }),
    on: vi.fn(),
    off: vi.fn(),
    sendCommand: vi.fn(async (method: string) => {
      if (method === 'Runtime.evaluate')
        return { result: { value: { x: 20, y: 30, width: 40, height: 20 } } };
      return {};
    }),
  };
  const owner = { id: ownerId, isDestroyed: () => false, send: vi.fn() };
  const target = {
    tabId: 'native-test-tab',
    owner,
    isCurrent: () => current,
    webContents: {
      id: 444,
      isDestroyed: () => false,
      getURL: () => url,
      getTitle: () => 'Native page',
      // Ordinary WebContentsView construction keeps Electron's "window" type.
      getType: () => 'window',
      loadURL: vi.fn(async (next: string) => {
        url = next;
      }),
      close: vi.fn(),
      debugger: debuggerApi,
    },
  };
  return {
    target,
    debuggerApi,
    owner,
    expire: () => {
      current = false;
    },
  };
}

describe('Wave 4A browser routing and built-in debugger bridge', () => {
  beforeEach(() => {
    browserHarness.window = null;
    browserHarness.nonMainOwnerIds.clear();
    browserHarness.launch.mockReset();
    browserHarness.connectOverCDP.mockReset();
    vi.stubEnv('NEW_CC_BROWSER_TIER', 'builtin');
    vi.stubEnv('NEW_CC_ALLOW_PLAYWRIGHT_AUTO_DOWNLOAD', '0');
    vi.stubEnv('NEW_CC_SYSTEM_CDP_ENDPOINT', '');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }))
    );
  });

  it('selects the sole visible native view through public Electron APIs and fences replacement', async () => {
    const { resolveFocusedBuiltinBrowserTarget } =
      await import('../../electron/modules/browser/builtin-target');
    const fixture = nativeTarget();
    const nativeView = {
      webContents: fixture.target.webContents,
      getVisible: () => true,
      getBounds: () => ({ x: 0, y: 0, width: 500, height: 600 }),
      setVisible: vi.fn(),
      children: [],
    };
    const container = {
      getVisible: () => true,
      getBounds: () => ({ x: 0, y: 0, width: 500, height: 600 }),
      children: [nativeView],
    };
    const windowDouble = {
      isDestroyed: () => false,
      webContents: fixture.owner,
      contentView: { children: [container] },
    };
    browserHarness.window = windowDouble;
    const target = await resolveFocusedBuiltinBrowserTarget();
    expect(target?.webContents).toBe(fixture.target.webContents);
    expect(target?.isCurrent?.()).toBe(true);
    container.children = [];
    expect(target?.isCurrent?.()).toBe(false);
  });

  it('refuses to choose between multiple visible native views', async () => {
    const { resolveFocusedBuiltinBrowserTarget } =
      await import('../../electron/modules/browser/builtin-target');
    const fixture = nativeTarget();
    const view = {
      webContents: fixture.target.webContents,
      getVisible: () => true,
      getBounds: () => ({ width: 500, height: 600 }),
      children: [],
    };
    browserHarness.window = {
      isDestroyed: () => false,
      webContents: fixture.owner,
      contentView: {
        children: [view, { ...view, webContents: { ...fixture.target.webContents, id: 445 } }],
      },
    };
    expect(await resolveFocusedBuiltinBrowserTarget()).toBeNull();
  });

  it('uses local system CDP when selected and closes only its automation page', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const page = { on: vi.fn(), close: vi.fn(async () => undefined) };
    const userPage = { close: vi.fn() };
    const session = {
      send: vi.fn(async () => ({})),
      detach: vi.fn(async () => undefined),
      on: vi.fn(),
    };
    const context = {
      newPage: vi.fn(async () => page),
      pages: () => [userPage, page],
      newCDPSession: vi.fn(async () => session),
      close: vi.fn(),
    };
    const browser = { contexts: () => [context], close: vi.fn(async () => undefined) };
    browserHarness.connectOverCDP.mockResolvedValue(browser);
    const client = new CDPClient({
      policy: { tier: 'system-cdp', systemCdpEndpoint: 'http://127.0.0.1:9222' },
    });
    await client.connect();
    expect(client.getActiveTier()).toBe('system-cdp');
    expect(browserHarness.connectOverCDP).toHaveBeenCalledWith('http://127.0.0.1:9222/');
    expect(browserHarness.launch).not.toHaveBeenCalled();
    await client.disconnect();
    expect(page.close).toHaveBeenCalledOnce();
    expect(context.close).not.toHaveBeenCalled();
    expect(userPage.close).not.toHaveBeenCalled();
  });

  it('pairs cursor events for each AI action, including failure, without exposing typed text', async () => {
    const { browserRuntimeService: service } =
      await import('../../electron/modules/browser/service');
    const { buildBrowserAgentTools } = await import('../../electron/modules/browser/browser-tools');
    const fixture = nativeTarget();
    service.configure({ resolveBuiltinTarget: async () => fixture.target as never });
    const tools = buildBrowserAgentTools();
    try {
      for (const [name, input, action] of [
        ['browser_navigate', { url: 'https://example.com/next' }, 'navigate'],
        ['browser_click', { selector: '#submit' }, 'click'],
        ['browser_type', { selector: '#input', text: 'never-log-secret' }, 'type'],
        ['browser_scroll', { direction: 'down', pixels: 80 }, 'scroll'],
      ] as const) {
        fixture.owner.send.mockClear();
        const tool = tools.find((candidate) => candidate.name === name)!;
        await tool.execute(input as never, {} as never);
        const events = fixture.owner.send.mock.calls
          .filter(([channel]) => channel === 'browser:action-cursor')
          .map(([, payload]) => payload);
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({ tabId: 'native-test-tab', action, active: true });
        expect(events[1]).toMatchObject({ tabId: 'native-test-tab', action, active: false });
        expect(events[0]).toEqual(
          expect.objectContaining({
            x: expect.any(Number),
            y: expect.any(Number),
            label: expect.any(String),
            url: expect.any(String),
          })
        );
        expect(JSON.stringify(events)).not.toContain('never-log-secret');
      }
      fixture.owner.send.mockClear();
      await expect(
        service.runCursorAction('click', 'failed click', async () => {
          throw new Error('test failure');
        })
      ).rejects.toThrow('test failure');
      expect(fixture.owner.send.mock.calls.map(([, payload]) => payload.active)).toEqual([
        true,
        false,
      ]);
    } finally {
      await service.close();
    }
  });

  it('keeps the shared active-tab URL out of a non-main owner while its cursor still lands', async () => {
    const { browserRuntimeService: service } =
      await import('../../electron/modules/browser/service');
    const fixture = nativeTarget(4442);
    browserHarness.nonMainOwnerIds.add(4442);
    // The page this cursor tracks is the shared automation session's active tab.
    await fixture.target.webContents.loadURL('https://shared.example/SHARED-SECRET-7788');
    service.configure({ resolveBuiltinTarget: async () => fixture.target as never });
    try {
      // The production wiring is runAgentAction -> runCursorAction.
      await service.runAgentAction('browser_click', () =>
        service.runCursorAction('click', 'shared cursor', async () => undefined)
      );
      const events = fixture.owner.send.mock.calls.map(([, payload]) => payload);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ action: 'click', active: true });
      expect(events[1]).toMatchObject({ action: 'click', active: false });
      // Negative control: without the per-recipient strip both events carry the
      // shared active-tab URL, so these fail.
      for (const event of events) {
        expect(event.url).toBeFalsy();
        expect(JSON.stringify(event)).not.toContain('SHARED-SECRET-7788');
      }
    } finally {
      await service.close();
    }
  });

  it('still hands the shared active-tab URL to a main-window owner', async () => {
    const { browserRuntimeService: service } =
      await import('../../electron/modules/browser/service');
    const fixture = nativeTarget();
    await fixture.target.webContents.loadURL('https://shared.example/SHARED-SECRET-7788');
    service.configure({ resolveBuiltinTarget: async () => fixture.target as never });
    try {
      // The production wiring is runAgentAction -> runCursorAction.
      await service.runAgentAction('browser_click', () =>
        service.runCursorAction('click', 'shared cursor', async () => undefined)
      );
      const events = fixture.owner.send.mock.calls.map(([, payload]) => payload);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        action: 'click',
        active: true,
        url: 'https://shared.example/SHARED-SECRET-7788',
      });
    } finally {
      await service.close();
    }
  });

  it('defaults to the built-in tier and forbids automatic Playwright fallback', async () => {
    const { resolveBrowserPolicy } = await import('../../electron/modules/browser/policy');
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    expect(resolveBrowserPolicy()).toEqual({ tier: 'builtin', allowPlaywrightAutoDownload: false });
    const client = new CDPClient({ resolveBuiltinTarget: async () => null });
    await expect(client.connect()).rejects.toThrow(/explicit opt-in/i);
    expect(browserHarness.launch).not.toHaveBeenCalled();
    expect(browserHarness.connectOverCDP).not.toHaveBeenCalled();
  });

  it('persists the browser preference and applies it on the next runtime connection', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-browser-policy-'));
    roots.push(root);
    browserHarness.userData = root;
    const { browserRuntimeService: service } =
      await import('../../electron/modules/browser/service');
    const { sessionStore } = await import('../../electron/modules/session-store/service');
    vi.stubEnv('NEW_CC_PLAYWRIGHT_EXECUTABLE_PATH', process.execPath);
    vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', root);
    browserHarness.launch.mockRejectedValue(new Error('standalone launch reached'));
    service.configure({ policy: { tier: 'builtin' }, resolveBuiltinTarget: async () => null });
    try {
      expect(service.getPlaywrightAutoDownload()).toBe(false);
      expect(service.setPlaywrightAutoDownload(true)).toBe(true);
      expect(sessionStore.getSettings().allowPlaywrightAutoDownload).toBe(true);
      await service.initialize();
      expect(browserHarness.launch).toHaveBeenCalledOnce();
      expect(service.setPlaywrightAutoDownload(false)).toBe(false);
      expect(sessionStore.getSettings().allowPlaywrightAutoDownload).toBe(false);
      await service.initialize();
      expect(browserHarness.launch).toHaveBeenCalledOnce();
    } finally {
      await service.close();
    }
  });

  it('never switches to a different browser or gives debugger access to a shared connector site', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const fixture = nativeTarget();
    const client = new CDPClient({ resolveBuiltinTarget: async () => fixture.target as never });
    const url = 'https://mail.google.com/';
    await client.connect();
    await expect(client.navigate(url)).rejects.toThrow('connector card');
    expect(fixture.target.webContents.loadURL).not.toHaveBeenCalled();
    await fixture.target.webContents.loadURL(url);
    await expect(client.sendCDPCommand('Page.captureScreenshot')).rejects.toThrow('connector card');
    await expect(client.getPage()!.keyboard.type('no')).rejects.toThrow('connector card');
    await client.disconnect();
    fixture.debuggerApi.attach.mockClear();
    await expect(client.connect()).rejects.toThrow('connector card');
    expect(fixture.debuggerApi.attach).not.toHaveBeenCalled();
    expect(browserHarness.launch).not.toHaveBeenCalled();
  });

  it('drives the existing native view and detaches without closing that view', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const fixture = nativeTarget();
    const client = new CDPClient({ resolveBuiltinTarget: async () => fixture.target as never });
    await client.connect();
    expect(client.getActiveTier()).toBe('builtin');
    expect(fixture.debuggerApi.attach).toHaveBeenCalledWith('1.3');
    await client.navigate('https://example.com/next');
    await client.getPage()!.mouse.click(25, 40);
    await client.getPage()!.keyboard.type('hello');
    expect(fixture.target.webContents.loadURL).toHaveBeenCalledWith('https://example.com/next');
    expect(fixture.debuggerApi.sendCommand).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 25, y: 40 })
    );
    expect(fixture.debuggerApi.sendCommand).toHaveBeenCalledWith('Input.insertText', {
      text: 'hello',
    });
    await client.disconnect();
    expect(fixture.debuggerApi.detach).toHaveBeenCalledOnce();
    expect(fixture.target.webContents.close).not.toHaveBeenCalled();
    expect(browserHarness.launch).not.toHaveBeenCalled();
  });

  it('fences actions when the native view is no longer the current owned target', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const fixture = nativeTarget();
    const client = new CDPClient({ resolveBuiltinTarget: async () => fixture.target as never });
    await client.connect();
    fixture.expire();
    await expect(client.getPage()!.mouse.click(1, 2)).rejects.toThrow(/no longer owned/i);
    await client.disconnect();
  });

  it('rejects remote configured CDP endpoints before attaching or launching', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const client = new CDPClient({
      policy: { tier: 'system-cdp', systemCdpEndpoint: 'https://remote.example:9222' },
    });
    await expect(client.connect()).rejects.toThrow(/local loopback/i);
    expect(browserHarness.connectOverCDP).not.toHaveBeenCalled();
    expect(browserHarness.launch).not.toHaveBeenCalled();
  });

  it.each([
    { tier: 'playwright-fallback' as const, allowPlaywrightAutoDownload: false },
    { tier: 'builtin' as const, allowPlaywrightAutoDownload: true },
  ])('permits a standalone launch only after explicit opt-in: $tier', async (policy) => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const emptyCache = await mkdtemp(path.join(tmpdir(), 'oria-playwright-empty-'));
    roots.push(emptyCache);
    vi.stubEnv('NEW_CC_PLAYWRIGHT_EXECUTABLE_PATH', process.execPath);
    vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', emptyCache);
    browserHarness.launch.mockRejectedValue(new Error('explicit launch reached'));
    const client = new CDPClient({ policy, resolveBuiltinTarget: async () => null });
    await expect(client.connect()).rejects.toThrow('explicit launch reached');
    expect(browserHarness.launch).toHaveBeenCalledOnce();
  });
});

describe('Wave 4A reactive right panel layout', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1440);
    localStorage.removeItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
  });

  it('shares width bounds and keeps chat space on narrow viewports', () => {
    expect(MIN_RIGHT_PANEL_WIDTH).toBe(360);
    expect(DEFAULT_RIGHT_PANEL_WIDTH).toBe(640);
    expect(MAX_RIGHT_PANEL_RATIO).toBe(0.65);
    expect(clampRightPanelWidth(1, 1440)).toBe(MIN_RIGHT_PANEL_WIDTH);
    expect(clampRightPanelWidth(Number.NaN, 1440)).toBe(DEFAULT_RIGHT_PANEL_WIDTH);
    expect(clampRightPanelWidth(Number.POSITIVE_INFINITY, 1440)).toBe(DEFAULT_RIGHT_PANEL_WIDTH);
    expect(clampRightPanelWidth(900, 800)).toBe(380);
    expect(clampRightPanelWidth(900, 500)).toBe(80);
    expect(clampRightPanelWidth(900, 300)).toBe(0);
    expect(clampRightPanelWidth(900, -1)).toBe(0);
    expect(clampRightPanelWidth(900, Number.NaN)).toBe(0);
    expect(clampRightPanelWidth(3000, 3000)).toBe(920);
  });

  it('clamps immediately on resize and restores the saved preference on expansion', () => {
    localStorage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, '0.5');
    const { result } = renderHook(() => useOriaCoreRightPanelWidth('preview'));
    expect(result.current.oriaCoreRightWidth).toBe(720);

    act(() => {
      vi.stubGlobal('innerWidth', 800);
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.oriaCoreRightWidth).toBe(380);
    expect(result.current.oriaCoreRightMaxWidth).toBe(380);
    expect(localStorage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe('0.5');

    act(() => {
      vi.stubGlobal('innerWidth', 1440);
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.oriaCoreRightWidth).toBe(720);
  });

  it('respects physical divider limits while the viewport changes', () => {
    const { result } = renderHook(() => useOriaCoreRightPanelWidth('preview', 500));
    act(() => result.current.updateOriaCoreRightWidth(900));
    expect(result.current.oriaCoreRightWidth).toBe(500);
    act(() => {
      vi.stubGlobal('innerWidth', 600);
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.oriaCoreRightWidth).toBeLessThanOrEqual(180);
    expect(result.current.oriaCoreRightMaxWidth).toBeLessThanOrEqual(180);
    expect(result.current.oriaCoreRightWidth).toBeGreaterThanOrEqual(0);
  });

  it('removes its resize listener when unmounted', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const hook = renderHook(() => useOriaCoreRightPanelWidth('files'));
    const listener = add.mock.calls.find(([name]) => name === 'resize')?.[1];
    hook.unmount();
    expect(listener).toBeTypeOf('function');
    expect(remove).toHaveBeenCalledWith('resize', listener);
    add.mockRestore();
    remove.mockRestore();
  });
});

function runUpgradePython(body: string, input: object) {
  const directory = path.resolve('electron/modules/oria-engine');
  const script = [
    'import json, sys',
    "base = open(sys.argv[1], encoding='utf-8').read().replace(\"if __name__ == '__main__':\\n    main()\", '')",
    "upgrade = open(sys.argv[2], encoding='utf-8').read()",
    "upgrade = upgrade[:upgrade.rindex('upgrade_main()')]",
    "exec(compile(base + upgrade, '<wave4a-upgrade>', 'exec'))",
    body,
  ].join('\n');
  return spawnSync(
    hostPythonExecutable!,
    [
      '-I',
      '-B',
      '-c',
      script,
      path.join(directory, 'history-import.py'),
      path.join(directory, 'instance-upgrade.py'),
    ],
    { encoding: 'utf8', input: JSON.stringify(input), timeout: 15_000 }
  );
}

describe.skipIf(!hostRuntimeAvailable)('Wave 4A cold boot fast path', () => {
  it('retains backup metadata and sizes without reopening manifests, and rebuilds a missing cache', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-wave4a-cache-'));
    roots.push(root);
    const home = path.join(root, 'oria-core');
    const controlDir = path.join(root, 'control');
    const backupDir = path.join(root, 'backups');
    await mkdir(home);
    await mkdir(controlDir);
    await writeFile(path.join(home, 'config.yaml'), 'model: test\n');
    const identity = {
      protocol: 1,
      version: 'wave4a',
      commit: 'exact-commit',
      appVersion: '1.0.0',
    };
    const result = runUpgradePython(
      [
        'request = json.load(sys.stdin)',
        "sys.path.insert(0, request['sourceRoot'])",
        "os.environ['ORIA_CORE_HOME'] = request['sourceHome']",
        'first = upgrade_run(request)',
        'assert len(first["backups"]) == 1',
        'original_walk, original_bytes, original_read = _upgrade_tree, tree_bytes, _read_marker',
        'def reject_scan(*args, **kwargs):',
        '    raise AssertionError("Fast startup scanned a tree")',
        'def reject_manifest_read(directory, names, dir_fd):',
        '    if BACKUP_MARKER in names or LEGACY_BACKUP_MARKER in names: raise AssertionError("Fast startup read a file manifest")',
        '    return original_read(directory, names, dir_fd)',
        '_upgrade_tree, tree_bytes, _read_marker = reject_scan, reject_scan, reject_manifest_read',
        'fast = upgrade_run(request)',
        'assert fast["backups"] == first["backups"], (first, fast)',
        '_upgrade_tree, tree_bytes, _read_marker = original_walk, original_bytes, original_read',
        '(Path(request["controlDir"]) / "upgrade-summary.json").unlink()',
        'rebuilt = upgrade_run(request)',
        'assert rebuilt["backups"] == first["backups"]',
        '_upgrade_tree, tree_bytes, _read_marker = reject_scan, reject_scan, reject_manifest_read',
        'assert upgrade_run(request)["backups"] == first["backups"]',
        'print(json.dumps({"ok": True}))',
      ].join('\n'),
      {
        sourceHome: home,
        controlDir,
        backupDir,
        identity,
        sourceRoot: path.resolve('runtime/oria-engine'),
      }
    );
    expect(result.stderr).toBe('');
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual({ ok: true });
  });

  it('continues to reject a symlink at the fixed gateway control socket path', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-wave4a-socket-'));
    roots.push(root);
    const home = path.join(root, 'oria-core');
    const controlDir = path.join(root, 'control');
    await mkdir(home);
    await mkdir(controlDir);
    const identity = {
      protocol: 1,
      version: 'wave4a',
      commit: 'exact-commit',
      appVersion: '1.0.0',
    };
    await writeFile(
      path.join(home, '.newcc-compatibility.json'),
      JSON.stringify({
        ...identity,
        appVersion: 'previous-shell',
        schema: 32,
        ftsStorageVersion: 3,
      })
    );
    const result = runUpgradePython(
      [
        'request = json.load(sys.stdin)',
        "sys.path.insert(0, request['sourceRoot'])",
        "os.environ['ORIA_CORE_HOME'] = request['sourceHome']",
        'home = Path(request["sourceHome"])',
        '(home / "gateway.sock").symlink_to(home / ".newcc-compatibility.json")',
        'sys.stdin = __import__("io").StringIO(json.dumps(request))',
        'upgrade_main()',
      ].join('\n'),
      {
        sourceHome: home,
        controlDir,
        backupDir: path.join(root, 'backups'),
        identity,
        sourceRoot: path.resolve('runtime/oria-engine'),
      }
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ ok: false, code: 'UNSAFE_PATH' });
  });

  it.each([
    { name: 'version', marker: { version: 'older' } },
    { name: 'commit', marker: { commit: 'older' } },
    { name: 'schema', marker: { schema: 31 } },
    { name: 'FTS storage', marker: { ftsStorageVersion: 2 } },
    { name: 'restore request', options: { restoreId: '00000000-0000-4000-8000-000000000001' } },
    { name: 'planning request', options: { planOnly: true } },
    { name: 'journal recovery', journal: true },
  ])('retains the full scan for $name', async (testCase) => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-wave4a-full-'));
    roots.push(root);
    const home = path.join(root, 'oria-core');
    const controlDir = path.join(root, 'control');
    await mkdir(home);
    await mkdir(controlDir);
    const identity = {
      protocol: 1,
      version: 'wave4a',
      commit: 'exact-commit',
      appVersion: '1.0.0',
    };
    await writeFile(
      path.join(home, '.newcc-compatibility.json'),
      JSON.stringify({ ...identity, schema: 32, ftsStorageVersion: 3, ...testCase.marker })
    );
    if (testCase.journal)
      await writeFile(
        path.join(controlDir, 'upgrade-journal.json'),
        JSON.stringify({ id: '00000000-0000-4000-8000-000000000001', phase: 'copying' })
      );
    const result = runUpgradePython(
      [
        'request = json.load(sys.stdin)',
        "sys.path.insert(0, request['sourceRoot'])",
        "os.environ['ORIA_CORE_HOME'] = request['sourceHome']",
        'def detect_walk(*args, **kwargs):',
        "    raise HistoryImportError('WAVE4A_FULL_SCAN', 'Full scan preserved')",
        'upgrade_size = detect_walk',
        'sys.stdin = __import__("io").StringIO(json.dumps(request))',
        'upgrade_main()',
      ].join('\n'),
      {
        sourceHome: home,
        controlDir,
        backupDir: path.join(root, 'backups'),
        identity,
        sourceRoot: path.resolve('runtime/oria-engine'),
        ...testCase.options,
      }
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ ok: false, code: 'WAVE4A_FULL_SCAN' });
  });

  it.each(['1.0.0', '0.9.9'])(
    'adopts legacy markers without scanning or checking full-tree disk capacity (shell %s)',
    async (appVersion) => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-wave4a-fast-'));
      roots.push(root);
      const home = path.join(root, 'oria-core');
      const controlDir = path.join(root, 'control');
      const backupDir = path.join(root, 'backups');
      await mkdir(home);
      await mkdir(controlDir);
      const identity = {
        protocol: 1,
        version: 'wave4a',
        commit: 'exact-commit',
        appVersion: '1.0.0',
      };
      await writeFile(
        path.join(home, '.newcc-compatibility.json'),
        JSON.stringify({ ...identity, appVersion, schema: 32, ftsStorageVersion: 3 })
      );
      await writeFile(path.join(home, '.newcc-initialized.json'), '{"fixture":true}');
      const result = runUpgradePython(
        [
          'request = json.load(sys.stdin)',
          "sys.path.insert(0, request['sourceRoot'])",
          "os.environ['ORIA_CORE_HOME'] = request['sourceHome']",
          'def reject_walk(*args, **kwargs):',
          '    raise RuntimeError("WAVE4A_WALKED_HISTORY")',
          'os.walk = upgrade_size = shutil.disk_usage = reject_walk',
          'sys.stdin = __import__("io").StringIO(json.dumps(request))',
          'upgrade_main()',
        ].join('\n'),
        {
          sourceHome: home,
          controlDir,
          backupDir,
          identity,
          sourceRoot: path.resolve('runtime/oria-engine'),
        }
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(
        JSON.parse(await readFile(path.join(home, '.oria-compatibility.json'), 'utf8')).appVersion
      ).toBe(identity.appVersion);
      expect(JSON.parse(await readFile(path.join(home, '.oria-initialized.json'), 'utf8'))).toEqual(
        { fixture: true }
      );
      for (const marker of ['initialized', 'compatibility']) {
        await expect(readFile(path.join(home, `.newcc-${marker}.json`))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      }
      const response = JSON.parse(result.stdout.trim());
      expect(response).toMatchObject({ ok: true, report: { formatVersion: 1, backups: [] } });
    }
  );
});
