import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createTerminalSession: vi.fn(async () => undefined),
    deleteTerminalSession: vi.fn(async () => undefined),
    listTerminalSessions: vi.fn(async () => []),
    renameTerminalSession: vi.fn(async () => undefined),
  },
}));

import { TerminalService } from '@electron/modules/terminal/service';

const temporaryDirectories: string[] = [];
const originalShell = process.env.SHELL;

beforeEach(() => {
  // The test verifies PTY behavior, so use a shell guaranteed by POSIX rather
  // than inheriting a hosted runner's login-shell path.
  process.env.SHELL = '/bin/sh';
});

async function temporaryCwd() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'newcc-real-pty-'));
  temporaryDirectories.push(cwd);
  return cwd;
}

async function waitForOutput(readOutput: () => string, predicate: RegExp, timeoutMs = 10_000) {
  const startedAt = Date.now();
  while (!predicate.test(readOutput())) {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(`Timed out waiting for terminal output matching: ${predicate}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function terminalPid(service: TerminalService, sessionId: string): number {
  const sessions = (
    service as unknown as {
      sessions: Map<string, { process: { pid: number } }>;
    }
  ).sessions;
  const pid = sessions.get(sessionId)?.process.pid;
  if (!pid) throw new Error(`Missing PTY process for ${sessionId}`);
  return pid;
}

async function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();
  while (true) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw error;
    }
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(`PTY child process ${pid} survived test cleanup.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(async () => {
  if (originalShell === undefined) {
    delete process.env.SHELL;
  } else {
    process.env.SHELL = originalShell;
  }
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

// 2026-08-27 环境守卫（登记册裁决）：受限执行环境可能禁止 posix_spawnp 派生
// 伪终端 —— 用一次性 `/bin/sh -c exit 0` 探测；不可用时跳过真实 PTY 用例并注明
// 原因，有能力的环境照常真实运行。
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);

function probePtyAvailability(): boolean {
  try {
    const nodePty = requireCjs('node-pty') as {
      spawn: (file: string, args: string[], options: unknown) => { kill(): void };
    };
    const probe = nodePty.spawn('/bin/sh', ['-c', 'exit 0'], {
      name: 'newcc-pty-probe',
      cols: 40,
      rows: 12,
      cwd: '/tmp',
    });
    probe.kill();
    return true;
  } catch {
    return false;
  }
}

const ptySupported = process.platform !== 'win32' && probePtyAvailability();

describe.skipIf(!ptySupported)('real TerminalService PTY runtime', () => {
  it('allocates a TTY for stdin, stdout, and stderr', async () => {
    const cwd = await temporaryCwd();
    let output = '';
    const owner = {
      id: 91,
      isDestroyed: () => false,
      send: (_channel: string, event: { data?: string }) => {
        output += event.data ?? '';
      },
    };
    const service = new TerminalService();
    service.setWindow?.({
      isDestroyed: () => false,
      webContents: { send: owner.send },
    } as never);
    const created = await service.createSession(
      { cwd, cols: 80, rows: 24 } as never,
      owner as never
    );
    const pid = terminalPid(service, created.sessionId);

    try {
      service.write(
        created.sessionId,
        "if test -t 0 && test -t 1 && test -t 2; then printf '__NEWCC_PTY_TTY__:true\\n'; else printf '__NEWCC_PTY_TTY__:false\\n'; fi\n",
        owner as never
      );
      await waitForOutput(() => output, /__NEWCC_PTY_TTY__:(?:true|false)\r?\n/);

      expect(output).toMatch(/__NEWCC_PTY_TTY__:true\r?\n/);
    } finally {
      service.kill(created.sessionId, owner as never);
      await waitForProcessExit(pid);
    }
    // 负载余量（同 07d0410e flake 治理）：真实 PTY spawn + 输出等待在并发 workers 下可超 15s。
  }, 60_000);

  it('applies PTY resize dimensions to the running shell', async () => {
    const cwd = await temporaryCwd();
    let output = '';
    const owner = {
      id: 92,
      isDestroyed: () => false,
      send: (_channel: string, event: { data?: string }) => {
        output += event.data ?? '';
      },
    };
    const service = new TerminalService();
    service.setWindow?.({
      isDestroyed: () => false,
      webContents: { send: owner.send },
    } as never);
    const created = await service.createSession(
      { cwd, cols: 80, rows: 24 } as never,
      owner as never
    );
    const pid = terminalPid(service, created.sessionId);
    const resize = (
      service as unknown as {
        resize?: (
          sessionId: string,
          cols: number,
          rows: number,
          owner: typeof owner
        ) => { ok: boolean; error?: string };
      }
    ).resize?.bind(service);

    try {
      expect(resize).toBeTypeOf('function');
      expect(resize?.(created.sessionId, 91, 33, owner)).toEqual({ ok: true });
      service.write(
        created.sessionId,
        "printf '__NEWCC_PTY_SIZE__:'; stty size; printf '__NEWCC_PTY_SIZE_DONE__\\n'\n",
        owner as never
      );
      await waitForOutput(() => output, /__NEWCC_PTY_SIZE_DONE__\r?\n/);

      expect(output).toMatch(/__NEWCC_PTY_SIZE__:33\s+91\r?\n/);
    } finally {
      service.kill(created.sessionId, owner as never);
      await waitForProcessExit(pid);
    }
  });
});
