import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockExecFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
}));

type ExecFileCallback = (
  error: (Error & { code?: number | null; stdout?: string; stderr?: string }) | null,
  result?: { stdout: string; stderr: string }
) => void;

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const patched = { ...actual, execFile: mockExecFile };
  return { ...patched, default: patched };
});

vi.mock('util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('util')>();
  return {
    ...actual,
    promisify: (fn: (...args: unknown[]) => unknown) => {
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          fn(...args, (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          });
        });
    },
  };
});

import { dockerSandbox } from '../../electron/modules/sandbox/docker';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('dockerSandbox.isDockerAvailable', () => {
  it('returns true when docker --version succeeds', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        cb(null, { stdout: 'Docker version 24.0.0', stderr: '' });
      }
    );
    expect(await dockerSandbox.isDockerAvailable()).toBe(true);
  });

  it('returns false when docker --version fails', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        cb(new Error('command not found'));
      }
    );
    expect(await dockerSandbox.isDockerAvailable()).toBe(false);
  });
});

describe('dockerSandbox.runInDocker', () => {
  it('runs docker with correct args', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
        expect(args).toContain('--rm');
        expect(args).toContain('alpine');
        cb(null, { stdout: 'hello', stderr: '' });
      }
    );

    const result = await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['echo', 'hello'],
    });
    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('hello');
    expect(result.exitCode).toBe(0);
  });

  it('adds memory limit flag', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
        expect(args).toContain('--memory');
        expect(args).toContain('512m');
        cb(null, { stdout: '', stderr: '' });
      }
    );

    await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['ls'],
      memoryMb: 512,
    });
  });

  it('adds network disabled flag', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
        expect(args).toContain('--network');
        expect(args).toContain('none');
        cb(null, { stdout: '', stderr: '' });
      }
    );

    await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['ls'],
      networkDisabled: true,
    });
  });

  it('adds workdir flag', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
        expect(args).toContain('--workdir');
        expect(args).toContain('/app');
        cb(null, { stdout: '', stderr: '' });
      }
    );

    await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['ls'],
      workDir: '/app',
    });
  });

  it('returns error result on failure', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        const err = Object.assign(new Error('exit code 1'), {
          code: 1,
          stdout: 'out',
          stderr: 'err',
        });
        cb(err);
      }
    );

    const result = await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['false'],
    });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('out');
    expect(result.stderr).toBe('err');
  });

  it('handles undefined stdout/stderr in error', async () => {
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        const err = Object.assign(new Error('fail'), { code: null });
        cb(err);
      }
    );

    const result = await dockerSandbox.runInDocker({
      image: 'alpine',
      command: ['false'],
    });
    expect(result.ok).toBe(false);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });
});
