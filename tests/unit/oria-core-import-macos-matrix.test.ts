// macOS-style import fixture matrix (2026-11-15, lineE Task 2).
// Runs the REAL OriaCoreInstanceImport against realistic native homes and the
// path/selection variants a macOS tester can hit, recording
// {variant, selection, outcome, diagnostic, durationMs} per row as
// JSON rows (opt-in via ORIA_CORE_IMPORT_MATRIX_OUT=<file>)
// for the fixture-vs-real-bug write-up. Fixtures live only in fresh mktemp dirs;
// the bundled Python is used exactly as the packaged history helper runs it.
import { spawnSync } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  OriaCoreInstanceImport,
  type InstanceImportSelection,
} from '../../electron/modules/oria-engine/instance-import';
import type { OriaCoreImportDiagnostic } from '../../electron/shared/oria-initialization';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

/**
 * M2 scoped fsync skip for the cron scale row only. Since PR #79 the per-file
 * fsync lives inside the embedded Python copy helper, so a Node-side
 * FileHandle.sync mock would miss it; instead, while `armed`, every
 * `python -I -B <import-copy.py>` worker runs with a test prologue that wraps
 * os.open/close/fsync inside that helper process and no-ops fsync only for
 * descriptors the helper itself opened under `imported-disabled/cron/output`
 * (the archived cron outputs of this one row), counting the skips. Every other
 * lstat/open/read/write/path check/copy and every other fsync — including
 * state.db, metadata files and the Node-side directory syncs — stays real. The
 * flag is armed around exactly one row's import and cleared in a finally, so
 * the mock cannot leak to the other rows. No product fsync policy changes.
 */
const spawnBridge = vi.hoisted(() => ({ armed: false, prologue: '' }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const patched = {
    ...actual,
    spawn: ((command: string, args?: readonly string[], options?: unknown) => {
      if (spawnBridge.armed && Array.isArray(args)) {
        const index = args.findIndex((arg) => path.basename(arg) === 'import-copy.py');
        if (index !== -1) {
          const driver =
            spawnBridge.prologue +
            '\nimport runpy, sys\nrunpy.run_path(sys.argv[1], run_name="__main__")';
          const rewritten = [...args.slice(0, index), '-c', driver, ...args.slice(index)];
          return actual.spawn(command, rewritten, options as never);
        }
      }
      return actual.spawn(command, args as never, options as never);
    }) as unknown as typeof actual.spawn,
  };
  // Keep CJS default interop on the same bridge as named spawn imports.
  return { ...patched, default: patched };
});

/** Installed before the real copy helper by the scoped spawn bridge. */
function fsyncSkipPrologue(countFile: string): string {
  return [
    'import os as _os, atexit as _atexit',
    '_m2_n = [0]',
    '_m2_p = {}',
    '_m2_o, _m2_c, _m2_f = _os.open, _os.close, _os.fsync',
    'def _m2_open(path, flags, mode=0o777, *, dir_fd=None):',
    '    if dir_fd is None:',
    '        fd = _m2_o(path, flags, mode)',
    '        try: _m2_p[fd] = path',
    '        except Exception: pass',
    '    else:',
    '        fd = _m2_o(path, flags, mode, dir_fd=dir_fd)',
    '        try: _m2_p[fd] = _os.path.join(_m2_p.get(dir_fd, ""), path)',
    '        except Exception: pass',
    '    return fd',
    'def _m2_close(fd):',
    '    try: _m2_p.pop(fd, None)',
    '    except Exception: pass',
    '    return _m2_c(fd)',
    'def _m2_fsync(fd):',
    '    try:',
    '        p = _m2_p.get(fd, "")',
    '        if isinstance(p, bytes): p = p.decode("utf-8", "replace")',
    '        p = p.replace(_os.sep, "/")',
    '        if p.startswith("imported-disabled/cron/output/") or "/imported-disabled/cron/output/" in p:',
    '            _m2_n[0] += 1',
    '            return None',
    '    except Exception: pass',
    '    return _m2_f(fd)',
    '_os.open, _os.close, _os.fsync = _m2_open, _m2_close, _m2_fsync',
    'def _m2_report():',
    '    try:',
    `        with open(${JSON.stringify(countFile)}, "a") as handle:`,
    '            handle.write(str(_m2_n[0]) + "\\n")',
    '    except Exception: pass',
    '_atexit.register(_m2_report)',
  ].join('\n');
}

const pythonExecutable = hostPythonExecutable!;
const paths = { pythonExecutable, sourceRoot: path.resolve('runtime/oria-engine') };
const FIRST_RUN: InstanceImportSelection = {
  config: true,
  history: true,
  memories: true,
  cron: false,
  credentials: false,
  extensions: false,
};

interface MatrixRow {
  variant: string;
  selection: string;
  outcome: string;
  diagnostic?: OriaCoreImportDiagnostic | string;
  durationMs: number;
  note?: string;
}
const rows: MatrixRow[] = [];

afterAll(async () => {
  // Opt-in only: set ORIA_CORE_IMPORT_MATRIX_OUT=<file> to dump the rows. Never
  // writes outside the temp fixtures or prints by default.
  const out = process.env.ORIA_CORE_IMPORT_MATRIX_OUT;
  if (!out) return;
  const { writeFile: write } = await import('node:fs/promises');
  await write(out, JSON.stringify(rows, null, 1)).catch(() => undefined);
});

function python(lines: string[], args: string[]) {
  const result = spawnSync(pythonExecutable, ['-I', '-B', '-c', lines.join('\n'), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0)
    throw new Error(`fixture python failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

/** Bundled SessionDB (schema 32) with one synthetic session, like a real native home. */
function createStateDb(home: string) {
  python(
    [
      'import os, sys',
      'from pathlib import Path',
      'sys.path.insert(0, sys.argv[1])',
      'os.environ["ORIA_CORE_HOME"] = sys.argv[2]',
      'from oria_core_state import SessionDB',
      'db = SessionDB(Path(sys.argv[2]) / "state.db")',
      'assert db.import_sessions([{ "id": "session", "source": "cli", "started_at": 1, "messages": [{"role": "user", "content": "SECRET-MESSAGE", "timestamp": 2}]}])["ok"]',
      'db.close()',
    ],
    [paths.sourceRoot, home]
  );
}

/** Realistic native layout: comments/unicode/anchors in config, junk macOS leaves behind. */
async function nativeHome(source: string, { session = true }: { session?: boolean } = {}) {
  await writeFile(
    path.join(source, 'config.yaml'),
    [
      '# Hermes configuration written by native Hermes',
      '_config_version: 52',
      'model:',
      '  default: gpt-5',
      '  provider: openai',
      'providers:',
      '  openai: &oa',
      '    api_key: sk-fake-key-not-real',
      '    base_url: https://api.openai.com/v1',
      '    models: [gpt-5, gpt-5-mini]',
      '  secondary: *oa',
      '  deepseek:',
      '    api_key: sk-fake-deepseek-not-real',
      '    base_url: https://api.deepseek.com/v1',
      'agent:',
      '  name: "测试助手 café"',
      '  system_prompt: |',
      '    多行配置块 with unicode — naïve',
      'database:',
      '  journal_mode: "wal"',
      '  busy_timeout_ms: 5000',
      'gateway:',
      '  platforms:',
      '    telegram:',
      '      enabled: false',
      'memory:',
      '  autosave: true',
      '  directory: memories',
      '',
    ].join('\n')
  );
  await writeFile(
    path.join(source, '.env'),
    'OPENAI_API_KEY=sk-fake-env-not-real\nORIA_CORE_HOME=/bad\n'
  );
  await writeFile(
    path.join(source, 'auth.json'),
    JSON.stringify({ providers: { codex: { refresh_token: 'fake-oauth-not-real' } } })
  );
  await writeFile(path.join(source, 'SOUL.md'), '# soul\n');
  await writeFile(path.join(source, 'USER.md'), 'user notes\n');
  await writeFile(path.join(source, 'gateway_state.json'), '{}');
  await mkdir(path.join(source, 'memories'));
  await writeFile(path.join(source, 'memories', 'MEMORY.md'), '# memory\n');
  await writeFile(path.join(source, 'memories', 'note.md'), 'note\n');
  // macOS junk a real home carries: Finder metadata + AppleDouble sidecars.
  await writeFile(path.join(source, 'memories', '.DS_Store'), Buffer.from([0, 0, 0, 1, 66, 68]));
  await writeFile(
    path.join(source, 'memories', '._MEMORY.md'),
    Buffer.from([0, 5, 22, 7, 0, 2, 0, 0])
  );
  await mkdir(path.join(source, 'sessions'));
  await writeFile(path.join(source, 'sessions', '2026-11-01.jsonl'), '{"role":"user"}\n');
  await mkdir(path.join(source, 'cron'));
  await writeFile(path.join(source, 'cron', 'jobs.json'), '[]');
  await mkdir(path.join(source, 'cron', 'output'));
  await writeFile(path.join(source, 'cron', 'output', 'run-1.log'), 'done\n');
  await mkdir(path.join(source, 'skills'));
  await writeFile(path.join(source, 'skills', 'notes.md'), '# skill\n');
  await mkdir(path.join(source, 'logs'));
  await writeFile(path.join(source, 'logs', 'gateway.log'), 'ok\n');
  if (session) createStateDb(source);
}

interface RowResult {
  ok: boolean;
  code?: string;
  diagnostic?: OriaCoreImportDiagnostic;
  report?: unknown;
  statusSourceAvailable?: boolean;
}

interface RowContext {
  /** Imported instance home (inside the fixture root); assert before cleanup. */
  instanceHome: string;
  /** Fixture root; per-row sidecars like the fsync-skip counter live here. */
  root: string;
}

async function runRow(
  variant: string,
  selectionLabel: string,
  selection: InstanceImportSelection,
  build: (source: string) => Promise<void>,
  assert: (result: RowResult, row: MatrixRow, ctx: RowContext) => void | Promise<void>,
  timeout = 30_000,
  options: { scopedSyncSkip?: boolean } = {}
) {
  it(
    variant,
    async () => {
      const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'newcc-macos-matrix-')));
      const started = Date.now();
      let result!: RowResult;
      try {
        const source = path.join(root, '.hermes');
        await mkdir(source);
        await build(source);
        const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'app') });
        const api = new OriaCoreInstanceImport(instance, {
          paths,
          environment: { HOME: root },
        });
        if (options.scopedSyncSkip) {
          spawnBridge.armed = true;
          spawnBridge.prologue = fsyncSkipPrologue(path.join(root, 'fsync-skip-counts.txt'));
        }
        try {
          const report = await api.initialize('import', selection);
          result = { ok: true, report };
        } catch (error) {
          const failure = error as { code?: string; diagnostic?: OriaCoreImportDiagnostic };
          result = { ok: false, code: failure.code, diagnostic: failure.diagnostic };
        } finally {
          spawnBridge.armed = false;
        }
        // Whether the first-run UI would even enable its import button.
        result.statusSourceAvailable = (await api.status()).sourceAvailable;
        const row: MatrixRow = {
          variant,
          selection: selectionLabel,
          outcome: result.ok ? 'ok' : (result.code ?? 'threw'),
          diagnostic:
            result.diagnostic && typeof result.diagnostic === 'object'
              ? result.diagnostic
              : undefined,
          durationMs: Date.now() - started,
          ...(result.statusSourceAvailable === false
            ? { note: 'status().sourceAvailable=false (first-run button disabled)' }
            : {}),
        };
        rows.push(row);
        // Assert before the fixture teardown so rows can inspect the imported
        // instance home and per-row sidecars.
        await assert(result, row, { instanceHome: instance.home, root });
      } finally {
        await rm(root, { recursive: true, force: true }).catch(() => {});
      }
    },
    timeout
  );
}

describe.skipIf(!hostRuntimeAvailable)(
  'macOS-style import matrix (real OriaCoreInstanceImport)',
  () => {
    // ---- (a) realistic native home layout ------------------------------------
    runRow(
      'baseline-native-home',
      'first-run default',
      FIRST_RUN,
      (source) => nativeHome(source),
      (result) => {
        expect(result.ok).toBe(true);
        expect(result.report).toMatchObject({ mode: 'import' });
        expect((result.report as { history?: { importedSessions: number } }).history).toMatchObject(
          {
            importedSessions: 1,
          }
        );
      }
    );

    runRow(
      'wal-shm-sidecars-left',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(async () => {
          python(
            [
              'import os, sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("PRAGMA journal_mode=WAL")',
              'c.execute("UPDATE schema_version SET version = version")',
              'c.commit()',
              'os._exit(0)',
            ],
            [path.join(source, 'state.db')]
          );
          const files = await readdir(source);
          if (!files.includes('state.db-wal'))
            throw new Error(`fixture did not leave WAL sidecars: ${files.join(',')}`);
        }),
      (result) => {
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'rollback-journal-left',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(async () => {
          python(
            [
              'import os, sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("PRAGMA journal_mode=DELETE")',
              'c.isolation_level = None',
              'c.execute("BEGIN")',
              'c.execute("UPDATE schema_version SET version = 999")',
              'os._exit(0)',
            ],
            [path.join(source, 'state.db')]
          );
          const files = await readdir(source);
          if (!files.includes('state.db-journal'))
            throw new Error(`fixture did not leave a rollback journal: ${files.join(',')}`);
        }),
      (result, row) => {
        // A hot rollback journal means uncertain source state: snapshot() fails
        // closed with SOURCE_BUSY ("pause native writes or export offline").
        expect(result.ok).toBe(false);
        expect(result.code).toBe('SOURCE_BUSY');
        expect(result.diagnostic).toMatchObject({ stage: 'history', reason: 'SOURCE_BUSY' });
        row.note = 'intentional fail-closed guard on hot rollback journal';
      }
    );

    runRow(
      'schema-33-newer',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(() =>
          python(
            [
              'import sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("UPDATE schema_version SET version = 33")',
              'c.commit()',
              'c.close()',
            ],
            [path.join(source, 'state.db')]
          )
        ),
      (result) => {
        expect(result.ok).toBe(false);
        expect(result.code).toBe('UNSUPPORTED_SCHEMA');
        expect(result.diagnostic).toMatchObject({
          stage: 'history',
          reason: 'UNSUPPORTED_SCHEMA',
        });
      }
    );

    runRow(
      'user-version-bump-only',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(() =>
          python(
            [
              'import sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("PRAGMA user_version = 33")',
              'c.commit()',
              'c.close()',
            ],
            [path.join(source, 'state.db')]
          )
        ),
      (result, row) => {
        // probe() reads schema_version, not PRAGMA user_version.
        row.note = 'probe() ignores PRAGMA user_version';
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'schema-31-downgraded',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(() =>
          python(
            [
              'import sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("ALTER TABLE sessions DROP COLUMN compression_failure_error")',
              'c.execute("UPDATE schema_version SET version = 31")',
              'c.commit()',
              'c.close()',
            ],
            [path.join(source, 'state.db')]
          )
        ),
      (result, row) => {
        expect(result.ok, JSON.stringify(row)).toBe(true);
        expect((result.report as { history?: { sourceSchema?: number } }).history).toMatchObject({
          sourceSchema: 31,
        });
      }
    );

    runRow(
      'schema-30-downgraded',
      'first-run default',
      FIRST_RUN,
      (source) =>
        nativeHome(source).then(() =>
          python(
            [
              'import sqlite3, sys',
              'c = sqlite3.connect(sys.argv[1])',
              'c.execute("ALTER TABLE sessions DROP COLUMN compression_failure_error")',
              'c.execute("ALTER TABLE sessions DROP COLUMN last_activity_provenance")',
              'c.execute("UPDATE schema_version SET version = 30")',
              'c.commit()',
              'c.close()',
            ],
            [path.join(source, 'state.db')]
          )
        ),
      (result, row) => {
        expect(result.ok, JSON.stringify(row)).toBe(true);
        expect((result.report as { history?: { sourceSchema?: number } }).history).toMatchObject({
          sourceSchema: 30,
        });
      }
    );

    runRow(
      'garbage-state-db',
      'first-run default',
      FIRST_RUN,
      async (source) => {
        await nativeHome(source, { session: false });
        await writeFile(path.join(source, 'state.db'), Buffer.alloc(4096, 65));
      },
      (result) => {
        expect(result.ok).toBe(false);
        expect(result.code).toBe('INVALID_DATABASE');
        expect(result.diagnostic).toMatchObject({ stage: 'history', reason: 'INVALID_DATABASE' });
      }
    );

    runRow(
      'config-heavy-aliases-30',
      'first-run default',
      FIRST_RUN,
      async (source) => {
        await nativeHome(source, { session: false });
        const lines = ['base: &b', '  enabled: true'];
        for (let i = 0; i < 30; i += 1) lines.push(`p${i}: *b`);
        await writeFile(path.join(source, 'config.yaml'), lines.join('\n'));
      },
      (result) => {
        // maxAliasCount now matches the yaml package default (100): repetitive
        // but harmless aliasing parses instead of failing the import.
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'config-aliases-99-boundary',
      'first-run default',
      FIRST_RUN,
      async (source) => {
        await nativeHome(source, { session: false });
        const lines = ['base: &b', '  enabled: true'];
        for (let i = 0; i < 99; i += 1) lines.push(`p${i}: *b`);
        await writeFile(path.join(source, 'config.yaml'), lines.join('\n'));
      },
      (result) => {
        // The yaml library counts the anchor itself, so the practical cap sits
        // one under maxAliasCount; 99 aliases parse.
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'config-aliases-100-over-limit',
      'first-run default',
      FIRST_RUN,
      async (source) => {
        await nativeHome(source, { session: false });
        const lines = ['base: &b', '  enabled: true'];
        for (let i = 0; i < 100; i += 1) lines.push(`p${i}: *b`);
        await writeFile(path.join(source, 'config.yaml'), lines.join('\n'));
      },
      (result) => {
        expect(result.ok).toBe(false);
        expect(result.code).toBe('IMPORT_FAILED');
        expect(result.diagnostic).toMatchObject({
          stage: 'copy',
          reason: 'CONFIG_PARSE',
          entry: 'config.yaml',
        });
      }
    );

    runRow(
      'no-state-db-history-on',
      'first-run default',
      FIRST_RUN,
      (source) => nativeHome(source, { session: false }),
      (result) => {
        expect(result.ok).toBe(true);
      }
    );

    // ---- (b) macOS path and file variants ------------------------------------
    // Symlinked HOME/userData/~/.hermes variants need control over HOME resolution
    // and live in the dedicated test below this suite.

    runRow(
      'memories-symlink-entry',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        // In-root directory symlink: followed, real content copied under the link name.
        await mkdir(path.join(source, 'outside'));
        await writeFile(path.join(source, 'outside', 'linked.md'), 'linked content\n');
        await symlink(path.join(source, 'outside'), path.join(source, 'memories', 'link'));
      },
      (result, row) => {
        expect(result.ok).toBe(true);
        expect((result.report as { skipped?: unknown[] }).skipped).toBeUndefined();
        expect((result.report as { skippedTotal: number }).skippedTotal).toBe(0);
        row.note = 'in-root dir symlink followed; content copied under link name';
      }
    );

    runRow(
      'memories-fifo',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        python(
          ['import os, sys', 'os.mkfifo(sys.argv[1])'],
          [path.join(source, 'memories', 'stall')]
        );
      },
      (result, row) => {
        // FIFOs are skipped entries now: the import succeeds around them.
        expect(result.ok).toBe(true);
        expect((result.report as { skipped?: unknown[] }).skipped).toEqual([
          { path: 'memories/stall', reason: 'SPECIAL_FILE' },
        ]);
        expect((result.report as { skippedTotal: number }).skippedTotal).toBe(1);
        row.note = 'FIFO skipped as SPECIAL_FILE; rest of the home imports';
      }
    );

    runRow(
      'memories-in-root-file-symlink',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        await writeFile(path.join(source, 'memories', 'target.md'), 'real target\n');
        await symlink(
          path.join(source, 'memories', 'target.md'),
          path.join(source, 'memories', 'alias.md')
        );
      },
      (result, row) => {
        expect(result.ok).toBe(true);
        expect((result.report as { skipped?: unknown[] }).skipped).toBeUndefined();
        expect((result.report as { skippedTotal: number }).skippedTotal).toBe(0);
        row.note = 'in-root file symlink copied with real content under the link name';
      }
    );

    runRow(
      'memories-icloud-outside-dir-symlink',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        // iCloud-style: content lives outside the import root, only a link is left behind.
        const cloud = path.join(path.dirname(source), 'icloud', 'notes');
        await mkdir(cloud, { recursive: true });
        await writeFile(path.join(cloud, 'cloud.md'), 'cloud content\n');
        await symlink(cloud, path.join(source, 'memories', 'cloud'));
      },
      (result, row) => {
        expect(result.ok).toBe(true);
        expect((result.report as { skipped?: unknown[] }).skipped).toEqual([
          { path: 'memories/cloud', reason: 'SYMLINK_OUTSIDE_ROOT' },
        ]);
        expect((result.report as { skippedTotal: number }).skippedTotal).toBe(1);
        row.note = 'outside-root dir symlink skipped; outside content never copied';
      }
    );

    runRow(
      'memories-hardlink',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        await link(
          path.join(source, 'memories', 'note.md'),
          path.join(source, 'memories', 'dup.md')
        );
      },
      (result, row) => {
        // nlink !== 1 is the intentional anti-cp-al check: hard links in fixture
        // trees (cp -al) would alias attacker-owned inodes. Not loosened.
        expect(result.ok).toBe(false);
        expect(result.code).toBe('UNSAFE_PATH');
        expect(result.diagnostic).toMatchObject({
          stage: 'copy',
          reason: 'UNSAFE_PATH',
          entry: 'memories',
        });
        row.note = 'intentional nlink!==1 anti-cp-al check; fixture-problem class, not loosened';
      }
    );

    // macOS quarantine xattr: bundled Python 3.14 on darwin has no
    // os.setxattr (AttributeError), so use the stock `xattr` CLI there and
    // os.setxattr on Linux. Probe an actual write on a fresh temp file — API
    // presence does not mean the filesystem supports xattrs. If the write is
    // unsupported or the tool/API is missing, skip only this row.
    const quarantineXattr: { set: (target: string) => void } | { skip: string } = (() => {
      // Vitest collects the rows of skipped suites even when Python is unavailable.
      if (!hostRuntimeAvailable) return { skip: 'fixture Python unavailable' };
      const probePath = path.join(os.tmpdir(), `newcc-xattr-probe-${process.pid}-${Date.now()}`);
      const cleanup = () => {
        try {
          unlinkSync(probePath);
        } catch {
          // probe file is best-effort
        }
      };
      if (process.platform === 'darwin') {
        const present = spawnSync('xattr', [], { encoding: 'utf8' });
        if (present.error)
          return {
            skip: 'xattr CLI not on PATH (bundled darwin Python has no os.setxattr)',
          };
        try {
          writeFileSync(probePath, 'x');
          const probe = spawnSync(
            'xattr',
            ['-w', 'com.apple.quarantine', '0081;0;0000;00000000', probePath],
            { encoding: 'utf8', timeout: 60_000 }
          );
          if (probe.status !== 0) {
            const detail = `${probe.stderr || probe.stdout || 'exit ' + String(probe.status)}`;
            if (/not supported|ENOTSUP|EOPNOTSUPP/i.test(detail))
              return {
                skip: `xattr -w com.apple.quarantine unsupported on fixture filesystem: ${detail}`,
              };
            throw new Error(`xattr -w com.apple.quarantine probe failed: ${detail}`);
          }
        } finally {
          cleanup();
        }
        return {
          set: (target: string) => {
            const set = spawnSync(
              'xattr',
              ['-w', 'com.apple.quarantine', '0081;0;0000;00000000', target],
              { encoding: 'utf8', timeout: 60_000 }
            );
            if (set.status !== 0)
              throw new Error(`xattr -w com.apple.quarantine failed: ${set.stderr || set.stdout}`);
          },
        };
      }
      try {
        writeFileSync(probePath, 'x');
        const probe = spawnSync(
          pythonExecutable,
          [
            '-I',
            '-B',
            '-c',
            'import errno, os, sys\n' +
              'if not hasattr(os, "setxattr"):\n' +
              '    sys.exit(2)\n' +
              'try:\n' +
              '    os.setxattr(sys.argv[1], "user.com.apple.quarantine", b"0081;0;0000;00000000")\n' +
              'except OSError as exc:\n' +
              '    sys.exit(3 if exc.errno in (errno.ENOTSUP, errno.EOPNOTSUPP, getattr(errno, "ENOTCAPABLE", -1)) else 1)\n',
            probePath,
          ],
          { encoding: 'utf8', timeout: 60_000 }
        );
        if (probe.error)
          throw new Error(`os.setxattr probe failed to start: ${probe.error.message}`);
        if (probe.status === 2)
          return { skip: 'os.setxattr unavailable in fixture Python and no xattr CLI' };
        if (probe.status === 3)
          return { skip: 'os.setxattr present but fixture filesystem does not support xattrs' };
        if (probe.status !== 0)
          throw new Error(
            `os.setxattr probe failed: ${probe.stderr || probe.stdout || 'exit ' + String(probe.status)}`
          );
      } finally {
        cleanup();
      }
      return {
        set: (target: string) => {
          python(
            [
              'import os, sys',
              'os.setxattr(sys.argv[1], "user.com.apple.quarantine", b"0081;0;0000;00000000")',
              'print("xattr-set")',
            ],
            [target]
          );
        },
      };
    })();
    if ('skip' in quarantineXattr) {
      it.skip(`quarantine-xattr — skipped: ${quarantineXattr.skip}`, () => {});
    } else {
      runRow(
        'quarantine-xattr',
        'first-run default',
        { ...FIRST_RUN, history: false },
        async (source) => {
          await nativeHome(source, { session: false });
          quarantineXattr.set(path.join(source, 'SOUL.md'));
        },
        (result, row) => {
          expect(result.ok).toBe(true);
          row.note = 'xattrs are ignored, never copied';
        }
      );
    }

    runRow(
      'readonly-modes',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        await chmod(path.join(source, 'SOUL.md'), 0o400);
        await chmod(path.join(source, 'memories'), 0o700);
      },
      (result) => {
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'nfd-unicode-names',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        await writeFile(path.join(source, 'memories', 'café.md'), 'nfd\n');
      },
      (result) => {
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'oversize-file-17mib',
      'first-run default',
      { ...FIRST_RUN, history: false },
      async (source) => {
        await nativeHome(source, { session: false });
        const handle = await open(path.join(source, 'memories', 'big.bin'), 'w');
        await handle.truncate(17 * 1024 ** 2);
        await handle.close();
      },
      (result, row) => {
        // No per-file size cap: 17 MiB streams through, and stays below the
        // 2 GiB advisory large-file warning.
        expect(result.ok).toBe(true);
        expect((result.report as { largeFiles?: unknown[] }).largeFiles).toBeUndefined();
        row.note = 'no per-file size cap; 17 MiB copies streamed';
      }
    );

    runRow(
      // Name kept: MAC-CHECKLIST and the r7 evidence commands reference it.
      'cron-5200-output-files',
      'first-run default + cron',
      { ...FIRST_RUN, cron: true },
      async (source) => {
        await nativeHome(source, { session: false });
        await rm(path.join(source, 'cron', 'output'), { recursive: true, force: true });
        await mkdir(path.join(source, 'cron', 'output'));
        // One Python spawn builds 5001 real distinct entries — still above the
        // old 5000 file-count cap this row proves is gone. Content may be empty.
        python(
          [
            'import sys',
            'from pathlib import Path',
            'out = Path(sys.argv[1])',
            '[ (out / f"run-{i}.log").write_text("") for i in range(5001) ]',
          ],
          [path.join(source, 'cron', 'output')]
        );
      },
      async (result, row, ctx) => {
        // No file-count cap: exactly 5001 entries land in the imported target,
        // boundary names included. Cron is archived, never scheduled, so the
        // report count to check is archivedFiles, not copiedFiles.
        expect(result.ok).toBe(true);
        const report = result.report as { archivedFiles?: number };
        expect(report.archivedFiles ?? 0).toBeGreaterThanOrEqual(5001);
        const names = await readdir(
          path.join(ctx.instanceHome, 'imported-disabled', 'cron', 'output')
        );
        expect(names).toHaveLength(5001);
        expect(names).toContain('run-0.log');
        expect(names).toContain('run-5000.log');
        // Scoped sync-skip integrity: exactly the 5001 cron/output destination
        // fsyncs were no-op'd, nothing else in any helper.
        const skipped = (await readFile(path.join(ctx.root, 'fsync-skip-counts.txt'), 'utf8'))
          .split('\n')
          .filter((line) => line.trim())
          .reduce((sum, line) => sum + Number(line), 0);
        expect(skipped).toBe(5001);
        row.note = `no file-count cap; 5001 files copy in ${row.durationMs}ms (${skipped} scoped sync skips)`;
      },
      60_000,
      { scopedSyncSkip: true }
    );

    // ---- (c) selection behavior ---------------------------------------------
    runRow(
      'settings-reimport',
      'Settings reimport (config+history+memories)',
      { ...FIRST_RUN, reimport: true },
      (source) => nativeHome(source),
      (result) => {
        expect(result.ok).toBe(true);
      }
    );

    runRow(
      'timing-history-off',
      'config+memories only (history off)',
      { ...FIRST_RUN, history: false },
      (source) => nativeHome(source),
      (result) => {
        expect(result.ok).toBe(true);
      }
    );
  }
);

// Symlinked HOME/userData ancestors need control over HOME resolution and are
// exercised through the constructor environment. Since K2 the ancestors may be
// symlinks (macOS /var -> /private/var, mktemp -d style): only the named leaf
// roles are rejected when the role path itself is a symlink.
it.skipIf(!hostRuntimeAvailable)(
  'imports through symlinked HOME and userData ancestors and rejects a symlinked source home',
  async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'newcc-macos-alias-')));
    try {
      const real = path.join(root, 'real');
      const alias = path.join(root, 'alias');
      await mkdir(real);
      await symlink(real, alias);
      const source = path.join(real, '.hermes');
      await mkdir(source);
      await nativeHome(source, { session: false });

      const started = Date.now();
      const viaAlias = new OriaCoreInstanceImport(
        resolveOriaCoreInstance({ userDataPath: path.join(real, 'app1') }),
        { paths, environment: { HOME: alias } }
      );
      const failure = await viaAlias.initialize('import', FIRST_RUN).then(
        () => undefined,
        (error: { code?: string; diagnostic?: OriaCoreImportDiagnostic }) => error
      );
      rows.push({
        variant: 'home-ancestor-symlink (HOME via /tmp-style alias)',
        selection: 'first-run default',
        outcome: failure?.code ?? 'ok',
        diagnostic: failure?.diagnostic,
        durationMs: Date.now() - started,
      });
      expect(failure).toBeUndefined();
      // status() sees the source through the alias, so the import button works.
      expect((await viaAlias.status()).sourceAvailable).toBe(true);

      const startedUserData = Date.now();
      const viaReal = new OriaCoreInstanceImport(
        resolveOriaCoreInstance({ userDataPath: path.join(alias, 'app') }),
        { paths, environment: { HOME: real } }
      );
      const userDataFailure = await viaReal.initialize('import', FIRST_RUN).then(
        () => undefined,
        (error: { code?: string; diagnostic?: OriaCoreImportDiagnostic }) => error
      );
      rows.push({
        variant: 'user-data-ancestor-symlink (userData via alias)',
        selection: 'first-run default',
        outcome: userDataFailure?.code ?? 'ok',
        diagnostic: userDataFailure?.diagnostic,
        durationMs: Date.now() - startedUserData,
      });
      expect(userDataFailure).toBeUndefined();

      // ~/.hermes itself a symlink.
      const startedOriaCore = Date.now();
      const sourceAlias = path.join(real, 'hermes-alias');
      await symlink(source, sourceAlias);
      const viaSymlinkedSource = new OriaCoreInstanceImport(
        resolveOriaCoreInstance({ userDataPath: path.join(real, 'app2') }),
        {
          paths,
          environment: { HOME: real },
        }
      );
      const sourceFailure = await viaSymlinkedSource
        .initialize('import', { ...FIRST_RUN, sourceHome: sourceAlias })
        .then(
          () => undefined,
          (error: { code?: string; diagnostic?: OriaCoreImportDiagnostic }) => error
        );
      rows.push({
        variant: 'hermes-dir-is-symlink (~/.hermes -> real dir)',
        selection: 'first-run default',
        outcome: sourceFailure?.code ?? 'ok',
        diagnostic: sourceFailure?.diagnostic,
        durationMs: Date.now() - startedOriaCore,
      });
      expect(sourceFailure?.code).toBe('UNSAFE_PATH');
      expect(sourceFailure?.diagnostic).toMatchObject({
        stage: 'validate',
        reason: 'UNSAFE_PATH',
        entry: 'source-home',
      });
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => {});
    }
  },
  30_000
);
