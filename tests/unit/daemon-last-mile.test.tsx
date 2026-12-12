import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { cleanup, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';
import { DaemonSettingsCard } from '../../src/widgets/settings-shell/ui/DaemonSettingsCard';

vi.mock('electron', () => ({ powerMonitor: undefined }));

const supervisors: { root: string; supervisor: OriaCoreRuntimeSupervisor }[] = [];
const electronApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');

afterEach(async () => {
  cleanup();
  if (electronApi) Object.defineProperty(window, 'electronAPI', electronApi);
  else Reflect.deleteProperty(window, 'electronAPI');
  for (const { root, supervisor } of supervisors.splice(0)) {
    await supervisor.stop({ graceMs: 0 });
    rmSync(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

function gateway(pid = 12_345) {
  const root = mkdtempSync(join(tmpdir(), 'oria-daemon-last-mile-'));
  const instance = resolveNewCCOriaCoreInstance({ userDataPath: root });
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null,
    kill() {
      child.exitCode = 0;
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      return true;
    },
  });
  const spawn = vi.fn(
    (_command: string, _args: string[]) => child as unknown as ChildProcessWithoutNullStreams
  );
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance,
    identity: { version: '1.2.0', commit: 'fixture' },
    paths: {
      manifestPath: '/runtime/engine-manifest.json',
      sourceRoot: '/runtime/oria-engine',
      pythonExecutable: '/runtime/python',
      workingDirectory: '/runtime/oria-engine',
    },
    environment: {},
    processFactory: { spawn },
    autoRestart: false,
  });
  supervisors.push({ root, supervisor });
  return {
    supervisor,
    spawn,
    exit: () => child.emit('exit', 75, null),
    descriptor(engineVersion: string) {
      writeFileSync(
        join(root, 'daemon.json'),
        JSON.stringify({
          pid: process.pid,
          instanceDir: root,
          engineVersion,
          wsUrl: 'ws://127.0.0.1:8910/api/ws',
          apiOrigin: 'http://127.0.0.1:8910',
          instanceId: 'daemon-fixture',
          controlSocketPath: join(root, 'control.sock'),
          startedAt: Date.now(),
        })
      );
    },
    ready() {
      child.stdout.write(
        '{"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready","payload":{}}}\n'
      );
    },
  };
}

describe('daemon startup probe', () => {
  it('spawns on the same turn without a descriptor or health request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const log = vi.spyOn(console, 'info');
    const { supervisor, spawn, ready } = gateway();
    const started = supervisor.start();
    expect(spawn).toHaveBeenCalledOnce();
    ready();
    await started;
    expect(fetch).not.toHaveBeenCalled();
    expect(supervisor.getDaemonStartupMode()).toBe('embedded-fallback');
    expect(log.mock.calls.filter(([message]) => String(message).includes('startupMode='))).toEqual([
      ['[OriaEngine] startupMode=embedded-fallback'],
    ]);
  });

  it.each([
    ['1.2.0', 200, 'attach'],
    ['1.1.0', 200, 'drain-and-restart'],
    ['1.2.0', 503, 'embedded-fallback'],
  ] as const)('chooses %s with HTTP %i as %s', async (version, status, mode) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));
    const { supervisor, spawn, descriptor, ready } = gateway();
    if (mode === 'drain-and-restart') {
      vi.spyOn(
        supervisor as unknown as { runDaemonHelper: () => Promise<string> },
        'runDaemonHelper'
      ).mockResolvedValue('draining');
    }
    descriptor(version);
    const started = supervisor.start();
    expect(spawn).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    ready();
    await started;
    expect(fetch).toHaveBeenCalledOnce();
    expect(supervisor.getDaemonStartupMode()).toBe(mode);
    expect(spawn.mock.calls[0][1]).toContain('oria_desktop_gateway');
    expect(spawn.mock.calls[0][1].includes('--discover-only')).toBe(mode !== 'embedded-fallback');
  });

  it('uses ensure only after the drain helper confirms the owner is absent', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const { supervisor, spawn, descriptor, ready } = gateway();
    const helper = vi
      .spyOn(
        supervisor as unknown as { runDaemonHelper: (args: string[]) => Promise<string> },
        'runDaemonHelper'
      )
      .mockResolvedValue('ensure');
    descriptor('1.1.0');
    const started = supervisor.start();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    expect(helper.mock.calls[0][0][0]).toBe('coordinate');
    expect(spawn.mock.calls[0][1]).not.toContain('--discover-only');
    ready();
    await started;
  });

  it('reconnects after a planned owner exit even when crash restart is disabled', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const { supervisor, spawn, descriptor, ready, exit } = gateway(process.pid);
    vi.spyOn(
      supervisor as unknown as { runDaemonHelper: () => Promise<string> },
      'runDaemonHelper'
    ).mockResolvedValue('draining');
    descriptor('1.1.0');
    const started = supervisor.start();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    ready();
    await started;
    exit();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    expect(spawn.mock.calls[1][1]).toContain('--discover-only');
    ready();
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
  });

  it('does not spawn if startup is stopped during the health probe', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        })
    );
    const { supervisor, spawn, descriptor } = gateway();
    descriptor('1.2.0');
    const startResult = expect(supervisor.start()).rejects.toThrow('startup cancelled');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await supervisor.stop();
    await startResult;
    expect(spawn).not.toHaveBeenCalled();
    expect(supervisor.getStatus().state).toBe('stopped');
  });
});

describe('daemon desktop UI', () => {
  const session = {
    id: 'thread',
    title: 'Chat',
    description: '',
    updatedAt: new Date(),
    messages: [],
    mode: 'auto' as const,
  };
  const row = {
    currentSessionId: 'another-thread',
    language: 'zh' as const,
    onSelect: vi.fn(),
    onContextMenu: vi.fn(),
  };

  it('shows the channel and unread count only when applicable', () => {
    const view = render(<ThreadRow {...row} session={session} />);
    expect(screen.queryByText('飞书')).toBeNull();
    expect(screen.queryByLabelText('4 条未读')).toBeNull();

    view.rerender(<ThreadRow {...row} session={{ ...session, originChannel: 'feishu' }} />);
    expect(screen.getByText('飞书')).toBeVisible();

    view.rerender(<ThreadRow {...row} session={{ ...session, unreadCount: 4 }} />);
    expect(screen.queryByText('飞书')).toBeNull();
    expect(screen.getByLabelText('4 条未读')).toBeVisible();
  });

  it('shows daemon attachment and cross-channel unread counts', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        daemonSync: {
          status: vi.fn().mockResolvedValue({
            latestSeq: 5,
            mode: 'attach',
            unreadTotal: 4,
          }),
        },
      },
    });
    render(<DaemonSettingsCard language="zh" />);
    expect(screen.getByRole('heading', { name: '后台常驻与频道守护' })).toBeVisible();
    expect(await screen.findByText('后台守护运行中')).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: '后台常驻与频道守护' })).getByText('4')
    ).toBeVisible();
  });

  it('shows desktop mode and explains the disabled switch without IPC', () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    render(<DaemonSettingsCard language="zh" />);
    expect(screen.getByText('随桌面应用运行')).toBeVisible();
    const toggle = screen.getByRole('switch', { name: '开机自启动' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription('当前版本无法管理守护进程的开机自启动。');
  });
});
