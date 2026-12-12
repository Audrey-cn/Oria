import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveOriaCoreCuaDriverCommand } from '../../electron/modules/oria-engine/python-env';
import { resolveOriaCoreRuntimePaths } from '../../electron/modules/oria-engine/paths';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { transitionBotDesktopLease } from '../../electron/modules/sandbox/computer-window';
import {
  configureComputerUseEmergencyStop,
  emergencyStopComputerUse,
  registerComputerUseEmergencyStopListener,
  startComputerUse,
  stopComputerUse,
  trackGatewayComputerUse,
} from '../../electron/modules/computer-use/service';
import { useWorkspaceTakeover } from '../../src/widgets/detail-panel/model/useWorkspaceTakeover';
import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';

const temporaryDirectories: string[] = [];
type CoreEvent = Parameters<
  Parameters<NonNullable<Window['electronAPI']['oriaCore']>['onEvent']>[0]
>[0];

function temporaryDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), 'oria-wave-c2-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('Wave C2 computer use bridges', () => {
  it('resolves an installed Mac bundle and preserves an explicit command', () => {
    const userData = temporaryDirectory();
    const executable = (version: string) =>
      path.join(
        userData,
        'runtimes',
        'cua-driver',
        'releases',
        version,
        'CuaDriver.app',
        'Contents',
        'MacOS',
        'cua-driver'
      );
    expect(resolveOriaCoreCuaDriverCommand({}, userData, 'darwin')).toBeUndefined();
    for (const version of ['0.9.0', '0.20.0', '.staging-0.99.0']) {
      const binary = executable(version);
      mkdirSync(path.dirname(binary), { recursive: true });
      writeFileSync(binary, 'binary fixture', { mode: 0o700 });
    }
    expect(resolveOriaCoreCuaDriverCommand({}, userData, 'darwin')).toBe(executable('0.20.0'));
    const override = { ORIA_CORE_CUA_DRIVER_CMD: '/custom Driver' };
    expect(resolveOriaCoreCuaDriverCommand(override, userData, 'darwin')).toBe('/custom Driver');
    renameSync(executable('0.20.0'), executable('0.20.0') + '.removed');
    expect(resolveOriaCoreCuaDriverCommand({}, userData, 'darwin')).toBe(executable('0.9.0'));
  });

  it('atomically acquires and releases through the real Python lease contract', () => {
    const home = temporaryDirectory();
    const runtime = resolveOriaCoreRuntimePaths({
      appPath: process.cwd(),
      resourcesPath: '',
      isPackaged: false,
      platform: process.platform,
      arch: process.arch,
    });
    if (!existsSync(runtime.pythonExecutable)) {
      const candidates =
        process.platform === 'win32'
          ? ['python']
          : ['python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3'];
      const executable = candidates.find((candidate) => {
        try {
          execFileSync(candidate, ['-I', '-c', 'import sys; assert sys.version_info >= (3, 11)'], {
            stdio: 'ignore',
          });
          return true;
        } catch {
          return false;
        }
      });
      if (!executable) throw new Error('The lease contract test needs Python 3.11 or newer.');
      runtime.pythonExecutable = executable;
    }
    const directory = path.join(home, 'bot-desktop');
    const filename = path.join(directory, 'lease.json');
    const read = () => JSON.parse(readFileSync(filename, 'utf8'));
    const observeAgentAccess = () =>
      execFileSync(
        runtime.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          `import sys
sys.path.insert(0, sys.argv[1])
from tools.bot_desktop.lease import assert_agent_may_act, HumanHasControl
try:
    assert_agent_may_act(sys.argv[2])
except HumanHasControl:
    print('blocked')
else:
    print('allowed')`,
          runtime.sourceRoot,
          home,
        ],
        { encoding: 'utf8' }
      ).trim();

    transitionBotDesktopLease(runtime, 'electron-viewer', true, home);
    expect(read()).toEqual({
      holder: 'human',
      viewer_id: 'electron-viewer',
      since: expect.any(Number),
      reason: '',
      epoch: 1,
    });
    expect(observeAgentAccess()).toBe('blocked');
    transitionBotDesktopLease(runtime, 'new-viewer', true, home);
    transitionBotDesktopLease(runtime, 'electron-viewer', false, home);
    expect(read()).toMatchObject({ holder: 'human', viewer_id: 'new-viewer', epoch: 2 });
    transitionBotDesktopLease(runtime, 'new-viewer', false, home);
    expect(read()).toEqual({
      holder: 'agent',
      viewer_id: null,
      since: expect.any(Number),
      reason: '',
      epoch: 3,
    });
    expect(observeAgentAccess()).toBe('allowed');
    expect(readdirSync(directory).filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
  });

  it('fans out an emergency shortcut and keeps it registered during overlapping gateway activity', async () => {
    const shortcuts = new Map<string, () => void>();
    const dispose = configureComputerUseEmergencyStop({
      register: (key, cb) => {
        shortcuts.set(key, cb);
        return true;
      },
      unregister: (key) => {
        shortcuts.delete(key);
      },
    });
    const browserStop = vi.fn(() => {
      throw new Error('browser failed');
    });
    const pythonStop = vi.fn(async () => {});
    const removeBrowser = registerComputerUseEmergencyStopListener(browserStop);
    const removePython = registerComputerUseEmergencyStopListener(pythonStop);
    const endGateway = trackGatewayComputerUse();
    try {
      startComputerUse('inspect');
      stopComputerUse();
      expect([...shortcuts.keys()]).toEqual(['CommandOrControl+.', 'Escape']);
      const escape = shortcuts.get('Escape');
      expect(escape).toBeTypeOf('function');
      escape?.();
      await expect(emergencyStopComputerUse()).rejects.toThrow('could not be stopped');
      expect(browserStop).toHaveBeenCalledOnce();
      expect(pythonStop).toHaveBeenCalledOnce();
      removeBrowser();
      await emergencyStopComputerUse();
      expect(browserStop).toHaveBeenCalledOnce();
      expect(pythonStop).toHaveBeenCalledTimes(2);
    } finally {
      endGateway();
      removeBrowser();
      removePython();
      dispose();
    }
    expect(shortcuts.size).toBe(0);
  });

  it('injects the driver at spawn and interrupts the Python session from the global shortcut', async () => {
    const directory = temporaryDirectory();
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: directory, environment: {} });
    const driverName = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
    const driver = path.join(directory, 'runtimes/cua-driver/releases/0.73.1', driverName);
    mkdirSync(path.dirname(driver), { recursive: true });
    writeFileSync(driver, 'binary fixture', { mode: 0o700 });
    writeFileSync(
      path.join(directory, 'builtin-plugins.json'),
      JSON.stringify({ 'cua-driver': { binaryPath: driver } })
    );
    const child = spawn(
      process.execPath,
      [path.resolve('tests/fixtures/oria-core/fake-tui-gateway.mjs')],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, FAKE_ORIA_CORE_MODE: 'ready' },
      }
    );
    const launch = vi.fn(() => child);
    const shortcuts = new Map<string, () => void>();
    const dispose = configureComputerUseEmergencyStop({
      register: (key, cb) => {
        shortcuts.set(key, cb);
        return true;
      },
      unregister: (key) => {
        shortcuts.delete(key);
      },
    });
    const supervisor = new OriaCoreRuntimeSupervisor({
      instance,
      paths: {
        pythonExecutable: '/bundled/python',
        sourceRoot: directory,
        workingDirectory: directory,
        manifestPath: path.join(directory, 'manifest.json'),
      },
      environment: { NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'stdio' },
      identity: { version: 'test', commit: 'fixture' },
      processFactory: { spawn: launch },
      autoRestart: false,
    });
    try {
      await supervisor.start();
      expect(launch).toHaveBeenCalledWith(
        '/bundled/python',
        expect.any(Array),
        expect.objectContaining({
          env: expect.objectContaining({ ORIA_CORE_CUA_DRIVER_CMD: driver }),
        })
      );
      const calls: unknown[] = [];
      const frame = (message: object) =>
        child.stdout.emit(
          'data',
          Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
        );
      const writes = vi.spyOn(child.stdin, 'write').mockImplementation((line) => {
        const request = JSON.parse(String(line));
        calls.push({ method: request.method, params: request.params });
        frame({ id: request.id, result: { status: 'interrupted' } });
        return true;
      });
      const tool = (type: string) =>
        frame({
          method: 'event',
          params: {
            type,
            session_id: 'live-session',
            execution_generation: 3,
            payload: { name: 'computer_use', tool_id: 'tool' },
          },
        });
      tool('tool.start');
      expect(shortcuts.has('CommandOrControl+.')).toBe(true);
      shortcuts.get('CommandOrControl+.')?.();
      await emergencyStopComputerUse();
      expect(calls).toContainEqual({
        method: 'session.interrupt',
        params: { session_id: 'live-session', execution_generation: 3, pause_desktop_queue: true },
      });
      tool('tool.complete');
      expect(shortcuts.size).toBe(0);
      writes.mockRestore();
    } finally {
      await supervisor.stop({ graceMs: 200 });
      dispose();
    }
  });

  it('projects live Python and desktop IPC activity into the takeover hook', () => {
    type ComputerState = Parameters<
      Parameters<NonNullable<Window['electronAPI']['computerUse']>['onStateChanged']>[0]
    >[0];
    let receiveEvent!: (event: CoreEvent) => void;
    let receiveState!: (state: ComputerState) => void;
    const offEvent = vi.fn();
    const offState = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        onEvent: (callback: typeof receiveEvent) => {
          receiveEvent = callback;
          return offEvent;
        },
      },
      computerUse: {
        onStateChanged: (callback: typeof receiveState) => {
          receiveState = callback;
          return offState;
        },
      },
    });
    const { result, unmount } = renderHook(useWorkspaceTakeover);
    const tool = (type: string, id: string, name = 'computer_use') =>
      act(() =>
        receiveEvent({
          type,
          receivedAt: 1,
          ownerId: 1,
          session_id: 'session',
          payload: { name, tool_id: id },
        })
      );
    tool('tool.start', 'browser', 'browser_navigate');
    expect(result.current.active).toBe(false);
    tool('tool.start', 'first');
    tool('tool.start', 'second');
    expect(result.current).toMatchObject({
      active: true,
      source: 'cua-desktop',
      actionLabel: 'computer_use',
    });
    tool('tool.complete', 'first');
    expect(result.current.active).toBe(true);
    tool('tool.complete', 'second');
    expect(result.current.active).toBe(false);
    act(() =>
      receiveState({
        isActive: true,
        startedAt: 1,
        action: 'Take screenshot',
        screenshotUrl: 'data:image/png;base64,test',
      })
    );
    expect(result.current).toMatchObject({
      active: true,
      source: 'cua-desktop',
      actionLabel: 'Take screenshot',
      thumbnailDataUrl: 'data:image/png;base64,test',
    });
    act(() =>
      receiveState({ isActive: false, startedAt: null, action: null, screenshotUrl: null })
    );
    expect(result.current.active).toBe(false);
    unmount();
    expect(offEvent).toHaveBeenCalledOnce();
    expect(offState).toHaveBeenCalledOnce();
  });

  it('shows browser tools only in the owning session and interrupts that session', async () => {
    let receive!: (event: CoreEvent) => void;
    const interrupt = vi.fn().mockResolvedValue({ accepted: true });
    const dispose = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        onEvent: (listener: typeof receive) => {
          receive = listener;
          return dispose;
        },
        interrupt,
      },
    });
    const tab = render(
      createElement(OriaCoreBrowserTab, {
        sessionId: 'shown',
        tabId: 'tab',
        language: 'zh',
      })
    );
    const event = (type: string, session_id: string) =>
      act(() =>
        receive({
          type,
          session_id,
          ownerId: 1,
          receivedAt: 1,
          payload: { name: 'browser_navigate', tool_id: 'tool' },
        })
      );
    event('tool.start', 'other');
    expect(screen.queryByRole('button', { name: '中断' })).toBeNull();
    event('tool.start', 'shown');
    expect(screen.getByRole('status').textContent).toContain(
      'AI 正在执行浏览器操作: browser_navigate'
    );
    fireEvent.click(screen.getByRole('button', { name: '中断' }));
    await waitFor(() => expect(interrupt).toHaveBeenCalledExactlyOnceWith('shown'));
    event('tool.complete', 'shown');
    expect(screen.queryByRole('button', { name: '中断' })).toBeNull();
    tab.unmount();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
