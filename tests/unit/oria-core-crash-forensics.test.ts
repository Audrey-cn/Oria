import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  appendCrashReport,
  buildCrashReport,
  readCrashReports,
  resolveCrashForensicsPath,
} from '../../electron/modules/oria-engine/crash-forensics';

// Deterministic rename-failure injection for the atomic-write test: when armed,
// the next rename() throws once and falls back to the real implementation.
// The same mock simulates umask filtering of creation modes: vitest workers
// cannot change the real process umask, so `mkdir`/`open` pass their mode
// through `mode & ~maskedBits` exactly as the OS would before any explicit
// chmod/fchmod gets a chance to pin the final mode.
const renameFailure = vi.hoisted(() => ({ armed: false }));
const umask = vi.hoisted(() => ({ maskedBits: 0o022 }));
// Deterministic directory-swap injection for the TOCTOU regression tests:
// when armed with a phase and an action, the action runs at that point of the
// append flow (tests use it to rename the real logs dir away and install a
// symlink). `renameCalls` counts the module-under-test's rename() calls — the
// tests' own fixture fs work goes through vi.importActual and is not counted.
const dirSwap = vi.hoisted(() => ({
  phase: null as null | 'afterAnchorOpen' | 'beforeTempOpen',
  action: null as null | (() => Promise<void>),
  afterRename: null as null | (() => Promise<void>),
}));
const renameCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { constants } = await import('node:fs');
  const mocked = {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (renameFailure.armed) {
        renameFailure.armed = false;
        throw new Error('simulated rename failure');
      }
      renameCalls.count += 1;
      const result = await actual.rename(...args);
      if (dirSwap.afterRename) {
        const action = dirSwap.afterRename;
        dirSwap.afterRename = null;
        await action();
      }
      return result;
    },
    mkdir: (async (
      path: Parameters<typeof actual.mkdir>[0],
      options: Parameters<typeof actual.mkdir>[1]
    ) =>
      actual.mkdir(
        path,
        options && typeof options === 'object' && options.mode !== undefined
          ? { ...options, mode: options.mode & ~umask.maskedBits }
          : options
      )) as typeof actual.mkdir,
    open: (async (
      path: Parameters<typeof actual.open>[0],
      flags: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2]
    ) => {
      // Swap window A: the uncloseable gap between the pre-write identity
      // check and the exclusive temp-file creation (Node has no openat).
      if (dirSwap.phase === 'beforeTempOpen' && flags === 'wx' && dirSwap.action) {
        const action = dirSwap.action;
        dirSwap.phase = null;
        dirSwap.action = null;
        await action();
      }
      const handle =
        typeof mode === 'number'
          ? await actual.open(path, flags, mode & ~umask.maskedBits)
          : await actual.open(path, flags, mode);
      // Swap window B: right after the O_NOFOLLOW logs-directory handle was
      // opened — the first moment after validation binds to the directory.
      if (
        dirSwap.phase === 'afterAnchorOpen' &&
        typeof flags === 'number' &&
        (flags & constants.O_DIRECTORY) !== 0 &&
        dirSwap.action
      ) {
        const action = dirSwap.action;
        dirSwap.phase = null;
        dirSwap.action = null;
        await action();
      }
      return handle;
    }) as typeof actual.open,
  };
  // Native module namespaces expose a default object too. Keep it aligned
  // with the named exports: VM-pool interop otherwise unwraps the real fs
  // object copied from `actual` and silently bypasses these injections.
  return { ...mocked, default: mocked };
});

// Never leave an armed injection or a hostile mask behind if a test fails
// before consuming/restoring it.
afterEach(() => {
  renameFailure.armed = false;
  umask.maskedBits = 0o022;
  dirSwap.phase = null;
  dirSwap.action = null;
  dirSwap.afterRename = null;
  renameCalls.count = 0;
});

/** Obviously fake placeholders — must never survive redaction. */
const FAKE_SECRETS = ['FAKEVALUE123', 'sk-test-FAKE0000000000000000', 'FAKE.TOKEN.VALUE'];

describe('resolveCrashForensicsPath', () => {
  it('uses only the explicit instance log directory', () => {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: '/isolated/userData' });
    expect(resolveCrashForensicsPath({ instance })).toBe(
      '/isolated/userData/oria-core/logs/runtime-forensics.jsonl'
    );
  });
});

describe('buildCrashReport', () => {
  const now = new Date('2026-08-18T12:00:00.000Z');

  it('assembles failure evidence with a bounded stderr tail', () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    const report = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'boom', exitCode: 9, signal: null },
      now,
      stderrTail: lines.join('\n'),
      pid: 1234,
      readyAt: now.getTime() - 12_000,
      lastRpc: { method: 'session.list', at: now.toISOString() },
      restartAttempt: 2,
      recentRestarts: [1, 2],
    });

    expect(report.state).toBe('crashed');
    expect(report.failure).toEqual({
      code: 'ORIA_CORE_PROCESS_EXIT',
      message: 'boom',
      exitCode: 9,
      signal: null,
    });
    expect(report.stderrTail).toHaveLength(20);
    expect(report.stderrTail[0]).toBe('line 10');
    expect(report.stderrTail[19]).toBe('line 29');
    expect(report.uptimeMs).toBe(12_000);
    expect(report.pid).toBe(1234);
    expect(report.lastRpc).toEqual({ method: 'session.list', at: now.toISOString() });
    expect(report.restartAttempt).toBe(2);
    expect(report.recentRestarts).toEqual([1, 2]);
    // The stamp is local-time formatted; the suffix is 8 hex chars.
    expect(report.id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{8}$/);
    expect(report.at).toBe(now.toISOString());
  });

  it('omits uptime when the gateway never reached ready and defaults counters', () => {
    const report = buildCrashReport({
      state: 'invalid',
      failure: { code: 'ORIA_CORE_SPAWN_FAILED', message: 'no python' },
      now,
    });
    expect(report.uptimeMs).toBeUndefined();
    expect(report.stderrTail).toEqual([]);
    expect(report.lastRpc).toBeNull();
    expect(report.restartAttempt).toBe(0);
    expect(report.recentRestarts).toEqual([]);
  });

  it('never reports a negative uptime', () => {
    const report = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'boom' },
      now,
      readyAt: now.getTime() + 5_000,
    });
    expect(report.uptimeMs).toBe(0);
  });

  it('redacts secrets in stderr tail lines and the failure message', () => {
    const report = buildCrashReport({
      state: 'crashed',
      failure: {
        code: 'ORIA_CORE_PROCESS_EXIT',
        message: 'boom api_key=FAKEVALUE123',
        exitCode: 1,
        signal: null,
      },
      now,
      stderrTail: 'clean line\nleak sk-test-FAKE0000000000000000\nauth Bearer FAKE.TOKEN.VALUE',
    });
    const serialized = JSON.stringify(report);
    for (const secret of FAKE_SECRETS) expect(serialized).not.toContain(secret);
    expect(report.failure.message).toBe('boom api_key=[REDACTED]');
    expect(report.stderrTail).toEqual([
      'clean line',
      'leak sk-[REDACTED]',
      'auth Bearer [REDACTED]',
    ]);
    expect(serialized).toContain('[REDACTED]');
  });

  it('keeps lastRpc to method/at only — params never reach the report', () => {
    const report = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'boom' },
      now,
      lastRpc: {
        method: 'session.list',
        at: now.toISOString(),
        params: { api_key: 'FAKEVALUE123' },
      } as { method?: string; at?: string },
    });
    expect(report.lastRpc).toEqual({ method: 'session.list', at: now.toISOString() });
    expect(JSON.stringify(report)).not.toContain('FAKEVALUE123');
  });
});

describe('appendCrashReport / readCrashReports', () => {
  it('persists reports and reads them back newest last', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'logs', 'runtime-forensics.jsonl');
    const first = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'first' },
      now: new Date(),
    });
    const second = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'second' },
      now: new Date(),
    });

    await appendCrashReport(file, first);
    await appendCrashReport(file, second);

    const reports = await readCrashReports(file);
    expect(reports.map((report) => report.failure.message)).toEqual(['first', 'second']);
  });

  it('truncates the log to the bounded record count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    for (let index = 0; index < 25; index += 1) {
      await appendCrashReport(
        file,
        buildCrashReport({
          state: 'crashed',
          failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: `crash-${index}` },
          now: new Date(),
        }),
        20
      );
    }
    const text = await readFile(file, 'utf8');
    const lines = text.trim().split('\n');
    expect(lines).toHaveLength(20);
    // The 0600 mode survives the atomic temp-file + rename writes (POSIX only).
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    const reports = await readCrashReports(file);
    expect(reports[0]?.failure.message).toBe('crash-5');
    expect(reports[19]?.failure.message).toBe('crash-24');
  });

  it('skips torn lines when reading and writing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    const good = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'good' },
      now: new Date(),
    });
    await writeFile(file, `${JSON.stringify(good)}\n{broken json\n`, 'utf8');

    expect(await readCrashReports(file)).toHaveLength(1);

    await appendCrashReport(file, good);
    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(2);
  });

  it('returns an empty list when the log does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    expect(await readCrashReports(join(dir, 'missing.jsonl'))).toEqual([]);
  });

  it('honors the read limit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    for (let index = 0; index < 6; index += 1) {
      await appendCrashReport(
        file,
        buildCrashReport({
          state: 'crashed',
          failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: `crash-${index}` },
          now: new Date(),
        })
      );
    }
    const tail = await readCrashReports(file, 2);
    expect(tail.map((report) => report.failure.message)).toEqual(['crash-4', 'crash-5']);
  });

  it('persists only redacted content on disk and scrubs legacy lines on rewrite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'logs', 'runtime-forensics.jsonl');
    await mkdir(join(dir, 'logs'), { recursive: true });
    // A legacy unredacted record already at rest on disk.
    await writeFile(
      file,
      `${JSON.stringify({
        id: 'legacy-at-rest',
        at: '2026-01-01T00:00:00.000Z',
        state: 'crashed',
        failure: {
          code: 'ORIA_CORE_PROCESS_EXIT',
          message: 'legacy api_key=FAKEVALUE123',
          exitCode: 9,
          signal: null,
        },
        stderrTail: ['legacy sk-test-FAKE0000000000000000'],
        lastRpc: null,
        restartAttempt: 0,
        recentRestarts: [],
      })}\n`,
      'utf8'
    );

    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: {
          code: 'ORIA_CORE_PROCESS_EXIT',
          message: 'fresh Bearer FAKE.TOKEN.VALUE',
          exitCode: 9,
          signal: null,
        },
        now: new Date(),
        stderrTail: 'fresh api_key=FAKEVALUE123',
      })
    );

    const text = await readFile(file, 'utf8');
    for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret);
    expect(text).toContain('[REDACTED]');
  });

  it('re-sanitizes legacy unredacted records on read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    const legacy = {
      id: 'legacy-record',
      at: '2026-08-18T12:00:00.000Z',
      state: 'crashed',
      failure: {
        code: 'ORIA_CORE_PROCESS_EXIT',
        message: 'legacy boom api_key=FAKEVALUE123',
        exitCode: 9,
        signal: null,
      },
      pid: 7,
      stderrTail: ['raw sk-test-FAKE0000000000000000', 'raw Bearer FAKE.TOKEN.VALUE'],
      lastRpc: {
        method: 'session.list',
        at: '2026-08-18T11:59:59.000Z',
        params: { api_key: 'FAKEVALUE123' },
      },
      restartAttempt: 1,
      recentRestarts: [1],
      extraLegacyField: 'should not leak through',
    };
    await writeFile(file, `${JSON.stringify(legacy)}\n`, 'utf8');

    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(1);
    const serialized = JSON.stringify(reports);
    for (const secret of FAKE_SECRETS) expect(serialized).not.toContain(secret);
    expect(reports[0]?.failure.message).toBe('legacy boom api_key=[REDACTED]');
    expect(reports[0]?.stderrTail).toEqual(['raw sk-[REDACTED]', 'raw Bearer [REDACTED]']);
    expect(reports[0]?.lastRpc).toEqual({
      method: 'session.list',
      at: '2026-08-18T11:59:59.000Z',
    });
    expect(serialized).not.toContain('extraLegacyField');
  });

  it('leaves no temp files behind after successful appends', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    for (let index = 0; index < 3; index += 1) {
      await appendCrashReport(
        file,
        buildCrashReport({
          state: 'crashed',
          failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: `crash-${index}` },
          now: new Date(),
        })
      );
    }
    expect(await readdir(dir)).toEqual(['runtime-forensics.jsonl']);
  });

  it('keeps the previous log intact and removes the temp file when the rename fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'previous record' },
        now: new Date(),
      })
    );

    renameFailure.armed = true;
    await expect(
      appendCrashReport(
        file,
        buildCrashReport({
          state: 'crashed',
          failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'doomed record' },
          now: new Date(),
        })
      )
    ).rejects.toThrow('simulated rename failure');

    // The previous file is intact and the aborted temp file is gone.
    const text = await readFile(file, 'utf8');
    expect(text).toContain('previous record');
    expect(text).not.toContain('doomed record');
    expect(await readdir(dir)).toEqual(['runtime-forensics.jsonl']);
    // The gate was consumed exactly once.
    expect(renameFailure.armed).toBe(false);
  });
});

describe('malformed legacy records', () => {
  const canonicalSkeleton = {
    id: 'legacy-record',
    at: '2026-08-18T12:00:00.000Z',
    state: 'crashed',
    stderrTail: [],
    lastRpc: null,
    restartAttempt: 0,
    recentRestarts: [],
  };

  it('drops invalid field types and neutralizes nested fakes on read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    // A hostile legacy record: objects in every scalar slot, a non-array
    // stderrTail, non-string elements — all carrying fake secrets.
    const legacy = {
      id: { leaked: 'api_key=FAKEVALUE123' },
      at: ['Bearer FAKE.TOKEN.VALUE'],
      state: 'crashed',
      failure: {
        code: { token: 'sk-test-FAKE0000000000000000' },
        message: { text: 'api_key=FAKEVALUE123' },
        exitCode: { code: 'FAKE.TOKEN.VALUE' },
        signal: { message: 'api_key=FAKEVALUE123' },
      },
      pid: { api_key: 'FAKEVALUE123' },
      uptimeMs: ['sk-test-FAKE0000000000000000'],
      stderrTail: { leak: 'api_key=FAKEVALUE123' },
      lastRpc: {
        method: { leak: 'api_key=FAKEVALUE123' },
        at: ['sk-test-FAKE0000000000000000'],
        params: { api_key: 'FAKEVALUE123' },
      },
      restartAttempt: { api_key: 'FAKEVALUE123' },
      recentRestarts: [{ api_key: 'FAKEVALUE123' }, 'sk-test-FAKE0000000000000000', 42],
    };
    await writeFile(file, `${JSON.stringify(legacy)}\n`, 'utf8');

    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    expect(report.id).toBe('');
    expect(report.at).toBe('');
    expect(report.failure).toEqual({ code: '', message: '' });
    expect(report.pid).toBeUndefined();
    expect(report.uptimeMs).toBeUndefined();
    expect(report.stderrTail).toEqual([]);
    expect(report.lastRpc).toBeNull();
    expect(report.restartAttempt).toBe(0);
    expect(report.recentRestarts).toEqual([42]);
    const serialized = JSON.stringify(reports);
    for (const secret of FAKE_SECRETS) expect(serialized).not.toContain(secret);
  });

  it('redacts every retained free-text string including RPC metadata on read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    const legacy = {
      ...canonicalSkeleton,
      id: 'legacy api_key=FAKEVALUE123',
      at: 'token=FAKE.TOKEN.VALUE',
      failure: {
        code: 'HERMES sk-test-FAKE0000000000000000',
        message: 'boom Bearer FAKE.TOKEN.VALUE',
        exitCode: 9,
        signal: null,
      },
      stderrTail: ['raw api_key=FAKEVALUE123'],
      lastRpc: {
        method: 'api_key=FAKEVALUE123',
        at: 'sk-test-FAKE0000000000000000',
        params: { api_key: 'FAKEVALUE123' },
      },
    };
    await writeFile(file, `${JSON.stringify(legacy)}\n`, 'utf8');

    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    expect(report.id).toBe('legacy api_key=[REDACTED]');
    expect(report.at).toBe('token=[REDACTED]');
    expect(report.failure.code).toBe('HERMES sk-[REDACTED]');
    expect(report.failure.message).toBe('boom Bearer [REDACTED]');
    expect(report.stderrTail).toEqual(['raw api_key=[REDACTED]']);
    expect(report.lastRpc).toEqual({
      method: 'api_key=[REDACTED]',
      at: 'sk-[REDACTED]',
    });
    const serialized = JSON.stringify(reports);
    for (const secret of FAKE_SECRETS) expect(serialized).not.toContain(secret);
  });

  it('scrubs malformed nested fields and RPC metadata at rest on rewrite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'logs', 'runtime-forensics.jsonl');
    await mkdir(join(dir, 'logs'), { recursive: true });
    const legacy = {
      id: { leaked: 'api_key=FAKEVALUE123' },
      at: ['Bearer FAKE.TOKEN.VALUE'],
      state: 'crashed',
      failure: {
        code: { token: 'sk-test-FAKE0000000000000000' },
        message: { text: 'api_key=FAKEVALUE123' },
        signal: { message: 'api_key=FAKEVALUE123' },
      },
      stderrTail: [{ leak: 'sk-test-FAKE0000000000000000' }, 42, 'raw Bearer FAKE.TOKEN.VALUE'],
      lastRpc: {
        method: 'api_key=FAKEVALUE123',
        at: { leak: 'sk-test-FAKE0000000000000000' },
        params: { api_key: 'FAKEVALUE123' },
      },
      restartAttempt: 0,
      recentRestarts: [],
    };
    await writeFile(file, `${JSON.stringify(legacy)}\n`, 'utf8');

    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'fresh' },
        now: new Date(),
      })
    );

    const text = await readFile(file, 'utf8');
    for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret);
    const [rewritten] = text.trim().split('\n');
    const record = JSON.parse(rewritten!) as Record<string, unknown>;
    expect(record.id).toBe('');
    expect(record.at).toBe('');
    expect(record.failure).toEqual({ code: '', message: '' });
    expect(record.stderrTail).toEqual(['raw Bearer [REDACTED]']);
    expect(record.lastRpc).toEqual({ method: 'api_key=[REDACTED]' });
  });

  it('drops records whose state is not a known crash shape', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    await writeFile(
      file,
      `${JSON.stringify({
        ...canonicalSkeleton,
        state: { message: 'api_key=FAKEVALUE123' },
        failure: { code: 'x', message: 'sk-test-FAKE0000000000000000' },
      })}\n${JSON.stringify({
        ...canonicalSkeleton,
        state: 'exploded',
        failure: { code: 'x', message: 'api_key=FAKEVALUE123' },
      })}\n`,
      'utf8'
    );

    expect(await readCrashReports(file)).toEqual([]);

    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'fresh' },
        now: new Date(),
      })
    );
    const text = await readFile(file, 'utf8');
    for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain('exploded');
    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.failure.message).toBe('fresh');
  });
});

describe('bounded read work', () => {
  const skeleton = (message: string) =>
    `${JSON.stringify({
      id: message.slice(0, 32),
      at: '2026-08-18T12:00:00.000Z',
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message },
      stderrTail: [],
      lastRpc: null,
      restartAttempt: 0,
      recentRestarts: [],
    })}\n`;

  it('skips oversized records before JSON.parse on read and rewrite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    // > 64 KiB of hostile legacy payload in one line.
    const oversized = skeleton(`api_key=FAKEVALUE123 ${'x'.repeat(70 * 1024)}`);
    expect(Buffer.byteLength(oversized.trimEnd(), 'utf8')).toBeGreaterThan(64 * 1024);
    await writeFile(file, `${skeleton('before')}${oversized}${skeleton('after')}`, 'utf8');

    const reports = await readCrashReports(file);
    expect(reports.map((report) => report.failure.message)).toEqual(['before', 'after']);

    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'appended' },
        now: new Date(),
      })
    );
    const text = await readFile(file, 'utf8');
    for (const secret of FAKE_SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain('x'.repeat(1024));
    const kept = await readCrashReports(file);
    expect(kept.map((report) => report.failure.message)).toEqual(['before', 'after', 'appended']);
  });

  it('bounds huge stderr arrays, message lengths, and restart history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    // The record itself stays under the 64 KiB per-record cap; the field
    // bounds below are what must kick in.
    const lines = Array.from({ length: 24 }, (_, index) =>
      index === 10
        ? `api_key=FAKEVALUE123 ${'y'.repeat(2_200)}`
        : `line-${index} ${'x'.repeat(2_200)}`
    );
    const line = `${JSON.stringify({
      id: 'bounded-record',
      at: '2026-08-18T12:00:00.000Z',
      state: 'crashed',
      failure: {
        code: 'ORIA_CORE_PROCESS_EXIT',
        message: `api_key=FAKEVALUE123 ${'z'.repeat(3_000)}`,
      },
      stderrTail: lines,
      lastRpc: null,
      restartAttempt: 0,
      recentRestarts: Array.from({ length: 100 }, (_, index) => index),
    })}\n`;
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThan(64 * 1024);
    await writeFile(file, line, 'utf8');

    const reports = await readCrashReports(file);
    const report = reports[0]!;
    expect(report.stderrTail).toHaveLength(20);
    // The last 20 lines are kept; every retained line is redacted before
    // truncation, so no readable secret prefix survives the cut.
    for (const tailLine of report.stderrTail) expect(tailLine).toHaveLength(2_000);
    expect(report.stderrTail.some((tailLine) => tailLine.includes('api_key=[REDACTED]'))).toBe(
      true
    );
    expect(report.failure.message).toContain('api_key=[REDACTED]');
    expect(report.failure.message).toHaveLength(2_000);
    expect(report.recentRestarts).toEqual(Array.from({ length: 20 }, (_, index) => 80 + index));
    for (const secret of FAKE_SECRETS) {
      expect(JSON.stringify(reports)).not.toContain(secret);
    }
  });

  it('redacts before truncating so a cut secret cannot survive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    await writeFile(file, skeleton(`${'q'.repeat(3_000)} api_key=FAKEVALUE123`), 'utf8');

    const reports = await readCrashReports(file);
    expect(reports[0]?.failure.message).toBe('q'.repeat(2_000));
    expect(JSON.stringify(reports)).not.toContain('FAKEVALUE123');
  });

  it('bounds read work to the retention ceiling of a large log', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    const parts = [skeleton(`early-marker ${'x'.repeat(2_000)}`)];
    for (let index = 0; index < 520; index += 1) {
      parts.push(skeleton(`filler-${index} ${'x'.repeat(2_000)}`));
    }
    parts.push(skeleton('late-marker'));
    await writeFile(file, parts.join(''), 'utf8');
    expect(Buffer.byteLength(parts.join(''), 'utf8')).toBeGreaterThan(1024 * 1024);

    // A generous limit is clamped to the 100-record retention ceiling (the
    // same cap the IPC service applies); older records are never returned and
    // the newest tail is intact.
    const reports = await readCrashReports(file, 1_000);
    expect(reports).toHaveLength(100);
    expect(reports.some((report) => report.failure.message.includes('early-marker'))).toBe(false);
    expect(reports[0]?.failure.message).toContain('filler-421');
    expect(reports[reports.length - 1]?.failure.message).toBe('late-marker');
  });
});

describe('serialized byte budget', () => {
  it('shrinks unicode stderr tails so every written record stays readable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    // 20 lines of 2 000 `中` chars: character caps look fine (2 000 chars)
    // but serialize to ~6 000 UTF-8 bytes each — ~126 KB for the record.
    const stderrTail = Array.from(
      { length: 20 },
      (_, index) => `u-${index} ${'中'.repeat(2_000)}`
    ).join('\n');
    const report = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: `uni-a ${'中'.repeat(2_000)}` },
      now: new Date(),
      stderrTail,
    });

    // The in-memory record already fits the 48 KiB serialized budget, which
    // sits strictly below the reader's 64 KiB per-line skip cap.
    expect(Buffer.byteLength(JSON.stringify(report), 'utf8')).toBeLessThanOrEqual(48 * 1024);
    // Budget engaged: oldest stderr lines dropped, newest evidence kept.
    expect(report.stderrTail.length).toBeLessThan(20);
    expect(report.stderrTail.length).toBeGreaterThan(0);
    expect(report.stderrTail[report.stderrTail.length - 1]).toContain('u-19');
    expect(report.stderrTail.some((line) => line.includes('u-0 '))).toBe(false);

    await appendCrashReport(file, report);
    const [atRest] = (await readFile(file, 'utf8')).trim().split('\n');
    expect(Buffer.byteLength(atRest!, 'utf8')).toBeLessThanOrEqual(48 * 1024);
    expect(Buffer.byteLength(atRest!, 'utf8')).toBeLessThan(64 * 1024);

    // The written record is always readable and agrees with the write side.
    const [readBack] = await readCrashReports(file);
    expect(readBack).toBeDefined();
    expect(readBack?.stderrTail).toEqual(report.stderrTail);
    expect(readBack?.failure.message).toBe(report.failure.message);

    // Rewrite: the same guarantees survive a second append + read cycle.
    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'uni-b' },
        now: new Date(),
      })
    );
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(48 * 1024);
      expect(() => JSON.parse(line)).not.toThrow();
    }
    const reports = await readCrashReports(file);
    expect(reports).toHaveLength(2);
    expect(reports[0]?.failure.message).toContain('uni-a');
    expect(reports[1]?.failure.message).toBe('uni-b');
  });

  it('counts JSON-escaped control characters against the byte budget', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    const bell = String.fromCharCode(0x01);
    const nack = String.fromCharCode(0x02);
    // Each control char escapes to six JSON bytes: 2 000-char lines
    // serialize to ~12 KB each — the field caps alone cannot bound this.
    const stderrTail = Array.from(
      { length: 20 },
      (_, index) => `c-${index} ${bell.repeat(2_000)}`
    ).join('\n');
    const report = buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: `ctl ${nack.repeat(2_000)}` },
      now: new Date(),
      stderrTail,
    });

    expect(Buffer.byteLength(JSON.stringify(report), 'utf8')).toBeLessThanOrEqual(48 * 1024);
    expect(report.stderrTail.length).toBeLessThan(20);
    expect(report.stderrTail.length).toBeGreaterThan(0);
    expect(report.failure.message.startsWith('ctl ')).toBe(true);

    await appendCrashReport(file, report);
    const [atRest] = (await readFile(file, 'utf8')).trim().split('\n');
    // The escaped form is what lands on disk — and what the budget counts.
    expect(atRest).toContain('\\' + 'u0001');
    expect(Buffer.byteLength(atRest!, 'utf8')).toBeLessThanOrEqual(48 * 1024);
    expect(Buffer.byteLength(atRest!, 'utf8')).toBeLessThan(64 * 1024);
    const [readBack] = await readCrashReports(file);
    expect(readBack?.stderrTail).toEqual(report.stderrTail);

    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'ctl-second' },
        now: new Date(),
      })
    );
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(48 * 1024);
      expect(() => JSON.parse(line)).not.toThrow();
    }
    expect(await readCrashReports(file)).toHaveLength(2);
  });
});

describe('retention-sized read window', () => {
  const rawRecord = (index: number) =>
    `${JSON.stringify({
      id: `cap-${index}`,
      at: '2026-08-18T12:00:00.000Z',
      state: 'crashed',
      failure: {
        code: 'ORIA_CORE_PROCESS_EXIT',
        message: `cap-${index} ${'x'.repeat(60_000)}`,
      },
      stderrTail: [],
      lastRpc: null,
      restartAttempt: 0,
      recentRestarts: [],
    })}\n`;

  it('keeps 20 near-cap records across read and rewrite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    // 20 individually valid JSONL records just under the 64 KiB reader line
    // cap. Together they exceed the old 1 MiB read window — the writer must
    // not produce (or rewrite away) records its reader cannot see.
    const lines = Array.from({ length: 20 }, (_, index) => rawRecord(index));
    for (const line of lines) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThan(64 * 1024);
      expect(Buffer.byteLength(line, 'utf8')).toBeGreaterThan(59_000);
    }
    expect(Buffer.byteLength(lines.join(''), 'utf8')).toBeGreaterThan(1024 * 1024);
    await writeFile(file, lines.join(''), 'utf8');

    const reports = await readCrashReports(file);
    expect(reports.map((report) => report.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => `cap-${index}`)
    );

    // Rewrite: the append re-reads every existing record (no window
    // starvation) and the retention cap drops only the oldest one.
    await appendCrashReport(
      file,
      buildCrashReport({
        state: 'crashed',
        failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'fresh' },
        now: new Date(),
      })
    );
    const rest = (await readFile(file, 'utf8')).trim().split('\n');
    expect(rest).toHaveLength(20);
    for (const line of rest) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(48 * 1024);
    const reread = await readCrashReports(file);
    expect(reread.map((report) => report.id).slice(0, 19)).toEqual(
      Array.from({ length: 19 }, (_, index) => `cap-${index + 1}`)
    );
    expect(reread[19]?.failure.message).toBe('fresh');
  });
});

describe('window boundary alignment', () => {
  // Mirrors the module's retention window: (keep + 1) * (READER_LINE_CAP + 1)
  // for the keep=2 reads below; the alignment lookbehind byte sits outside.
  const WINDOW_BYTES = (2 + 1) * (64 * 1024 + 1);

  const boundaryRecord = (marker: string) =>
    JSON.stringify({
      id: marker,
      at: '2026-08-18T12:00:00.000Z',
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: marker },
      stderrTail: [],
      lastRpc: null,
      restartAttempt: 0,
      recentRestarts: [],
    });

  /**
   * Build `prefix\n<first>\n<junk>\n<second>\n` so the window cut lands at
   * `first`'s start + `shift` bytes (shift 0 = aligned record boundary,
   * shift 1 = one byte into the record = genuinely torn).
   */
  const boundaryLog = (shift: number): string => {
    const prefix = 'p'.repeat(5);
    const first = boundaryRecord('boundary-first');
    const second = boundaryRecord('boundary-last');
    const firstBytes = Buffer.byteLength(first, 'utf8') + 1;
    const secondBytes = Buffer.byteLength(second, 'utf8') + 1;
    const junkLength = WINDOW_BYTES - firstBytes - secondBytes - 1 + shift;
    expect(junkLength).toBeGreaterThan(64 * 1024);
    const content = `${prefix}\n${first}\n${'x'.repeat(junkLength)}\n${second}\n`;
    // Self-check: the window cut really lands where the test intends.
    expect(Buffer.byteLength(content, 'utf8') - WINDOW_BYTES).toBe(prefix.length + 1 + shift);
    return content;
  };

  it('keeps a complete record whose line starts exactly at the window boundary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    await writeFile(file, boundaryLog(0), 'utf8');

    // The preceding byte is a newline: the first line is complete and must
    // not be discarded just because the window starts at a nonzero offset.
    const reports = await readCrashReports(file, 2);
    expect(reports.map((report) => report.id)).toEqual(['boundary-first', 'boundary-last']);
  });

  it('drops only a genuinely torn fragment at the window boundary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const file = join(dir, 'runtime-forensics.jsonl');
    await writeFile(file, boundaryLog(1), 'utf8');

    // The preceding byte is not a newline: the first fragment is torn and
    // dropped; the intact record after it survives.
    const reports = await readCrashReports(file, 2);
    expect(reports.map((report) => report.id)).toEqual(['boundary-last']);
  });
});
describe('file permissions', () => {
  it.skipIf(process.platform === 'win32')(
    'tightens a pre-existing permissive logs directory to 0700',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
      const logsDir = join(dir, 'logs');
      await mkdir(logsDir, { recursive: true });
      await chmod(logsDir, 0o755);
      expect((await stat(logsDir)).mode & 0o777).toBe(0o755);

      await appendCrashReport(
        join(logsDir, 'runtime-forensics.jsonl'),
        buildCrashReport({
          state: 'crashed',
          failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'mode test' },
          now: new Date(),
        })
      );

      expect((await stat(logsDir)).mode & 0o777).toBe(0o700);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'pins exact 0700/0600 modes even under a restrictive umask',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
      const file = join(dir, 'logs', 'runtime-forensics.jsonl');
      // vitest workers cannot change the real process umask; the fs mock
      // filters creation modes exactly as the OS would (mode & ~umask). 0277
      // strips owner-write from the 0600 file mode and owner-execute from the
      // 0700 directory mode if creation modes were trusted as-is — the
      // explicit chmod/fchmod must restore the exact modes.
      umask.maskedBits = 0o277;
      try {
        await appendCrashReport(
          file,
          buildCrashReport({
            state: 'crashed',
            failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'umask test' },
            now: new Date(),
          })
        );
      } finally {
        umask.maskedBits = 0o022;
      }

      expect((await stat(join(dir, 'logs'))).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
  );
  it.skipIf(process.platform === 'win32')(
    'refuses a symlinked logs directory and never touches its external target',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
      const external = join(dir, 'shared');
      await mkdir(external, { recursive: true });
      await chmod(external, 0o755);
      const logsDir = join(dir, 'logs');
      await symlink(external, logsDir);
      const file = join(logsDir, 'runtime-forensics.jsonl');

      await expect(
        appendCrashReport(
          file,
          buildCrashReport({
            state: 'crashed',
            failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'must not land' },
            now: new Date(),
          })
        )
      ).rejects.toThrow('crash forensics: logs directory must be a real directory');

      // The external target is untouched: no chmod through the link, no temp
      // file, no forensics log — nothing was written outside the intended tree.
      expect((await stat(external)).mode & 0o777).toBe(0o755);
      expect(await readdir(external)).toEqual([]);
    }
  );
});

describe('directory-swap TOCTOU regression (POSIX)', () => {
  const crashReport = () =>
    buildCrashReport({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'must not land outside' },
      now: new Date(),
    });

  /** Rename the real logs dir away and put a symlink to `external` in its place. */
  const swapLogsDir = (dir: string, logsDir: string, external: string) => async () => {
    const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await realFs.rename(logsDir, join(dir, 'logs-original'));
    await realFs.symlink(external, logsDir);
  };

  /** A permissive logs dir (0755) plus an untouched external target (0755). */
  const makeFixture = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oria-core-forensics-'));
    const logsDir = join(dir, 'logs');
    await mkdir(logsDir, { recursive: true });
    await chmod(logsDir, 0o755);
    const external = join(dir, 'shared');
    await mkdir(external, { recursive: true });
    await chmod(external, 0o755);
    return { dir, logsDir, external };
  };

  it.skipIf(process.platform === 'win32')(
    'rejects before writing when the logs dir is swapped right after validation',
    async () => {
      const { dir, logsDir, external } = await makeFixture();

      dirSwap.phase = 'afterAnchorOpen';
      dirSwap.action = swapLogsDir(dir, logsDir, external);

      await expect(
        appendCrashReport(join(logsDir, 'runtime-forensics.jsonl'), crashReport())
      ).rejects.toMatchObject({
        message: 'crash forensics: logs directory changed during write',
        code: 'LOGS_DIR_SWAPPED',
      });

      // The 0700 pin went through the opened handle onto the original
      // directory (0755 -> 0700) — never through the link onto the external
      // target, which keeps its 0755 mode.
      expect((await stat(join(dir, 'logs-original'))).mode & 0o777).toBe(0o700);
      expect((await stat(external)).mode & 0o777).toBe(0o755);
      // Rejected at the pre-write identity check: no temp file was created
      // and nothing was renamed.
      expect(renameCalls.count).toBe(0);
      expect(await readdir(external)).toEqual([]);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'removes the just-renamed file when the logs dir is swapped mid-write',
    async () => {
      const { dir, logsDir, external } = await makeFixture();

      // Swap in the uncloseable window — after the pre-write identity check,
      // before the exclusive temp-file creation: the temp file and the rename
      // now land in the external target through the link.
      dirSwap.phase = 'beforeTempOpen';
      dirSwap.action = swapLogsDir(dir, logsDir, external);

      await expect(
        appendCrashReport(join(logsDir, 'runtime-forensics.jsonl'), crashReport())
      ).rejects.toMatchObject({
        message: 'crash forensics: logs directory changed during write',
        code: 'LOGS_DIR_SWAPPED',
      });

      expect(renameCalls.count).toBe(1);
      expect((await stat(join(dir, 'logs-original'))).mode & 0o777).toBe(0o700);
      // External mode unchanged and never received the log.
      expect((await stat(external)).mode & 0o777).toBe(0o755);
      expect(await readdir(external)).toEqual([]);
      if (process.platform === 'linux') {
        // fd-anchored write stayed in the original directory and is kept.
        expect(await readdir(join(dir, 'logs-original'))).toContain('runtime-forensics.jsonl');
      } else {
        // Path-based fallback: the fail-safe removes the just-renamed file.
        expect(await readdir(join(dir, 'logs-original'))).not.toContain('runtime-forensics.jsonl');
      }
    }
  );

  it.skipIf(process.platform !== 'linux')(
    'swap-and-restore cannot redirect a /proc-anchored write into an external directory',
    async () => {
      const { dir, logsDir, external } = await makeFixture();

      dirSwap.phase = 'beforeTempOpen';
      dirSwap.action = swapLogsDir(dir, logsDir, external);
      dirSwap.afterRename = async () => {
        const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        await realFs.unlink(logsDir);
        await realFs.rename(join(dir, 'logs-original'), logsDir);
      };

      await appendCrashReport(join(logsDir, 'runtime-forensics.jsonl'), crashReport());

      expect(renameCalls.count).toBe(1);
      // After restore, the lexical logs dir is the original inode and holds
      // the report; the external target stayed empty.
      expect(await readdir(logsDir)).toContain('runtime-forensics.jsonl');
      expect(await readdir(external)).toEqual([]);
      const body = await readFile(join(logsDir, 'runtime-forensics.jsonl'), 'utf8');
      expect(body).toContain('ORIA_CORE_PROCESS_EXIT');
    }
  );
});
