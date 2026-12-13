import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subprocess = vi.hoisted(() => ({ execFile: vi.fn(), probe: vi.fn(), end: vi.fn() }));
vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], ...rest: unknown[]) =>
    (args.includes('-c') ? subprocess.probe : subprocess.execFile)(file, args, ...rest),
  default: { execFile: subprocess.execFile },
}));

import {
  createRpeHostCliRunner,
  RpeHostUnavailableError,
} from '../../electron/modules/rpe-workflow/runner';

describe('RPE Host process boundary', () => {
  let directory: string;
  let dbPath: string;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', '');
    vi.stubEnv('NEW_CC_RPE_PYTHON', 'python3');
    directory = await mkdtemp(path.join(os.tmpdir(), 'newcc-rpe-runner-'));
    dbPath = path.join(directory, 'managed.sqlite');
    subprocess.execFile.mockReset();
    subprocess.probe.mockReset().mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, ''));
      return {};
    });
    subprocess.end.mockReset();
    subprocess.execFile.mockImplementation((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, '{"status":"confirmed"}'));
      return { stdin: { on: vi.fn(), end: subprocess.end } };
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });

  it('uses isolated module invocation, a managed DB and stdin with shell disabled', async () => {
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await expect(
      runner.runHostCommand(['start', '--request', '-'], { stdinJson: { raw: '整理记录🧾' } })
    ).resolves.toEqual({ status: 'confirmed' });
    const [executable, args, options] = subprocess.execFile.mock.calls[0];
    expect(executable).toBe('python3');
    expect(subprocess.probe.mock.calls[0][1].slice(0, 5)).toEqual(['-I', '-B', '-X', 'utf8', '-c']);
    expect(args).toEqual([
      '-I',
      '-B',
      '-X',
      'utf8',
      '-m',
      'rpe_harness',
      'host',
      'start',
      '--request',
      '-',
      '--db',
      dbPath,
    ]);
    expect(options).toMatchObject({
      shell: false,
      encoding: 'utf8',
      cwd: directory,
      timeout: 30_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    expect(subprocess.end).toHaveBeenCalledWith('{"raw":"整理记录🧾"}');
  });

  it('excludes ambient Python hooks and credentials and bounds timeout', async () => {
    vi.stubEnv('PYTHONHOME', '/untrusted-python');
    vi.stubEnv('PYTHONPATH', '/untrusted-source');
    vi.stubEnv('OPENAI_API_KEY', 'private-test-value');
    vi.stubEnv('NODE_OPTIONS', '--require untrusted');
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await runner.runHostCommand(['capabilities'], { timeoutMs: 999_999 });
    const [, args, options] = subprocess.execFile.mock.calls[0];
    expect(subprocess.probe.mock.calls[0][1]).not.toContain('--db');
    expect(args.slice(-3)).toEqual(['capabilities', '--db', dbPath]);
    expect(options.timeout).toBeGreaterThan(55_000);
    expect(options.timeout).toBeLessThanOrEqual(60_000);
    for (const name of ['PYTHONHOME', 'PYTHONPATH', 'OPENAI_API_KEY', 'NODE_OPTIONS']) {
      expect(options.env).not.toHaveProperty(name);
    }
  });

  it('reserves the cold capability budget for imports and charges elapsed time to the CLI', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      subprocess.probe.mockImplementation((_file, _args, { timeout }, callback) => {
        clock.mockReturnValue(24_000);
        queueMicrotask(() =>
          callback(timeout < 23_000 ? new Error('cold import timed out') : null, '')
        );
        return {};
      });
      const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
      await runner.runHostCommand(['capabilities'], { timeoutMs: 60_000 });
      expect(subprocess.execFile.mock.calls[0][2].timeout).toBe(37_000);
      await runner.runHostCommand(['capabilities'], { timeoutMs: 2500 });
      expect(subprocess.probe).toHaveBeenCalledTimes(1);
      expect(subprocess.execFile.mock.calls[1][2].timeout).toBe(2500);
    } finally {
      clock.mockRestore();
    }
  });

  it('reports dependency failures before starting work and can recover after repair', async () => {
    subprocess.probe.mockImplementationOnce((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(new Error('secret path')));
      return {};
    });
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await expect(runner.runHostCommand(['capabilities'])).rejects.toThrow('cloudpickle');
    expect(subprocess.execFile).not.toHaveBeenCalled();
    await runner.runHostCommand(['show', 'existing']);
    expect(subprocess.probe).toHaveBeenCalledTimes(1);
    await runner.runHostCommand(['capabilities']);
    await runner.runHostCommand(['start', '--request', '-']);
    expect(subprocess.probe).toHaveBeenCalledTimes(2);
  });

  it('rejects DB overrides, unsupported commands and oversized requests before spawning', async () => {
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await expect(runner.runHostCommand(['show', 'op', '--db', '/other.sqlite'])).rejects.toThrow(
      'managed database'
    );
    await expect(runner.runHostCommand(['execute'])).rejects.toThrow('Unsupported');
    await expect(
      runner.runHostCommand(['start'], { stdinJson: { raw: 'x'.repeat(1024 * 1024) } })
    ).rejects.toThrow('1 MiB');
    expect(subprocess.execFile).not.toHaveBeenCalled();
  });

  it('passes validated execute, handoff and predecessor arguments as separate tokens', async () => {
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    const commands = [
      ['execute', 'op-1', '--owner', 'owner-1', '--confirmation-id', 'receipt-1'],
      ['handoff', 'op-1', '--source-owner', 'owner-1', '--target-context', '-'],
      ['start', '--request', '-', '--from-operation', 'op-1'],
    ];
    const context = { owner: 'owner-2', session_id: 'fresh-session', workspace: directory };
    await runner.runHostCommand(commands[0]!);
    await runner.runHostCommand(commands[1]!, { stdinJson: context });
    await runner.runHostCommand(commands[2]!, { stdinJson: { raw: 'Continue' } });
    for (const [index, command] of commands.entries()) {
      expect(subprocess.execFile.mock.calls[index]?.[1]).toEqual([
        '-I',
        '-B',
        '-X',
        'utf8',
        '-m',
        'rpe_harness',
        'host',
        ...command,
        ...(index === 0 ? ['--timeout', '25'] : []),
        '--db',
        dbPath,
      ]);
    }
    expect(subprocess.end).toHaveBeenNthCalledWith(2, JSON.stringify(context));
  });

  it.each([
    ['start', '--request', '-', '--from-operation'],
    ['start', '--request', '-', '--from-operation', '--owner'],
    ['start', '--request', '-', '--from-operation=op-1'],
    ['start', '--request', '-', '--from', 'op-1'],
    ['start', '--request', '-', '--from-operation', 'op-1', '--from-operation', 'op-2'],
    ['show', 'op-1', '--from-operation', 'other'],
    ['execute', '--help', '--owner', 'owner-1', '--confirmation-id', 'receipt-1'],
    ['execute', 'op-1', '--owner', 'owner-1', '--confirmation-id', 'receipt-1', '--db=/other'],
    [
      'execute',
      'op-1',
      '--owner',
      'owner-1',
      '--confirmation-id',
      'receipt-1',
      '--owner',
      'owner-2',
    ],
    ['handoff', 'op-1', '--source-owner', 'owner-1', '--target-context', '/outside.json'],
    ['handoff', 'op-1', '--source-owner', 'owner-1', '--target-context', '-'],
  ])('rejects malformed host arguments before spawning (%j)', async (...args) => {
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await expect(runner.runHostCommand(args)).rejects.toThrow();
    expect(subprocess.execFile).not.toHaveBeenCalled();
  });

  it('does not duplicate an existing managed DB argument', async () => {
    await createRpeHostCliRunner({ managedDbPath: dbPath }).runHostCommand([
      'show',
      'op',
      '--db',
      dbPath,
    ]);
    expect(
      subprocess.execFile.mock.calls[0][1].filter((arg: string) => arg === '--db')
    ).toHaveLength(1);
  });

  it('fails closed for absent Python and malformed Host output without stderr disclosure', async () => {
    subprocess.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(new Error('sensitive internal path')));
      return { stdin: { on: vi.fn(), end: subprocess.end } };
    });
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath });
    await expect(runner.runHostCommand(['capabilities'])).rejects.toThrow(RpeHostUnavailableError);
    subprocess.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      queueMicrotask(() => callback(null, '[]'));
      return { stdin: { on: vi.fn(), end: subprocess.end } };
    });
    await expect(runner.runHostCommand(['capabilities'])).rejects.toThrow('invalid JSON');
  });

  it('fails closed on absent source and rejects nonabsolute database paths', async () => {
    expect(() => createRpeHostCliRunner({ managedDbPath: 'relative.sqlite' })).toThrow('absolute');
    const runner = createRpeHostCliRunner({
      managedDbPath: dbPath,
      sourceRoot: path.join(directory, 'absent'),
    });
    await expect(runner.runHostCommand(['capabilities'])).rejects.toThrow(RpeHostUnavailableError);
    expect(subprocess.execFile).not.toHaveBeenCalled();
  });

  it('preserves authoritative cancelled receipts on the normal Host exit code 1', async () => {
    subprocess.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      queueMicrotask(() =>
        callback(
          Object.assign(new Error('exit 1'), { code: 1, killed: false, signal: null }),
          '{"status":"cancelled","generation":3}'
        )
      );
      return { stdin: { on: vi.fn(), end: subprocess.end } };
    });
    await expect(
      createRpeHostCliRunner({ managedDbPath: dbPath }).runHostCommand([
        'cancel',
        'op',
        '--generation',
        '2',
        '--owner',
        'newcc-window-1',
      ])
    ).resolves.toEqual({ status: 'cancelled', generation: 3 });
  });

  it.each([
    { code: 2, status: 'forbidden' },
    { code: 2, status: 'conflict' },
    { code: 3, status: 'needs_context' },
  ])('preserves predecessor outcome $status on CLI exit $code', async ({ code, status }) => {
    subprocess.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      queueMicrotask(() =>
        callback(Object.assign(new Error('Host exit'), { code }), JSON.stringify({ status }))
      );
      return { stdin: { on: vi.fn(), end: subprocess.end } };
    });
    await expect(
      createRpeHostCliRunner({ managedDbPath: dbPath }).runHostCommand(
        ['start', '--request', '-', '--from-operation', 'upstream'],
        { stdinJson: { raw: 'Continue' } }
      )
    ).resolves.toEqual({ status });
  });

  it.each([
    { code: 1, killed: true, signal: 'SIGTERM' },
    { code: 1, killed: false, signal: 'SIGTERM' },
    { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: false, signal: null },
  ])(
    'never accepts partial cancellation JSON after timeout, signal or overflow: %j',
    async (failure) => {
      subprocess.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
        queueMicrotask(() =>
          callback(Object.assign(new Error('process failure'), failure), '{"status":"cancelled"}')
        );
        return { stdin: { on: vi.fn(), end: subprocess.end } };
      });
      await expect(
        createRpeHostCliRunner({ managedDbPath: dbPath }).runHostCommand(['cancel', 'op'])
      ).rejects.toThrow(RpeHostUnavailableError);
    }
  );
});
