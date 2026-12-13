import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcRenderer } from 'electron';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDaemonAutoStartManager } from '../../electron/modules/daemon-sync/daemon-autostart';
import {
  readDaemonDescriptor,
  writeDaemonDescriptor,
} from '../../electron/modules/daemon-sync/daemon-probe';
import { startHeadlessDaemon } from '../../electron/modules/daemon-sync/daemon-runner';
import { registerDaemonSyncIpc } from '../../electron/modules/daemon-sync/ipc';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { createDaemonSyncApi } from '../../electron/preload-api/daemon-sync';
import { DaemonSettingsCard } from '../../src/widgets/settings-shell/ui/DaemonSettingsCard';

const electron = vi.hoisted(() => ({
  handle: vi.fn(),
  getPath: vi.fn(),
  once: vi.fn(),
  getByWebContentsId: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: electron.handle },
  app: { getPath: electron.getPath, once: electron.once },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: electron.getByWebContentsId },
}));

let root: string;
const mainFrame = {};

async function invoke(channel: string, ...args: unknown[]) {
  const handler = electron.handle.mock.calls.find(([name]) => name === channel)?.[1];
  if (!handler) throw new Error(`No handler registered for ${channel}`);
  return handler(
    { sender: { id: 1, mainFrame, isDestroyed: () => false }, senderFrame: mainFrame },
    ...args
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  root = mkdtempSync(join(tmpdir(), 'oria-autostart-ipc-'));
  electron.getPath.mockReturnValue(root);
  electron.getByWebContentsId.mockReturnValue({ type: 'main' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const [, listener] of electron.once.mock.calls) listener();
  rmSync(root, { recursive: true, force: true });
});

describe('daemon auto-start IPC', () => {
  function register(platform: NodeJS.Platform = 'linux') {
    const activate = vi.fn();
    const deactivate = vi.fn();
    const autoStart = createDaemonAutoStartManager({
      platform,
      homeDirectory: root,
      activate,
      deactivate,
    });
    registerDaemonSyncIpc({
      autoStart,
      getAutoStartOptions: () => ({
        executablePath: join(root, 'oria-daemon'),
        logDir: join(root, 'logs'),
        instanceDir: root,
      }),
    });
    return { activate, deactivate, api: createDaemonSyncApi({ invoke } as IpcRenderer) };
  }

  it('persists enable and disable and reports the manager status', async () => {
    const { api, activate, deactivate } = register();
    writeFileSync(join(root, 'oria-daemon'), '', { mode: 0o755 });
    await expect(api.status()).resolves.toMatchObject({
      autoStartEnabled: false,
      autoStartSupported: true,
    });
    await api.setAutoStart(true);
    expect(activate).toHaveBeenCalledOnce();
    await expect(api.status()).resolves.toMatchObject({ autoStartEnabled: true });
    await api.setAutoStart(false);
    expect(deactivate).toHaveBeenCalledOnce();
    await expect(api.status()).resolves.toMatchObject({ autoStartEnabled: false });
  });

  it('reports whether the resolved launcher exists on each status call', async () => {
    const { api } = register();
    await expect(api.status()).resolves.toMatchObject({ launcherAvailable: false });
    await expect(api.setAutoStart(true)).rejects.toThrow('missing or not executable');
    writeFileSync(join(root, 'oria-daemon'), '', { mode: 0o755 });
    await expect(api.status()).resolves.toMatchObject({ launcherAvailable: true });
  });

  it.each(
    [
      [],
      [null],
      [{}],
      [{ enabled: 'true' }],
      [{ enabled: true, extra: 1 }],
      [{ enabled: true }, false],
    ].map((args) => ({ args }))
  )('rejects malformed arguments $args', async ({ args }) => {
    const { activate, deactivate } = register();
    await expect(invoke('daemon-sync:set-autostart', ...args)).rejects.toThrow('enabled');
    expect(activate).not.toHaveBeenCalled();
    expect(deactivate).not.toHaveBeenCalled();
  });

  it('rejects changes from other windows and on unsupported platforms', async () => {
    const { api, activate } = register('freebsd');
    electron.getByWebContentsId.mockReturnValueOnce({ type: 'thread' });
    await expect(api.setAutoStart(true)).rejects.toThrow('Main window access required');
    await expect(api.setAutoStart(true)).rejects.toThrow('unsupported');
    await expect(api.status()).resolves.toMatchObject({
      autoStartEnabled: false,
      autoStartSupported: false,
    });
    expect(activate).not.toHaveBeenCalled();
  });
});

describe('daemon settings auto-start', () => {
  it('disables auto-start when the launcher is unavailable', async () => {
    vi.stubGlobal('electronAPI', {
      daemonSync: {
        status: vi.fn().mockResolvedValue({
          mode: 'embedded',
          unreadTotal: 0,
          autoStartSupported: true,
          launcherAvailable: false,
        }),
        setAutoStart: vi.fn(),
      },
    });
    render(<DaemonSettingsCard language="zh" />);
    expect(
      await screen.findByText('当前版本尚未内置独立守护进程可执行文件，暂不可启用开机自启。')
    ).toBeTruthy();
    expect(screen.getByRole('switch', { name: '开机自启动' })).toBeDisabled();
  });
  it('allows disabling an enabled auto-start when the launcher is missing', async () => {
    const setAutoStart = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('electronAPI', {
      daemonSync: {
        status: vi.fn().mockResolvedValue({
          autoStartSupported: true,
          autoStartEnabled: true,
          launcherAvailable: false,
        }),
        setAutoStart,
      },
    });
    render(<DaemonSettingsCard language="en" />);
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toBeEnabled();
    await act(async () => fireEvent.click(toggle));
    expect(setAutoStart).toHaveBeenCalledWith(false);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });
  async function showSettings(setAutoStart: (enabled: boolean) => Promise<{ ok: true }>) {
    vi.stubGlobal('electronAPI', {
      daemonSync: {
        setAutoStart,
        status: vi.fn().mockResolvedValue({
          latestSeq: 0,
          mode: 'attach',
          unreadTotal: 0,
          autoStartEnabled: false,
          autoStartSupported: true,
          launcherAvailable: true,
        }),
      },
    });
    render(<DaemonSettingsCard language="en" />);
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    await waitFor(() => expect(toggle).toBeEnabled());
    return toggle;
  }

  it('optimistically enables, ignores refresh while saving, and can disable again', async () => {
    let saved!: (result: { ok: true }) => void;
    const setAutoStart = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            saved = resolve;
          })
      )
      .mockResolvedValue({ ok: true });
    const toggle = await showSettings(setAutoStart);
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    await act(async () => fireEvent.focus(window));
    expect(toggle).toBeChecked();
    await act(async () => saved({ ok: true }));
    expect(toggle).toBeEnabled();
    await act(async () => fireEvent.click(toggle));
    expect(toggle).not.toBeChecked();
    expect(setAutoStart.mock.calls).toEqual([[true], [false]]);
  });

  it('restores the last saved value and shows an error after a write failure', async () => {
    const toggle = await showSettings(vi.fn().mockRejectedValue(new Error('Service unavailable')));
    await act(async () => fireEvent.click(toggle));
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Service unavailable');
  });

  it('ignores a focus refresh that started before an auto-start change', async () => {
    const oldStatus = {
      latestSeq: 0,
      mode: 'attach',
      unreadTotal: 0,
      autoStartEnabled: false,
      autoStartSupported: true,
      launcherAvailable: true,
    };
    let resolveRefresh!: (status: typeof oldStatus) => void;
    const status = vi
      .fn()
      .mockResolvedValueOnce(oldStatus)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          })
      );
    vi.stubGlobal('electronAPI', {
      daemonSync: { status, setAutoStart: vi.fn().mockResolvedValue({ ok: true }) },
    });
    render(<DaemonSettingsCard language="en" />);
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.focus(window);
    expect(status).toHaveBeenCalledTimes(2);
    await act(async () => fireEvent.click(toggle));
    await act(async () => resolveRefresh(oldStatus));
    expect(toggle).toBeChecked();
  });
});

describe('headless daemon', () => {
  function fixture() {
    const signals = new EventEmitter();
    const child = Object.assign(new EventEmitter(), {
      pid: 1234,
      kill: vi.fn((signal: NodeJS.Signals) => {
        child.emit('exit', null, signal);
        return true;
      }),
    });
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child as unknown as ChildProcess
    );
    const endpoint = {
      wsUrl: 'ws://127.0.0.1:8910/api/ws',
      apiOrigin: 'http://127.0.0.1:8910',
      instanceId: 'gateway-instance-id',
      controlSocketPath: join(root, 'gateway.sock'),
    };
    return {
      child,
      signals,
      endpoint,
      spawn,
      descriptorPath: join(root, 'daemon.json'),
      options: {
        instanceDir: root,
        engineHome: join(root, 'engine-home'),
        engineExecutable: '/runtime/oria-engine',
        engineWorkingDirectory: '/runtime',
        engineVersion: '1.2.0',
        environment: {
          ORIA_CORE_PARENT_PID: '1',
          ORIA_CORE_PARENT_NONCE: 'stale',
          ORIA_CORE_PARENT_START_MARKER: 'stale',
        },
        spawn,
        signals,
      },
    };
  }

  it('isolates the gateway lock directory and scrubs inherited Python and legacy selectors', async () => {
    const { endpoint, options, spawn } = fixture();
    const inherited = {
      HERMES_HOME: '~/.hermes',
      HERMES_GATEWAY_LOCK_DIR: '~/.local/state/hermes/gateway-locks',
      Hermes_Profile: 'native',
      _Hermes_Gateway: '1',
      New_CC_Hermes_Runtime_Extras: '/legacy/extras',
      PythonHome: '/foreign/python',
      PYTHONPATH: '/foreign/packages',
      PYTHONUSERBASE: '/foreign/userbase',
      Virtual_Env: '/foreign/venv',
      CONDA_PREFIX: '/foreign/conda',
      UV_PROJECT_ENVIRONMENT: '/foreign/uv',
      ORIA_CORE_SPAWN: 'desktop',
      ORIA_CORE_DESKTOP_READY_FILE: '/foreign/ready',
      ORIA_CORE_PROFILE: 'foreign',
    };
    const daemon = await startHeadlessDaemon({
      ...options,
      environment: {
        ...options.environment,
        ...inherited,
        ORIA_CORE_GATEWAY_LOCK_DIR: '/foreign/locks',
        PATH: '/usr/bin',
      },
      waitForReady: async () => endpoint,
    });
    try {
      const env = spawn.mock.calls[0][2].env;
      for (const key of Object.keys(inherited)) expect(env).not.toHaveProperty(key);
      expect(env).toMatchObject({
        PATH: '/usr/bin',
        ORIA_CORE_HOME: options.engineHome,
        ORIA_CORE_HOME_MODE: '700',
        ORIA_CORE_GATEWAY_LOCK_DIR: resolveNewCCOriaCoreInstance({
          userDataPath: root,
          environment: {},
        }).gatewayLockDir,
        ORIA_CORE_GATEWAY_DETACHED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONNOUSERSITE: '1',
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      });
    } finally {
      await daemon.shutdown();
    }
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'publishes after readiness and cleans up on %s',
    async (signal) => {
      const { child, signals, endpoint, spawn, descriptorPath, options } = fixture();
      let ready!: (value: typeof endpoint) => void;
      const pending = startHeadlessDaemon({
        ...options,
        waitForReady: () =>
          new Promise((resolve) => {
            ready = resolve;
          }),
      });
      expect(existsSync(descriptorPath)).toBe(false);
      expect(spawn.mock.calls[0][1]).toEqual(expect.arrayContaining(['gateway', 'run']));
      const env = spawn.mock.calls[0][2].env;
      expect(env?.ORIA_CORE_HOME).toBe(options.engineHome);
      for (const key of Object.keys(options.environment)) expect(env).not.toHaveProperty(key);
      ready(endpoint);
      const daemon = await pending;
      expect(readDaemonDescriptor(descriptorPath)).toEqual({
        ...endpoint,
        instanceDir: root,
        engineVersion: '1.2.0',
        pid: child.pid,
        startedAt: expect.any(Number),
      });
      expect(statSync(descriptorPath).mode & 0o777).toBe(0o600);
      signals.emit(signal);
      await daemon.closed;
      expect(child.kill).toHaveBeenCalledWith(signal);
      expect(existsSync(descriptorPath)).toBe(false);
      expect(signals.listenerCount(signal)).toBe(0);
    }
  );

  it('cleans up on gateway exit and rejects a non-loopback endpoint', async () => {
    const { child, endpoint, descriptorPath, options } = fixture();
    const daemon = await startHeadlessDaemon({ ...options, waitForReady: async () => endpoint });
    child.emit('exit', 1, null);
    await daemon.closed;
    expect(existsSync(descriptorPath)).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();

    const invalid = fixture();
    await expect(
      startHeadlessDaemon({
        ...invalid.options,
        waitForReady: async () => ({ ...endpoint, wsUrl: 'ws://192.0.2.1:8910/api/ws' }),
      })
    ).rejects.toThrow('loopback');
    expect(invalid.child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(existsSync(descriptorPath)).toBe(false);
  });

  it('cancels pending readiness on shutdown and ignores a late endpoint', async () => {
    const { signals, endpoint, descriptorPath, options } = fixture();
    let ready!: (value: typeof endpoint) => void;
    const pending = startHeadlessDaemon({
      ...options,
      waitForReady: () =>
        new Promise((resolve) => {
          ready = resolve;
        }),
    });
    signals.emit('SIGTERM');
    await expect(pending).rejects.toThrow('before it was ready');
    ready(endpoint);
    await Promise.resolve();
    expect(existsSync(descriptorPath)).toBe(false);
  });

  it('leaves another gateway’s descriptor in place when shutting down', async () => {
    const { endpoint, descriptorPath, options } = fixture();
    const daemon = await startHeadlessDaemon({ ...options, waitForReady: async () => endpoint });
    const replacement = { ...daemon.descriptor, pid: 4321, instanceId: 'replacement' };
    writeDaemonDescriptor(descriptorPath, replacement);
    await daemon.shutdown();
    expect(readDaemonDescriptor(descriptorPath)).toEqual(replacement);
  });

  it('cleans up its descriptor during launcher exit', async () => {
    const { child, signals, endpoint, descriptorPath, options } = fixture();
    const daemon = await startHeadlessDaemon({ ...options, waitForReady: async () => endpoint });
    signals.emit('exit', 1);
    await daemon.closed;
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(existsSync(descriptorPath)).toBe(false);
  });

  it('reaps the gateway if the readiness callback throws synchronously', async () => {
    const { child, descriptorPath, options } = fixture();
    await expect(
      startHeadlessDaemon({
        ...options,
        waitForReady() {
          throw new Error('Discovery failed');
        },
      })
    ).rejects.toThrow('Discovery failed');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(existsSync(descriptorPath)).toBe(false);
  });
});
