import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  createTerminalSession: vi.fn(async () => undefined),
  deleteTerminalSession: vi.fn(async () => undefined),
  listTerminalSessions: vi.fn(async () => []),
  renameTerminalSession: vi.fn(async () => undefined),
  readProcessCwd: vi.fn(async (_pid: number): Promise<string | null> => null),
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createTerminalSession: harness.createTerminalSession,
    deleteTerminalSession: harness.deleteTerminalSession,
    listTerminalSessions: harness.listTerminalSessions,
    renameTerminalSession: harness.renameTerminalSession,
  },
}));

vi.mock('@electron/modules/terminal/process-cwd', () => ({
  readProcessCwd: harness.readProcessCwd,
}));

import { TerminalService } from '@electron/modules/terminal/service';

class FakeTerminalProcess {
  readonly pid: number;
  readonly write = vi.fn();
  readonly resize = vi.fn();
  readonly kill = vi.fn();

  constructor(pid = 4242) {
    this.pid = pid;
  }

  onData() {
    return { dispose: vi.fn() };
  }

  onExit() {
    return { dispose: vi.fn() };
  }
}

function createOwner(id: number) {
  return {
    id,
    isDestroyed: () => false,
    send: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
  };
}

function createService(terminalProcess = new FakeTerminalProcess()) {
  const backend = { spawn: vi.fn(() => terminalProcess) };
  const service = new TerminalService({ backend } as never);
  return { backend, process: terminalProcess, service };
}

async function createSession(
  service: TerminalService,
  cwd: string,
  owner: ReturnType<typeof createOwner>
) {
  return service.createSession(
    { taskSessionId: 'task-1', workspaceRoot: cwd, cwd },
    owner as never
  );
}

const temporaryDirectories: string[] = [];

async function temporaryCwd() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'newcc-terminal-cwd-test-'));
  temporaryDirectories.push(cwd);
  return cwd;
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.readProcessCwd.mockImplementation(async () => null);
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('readProcessCwd helper (port of official oriaCore:terminal:cwd readProcessCwd)', () => {
  let readProcessCwd: typeof import('@electron/modules/terminal/process-cwd').readProcessCwd;

  beforeAll(async () => {
    ({ readProcessCwd } = await vi.importActual('@electron/modules/terminal/process-cwd'));
  });

  it.each([0, -1, 12.5, Number.NaN])('returns null for invalid pid %p', async (pid) => {
    const readlink = vi.fn(async () => '/should-not-run');
    const execFile = vi.fn();
    await expect(readProcessCwd(pid, { platform: 'linux', readlink })).resolves.toBeNull();
    await expect(readProcessCwd(pid, { platform: 'darwin', execFile })).resolves.toBeNull();
    expect(readlink).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('reads /proc/<pid>/cwd on linux', async () => {
    const readlink = vi.fn(async () => '/home/user/project');
    await expect(readProcessCwd(123, { platform: 'linux', readlink })).resolves.toBe(
      '/home/user/project'
    );
    expect(readlink).toHaveBeenCalledWith('/proc/123/cwd');
  });

  it('returns null when the linux readlink fails', async () => {
    const readlink = vi.fn(async () => {
      throw new Error('ENOENT: no such file or directory');
    });
    await expect(readProcessCwd(123, { platform: 'linux', readlink })).resolves.toBeNull();
  });

  it('returns null when the linux readlink target is empty', async () => {
    const readlink = vi.fn(async () => '');
    await expect(readProcessCwd(123, { platform: 'linux', readlink })).resolves.toBeNull();
  });

  it('parses the lsof n-line on darwin', async () => {
    const execFile = vi.fn(
      (
        _file: string,
        _args: string[],
        _options: { timeout: number },
        callback: (error: Error | null, stdout: string) => void
      ) => {
        callback(null, 'p123\nfcwd\nn/Users/x/proj\n');
      }
    );
    await expect(readProcessCwd(123, { platform: 'darwin', execFile })).resolves.toBe(
      '/Users/x/proj'
    );
    expect(execFile).toHaveBeenCalledWith(
      'lsof',
      ['-a', '-p', '123', '-d', 'cwd', '-Fn'],
      { timeout: 2000 },
      expect.any(Function)
    );
  });

  it('returns null when lsof errors on darwin', async () => {
    const execFile = vi.fn(
      (
        _file: string,
        _args: string[],
        _options: { timeout: number },
        callback: (error: Error | null, stdout: string) => void
      ) => {
        callback(new Error('lsof: no such process'), '');
      }
    );
    await expect(readProcessCwd(123, { platform: 'darwin', execFile })).resolves.toBeNull();
  });

  it('returns null when the darwin output has no n-line', async () => {
    const execFile = vi.fn(
      (
        _file: string,
        _args: string[],
        _options: { timeout: number },
        callback: (error: Error | null, stdout: string) => void
      ) => {
        callback(null, 'p123\nfcwd\n');
      }
    );
    await expect(readProcessCwd(123, { platform: 'darwin', execFile })).resolves.toBeNull();
  });

  it('returns null when the darwin lsof call times out', async () => {
    const execFile = vi.fn(
      (
        _file: string,
        _args: string[],
        _options: { timeout: number },
        callback: (error: Error | null, stdout: string) => void
      ) => {
        const timeoutError = Object.assign(new Error('ETIMEDOUT'), { killed: true });
        callback(timeoutError, '');
      }
    );
    await expect(readProcessCwd(123, { platform: 'darwin', execFile })).resolves.toBeNull();
  });

  it('returns null on win32 without querying any seam', async () => {
    const readlink = vi.fn(async () => '/should-not-run');
    const execFile = vi.fn();
    await expect(
      readProcessCwd(123, { platform: 'win32', readlink, execFile })
    ).resolves.toBeNull();
    expect(readlink).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('TerminalService.readSessionCwd (terminal:cwd)', () => {
  it('resolves null for an unknown session', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(21);
    const { service } = createService();
    await createSession(service, cwd, owner);

    await expect(service.readSessionCwd('terminal-missing', owner as never)).resolves.toBeNull();
    expect(harness.readProcessCwd).not.toHaveBeenCalled();
  });

  it('fails an unauthorized sender exactly like the write/kill ownership gate', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(22);
    const intruder = createOwner(23);
    const { service } = createService();
    const created = await createSession(service, cwd, owner);

    const writeGate = service.write(created.sessionId, 'pwd\r', intruder as never);
    expect(writeGate).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(writeGate.error).toBeTypeOf('string');

    await expect(service.readSessionCwd(created.sessionId, intruder as never)).rejects.toThrow(
      writeGate.error as string
    );
    expect(harness.readProcessCwd).not.toHaveBeenCalled();

    const ownerResult = service.write(created.sessionId, 'pwd\r', owner as never);
    expect(ownerResult).toEqual({ ok: true });
  });

  it('delegates to readProcessCwd with the backend pid for the authorized owner', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(24);
    const { process, service } = createService(new FakeTerminalProcess(31337));
    const created = await createSession(service, cwd, owner);
    harness.readProcessCwd.mockResolvedValueOnce('/tmp/newcc-terminal/deep');

    await expect(service.readSessionCwd(created.sessionId, owner as never)).resolves.toBe(
      '/tmp/newcc-terminal/deep'
    );
    expect(harness.readProcessCwd).toHaveBeenCalledWith(process.pid);
  });

  it('resolves null once the session has exited (no status guard, official parity)', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(25);
    const { service } = createService();
    const created = await createSession(service, cwd, owner);

    expect(service.kill(created.sessionId, owner as never)).toEqual({ ok: true });
    await expect(service.readSessionCwd(created.sessionId, owner as never)).resolves.toBeNull();
    expect(harness.readProcessCwd).not.toHaveBeenCalled();
  });
});
