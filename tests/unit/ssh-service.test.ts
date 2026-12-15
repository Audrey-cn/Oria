import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSshConfigDumpForTests } from '../../electron/modules/ssh/host-keys';

// Deterministic: never read the developer's real ssh config.
setSshConfigDumpForTests(() => undefined);

const mocks = vi.hoisted(() => ({
  userData: '',
  probe: vi.fn(),
  transports: [] as Array<{
    closed: PromiseWithResolvers<{ errorClass?: string }>;
    close: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
}));

vi.mock('../../electron/modules/ssh/probe', () => ({
  probeSshConnection: (...args: unknown[]) => mocks.probe(...args),
}));

vi.mock('../../electron/modules/ssh/connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/modules/ssh/connection')>();
  return {
    ...actual,
    async openSshTransport(...args: unknown[]) {
      const result = await mocks.probe(...args);
      if (!result.ok) throw new actual.SshConnectionError(result.errorClass, result.message);
      const closed = Promise.withResolvers<{ errorClass?: string }>();
      const close = vi.fn(async () => closed.resolve({}));
      mocks.transports.push({ closed, close });
      return {
        closed: closed.promise,
        close,
        remoteDirectory: result.remoteDirectory,
        listWorkspace: result.listWorkspace,
        readWorkspaceText: result.readWorkspaceText,
        createWorkspaceText: result.createWorkspaceText,
        updateWorkspaceText: result.updateWorkspaceText,
        runWorkspaceCommand: result.runWorkspaceCommand,
      };
    },
  };
});

import { sshService } from '../../electron/modules/ssh/service';

const addRequest = {
  name: 'deploy box',
  host: 'box.example',
  port: 2222,
  username: 'deploy',
  authMethod: 'key' as const,
  keyPath: '/home/u/.ssh/id_ed25519',
};

describe('sshService truthful connect', () => {
  beforeEach(() => {
    mocks.userData = mkdtempSync(join(tmpdir(), 'ssh-service-test-'));
    mocks.probe.mockReset();
    mocks.transports.length = 0;
  });

  afterEach(() => {
    sshService.closeAll();
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it('launches SSH config aliases without overriding their routing', () => {
    const args = sshService.buildTerminalArgs({ source: 'ssh-config', host: 'my-build' });
    expect(args).toContain('-tt');
    expect(args).not.toContain('RemoteCommand=none');
    expect(args).toContain('StrictHostKeyChecking=ask');
    expect(args).not.toContain('StrictHostKeyChecking=accept-new');
    expect(args.some((arg) => arg.startsWith('UserKnownHostsFile='))).toBe(true);
    setSshConfigDumpForTests(() => 'stricthostkeychecking false\nuserknownhostsfile /x/kh\n');
    const untouched = sshService.buildTerminalArgs({ source: 'ssh-config', host: 'build' });
    expect(untouched.some((arg) => arg.startsWith('StrictHostKeyChecking'))).toBe(false);
    setSshConfigDumpForTests(() => undefined);
    expect(args).toContain('ClearAllForwardings=yes');
    expect(args).not.toContain('-l');
    expect(args).not.toContain('-p');
    expect(args.slice(-2)).toEqual(['--', 'my-build']);
  });

  it('passes a saved identity path, username and port as individual argv entries', async () => {
    const host = await sshService.add({
      ...addRequest,
      host: '[::1]',
      keyPath: '/home/u/.ssh/build key',
    });
    expect(sshService.buildTerminalArgs({ source: 'saved', id: host.id }).slice(-8)).toEqual([
      '-l',
      'deploy',
      '-p',
      '2222',
      '-i',
      '/home/u/.ssh/build key',
      '--',
      '::1',
    ]);
  });

  it.each(['-oProxyCommand=bad', 'user@host', 'box;bad', 'a\nb', '$(bad)', 'a'.repeat(256)])(
    'rejects a malformed SSH config target %j',
    (host) => {
      expect(() => sshService.buildTerminalArgs({ source: 'ssh-config', host })).toThrow(
        /invalid ssh host/i
      );
    }
  );

  it.each([
    { host: 'box;bad' },
    { username: 'deploy;bad' },
    { port: 65_536 },
    { keyPath: '-----BEGIN OPENSSH PRIVATE KEY-----' },
  ])('revalidates unsafe saved SSH data %j before launching', async (invalid) => {
    const host = await sshService.add({ ...addRequest, ...invalid });
    expect(() => sshService.buildTerminalArgs({ source: 'saved', id: host.id })).toThrow(
      /invalid ssh/i
    );
  });

  it('connect records connected after the transport is ready', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockResolvedValue({ ok: true });

    const connected = await sshService.connect(created.id);

    expect(mocks.probe).toHaveBeenCalledWith(
      {
        host: 'box.example',
        port: 2222,
        username: 'deploy',
        authMethod: 'key',
        keyPath: '/home/u/.ssh/id_ed25519',
      },
      { signal: expect.any(AbortSignal) }
    );
    expect(connected.status).toBe('connected');
    expect(connected.lastConnectedAt).toBeDefined();
    expect(connected.errorMessage).toBeUndefined();

    const persisted = await sshService.list();
    expect(persisted.connections[0]?.status).toBe('connected');
  });

  it('records a transport loss without another renderer action', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockResolvedValue({ ok: true });
    await sshService.connect(created.id);

    mocks.transports[0].closed.resolve({ errorClass: 'timeout' });

    await vi.waitFor(async () => {
      expect((await sshService.list()).connections[0]).toMatchObject({
        status: 'error',
        errorClass: 'timeout',
      });
    });
  });

  it('retries a lost connection and stops after a permanent authentication error', async () => {
    vi.useFakeTimers();
    try {
      const created = await sshService.add(addRequest);
      mocks.probe
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok: false, errorClass: 'unreachable', message: 'offline' })
        .mockResolvedValueOnce({ ok: false, errorClass: 'host-key-changed', message: 'changed' });
      await sshService.connect(created.id);
      mocks.transports[0].closed.resolve({ errorClass: 'timeout' });
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(1_000);
      expect(mocks.probe).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(mocks.probe).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.probe).toHaveBeenCalledTimes(3);
      expect((await sshService.list()).connections[0].errorClass).toBe('host-key-changed');
    } finally {
      sshService.closeAll();
      vi.useRealTimers();
    }
  });

  it('cancels a scheduled reconnect when the user disconnects', async () => {
    vi.useFakeTimers();
    try {
      const created = await sshService.add(addRequest);
      mocks.probe.mockResolvedValue({ ok: true });
      await sshService.connect(created.id);
      mocks.transports[0].closed.resolve({ errorClass: 'unreachable' });
      await vi.advanceTimersByTimeAsync(0);
      await sshService.disconnect(created.id);
      await vi.advanceTimersByTimeAsync(20_000);

      expect(mocks.probe).toHaveBeenCalledTimes(1);
      expect((await sshService.list()).connections[0].status).toBe('disconnected');
    } finally {
      sshService.closeAll();
      vi.useRealTimers();
    }
  });

  it('restores a connection after a transient transport failure', async () => {
    vi.useFakeTimers();
    try {
      const created = await sshService.add(addRequest);
      mocks.probe.mockResolvedValue({ ok: true });
      await sshService.connect(created.id);
      mocks.transports[0].closed.resolve({ errorClass: 'unreachable' });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(mocks.probe).toHaveBeenCalledTimes(2);
      expect((await sshService.list()).connections[0].status).toBe('connected');
    } finally {
      sshService.closeAll();
      vi.useRealTimers();
    }
  });

  it('checks the canonical workspace again on reconnect and refuses a different path', async () => {
    vi.useFakeTimers();
    try {
      const created = await sshService.add({ ...addRequest, remoteDirectory: '/work/link' });
      mocks.probe
        .mockResolvedValueOnce({ ok: true, remoteDirectory: '/work/original' })
        .mockResolvedValueOnce({ ok: true, remoteDirectory: '/work/changed' });
      await sshService.connect(created.id);
      mocks.transports[0].closed.resolve({ errorClass: 'unreachable' });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(mocks.probe.mock.calls[1][0]).toMatchObject({ remoteDirectory: '/work/link' });
      expect(mocks.transports[1].close).toHaveBeenCalledOnce();
      expect((await sshService.list()).connections[0]).toMatchObject({
        status: 'error',
        errorClass: 'workspace-unavailable',
      });
    } finally {
      sshService.closeAll();
      vi.useRealTimers();
    }
  });

  it('drops a directory result after the transport is disconnected', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const listing = Promise.withResolvers<{
      directory: string;
      entries: string[];
      truncated: boolean;
    }>();
    mocks.probe.mockResolvedValue({
      ok: true,
      remoteDirectory: '/work',
      listWorkspace: () => listing.promise,
    });
    await sshService.connect(created.id);
    const pending = sshService.listWorkspace(created.id);
    await sshService.disconnect(created.id);
    listing.resolve({ directory: '/work', entries: ['obsolete'], truncated: false });

    await expect(pending).rejects.toThrow(/connection changed/);
  });

  it('uses the active workspace transport for listing, snippets and Git status', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const runWorkspaceCommand = vi
      .fn()
      .mockResolvedValueOnce({
        outcome: 'exited',
        exitCode: 0,
        output: '[{"name":"notes.md","type":"file","size":5,"mtimeMs":10}]',
      })
      .mockResolvedValueOnce({ outcome: 'exited', exitCode: 0, output: '["version","aGVs"]' })
      .mockResolvedValueOnce({ outcome: 'exited', exitCode: 0, output: '' });
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', runWorkspaceCommand });
    await sshService.connect(created.id);

    await expect(sshService.listRemoteDirectory(created.id)).resolves.toEqual([
      { name: 'notes.md', path: '/work/notes.md', type: 'file', size: 5, mtimeMs: 10 },
    ]);
    await expect(sshService.readRemoteFileSnippet(created.id, '../notes.md', 2)).rejects.toThrow(
      /escapes the workspace root/
    );
    await expect(sshService.readRemoteFileSnippet(created.id, 'notes.md', 2)).resolves.toEqual({
      content: 'he',
      truncated: true,
    });
    await expect(sshService.getRemoteGitDiffSummary(created.id)).resolves.toEqual({
      fileCount: 0,
      additions: 0,
      deletions: 0,
      hasChanges: false,
      files: [],
    });
    expect(runWorkspaceCommand).toHaveBeenLastCalledWith(expect.stringContaining("-C '/work'"));
  });

  it('reports measured workspace latency and reflects a scheduled reconnect', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const runWorkspaceCommand = vi.fn(async () => ({ outcome: 'exited', exitCode: 0, output: '' }));
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', runWorkspaceCommand });
    await sshService.connect(created.id);
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(275);
    try {
      await expect(sshService.getHealthStatus(created.id)).resolves.toEqual({
        status: 'connected',
        rttMs: 175,
        health: 'degraded',
      });
    } finally {
      now.mockRestore();
    }
    mocks.transports[0].closed.resolve({ errorClass: 'unreachable' });
    await Promise.resolve();
    await expect(sshService.getHealthStatus(created.id)).resolves.toEqual({
      status: 'reconnecting',
      rttMs: null,
      health: 'offline',
    });
    await sshService.disconnect(created.id);
    await expect(sshService.getHealthStatus(created.id)).resolves.toEqual({
      status: 'disconnected',
      rttMs: null,
      health: 'offline',
    });
  });

  it('rejects a workspace preview delivered after disconnection', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const pendingText = Promise.withResolvers<string>();
    const readWorkspaceText = vi.fn(() => pendingText.promise);
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', readWorkspaceText });
    await sshService.connect(created.id);
    const pending = sshService.readWorkspaceText(created.id, 'notes.txt');
    await sshService.disconnect(created.id);
    pendingText.resolve('expired text');

    expect(readWorkspaceText).toHaveBeenCalledWith('notes.txt');
    await expect(pending).rejects.toThrow(/connection changed/);
    await expect(sshService.readWorkspaceText(created.id, 'notes.txt')).rejects.toThrow(
      /unavailable/
    );
  });

  it('rejects unbound writes and drops a create receipt after disconnection', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const receipt = Promise.withResolvers<void>();
    const createWorkspaceText = vi.fn(() => receipt.promise);
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', createWorkspaceText });
    await expect(sshService.createWorkspaceText(created.id, 'notes.txt', 'draft')).rejects.toThrow(
      /unavailable/
    );
    await sshService.connect(created.id);
    const pending = sshService.createWorkspaceText(created.id, 'notes.txt', 'draft');
    await sshService.disconnect(created.id);
    receipt.resolve();

    expect(createWorkspaceText).toHaveBeenCalledExactlyOnceWith('notes.txt', 'draft');
    await expect(pending).rejects.toThrow(/connection changed/);
  });

  it('drops an edit receipt from a previous connection', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const receipt = Promise.withResolvers<void>();
    const updateWorkspaceText = vi.fn(() => receipt.promise);
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', updateWorkspaceText });
    await sshService.connect(created.id);
    const pending = sshService.updateWorkspaceText(created.id, 'notes.txt', 'original', 'draft');
    await sshService.disconnect(created.id);
    receipt.resolve();

    expect(updateWorkspaceText).toHaveBeenCalledExactlyOnceWith('notes.txt', 'original', 'draft');
    await expect(pending).rejects.toThrow(/connection changed/);
  });

  it('does not replay a command after its connection is disconnected', async () => {
    const created = await sshService.add({ ...addRequest, remoteDirectory: '/work' });
    const finished = Promise.withResolvers<{
      output: string;
      exitCode: number;
      outcome: 'exited';
    }>();
    const runWorkspaceCommand = vi.fn(() => finished.promise);
    mocks.probe.mockResolvedValue({ ok: true, remoteDirectory: '/work', runWorkspaceCommand });
    await expect(sshService.runWorkspaceCommand(created.id, 'pwd')).rejects.toThrow(/unavailable/);
    await sshService.connect(created.id);
    const pending = sshService.runWorkspaceCommand(created.id, 'pwd');
    await sshService.disconnect(created.id);
    finished.resolve({ exitCode: 0, outcome: 'exited', output: '/work' });

    await expect(pending).rejects.toThrow(/connection changed/);
    expect(runWorkspaceCommand).toHaveBeenCalledExactlyOnceWith('pwd');
  });

  it('rejects a relative workspace path before writing the connection', async () => {
    await expect(sshService.add({ ...addRequest, remoteDirectory: '../work' })).rejects.toThrow(
      /absolute POSIX path/
    );
    expect((await sshService.list()).connections).toEqual([]);
  });

  it('closes the live transport on disconnect and ignores its later close event', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockResolvedValue({ ok: true });
    await sshService.connect(created.id);

    const disconnected = await sshService.disconnect(created.id);

    expect(mocks.transports[0].close).toHaveBeenCalledOnce();
    expect((await sshService.list()).connections).toEqual([disconnected]);
  });

  it('records the truthful error class and message on probe failure', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockResolvedValue({
      ok: false,
      errorClass: 'auth-failed',
      message: '认证失败。',
    });

    const failed = await sshService.connect(created.id);

    expect(failed.status).toBe('error');
    expect(failed.errorClass).toBe('auth-failed');
    expect(failed.errorMessage).toBe('认证失败。');
    expect(failed.lastConnectedAt).toBeUndefined();

    const persisted = await sshService.list();
    expect(persisted.connections[0]?.errorClass).toBe('auth-failed');
  });

  it('propagates the probe rejection as a thrown error', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockRejectedValue(new Error('spawn ssh ENOENT'));

    await expect(sshService.connect(created.id)).rejects.toThrow('spawn ssh ENOENT');

    // The registry keeps the transient `connecting` record — next list shows it.
    const persisted = await sshService.list();
    expect(persisted.connections[0]?.status).toBe('connecting');
  });

  it('test() probes without persisting any state', async () => {
    mocks.probe.mockResolvedValue({ ok: true });

    await expect(sshService.test(addRequest)).resolves.toEqual({ ok: true });

    const registry = await sshService.list();
    expect(registry.connections).toHaveLength(0);
    expect(mocks.probe).toHaveBeenCalledWith({
      host: 'box.example',
      port: 2222,
      username: 'deploy',
      authMethod: 'key',
      keyPath: '/home/u/.ssh/id_ed25519',
    });
  });

  it('test() validates required fields before probing', async () => {
    await expect(sshService.test({ ...addRequest, host: '   ' })).rejects.toThrow(
      /Host is required/
    );
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it('disconnect clears the error evidence', async () => {
    const created = await sshService.add(addRequest);
    mocks.probe.mockResolvedValue({
      ok: false,
      errorClass: 'timeout',
      message: '连接超时。',
    });
    await sshService.connect(created.id);

    const cleared = await sshService.disconnect(created.id);
    expect(cleared.status).toBe('disconnected');
    expect(cleared.errorClass).toBeUndefined();
    expect(cleared.errorMessage).toBeUndefined();
  });

  it('does not restore a connection after it was removed during a probe', async () => {
    const created = await sshService.add(addRequest);
    const probe = Promise.withResolvers<{ ok: true }>();
    mocks.probe.mockReturnValueOnce(probe.promise);

    const pending = sshService.connect(created.id);
    await sshService.remove(created.id);
    probe.resolve({ ok: true });

    await expect(pending).rejects.toThrow(/not found/);
    expect((await sshService.list()).connections).toEqual([]);
  });

  it.each(['disconnect', 'edit', 'reconnect'] as const)(
    'preserves the latest state after %s while an old probe is pending',
    async (action) => {
      const created = await sshService.add(addRequest);
      const oldProbe = Promise.withResolvers<{ ok: true }>();
      mocks.probe.mockReturnValueOnce(oldProbe.promise).mockResolvedValueOnce({
        ok: false,
        errorClass: 'timeout',
        message: '连接超时。',
      });
      const pending = sshService.connect(created.id);

      const latest =
        action === 'disconnect'
          ? await sshService.disconnect(created.id)
          : action === 'edit'
            ? await sshService.update({ id: created.id, host: 'new.example' })
            : await sshService.connect(created.id);
      expect(mocks.probe.mock.calls[0][1].signal.aborted).toBe(true);
      oldProbe.resolve({ ok: true });

      await expect(pending).resolves.toEqual(latest);
      expect((await sshService.list()).connections).toEqual([latest]);
    }
  );

  it('does not surface a stale probe failure after disconnect', async () => {
    const created = await sshService.add(addRequest);
    const probe = Promise.withResolvers<{ ok: true }>();
    mocks.probe.mockReturnValueOnce(probe.promise);

    const pending = sshService.connect(created.id);
    const disconnected = await sshService.disconnect(created.id);
    probe.reject(new Error('spawn ssh ENOENT'));

    await expect(pending).resolves.toEqual(disconnected);
  });

  it('keeps a concurrent rename while recording confirmation of the same host', async () => {
    const created = await sshService.add(addRequest);
    const probe = Promise.withResolvers<{ ok: true }>();
    mocks.probe.mockReturnValueOnce(probe.promise);

    const pending = sshService.connect(created.id);
    await sshService.update({ id: created.id, name: 'renamed' });
    probe.resolve({ ok: true });

    await expect(pending).resolves.toMatchObject({ name: 'renamed', status: 'connected' });
    expect((await sshService.list()).connections[0]?.name).toBe('renamed');
  });

  it('connect throws for an unknown id', async () => {
    await expect(sshService.connect('missing-id')).rejects.toThrow(/not found/);
    expect(mocks.probe).not.toHaveBeenCalled();
  });
});
