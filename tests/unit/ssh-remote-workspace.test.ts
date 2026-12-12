// @vitest-environment node
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getRemoteGitDiffSummary,
  listRemoteDirectory,
  readRemoteFileSnippet,
  type RemoteWorkspaceExec,
  type RemoteWorkspaceSftp,
} from '../../electron/modules/ssh/remote-workspace-fs';
import {
  classifySshLatency,
  createRemoteReconnectSupervisor,
  type RemoteHealthState,
} from '../../electron/modules/ssh/remote-health-supervisor';

const execute = promisify(execFile);
const ok = (output = '') => ({ output, outcome: 'exited' as const, exitCode: 0 });
const localExec: RemoteWorkspaceExec = async (command) => {
  try {
    const { stdout } = await execute('/bin/sh', ['-c', command], { maxBuffer: 64 * 1024 });
    return ok(stdout);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code !== 'number') throw error;
    return { ...ok(), exitCode: code };
  }
};

function createSftp() {
  return {
    realpath: vi.fn(async (path: string) => path),
    readdir: vi.fn<RemoteWorkspaceSftp['readdir']>().mockResolvedValue([]),
    readFilePrefix: vi
      .fn<RemoteWorkspaceSftp['readFilePrefix']>()
      .mockResolvedValue(Buffer.alloc(0)),
  };
}

describe('remote workspace command transport', () => {
  let temp: string;
  let root: string;

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'oria-remote-workspace-'));
    root = join(temp, "work's; [files]");
    await mkdir(root);
  });

  afterEach(async () => {
    await rm(temp, { recursive: true, force: true });
  });

  it('lists directory metadata, hidden files, and symlinks under a normalized root', async () => {
    const child = 'tabs\tand\nlines';
    const modifiedAt = 1_700_000_000;
    await mkdir(join(root, 'a-dir'));
    await writeFile(join(root, child), 'hello');
    await writeFile(join(root, '.hidden'), '');
    await utimes(join(root, child), modifiedAt, modifiedAt);
    await symlink('missing', join(root, 'z-link'));

    const transport = { remoteDirectory: root, runWorkspaceCommand: localExec };
    expect(await listRemoteDirectory(transport, 'a-dir//.././')).toEqual([
      {
        name: '.hidden',
        path: join(root, '.hidden'),
        type: 'file',
        size: 0,
        mtimeMs: expect.any(Number),
      },
      {
        name: 'a-dir',
        path: join(root, 'a-dir'),
        type: 'dir',
        size: expect.any(Number),
        mtimeMs: expect.any(Number),
      },
      { name: child, path: join(root, child), type: 'file', size: 5, mtimeMs: modifiedAt * 1000 },
      {
        name: 'z-link',
        path: join(root, 'z-link'),
        type: 'symlink',
        size: 7,
        mtimeMs: expect.any(Number),
      },
    ]);
  });

  it('rejects directory symlinks that resolve outside the root', async () => {
    await symlink(temp, join(root, 'escape'));
    await expect(listRemoteDirectory(localExec, 'escape', { rootDir: root })).rejects.toThrow(
      'directory listing failed'
    );
  });

  it('reads the default 256 KiB prefix through the 64 KiB command transport', async () => {
    const name = "file's; [draft]";
    const content = 'x'.repeat(256 * 1024 - 1);
    await writeFile(join(root, name), content + 'é and the rest');
    const transport = { remoteDirectory: root, runWorkspaceCommand: vi.fn(localExec) };

    expect(await readRemoteFileSnippet(transport, name)).toEqual({ content, truncated: true });
    expect(transport.runWorkspaceCommand).toHaveBeenCalledTimes(9);
    expect(await readRemoteFileSnippet(transport, name, 4)).toEqual({
      content: 'xxxx',
      truncated: true,
    });
  });

  it('rejects binary and malformed UTF-8 files, including an incomplete character at EOF', async () => {
    for (const bytes of [[65, 0, 66], [0xff, 65], [0xc3]]) {
      const path = join(root, 'bytes');
      await writeFile(path, Buffer.from(bytes));
      await expect(readRemoteFileSnippet(localExec, path)).rejects.toThrow('binary');
    }
  });

  it('rejects symlinks and reports empty or exact-size text without truncation', async () => {
    const path = join(root, 'text');
    await writeFile(path, '');
    expect(await readRemoteFileSnippet(localExec, path, 0)).toEqual({
      content: '',
      truncated: false,
    });
    await writeFile(path, 'é');
    expect(await readRemoteFileSnippet(localExec, path, 2)).toEqual({
      content: 'é',
      truncated: false,
    });
    await symlink(path, join(root, 'link'));
    await expect(readRemoteFileSnippet(localExec, join(root, 'link'))).rejects.toThrow(
      'file read failed'
    );
  });

  it('parses a live Git working tree from a workspace subdirectory before its first commit', async () => {
    const git = (...args: string[]) => execute('git', ['-C', root, ...args]);
    await git('init', '--quiet');
    const child = 'sub';
    const tracked = 'tracked\tline\n.ts';
    await mkdir(join(root, child));
    await writeFile(join(root, child, tracked), 'one\n');
    await git('add', '--', join(child, tracked));
    await writeFile(join(root, child, tracked), 'two\nthree\n');
    await writeFile(join(root, child, 'new'), '');
    await writeFile(join(root, 'outside'), '');
    expect(await getRemoteGitDiffSummary(localExec, join(root, child))).toEqual({
      fileCount: 2,
      hasChanges: true,
      additions: 3,
      deletions: 1,
      files: [
        { path: 'sub/new', kind: 'untracked' },
        { path: 'sub/' + tracked, kind: 'added', additions: 3, deletions: 1 },
      ],
    });
  });
});

describe('remote workspace adapters and parsing', () => {
  it.each(['../other', 'src/../../other', '/work/root/../root', '/work/root-other'])(
    'rejects workspace traversal before dispatching %s',
    async (path) => {
      const exec = vi.fn<RemoteWorkspaceExec>().mockResolvedValue(ok('[]'));
      await expect(listRemoteDirectory(exec, path, { rootDir: '/work/root' })).rejects.toThrow(
        'escapes'
      );
      expect(exec).not.toHaveBeenCalled();
    }
  );

  it('checks the SFTP canonical root, keeps lexical paths, and rejects invalid entries', async () => {
    const sftp = createSftp();
    sftp.realpath
      .mockResolvedValueOnce('/real/workspace')
      .mockResolvedValueOnce('/real/workspace/src');
    const entry = { name: 'a.txt', type: 'file' as const, size: 8, mtimeMs: 10 };
    sftp.readdir.mockResolvedValueOnce([entry]);
    expect(await listRemoteDirectory(sftp, 'a/../src', { rootDir: '/workspace' })).toEqual([
      { ...entry, path: '/workspace/src/a.txt' },
    ]);
    expect(sftp.readdir).toHaveBeenCalledWith('/real/workspace/src');
    sftp.realpath.mockResolvedValueOnce('/real/workspace').mockResolvedValueOnce('/elsewhere');
    await expect(listRemoteDirectory(sftp, 'link', { rootDir: '/workspace' })).rejects.toThrow(
      'escapes'
    );
    expect(sftp.readdir).toHaveBeenCalledTimes(1);
    sftp.readdir.mockResolvedValueOnce([{ ...entry, name: '..' }]);
    await expect(listRemoteDirectory(sftp, '.')).rejects.toThrow(
      'Invalid remote directory listing'
    );
  });

  it('requests a bounded SFTP prefix and reports the UTF-8 byte cap', async () => {
    const sftp = createSftp();
    sftp.readFilePrefix.mockResolvedValueOnce(Buffer.from('aé'));
    expect(await readRemoteFileSnippet(sftp, '/work//text', 2)).toEqual({
      content: 'a',
      truncated: true,
    });
    expect(sftp.readFilePrefix).toHaveBeenCalledWith('/work/text', 3);
    await expect(readRemoteFileSnippet(sftp, '/text', -1)).rejects.toThrow(RangeError);
    await expect(readRemoteFileSnippet(sftp, '/bad\0path')).rejects.toThrow(
      'Invalid remote POSIX path'
    );
  });

  it('rejects inconsistent file versions across command chunks', async () => {
    const exec = vi
      .fn<RemoteWorkspaceExec>()
      .mockResolvedValueOnce(
        ok(JSON.stringify(['first', Buffer.alloc(32 * 1024, 65).toString('base64')]))
      )
      .mockResolvedValueOnce(ok(JSON.stringify(['second', 'YQ=='])));
    await expect(readRemoteFileSnippet(exec, '/changing')).rejects.toThrow(
      'changed during the read'
    );
  });

  it('merges staged and unstaged stats, with binary, deleted, renamed, and untracked files', async () => {
    const exec = vi
      .fn<RemoteWorkspaceExec>()
      .mockResolvedValueOnce(ok('R  to\nname\0from\tname\0 M binary\0MM both\0 D gone\0?? new\0'))
      .mockResolvedValueOnce(ok('-\t-\tbinary\0' + '2\t1\tboth\0' + '0\t20\tgone\0'))
      .mockResolvedValueOnce(ok('1\t2\t\0from\tname\0to\nname\0' + '7\t3\tboth\0'));
    expect(await getRemoteGitDiffSummary(exec, "/work's")).toEqual({
      fileCount: 5,
      hasChanges: true,
      additions: 10,
      deletions: 26,
      files: [
        { path: 'binary', kind: 'modified', binary: true },
        { path: 'both', kind: 'modified', additions: 9, deletions: 4 },
        { path: 'gone', kind: 'deleted', additions: 0, deletions: 20 },
        { path: 'new', kind: 'untracked' },
        {
          path: 'to\nname',
          kind: 'renamed',
          previousPath: 'from\tname',
          additions: 1,
          deletions: 2,
        },
      ],
    });
    expect(exec.mock.calls.map(([command]) => command)).toEqual([
      expect.stringContaining('status --porcelain=v1 -z'),
      expect.stringContaining('diff --numstat -z'),
      expect.stringContaining('--cached -- .'),
    ]);
  });

  it('returns an empty summary only for a successful empty status', async () => {
    const exec = vi
      .fn<RemoteWorkspaceExec>()
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce({ ...ok(), outcome: 'output-limit' })
      .mockResolvedValueOnce(ok(' M missing-terminator'))
      .mockResolvedValueOnce(ok('R  incomplete\0'));
    expect(await getRemoteGitDiffSummary(exec, '.')).toEqual({
      fileCount: 0,
      hasChanges: false,
      additions: 0,
      deletions: 0,
      files: [],
    });
    expect(exec).toHaveBeenCalledTimes(1);
    await expect(getRemoteGitDiffSummary(exec, '.')).rejects.toThrow('output-limit');
    await expect(getRemoteGitDiffSummary(exec, '.')).rejects.toThrow(
      'Incomplete remote Git response'
    );
    await expect(getRemoteGitDiffSummary(exec, '.')).rejects.toThrow('Invalid remote Git rename');
  });
});

describe('SSH heartbeat and reconnect', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
  afterEach(() => vi.useRealTimers());

  it.each([
    [0, 'healthy'],
    [119.99, 'healthy'],
    [120, 'degraded'],
    [450, 'degraded'],
    [450.01, 'poor'],
    [null, 'offline'],
    [undefined, 'offline'],
    [new Error(), 'offline'],
    [NaN, 'offline'],
    [-1, 'offline'],
    [Infinity, 'offline'],
  ] as const)('classifies %s as %s', (rtt, health) => {
    expect(classifySshLatency(rtt)).toBe(health);
  });

  it('measures RTT, retries with capped exponential backoff, and stops when exhausted', async () => {
    const connect = vi
      .fn(async () => false)
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('offline'));
    const ping = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(true), 150)))
      .mockRejectedValueOnce(new Error('dropped'));
    const onStateChange = vi.fn<(state: RemoteHealthState) => void>();
    const supervisor = createRemoteReconnectSupervisor({
      connect,
      ping,
      onStateChange,
      maxAttempts: 4,
      baseDelayMs: 20,
      maxDelayMs: 50,
      heartbeatIntervalMs: 100,
    });

    await vi.advanceTimersByTimeAsync(150);
    expect(supervisor.getState()).toEqual({ status: 'connected', rttMs: 150, health: 'degraded' });
    await vi.advanceTimersByTimeAsync(100);
    expect(supervisor.getState()).toEqual({
      status: 'reconnecting',
      rttMs: null,
      health: 'offline',
    });
    for (const [index, delay] of [20, 40, 50, 50].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(connect).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(connect).toHaveBeenCalledTimes(index + 2);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(supervisor.getState()).toEqual({
      status: 'disconnected',
      rttMs: null,
      health: 'offline',
    });
    expect(onStateChange.mock.calls.map(([state]) => state.status)).toEqual([
      'connected',
      'reconnecting',
      'disconnected',
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resets backoff after a successful heartbeat and cancels a scheduled retry on dispose', async () => {
    const connect = vi.fn(async () => true).mockResolvedValueOnce(false);
    const ping = vi
      .fn(async () => true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const onStateChange = vi.fn<(state: RemoteHealthState) => void>();
    const supervisor = createRemoteReconnectSupervisor({
      connect,
      ping,
      onStateChange,
      baseDelayMs: 10,
      heartbeatIntervalMs: 100,
    });

    await vi.advanceTimersByTimeAsync(10);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(19);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(supervisor.getState().status).toBe('connected');
    await vi.advanceTimersByTimeAsync(110);
    expect(connect).toHaveBeenCalledTimes(4);
    expect(supervisor.getState().status).toBe('connected');
    ping.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(supervisor.getState().status).toBe('reconnecting');

    supervisor.dispose();
    supervisor.dispose();
    const eventCount = onStateChange.mock.calls.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(connect).toHaveBeenCalledTimes(4);
    expect(onStateChange).toHaveBeenCalledTimes(eventCount);
    expect(supervisor.getState().status).toBe('disconnected');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a stuck heartbeat and aborts a pending reconnect on dispose', async () => {
    let finishConnect!: () => void;
    const connect = vi
      .fn<(signal: AbortSignal) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishConnect = resolve;
          })
      );
    const ping = vi
      .fn<(signal: AbortSignal) => Promise<void>>()
      .mockImplementation(() => new Promise(() => {}));
    const onStateChange = vi.fn();
    const supervisor = createRemoteReconnectSupervisor({
      connect,
      ping,
      onStateChange,
      operationTimeoutMs: 50,
      baseDelayMs: 20,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(ping.mock.calls[0][0].aborted).toBe(true);
    expect(supervisor.getState().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(20);
    const reconnectSignal = connect.mock.calls[1][0];
    expect(reconnectSignal.aborted).toBe(false);
    supervisor.dispose();
    expect(reconnectSignal.aborted).toBe(true);
    finishConnect();
    await vi.advanceTimersByTimeAsync(200);
    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
