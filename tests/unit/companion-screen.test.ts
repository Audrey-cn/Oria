import { EventEmitter } from 'node:events';
import { spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSshConfigDumpForTests } from '../../electron/modules/ssh/host-keys';

// Deterministic: never read the developer's real ssh config.
setSshConfigDumpForTests(() => undefined);

const { connectSocket } = vi.hoisted(() => ({ connectSocket: vi.fn() }));
vi.mock('node:net', async (load) => ({
  ...(await load<typeof import('node:net')>()),
  createConnection: connectSocket,
}));
vi.mock('node:os', async (load) => {
  const os = await load<typeof import('node:os')>();
  return { ...os, homedir: vi.fn(os.homedir) };
});

import {
  companionScreenOptionsSchema,
  createCompanionScreenManager,
  listLocalSshConfigHosts,
} from '../../electron/modules/sandbox/companion-screen';
import {
  newRemoteVncCredential,
  readRemoteVncCredential,
  remoteVncCommand,
} from '../../electron/modules/sandbox/companion-vnc-remote';
import { createCompanionVncVault } from '../../electron/modules/sandbox/companion-vnc-vault';
import {
  probeCompanionHost,
  probeCompanionHosts,
} from '../../electron/modules/sandbox/companion-host-probe';

class FakeChild extends EventEmitter {
  stderr = new EventEmitter();
  kill = vi.fn(() => {
    queueMicrotask(() => this.emit('close', null, 'SIGTERM'));
    return true;
  });
  ready() {
    this.stderr.emit(
      'data',
      Buffer.from('debug1: Local forwarding listening on 127.0.0.1 port 42000.\n')
    );
    this.stderr.emit('data', Buffer.from('debug1: Entering interactive '));
    this.stderr.emit('data', Buffer.from('session.\r\n'));
  }
}

function fixtures(autoReady = true, sshConfigHome = '/nonexistent-oria-test-home') {
  const children: FakeChild[] = [];
  const spawn = vi.fn((_file: string, _args: string[], _opts: SpawnOptions) => {
    const child = new FakeChild();
    children.push(child);
    if (autoReady) queueMicrotask(() => child.ready());
    return child as unknown as ChildProcess;
  });
  const execFile = vi.fn(async (_file: string, _args: string[], _opts: object) => ({
    stdout: 'Linux\n',
  }));
  const bridge = { wsUrl: 'ws://127.0.0.1:42001/token', close: vi.fn(async () => {}) };
  const startBridge = vi.fn(async (_port: number) => bridge);
  const localPort = vi.fn(async () => 42000);
  const probeRfb = vi.fn(async (_port: number, _signal: AbortSignal) => true);
  const deps = {
    spawn,
    execFile: (file: string, args: string[], opts: object) =>
      args.at(-1)?.includes('--exec python3 -I -B -c')
        ? Promise.resolve({ stdout: 'ORIA_WSL_VERIFIED' })
        : execFile(file, args, opts),
    startBridge,
    localPort,
    probeRfb,
    sshConfigHome,
  };
  return { ...deps, execFile, deps, children, bridge, manager: createCompanionScreenManager(deps) };
}

const dirs: string[] = [];
afterEach(async () => {
  connectSocket.mockReset();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('companion screen', () => {
  it('shares a session-only password with viewers and clears it on request', async () => {
    const { deps } = fixtures();
    const dir = await mkdtemp(join(tmpdir(), 'oria-screen-'));
    dirs.push(dir);
    const vault = createCompanionVncVault({ storagePath: join(dir, 'vault.json') });
    const manager = createCompanionScreenManager({ ...deps, vault });
    const endpoint = { host: 'desk', remoteVncPort: 5907 };
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: null });
    expect(manager.saveCredential(endpoint, 'temporary', false)).toBe(true);
    expect(manager.status()).toMatchObject({ vncPassword: 'temporary' });
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'temporary' });
    await manager.disconnect();
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'temporary' });
    expect(manager.clearCredential(endpoint)).toBe(true);
    expect(manager.status()).toMatchObject({ vncPassword: null });
    await manager.disconnect();
  });

  it('uses a remembered password when the remote does not supply a managed password', async () => {
    const { deps, execFile } = fixtures();
    const saved = new Map<string, string>();
    const vault = {
      get: (key: string) => saved.get(key),
      set: (key: string, password: string) => {
        saved.set(key, password);
        return true;
      },
      delete: (key: string) => {
        saved.delete(key);
      },
    };
    const endpoint = { host: 'desk' };
    const first = createCompanionScreenManager({ ...deps, vault });
    expect(first.saveCredential(endpoint, 'saved', true)).toBe(true);
    const manager = createCompanionScreenManager({ ...deps, vault });
    execFile
      .mockResolvedValueOnce({ stdout: 'Linux' })
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=first123' });
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'first123' });
    await manager.disconnect();
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'saved' });
    expect(manager.clearCredential(endpoint)).toBe(true);
    expect(manager.status()).toMatchObject({ vncPassword: null });
    await manager.disconnect();
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: null });
    await manager.disconnect();
  });

  it('does not publish an in-flight managed password after credentials are cleared', async () => {
    const { deps, execFile, startBridge, bridge } = fixtures();
    const dir = await mkdtemp(join(tmpdir(), 'oria-screen-'));
    dirs.push(dir);
    const vault = createCompanionVncVault({ storagePath: join(dir, 'vault.json') });
    const manager = createCompanionScreenManager({ ...deps, vault });
    const endpoint = { host: 'desk' };
    const pendingBridge = Promise.withResolvers<typeof bridge>();
    startBridge.mockReturnValueOnce(pendingBridge.promise);
    execFile
      .mockResolvedValueOnce({ stdout: 'Linux' })
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=first123' });
    const connecting = manager.connect(endpoint);
    await vi.waitFor(() => expect(startBridge).toHaveBeenCalledOnce());
    expect(manager.clearCredential(endpoint)).toBe(true);
    pendingBridge.resolve(bridge);
    await expect(connecting).resolves.toMatchObject({ vncPassword: null });
    await manager.disconnect();
  });

  it('owns a foreground loopback forward and only publishes the password after verifying RFB', async () => {
    const { manager, spawn, children, execFile, probeRfb, startBridge, bridge } = fixtures(false);
    const endpoint = {
      host: 'workstation',
      user: 'me',
      port: 22,
      keyPath: '~/.ssh/a key',
      remoteVncPort: 5907,
    };
    const connection = manager.connect({ ...endpoint, vncPassword: 'private' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(manager.status()).toEqual({ state: 'connecting', ...endpoint });
    expect(probeRfb).not.toHaveBeenCalled();
    children[0].ready();
    await expect(connection).resolves.toEqual({
      state: 'connected',
      ...endpoint,
      remoteOs: 'linux',
      wsUrl: bridge.wsUrl,
      vncPassword: 'private',
    });
    const [program, args, opts] = spawn.mock.calls[0];
    expect(program).toBe('ssh');
    expect(opts).toMatchObject({ shell: false, windowsHide: true });
    expect(args).toEqual(
      expect.arrayContaining([
        '-N',
        'ExitOnForwardFailure=yes',
        'BatchMode=yes',
        'ServerAliveInterval=15',
        'ServerAliveCountMax=3',
        'ConnectTimeout=10',
      ])
    );
    const hostKeyOption = args.indexOf('StrictHostKeyChecking=yes');
    expect(args.some((arg) => arg.startsWith('UserKnownHostsFile='))).toBe(true);
    expect(hostKeyOption).toBeGreaterThan(0);
    expect(args[hostKeyOption - 1]).toBe('-o');
    expect(args.slice(-4)).toEqual([
      '-L',
      '127.0.0.1:42000:127.0.0.1:5907',
      '--',
      'me@workstation',
    ]);
    expect(args.slice(args.indexOf('-p'), args.indexOf('-p') + 4)).toEqual([
      '-p',
      '22',
      '-i',
      '~/.ssh/a key',
    ]);
    expect(execFile.mock.calls[0][1].slice(-4)).toEqual(['--', 'me@workstation', 'uname', '-s']);
    expect(execFile.mock.calls[0][2]).toMatchObject({
      shell: false,
      windowsHide: true,
      timeout: 12_000,
    });
    expect(JSON.stringify([spawn.mock.calls, execFile.mock.calls])).not.toContain('private');
    expect(startBridge).toHaveBeenCalledWith(42000);
    await expect(manager.disconnect()).resolves.toEqual({ state: 'disconnected' });
    expect(children[0].kill).toHaveBeenCalledTimes(1);
    expect(bridge.close).toHaveBeenCalledTimes(1);
  });

  it('returns the live snapshot across viewers without any SSH, RFB or bridge work', async () => {
    const { manager, spawn, execFile, probeRfb, startBridge, localPort, bridge } = fixtures();
    const endpoint = { host: 'desk' };
    execFile
      .mockResolvedValueOnce({ stdout: 'Linux' })
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=first123' });
    const connected = await manager.connect(endpoint);
    expect(connected).toMatchObject({ state: 'connected', vncPassword: 'first123' });
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      const snapshot = await manager.connect({ ...endpoint, remoteVncPort: 5900 });
      expect(snapshot).toBe(connected);
    }
    expect((performance.now() - start) / 100).toBeLessThan(5);
    expect(localPort).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(probeRfb).toHaveBeenCalledOnce();
    expect(startBridge).toHaveBeenCalledOnce();
    expect(bridge.close).not.toHaveBeenCalled();
    await manager.disconnect();
  });

  it('reads the WSL managed password from a CRLF line surrounded by other output', async () => {
    const { manager, execFile } = fixtures();
    execFile.mockResolvedValueOnce({
      stdout: 'WSL startup banner\r\nORIA_VNC_PASSWORD=pass_123\r\nOther output\r\n',
    });
    await expect(manager.connect({ host: 'desk', wslDistro: 'Ubuntu' })).resolves.toMatchObject({
      state: 'connected',
      vncPassword: 'pass_123',
    });
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      'ssh',
      expect.arrayContaining(['wsl.exe']),
      expect.objectContaining({ timeout: 20_000 })
    );
    await manager.disconnect();
  });

  it('retries a timed-out managed credential fetch once before connecting', async () => {
    const { manager, execFile } = fixtures();
    execFile
      .mockResolvedValueOnce({ stdout: 'Linux' })
      .mockRejectedValueOnce({ killed: true })
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=test1234' });
    await expect(manager.connect({ host: 'desk' })).resolves.toMatchObject({
      state: 'connected',
      vncPassword: 'test1234',
    });
    expect(execFile).toHaveBeenCalledTimes(3);
    const [first, retry] = execFile.mock.calls.slice(1);
    expect(retry).toEqual(first);
    expect(retry[2]).toMatchObject({ timeout: 20_000 });
    await manager.disconnect();
  });

  it.each([false, true])(
    'allows manual sign-in when no managed password is fetched (transport failure: %s)',
    async (failed) => {
      const { manager, execFile } = fixtures();
      if (failed) execFile.mockRejectedValue({ code: 255 });
      else execFile.mockResolvedValue({ stdout: '' });
      await expect(manager.connect({ host: 'desk', wslDistro: 'Ubuntu' })).resolves.toMatchObject({
        state: 'connected',
        vncPassword: null,
      });
      expect(execFile).toHaveBeenCalledTimes(failed ? 2 : 1);
      await manager.disconnect();
    }
  );

  it('cancels a pending credential retry when the screen disconnects', async () => {
    const { manager, execFile, startBridge } = fixtures();
    execFile.mockRejectedValue({ killed: true });
    const pending = manager.connect({ host: 'desk', wslDistro: 'Ubuntu' });
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce());
    await manager.disconnect();
    await expect(pending).resolves.toEqual({ state: 'disconnected' });
    expect(execFile).toHaveBeenCalledOnce();
    expect(startBridge).not.toHaveBeenCalled();
  });

  it.each(['disconnect', 'switch'])(
    'forgets the managed credential and OS after %s',
    async (action) => {
      const { manager, execFile } = fixtures();
      const endpoint = { host: 'desk' };
      execFile
        .mockResolvedValueOnce({ stdout: 'Linux' })
        .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=first123' });
      await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'first123' });
      if (action === 'disconnect') {
        await manager.disconnect(endpoint);
      } else {
        execFile.mockResolvedValueOnce({ stdout: 'Darwin' });
        await expect(manager.connect({ host: 'other' })).resolves.toMatchObject({
          remoteOs: 'darwin',
          vncPassword: null,
        });
      }
      execFile
        .mockClear()
        .mockResolvedValueOnce({ stdout: 'Linux' })
        .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=rotated2' });
      await expect(manager.connect(endpoint)).resolves.toMatchObject({ vncPassword: 'rotated2' });
      expect(execFile.mock.calls[0][1].slice(-2)).toEqual(['uname', '-s']);
      expect(execFile).toHaveBeenCalledTimes(2);
      await manager.disconnect();
    }
  );

  it('recovers a dropped tunnel once, using the cached OS and credential', async () => {
    const { manager, children, bridge, startBridge, execFile, probeRfb } = fixtures();
    const endpoint = { host: 'desk' };
    execFile
      .mockResolvedValueOnce({ stdout: 'Linux' })
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=first123' });
    await manager.connect(endpoint);
    const replacement = {
      ...bridge,
      wsUrl: 'ws://127.0.0.1:42002/new',
      close: vi.fn(async () => {}),
    };
    startBridge.mockResolvedValueOnce(replacement);
    children[0].emit('close', 255);
    expect(manager.status().state).toBe('connecting');
    await expect(manager.connect(endpoint)).resolves.toMatchObject({
      state: 'connected',
      remoteOs: 'linux',
      wsUrl: replacement.wsUrl,
      vncPassword: 'first123',
    });
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(probeRfb).toHaveBeenCalledTimes(2);
    expect(execFile).toHaveBeenCalledTimes(2);
    children[1].emit('close', 255);
    expect(manager.status().state).toBe('error');
    await manager.disconnect();
    expect(replacement.close).toHaveBeenCalledOnce();
    expect(children).toHaveLength(2);
  });

  it('cancels a silent reconnect when the device is removed', async () => {
    const { manager, children, spawn, startBridge } = fixtures();
    const endpoint = { host: 'desk' };
    await manager.connect(endpoint);
    children[0].emit('close', 255);
    await manager.disconnect(endpoint);
    expect(manager.status()).toEqual({ state: 'disconnected' });
    expect(spawn).toHaveBeenCalledOnce();
    expect(startBridge).toHaveBeenCalledOnce();
  });

  it('reports the retry failure without starting another tunnel', async () => {
    const { manager, children, execFile } = fixtures(false);
    const endpoint = { host: 'desk' };
    const first = manager.connect(endpoint);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].ready();
    expect((await first).state).toBe('connected');
    execFile.mockClear();
    children[0].emit('close', 255);
    const retry = manager.connect(endpoint);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].stderr.emit('data', Buffer.from('private-user: Permission denied'));
    children[1].emit('close', 255);
    await expect(retry).resolves.toMatchObject({
      state: 'error',
      message: expect.stringContaining('authentication'),
    });
    expect(JSON.stringify(manager.status())).not.toContain('private-user');
    expect(execFile).not.toHaveBeenCalled();
    expect(children).toHaveLength(2);
    await manager.disconnect();
  });

  it('leaves alias port selection to OpenSSH, validates before replacing a live tunnel', async () => {
    const { manager, spawn, children, bridge } = fixtures();
    const baseline = await manager.connect({ host: 'work-box' });
    expect(spawn.mock.calls[0][1]).not.toContain('-p');
    expect(baseline).toMatchObject({ state: 'connected', vncPassword: null });
    for (const values of [
      { host: '-oProxyCommand=foo' },
      { host: 'box$(id)' },
      { host: 'box\n' },
      { user: 'bob;cmd' },
      { user: '-p' },
      { host: 'user@host' },
      { keyPath: '-----BEGIN OPENSSH PRIVATE KEY-----' },
      { keyPath: '/home/user\nssh-key' },
      { remoteVncPort: 65536 },
      { port: 0 },
      { port: 2.5 },
      { extra: true },
    ]) {
      await expect(manager.connect({ host: 'work-box', ...values })).rejects.toThrow(
        'Invalid companion'
      );
    }
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(bridge.close).not.toHaveBeenCalled();
    expect(manager.status()).toEqual(baseline);
    expect(companionScreenOptionsSchema.safeParse({ host: '[::1]' }).success).toBe(true);
    for (const user of ['CONTOSO\\alice', 'alice@contoso.example']) {
      expect(companionScreenOptionsSchema.safeParse({ host: 'a'.repeat(255), user }).success).toBe(
        true
      );
    }
    expect(companionScreenOptionsSchema.safeParse({ host: 'a'.repeat(256) }).success).toBe(false);
    await manager.disconnect();
  });

  it.each([
    ['linux', 'Linux', 'x0vncserver'],
    ['darwin', 'Darwin', ''],
    ['windows', '', 'winvnc4.exe'],
    ['unknown', 'OtherUnix', ''],
  ])('provides a manual %s guide only after a working SSH tunnel', async (os, uname, program) => {
    const { manager, children, probeRfb, execFile, startBridge } = fixtures();
    probeRfb.mockResolvedValue(false);
    execFile.mockImplementation(async (_file, args) => ({
      stdout:
        args.at(-1) === '-s' ? uname : os === 'windows' ? 'Microsoft Windows [Version 10.0]' : '',
    }));
    const result = await manager.connect({
      host: 'desk',
      remoteVncPort: 5993,
      vncPassword: 'empty-me',
    });
    expect(result).toMatchObject({ state: 'needs_vnc_setup', remoteOs: os, remoteVncPort: 5993 });
    if (result.state !== 'needs_vnc_setup') throw new Error('Expected guide');
    expect(result.setupGuide.command).toContain(program);
    expect(result.setupGuide.instructions.join(' ')).toContain('5993');
    expect(result.setupGuide.instructionsZh.join(' ')).toContain('5993');
    if (os === 'windows') expect(result.setupGuide.command).toContain('LocalHost=1');
    if (os === 'linux') expect(result.setupGuide.command).toContain('-interface 127.0.0.1');
    expect(result).not.toHaveProperty('vncPassword');
    expect(startBridge).not.toHaveBeenCalled();
    expect(children[0].kill).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls.map((call) => call[1].slice(call[1].indexOf('--') + 2))).toEqual(
      os === 'darwin' || os === 'linux'
        ? [['uname', '-s']]
        : [
            ['uname', '-s'],
            ['cmd.exe', '/d', '/c', 'ver'],
          ]
    );
  });

  it('wakes an installed VNC server through an authenticated SSH endpoint and reprobes before opening the bridge', async () => {
    const { manager, probeRfb, execFile, children, startBridge } = fixtures();
    probeRfb.mockResolvedValueOnce(false);
    const output = Promise.withResolvers<{ stdout: string }>();
    execFile
      .mockImplementationOnce(async () => ({ stdout: 'Linux' }))
      .mockReturnValueOnce(output.promise)
      .mockResolvedValueOnce({ stdout: 'ORIA_VNC_PASSWORD=test1234' });
    const pending = manager.connect({ host: 'desk' });
    await vi.waitFor(() =>
      expect(manager.status()).toMatchObject({ state: 'connecting', phase: 'waking' })
    );
    expect(startBridge).not.toHaveBeenCalled();
    expect(execFile.mock.calls[1][1].join(' ')).toContain('-listen 127.0.0.1');
    expect(execFile.mock.calls[1][2]).toMatchObject({ timeout: 12_000, shell: false });
    expect(execFile.mock.calls[1][1]).toContain('ClearAllForwardings=yes');
    output.resolve({ stdout: '' });
    await expect(pending).resolves.toMatchObject({ state: 'connected', vncPassword: 'test1234' });
    expect(probeRfb).toHaveBeenCalledTimes(2);
    expect(children).toHaveLength(1);
    await manager.disconnect();
  });

  it('limits bootstrap to the current default-port setup and reconnects with the generated password', async () => {
    const { manager, execFile, probeRfb, startBridge } = fixtures();
    const endpoint = { host: 'desk', user: 'alice' };
    await expect(manager.bootstrapRemoteVnc(endpoint)).rejects.toThrow('Connect to the companion');
    probeRfb.mockResolvedValue(false);
    await expect(manager.connect(endpoint)).resolves.toMatchObject({ state: 'needs_vnc_setup' });
    await expect(manager.bootstrapRemoteVnc({ ...endpoint, host: 'other' })).rejects.toThrow(
      'Connect to the companion'
    );
    await expect(manager.bootstrapRemoteVnc({ ...endpoint, remoteVncPort: 5901 })).rejects.toThrow(
      'Connect to the companion'
    );
    let generatedPassword = '';
    execFile.mockImplementation(async (_file, args, options) => {
      if (args.at(-1) === '-s') return { stdout: 'Linux' };
      expect(options).toMatchObject({ timeout: 60_000, stdin: expect.any(String) });
      expect(args).toEqual(
        expect.arrayContaining(['ServerAliveInterval=15', 'ServerAliveCountMax=3'])
      );
      generatedPassword = (options as { stdin: string }).stdin.trim();
      expect(args.join(' ')).not.toContain(generatedPassword);
      return { stdout: 'ORIA_VNC_READY' };
    });
    probeRfb.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const connected = await manager.bootstrapRemoteVnc({ ...endpoint, remoteVncPort: 5900 });
    expect(generatedPassword).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(connected).toMatchObject({ state: 'connected', vncPassword: generatedPassword });
    expect(startBridge).toHaveBeenCalledOnce();
    await manager.disconnect();
  });

  it('returns the setup guide when provisioning fails or cannot be verified', async () => {
    const { manager, probeRfb, startBridge, execFile } = fixtures();
    probeRfb.mockResolvedValue(false);
    const endpoint = { host: 'desk' };
    await manager.connect(endpoint);
    execFile.mockImplementation(async (_file, args) => {
      if (args.at(-1) === '-s') return { stdout: 'Linux' };
      throw new Error('private remote output');
    });
    const result = await manager.bootstrapRemoteVnc(endpoint);
    expect(result).toMatchObject({
      state: 'needs_vnc_setup',
      bootstrapFailed: true,
      bootstrapFailure: 'install',
    });
    expect(JSON.stringify(result)).not.toContain('private remote output');
    expect(startBridge).not.toHaveBeenCalled();
  });

  it.each([
    ['timeout', { killed: true }],
    ['permission', { stderr: 'sudo: a password is required\nORIA_VNC_FAILURE=download' }],
    ['download', { stderr: 'ORIA_VNC_FAILURE=download\r\n' }],
    ['desktop', { stderr: 'ORIA_VNC_FAILURE=desktop\n' }],
  ])('reports a sanitized %s failure and keeps the setup guide', async (failure, detail) => {
    const { manager, probeRfb, execFile } = fixtures();
    const endpoint = { host: 'desk' };
    probeRfb.mockResolvedValue(false);
    await manager.connect(endpoint);
    execFile.mockImplementation(async (_file, args) => {
      if (args.at(-1) === '-s') return { stdout: 'Linux' };
      throw Object.assign(new Error('private remote output'), { code: 1, ...detail });
    });
    const result = await manager.bootstrapRemoteVnc(endpoint);
    expect(result).toMatchObject({
      state: 'needs_vnc_setup',
      bootstrapFailure: failure,
      setupGuide: expect.any(Object),
    });
    expect(JSON.stringify(result)).not.toContain('private remote output');
  });

  it('aborts an in-flight bootstrap SSH command and closes its tunnel', async () => {
    const { manager, children, probeRfb, execFile, startBridge } = fixtures();
    const endpoint = { host: 'desk' };
    probeRfb.mockResolvedValue(false);
    await manager.connect(endpoint);
    let bootstrapSignal: AbortSignal | undefined;
    execFile.mockImplementation(async (_file, args, options) => {
      if (args.at(-1) === '-s') return { stdout: 'Linux' };
      const { signal } = options as { signal: AbortSignal };
      bootstrapSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const deployment = manager.bootstrapRemoteVnc(endpoint);
    await vi.waitFor(() => expect(bootstrapSignal).toBeDefined());
    expect(manager.status()).toMatchObject({ state: 'connecting', phase: 'deploying' });
    const cancelled = manager.disconnect(endpoint);
    expect(bootstrapSignal?.aborted).toBe(true);
    await expect(cancelled).resolves.toEqual({ state: 'disconnected' });
    await expect(deployment).resolves.toEqual({ state: 'disconnected' });
    expect(children[1].kill).toHaveBeenCalledOnce();
    expect(startBridge).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')(
    'builds POSIX-valid Linux remote scripts with an explicit loopback listener and private credential file',
    () => {
      for (const action of ['wake', 'bootstrap', 'credential'] as const) {
        const command = remoteVncCommand('linux', action, 'example1')!;
        expect(spawnSync('sh', ['-n'], { input: command.args.join(' ') }).status).toBe(0);
        const inner = command.args[2].slice(1, -1).replaceAll("'\\''", "'");
        expect(spawnSync('sh', ['-n'], { input: inner }).status).toBe(0);
        expect(inner).toContain('-localhost -listen 127.0.0.1 -noipv6');
        expect(inner).toContain('umask 077');
      }
    }
  );

  it('uses the OpenSSH Windows banner to fetch the registry in one 20-second SSH command', async () => {
    const { manager, children, execFile } = fixtures(false);
    const { encoded, password } = newRemoteVncCredential();
    const output = String.raw`ProgramFiles=C:\Program Files
ProgramFiles(x86)=C:\Program Files (x86)
SERVICE_NAME: TigerVNC
    TYPE               : 10 WIN32_OWN_PROCESS
    STATE              : 4  RUNNING
HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\TigerVNC
    ImagePath    REG_EXPAND_SZ    "C:\Program Files\TigerVNC Server\winvnc4.exe" -service

HKEY_LOCAL_MACHINE\SOFTWARE\TigerVNC\WinVNC4
    OriaManaged    REG_DWORD    0x1
    LocalHost    REG_DWORD    0x1
    PortNumber    REG_DWORD    0x170c
    SecurityTypes    REG_SZ    VncAuth,TLSVnc
    Password    REG_BINARY    ${encoded.toUpperCase()}`;
    execFile.mockResolvedValue({ stdout: output });
    const pending = manager.connect({ host: 'lab-win' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stderr.emit(
      'data',
      Buffer.from(
        'debug1: Remote protocol version 2.0, remote software version OpenSSH_for_Windows_9.5\r\n'
      )
    );
    children[0].ready();
    await expect(pending).resolves.toMatchObject({
      state: 'connected',
      remoteOs: 'windows',
      vncPassword: password,
    });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(
      readRemoteVncCredential(output.replace('STATE', '状态').replace('RUNNING', '正在运行'))
    ).toBe(password);
    const [, args, options] = execFile.mock.calls[0];
    expect(args.join(' ')).toContain('sc.exe query TigerVNC');
    expect(args.join(' ')).toContain(
      String.raw`reg.exe query HKLM\SOFTWARE\WOW6432Node\TigerVNC\WinVNC4`
    );
    expect(args.join(' ')).not.toMatch(/powershell|ciminstance/i);
    expect(options).toMatchObject({ timeout: 20_000 });
    for (const [before, after] of [
      ['4  RUNNING', '1  STOPPED'],
      ['OriaManaged', 'Other'],
      ['LocalHost', 'Other'],
      ['0x170c', '0x170d'],
      ['VncAuth,TLSVnc', 'VncAuth,None'],
      ['winvnc4.exe', 'other.exe'],
      ['REG_BINARY', 'REG_SZ'],
      [encoded.toUpperCase(), encoded.slice(2)],
    ])
      expect(readRemoteVncCredential(output.replace(before, after))).toBeUndefined();
    const wow = output.replace('Files\\TigerVNC Server', 'Files (x86)\\TigerVNC Server');
    expect(readRemoteVncCredential(wow)).toBeUndefined();
    expect(
      readRemoteVncCredential(wow.replace('SOFTWARE\\TigerVNC', 'SOFTWARE\\WOW6432Node\\TigerVNC'))
    ).toBe(password);
    await manager.disconnect();
  });

  it('resolves a saved WSL binding and forwards, wakes, deploys and reads credentials on 5901', async () => {
    const home = await mkdtemp(join(tmpdir(), 'oria-wsl-'));
    dirs.push(home);
    await mkdir(join(home, '.ssh'));
    await writeFile(
      join(home, '.ssh', 'config'),
      String.raw`Host lab-wsl
  RemoteCommand & 'C:\Program Files\WSL\wsl.exe' -d Ubuntu-24.04 --cd ~
Host lab-win
  RemoteCommand none
`
    );
    const hosts = await listLocalSshConfigHosts(home);
    expect(hosts[0]).toMatchObject({
      alias: 'lab-wsl',
      wslDistro: 'Ubuntu-24.04',
      remoteVncPort: 5901,
    });
    expect(hosts[1]).not.toHaveProperty('wslDistro');
    const { manager, spawn, probeRfb, execFile } = fixtures(true, home);
    const binding = { host: 'lab-wsl', remoteVncPort: 5900 };
    probeRfb.mockResolvedValue(false);
    const setup = await manager.connect(binding);
    expect(setup).toMatchObject({
      state: 'needs_vnc_setup',
      remoteOs: 'linux',
      remoteVncPort: 5901,
    });
    expect(spawn.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['RemoteCommand=none', '-N', '-L', '127.0.0.1:42000:127.0.0.1:5901'])
    );
    expect(execFile).toHaveBeenCalledTimes(1);
    const [, args, options] = execFile.mock.calls[0];
    expect(args.slice(-8)).toEqual([
      '-d',
      '"Ubuntu-24.04"',
      '--cd',
      '~',
      '--',
      'sh',
      '-c',
      '"exec sh -s"',
    ]);
    expect(args).toContain('wsl.exe');
    expect(options).toMatchObject({ stdin: expect.stringContaining('-rfbport 5901') });
    expect((options as { stdin: string }).stdin).not.toContain('5900');
    probeRfb.mockResolvedValueOnce(false).mockResolvedValue(true);
    execFile.mockResolvedValueOnce({ stdout: 'ORIA_VNC_READY' });
    await expect(manager.bootstrapRemoteVnc(binding)).resolves.toMatchObject({
      state: 'connected',
      remoteVncPort: 5901,
      vncPassword: expect.stringMatching(/^[\w-]{8}$/),
    });
    const bootstrap = execFile.mock.calls[1];
    expect(bootstrap[2]).toMatchObject({
      timeout: 60_000,
      stdin: expect.stringContaining('apt-get -y -q install x11vnc xvfb'),
    });
    expect(bootstrap[1]).toEqual(args);
    await manager.disconnect(binding);
    execFile.mockResolvedValue({ stdout: 'ORIA_VNC_PASSWORD=pass1234' });
    await expect(manager.connect(binding)).resolves.toMatchObject({
      state: 'connected',
      vncPassword: 'pass1234',
    });
    expect(execFile.mock.calls[2][2]).toMatchObject({
      timeout: 20_000,
      stdin: expect.stringContaining('ORIA_VNC_PASSWORD'),
    });
    await manager.disconnect(binding);
    expect(manager.status().state).toBe('disconnected');
    await expect(
      manager.connect({ host: 'other', wslDistro: 'Debian', remoteVncPort: 5994 })
    ).resolves.toMatchObject({
      state: 'connected',
      remoteOs: 'linux',
      remoteVncPort: 5994,
      vncPassword: null,
    });
    expect(execFile).toHaveBeenCalledTimes(3);
    await manager.disconnect();
  });

  it.skipIf(process.platform === 'win32')(
    'executes the WSL shell payload for a headless bootstrap, wake and reconnect',
    async () => {
      const home = await mkdtemp(join(tmpdir(), 'oria-wsl-shell-'));
      dirs.push(home);
      const bin = join(home, 'bin');
      await mkdir(bin);
      // Stand in for the Linux system tools while actually executing the generated sh input.
      const commands = {
        uname: 'case "$1" in -r) echo microsoft-standard;; *) echo Linux;; esac',
        Xvfb: 'exit 0',
        x11vnc: 'case "$*" in *-finddpy*) exit 1;; esac\nprintf "%s\\n" "$@" > "$HOME/args"',
        ss: '[ "$3" = "sport = :5901" ] || exit 1\nif [ -f "$HOME/args" ]; then echo "LISTEN 0 1 127.0.0.1:5901"; fi',
        ...(process.platform === 'darwin'
          ? {
              stat: 'case "$2" in %u:%a) exec /usr/bin/stat -f %u:%Lp "$3";; %u:%a:%s) exec /usr/bin/stat -f %u:%Lp:%z "$3";; esac',
            }
          : {}),
      };
      for (const [name, body] of Object.entries(commands)) {
        await writeFile(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
      }
      function run(action: 'bootstrap' | 'wake' | 'credential') {
        const command = remoteVncCommand(
          'linux',
          action,
          action === 'bootstrap' ? 'dummy123' : '',
          5901,
          'Ubuntu-24.04'
        )!;
        const { status, stdout, stderr } = spawnSync('sh', ['-c', 'exec sh -s'], {
          input: command.stdin,
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: home,
            WSL_DISTRO_NAME: 'Ubuntu-24.04',
            PATH: bin + ':' + process.env.PATH,
          },
        });
        expect(status, stderr).toBe(0);
        return stdout.trim();
      }
      expect(run('credential')).toBe('');
      expect(run('bootstrap')).toBe('ORIA_VNC_READY');
      let args = (await readFile(join(home, 'args'), 'utf8')).trim().split('\n');
      expect(args).toEqual(
        expect.arrayContaining(['-display', ':98', '-localhost', '-noipv6', '-rfbport', '5901'])
      );
      expect(args).not.toContain('dummy123');
      expect(run('credential')).toBe('ORIA_VNC_PASSWORD=dummy123');
      await rm(join(home, 'args'));
      run('wake');
      args = (await readFile(join(home, 'args'), 'utf8')).trim().split('\n');
      expect(args).toContain(join(home, '.local/share/oria/companion-vnc-5901/credential'));
    }
  );

  it('keeps Windows bootstrap credentials out of SSH argv and uses the WinVNC password format', () => {
    const credential = newRemoteVncCredential();
    const command = remoteVncCommand('windows', 'bootstrap', credential.encoded)!;
    expect(readRemoteVncCredential(`ORIA_VNC_CREDENTIAL=${credential.encoded}`)).toBe(
      credential.password
    );
    expect(command.stdin).toContain(credential.encoded + '\n');
    expect(command.args.join(' ')).not.toContain(credential.encoded);
    expect(command.stdin).toContain('LocalHost -Value 1');
    expect(command.stdin).toContain('PortNumber -Value 5900');
    expect(command.stdin).toContain('SecurityTypes -Value VncAuth');
    expect(command.stdin).toContain('/MERGETASKS=!installservice,!startservice');
    expect(command.stdin).toContain('$download.Wait(20000)');
    expect(command.stdin).toContain('$install.WaitForExit(30000)');
    expect(command.stdin).toContain('$install.Kill()');
    expect(command.stdin?.endsWith('ORIA_VNC_SCRIPT_END\n')).toBe(true);
    const loader = Buffer.from(command.args.at(-1)!, 'base64').toString('utf16le');
    expect(loader).toContain('ORIA_VNC_SCRIPT_END');
    expect(loader).not.toContain('ReadToEnd');
    expect(command.stdin).not.toContain('0.0.0.0');
  });

  it.each([
    [
      'Tailscale SSH requires a browser check.\r\nPermission denied (publickey).',
      'Tailscale SSH requires a browser approval check. Switch the Tailscale ACL to accept, or connect via sshd on port 8022.',
    ],
    [
      'To authenticate, visit https://login.tailscale.com/a/test-approval',
      'Tailscale SSH requires a browser approval check. Switch the Tailscale ACL to accept, or connect via sshd on port 8022.',
    ],
    [
      'ssh: connect to host desk port 8022: Connection refused',
      'SSH connection was refused. Check that sshd is running and the SSH port (22 or 8022) is correct.',
    ],
    [
      'ssh: connect to host desk port 22: No route to host',
      'Could not reach the companion host. Check network or Tailscale connectivity and host address.',
    ],
    [
      'ssh: connect to host desk port 22: Network is unreachable',
      'Could not reach the companion host. Check network or Tailscale connectivity and host address.',
    ],
    [
      'ssh: Could not resolve hostname desk: Name or service not known',
      'Could not reach the companion host. Check network or Tailscale connectivity and host address.',
    ],
    [
      'ssh: connect to host desk port 22: Operation timed out',
      'SSH connection timed out. Check that the companion host is online and reachable.',
    ],
    [
      'ssh: connect to host desk port 22: Connection timed out',
      'SSH connection timed out. Check that the companion host is online and reachable.',
    ],
  ])('classifies SSH tunnel stderr: %s', async (stderr, message) => {
    const { manager, children, startBridge } = fixtures(false);
    const connection = manager.connect({ host: 'desk' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stderr.emit('data', Buffer.from(stderr));
    children[0].emit('close', 255);
    await expect(connection).resolves.toMatchObject({ state: 'error', message });
    expect(startBridge).not.toHaveBeenCalled();
  });

  it('shows sanitized authentication and forwarding errors, and revokes a lost connection', async () => {
    const { manager, children, bridge, startBridge } = fixtures(false);
    const first = manager.connect({ host: 'desk', vncPassword: 'secret' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stderr.emit('data', Buffer.from('private-name: Permission denied (publickey)'));
    children[0].emit('close', 255);
    expect(await first).toMatchObject({
      state: 'error',
      message: expect.stringContaining('authentication'),
    });
    expect(JSON.stringify(manager.status())).not.toMatch(/private-name|secret/);
    expect(startBridge).not.toHaveBeenCalled();
    const next = manager.connect({ host: 'desk' });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].ready();
    expect((await next).state).toBe('connected');
    children[1].stderr.emit(
      'data',
      Buffer.from('channel 2: open failed: administratively prohibited')
    );
    expect(manager.status()).toMatchObject({
      state: 'error',
      message: expect.stringContaining('port forwarding'),
    });
    await manager.disconnect();
    expect(bridge.close).toHaveBeenCalledTimes(1);
  });

  it('cleans up a bridge that starts after disconnect and serializes a concurrent replacement', async () => {
    const { manager, startBridge, children, bridge } = fixtures();
    const late = Promise.withResolvers<typeof bridge>();
    startBridge.mockImplementationOnce(() => late.promise);
    const first = manager.connect({ host: 'first' });
    await vi.waitFor(() => expect(startBridge).toHaveBeenCalledTimes(1));
    const disconnected = manager.disconnect();
    const next = manager.connect({ host: 'next' });
    expect(manager.status()).toEqual({ state: 'connecting', host: 'next' });
    expect(children).toHaveLength(1);
    expect(children[0].kill).toHaveBeenCalledOnce();
    const lateBridge = { ...bridge, close: vi.fn(async () => {}) };
    late.resolve(lateBridge);
    await disconnected;
    expect(await first).toEqual({ state: 'disconnected' });
    expect((await next).state).toBe('connected');
    expect(lateBridge.close).toHaveBeenCalledOnce();
    expect(bridge.close).not.toHaveBeenCalled();
    await manager.disconnect();
  });

  it('leaves a newer tunnel and its credentials alone when an old endpoint disconnects', async () => {
    const { manager, children, bridge } = fixtures();
    const next = await manager.connect({
      host: 'work',
      remoteVncPort: 5901,
      vncPassword: 'ephemeral',
    });
    await expect(manager.disconnect({ host: 'work', remoteVncPort: 5900 })).resolves.toEqual({
      state: 'disconnected',
    });
    expect(manager.status()).toEqual(next);
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(bridge.close).not.toHaveBeenCalled();
    await expect(
      manager.disconnect({ host: 'work', port: 22, remoteVncPort: 5901 })
    ).resolves.toEqual({ state: 'disconnected' });
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it('requires OpenSSH to confirm the exact listener before trusting a local port', async () => {
    const { manager, children, probeRfb } = fixtures(false);
    const pending = manager.connect({ host: 'no-forward' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].stderr.emit('data', Buffer.from('debug1: Entering interactive session.\n'));
    expect(await pending).toMatchObject({
      state: 'error',
      message: expect.stringContaining('loopback forward'),
    });
    expect(probeRfb).not.toHaveBeenCalled();
    expect(children[0].kill).toHaveBeenCalledOnce();
  });

  it('disconnects during SSH startup, before any remote probe or bridge can start', async () => {
    const { manager, children, probeRfb, startBridge } = fixtures(false);
    const waiting = manager.connect({ host: 'slow' });
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await expect(manager.disconnect()).resolves.toEqual({ state: 'disconnected' });
    children[0].ready();
    await expect(waiting).resolves.toEqual({ state: 'disconnected' });
    expect(children[0].kill).toHaveBeenCalledOnce();
    expect(probeRfb).not.toHaveBeenCalled();
    expect(startBridge).not.toHaveBeenCalled();
  });

  it('closes a silent RFB socket when the banner deadline expires', async () => {
    const { deps, children, startBridge } = fixtures();
    const manager = createCompanionScreenManager({ ...deps, probeRfb: undefined });
    const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    connectSocket.mockReturnValue(socket);
    const result = await manager.connect({ host: 'silent' });
    expect(result).toMatchObject({ state: 'needs_vnc_setup', host: 'silent' });
    expect(socket.destroy).toHaveBeenCalled();
    expect(startBridge).not.toHaveBeenCalled();
    expect(children[0].kill).toHaveBeenCalledOnce();
  });

  it('cleans up a failed bridge start and masks its raw error', async () => {
    const { manager, children, startBridge } = fixtures();
    startBridge.mockRejectedValue(new Error('private token or /local/path'));
    const result = await manager.connect({ host: 'desk' });
    expect(result.state).toBe('error');
    expect(JSON.stringify(result)).not.toContain('private');
    expect(children[0].kill).toHaveBeenCalledOnce();
  });

  it('retries a refused probe and accepts a fragmented 12-byte RFB banner', async () => {
    const { deps } = fixtures();
    const manager = createCompanionScreenManager({ ...deps, probeRfb: undefined });
    function socket() {
      return Object.assign(new EventEmitter(), { destroy: vi.fn() });
    }
    const refused = socket();
    const ready = socket();
    connectSocket
      .mockImplementationOnce(() => {
        queueMicrotask(() => refused.emit('error', new Error('ECONNREFUSED')));
        return refused;
      })
      .mockImplementationOnce(() => {
        queueMicrotask(() => {
          ready.emit('data', Buffer.from('RFB 003.'));
          ready.emit('data', Buffer.from('008\n'));
        });
        return ready;
      });
    expect((await manager.connect({ host: 'desk' })).state).toBe('connected');
    expect(connectSocket.mock.calls).toEqual([
      [{ host: '127.0.0.1', port: 42000, signal: expect.anything() }],
      [{ host: '127.0.0.1', port: 42000, signal: expect.anything() }],
    ]);
    expect(refused.destroy).toHaveBeenCalled();
    expect(ready.destroy).toHaveBeenCalled();
    await manager.disconnect();
  });
});

describe('local SSH config discovery', () => {
  async function configHome() {
    const home = await mkdtemp(join(tmpdir(), 'oria-hosts-'));
    dirs.push(home);
    await mkdir(join(home, '.ssh'));
    return home;
  }

  it('lists only literal aliases, parses quoted paths and comments, and honors first values', async () => {
    const home = await configHome();
    await writeFile(
      join(home, '.ssh', 'config'),
      [
        'Include id_private',
        'Host Dev Test',
        '  Hostname = host.local',
        '  User "dev"',
        '  IdentityFile "~/.ssh/key #1" # comment',
        '  Port 2222',
        'Match exec "malicious command"',
        '  IdentityFile must-not-leak',
        '  User wrong',
        'Host dev -bad',
        '  Port 80',
        'Host backup',
        'Host * !test',
        '  User fallback',
        '  Port 2022',
        'Host *.example',
        '  User other',
      ].join('\n')
    );
    await writeFile(join(home, '.ssh', 'id_private'), 'Host forbidden');
    expect(await listLocalSshConfigHosts(home)).toEqual([
      { alias: 'Dev', host: 'host.local', user: 'dev', port: 2222, keyPath: '~/.ssh/key #1' },
      { alias: 'Test', host: 'host.local', user: 'dev', port: 2222, keyPath: '~/.ssh/key #1' },
      { alias: 'backup', host: 'backup', user: 'fallback', port: 2022, keyPath: '' },
    ]);
  });

  it('accepts a missing config, bounds reads, and does not follow config symlinks', async () => {
    const home = await configHome();
    const file = join(home, '.ssh', 'config');
    expect(await listLocalSshConfigHosts(home)).toEqual([]);
    await writeFile(file, 'Host large\n' + ' '.repeat(256 * 1024));
    expect(await listLocalSshConfigHosts(home)).toEqual([]);
    if (process.platform !== 'win32') {
      await rm(file);
      await writeFile(join(home, '.ssh', 'key'), 'Host private');
      await symlink('key', file);
      expect(await listLocalSshConfigHosts(home)).toEqual([]);
    }
  });

  it('filters effective RemoteCommands with first-value ordering, wildcard matches and exclusions', async () => {
    const home = await configHome();
    await writeFile(
      join(home, '.ssh', 'config'),
      [
        'Host lab-win studio',
        'Host lab-wsl',
        String.raw`  RemoteCommand & 'C:\Program Files\WSL\wsl.exe' -d Ubuntu-24.04 --cd ~`,
        'Host linux-shell',
        '  RemoteCommand WSL -d Ubuntu',
        'Host unrelated',
        '  RemoteCommand echo wsl.exe',
        'Host BOX-keep',
        '  RemoteCommand = "NoNe" # disables a later command',
        'Host box-* !box-exempt',
        '  RemoteCommand start session',
        'Host box-later',
        '  RemoteCommand none',
        'Host box-exempt',
        'Host plain',
        'Match exec "do not execute"',
        '  RemoteCommand ignored',
        'Host plain',
        '  RemoteCommand none',
        'Host literal',
        '  RemoteCommand "some program" --mode interactive',
        'Host args',
        '  RemoteCommand none extra',
        'Host [2001:db8::?] ![2001:db8::3]',
        '  RemoteCommand start session',
        'Host [2001:db8::2] [2001:db8::3]',
      ].join('\n')
    );
    expect((await listLocalSshConfigHosts(home)).map(({ alias }) => alias)).toEqual([
      'lab-win',
      'studio',
      'lab-wsl',
      'linux-shell',
      'BOX-keep',
      'box-exempt',
      'plain',
      '[2001:db8::3]',
    ]);
  });
});

describe('companion host reachability', () => {
  const host = (alias: string, address: string, port: number) => ({
    alias,
    host: address,
    port,
    user: 'alice',
    keyPath: '~/.ssh/key',
  });

  it.each([
    ['  Port 8022\n', undefined, 8022],
    ['', 8022, 8022],
  ])(
    'resolves an SSH alias with config %j and explicit port %s',
    async (portLine, port, expected) => {
      const home = await mkdtemp(join(tmpdir(), 'oria-probe-'));
      try {
        await mkdir(join(home, '.ssh'));
        await writeFile(
          join(home, '.ssh', 'config'),
          'Host lab-wsl\n  HostName lab.local\n' + portLine
        );
        vi.mocked(homedir).mockReturnValueOnce(home);
        const socket = Object.assign(new EventEmitter(), {
          destroy: vi.fn(),
          remoteAddress: '192.0.2.10',
        });
        connectSocket.mockImplementationOnce(() => {
          queueMicrotask(() => socket.emit('connect'));
          return socket;
        });
        await expect(probeCompanionHost({ host: 'LAB-WSL', port })).resolves.toEqual({
          reachable: 'online',
          resolvedAddress: '192.0.2.10',
        });
        expect(connectSocket.mock.calls).toEqual([[{ host: 'lab.local', port: expected }]]);
        expect(socket.destroy).toHaveBeenCalledOnce();
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    }
  );

  it('bounds outstanding sockets, probes resolved addresses, and preserves order within each status', async () => {
    const hosts = Array.from({ length: 8 }, (_, i) => host('alias-' + i, 'host-' + i, 2200 + i));
    hosts[1].host = '[::1]';
    const sockets: (EventEmitter & { destroy: ReturnType<typeof vi.fn> })[] = [];
    let active = 0;
    let peak = 0;
    connectSocket.mockImplementation(() => {
      active++;
      peak = Math.max(peak, active);
      const socket = Object.assign(new EventEmitter(), {
        destroy: vi.fn(() => {
          active--;
        }),
      });
      sockets.push(socket);
      return socket;
    });
    const scan = probeCompanionHosts(hosts);
    expect(sockets).toHaveLength(5);
    Object.assign(sockets[4], { remoteAddress: '192.0.2.13' });
    sockets[4].emit('connect');
    sockets[2].emit('error', new Error('ECONNREFUSED'));
    sockets[1].emit('connect');
    await Promise.resolve();
    expect(sockets).toHaveLength(8);
    sockets[7].emit('connect');
    sockets[6].emit('error', new Error('ENOTFOUND'));
    sockets[5].emit('connect');
    sockets[3].emit('close');
    sockets[0].emit('connect');
    const results = await scan;
    expect(results).toEqual([
      ...[0, 1, 4, 5, 7].map((i) => ({
        ...hosts[i],
        reachable: 'online',
        ...(i === 4 ? { resolvedAddress: '192.0.2.13' } : {}),
      })),
      ...[2, 3, 6].map((i) => ({ ...hosts[i], reachable: 'offline' })),
    ]);
    expect(connectSocket.mock.calls).toEqual(
      hosts.map(({ host, port }, i) => [{ host: i === 1 ? '::1' : host, port }])
    );
    expect(peak).toBe(5);
    expect(active).toBe(0);
    for (const socket of sockets) expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('releases a socket with no DNS or connection events after 1800 ms and ignores late completion', async () => {
    vi.useFakeTimers();
    try {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      connectSocket.mockReturnValueOnce(socket).mockImplementationOnce(() => {
        throw new Error('connection failed');
      });
      const hosts = [host('pending', 'silent.example', 22), host('failed', 'failed.example', 22)];
      const scan = probeCompanionHosts(hosts);
      await vi.advanceTimersByTimeAsync(1799);
      expect(socket.destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await scan).toEqual(hosts.map((entry) => ({ ...entry, reachable: 'offline' })));
      socket.emit('connect');
      socket.emit('error', new Error('late'));
      socket.emit('close');
      expect(socket.destroy).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
