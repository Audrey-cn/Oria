import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importHistory } from '../../electron/modules/oria-engine/history-import';
import {
  createFailureDiagnosticsRecorder,
  type D7FailureDiagnosticsRecorder,
} from './helpers/d7-failure-diagnostics';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

const spawnHarness = vi.hoisted(() => ({
  actualSpawn: undefined as undefined | typeof import('node:child_process').spawn,
  wrap: undefined as undefined | typeof import('node:child_process').spawn,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  spawnHarness.actualSpawn = actual.spawn;
  function spawn(this: unknown, ...args: Parameters<typeof actual.spawn>) {
    const fn = spawnHarness.wrap ?? actual.spawn;
    return Reflect.apply(fn, this, args);
  }
  return { ...actual, spawn };
});

const pythonExecutable = hostPythonExecutable!;
const paths = { pythonExecutable, sourceRoot: path.resolve('runtime/oria-engine') };
const roots: string[] = [];
let d7Diagnostics: D7FailureDiagnosticsRecorder;

beforeEach(() => {
  d7Diagnostics = createFailureDiagnosticsRecorder({ getRoots: () => roots });
  d7Diagnostics.registerVitestHooks();
});
async function homes() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-history-contract-'));
  roots.push(root);
  const source = path.join(root, 'native');
  const instance = path.join(root, 'userData', 'engine');
  await mkdir(source);
  return { root, source, instance };
}
function createSource(home: string, setup: string[] = []) {
  const result = spawnSync(
    pythonExecutable,
    [
      '-I',
      '-B',
      '-c',
      [
        'import os, sys',
        'from pathlib import Path',
        'sys.path.insert(0, sys.argv[1])',
        'os.environ["ORIA_CORE_HOME"] = sys.argv[2]',
        'from oria_core_state import SessionDB',
        'db = SessionDB(Path(sys.argv[2]) / "state.db")',
        'assert db.import_sessions([{ "id": "session", "source": "cli", "started_at": 1, "messages": [{"role": "user", "content": "SECRET-MESSAGE", "timestamp": 2}]}])["ok"]',
        ...setup,
        'db.close()',
      ].join('\n'),
      paths.sourceRoot,
      home,
    ],
    { encoding: 'utf8' }
  );
  if (result.status !== 0) throw new Error(result.stderr);
}
afterEach(async () => {
  const recorder = d7Diagnostics;
  const pending = roots.splice(0);
  try {
    await recorder.cleanupRoots(pending, { recursive: true, force: true });
  } finally {
    spawnHarness.wrap = undefined;
  }
});

describe('history import boundary', () => {
  it('rejects overlapping homes before creating files in the source', async () => {
    const { source } = await homes();
    await writeFile(path.join(source, 'sentinel'), 'unchanged');
    await expect(
      importHistory(source, path.join(source, 'nested'), { paths })
    ).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
    expect(await readdir(source)).toEqual(['sentinel']);
  });
  it('honors an already cancelled request without launching Python', async () => {
    const { source, instance } = await homes();
    const controller = new AbortController();
    controller.abort();
    await expect(
      importHistory(source, instance, { paths, signal: controller.signal })
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(existsSync(instance)).toBe(false);
  });
});

describe.skipIf(!hostRuntimeAvailable)('history import with real Hermes Python', () => {
  beforeEach(() => {
    if (spawnHarness.actualSpawn) {
      spawnHarness.wrap = d7Diagnostics.wrapSpawn(spawnHarness.actualSpawn);
    }
  });

  it('imports history with lazy gateway tables and orphaned model usage without touching the source', async () => {
    const { source, instance } = await homes();
    createSource(source, [
      'from gateway.hosted_rooms import _initialize_schema as rooms',
      'from gateway.hosted_room_driver import _initialize_schema as driver',
      'from gateway.hosted_room_replicas import _initialize_replica_schema as replicas',
      'from gateway.hosted_room_work_storage import initialize as work',
      'from gateway.hosted_room_attachments import HostedRoomAttachmentStore',
      'from gateway.delivery_ledger import _initialize_schema as delivery',
      'db.apply_telegram_topic_migration()',
      'for init in (rooms, driver, replicas, work, delivery): init(db._conn)',
      'HostedRoomAttachmentStore(db.db_path)',
      'db._conn.execute("PRAGMA foreign_keys=OFF")',
      'db._conn.execute("INSERT INTO session_model_usage(session_id,model) VALUES (?,?)", ("ghost", "m"))',
    ]);
    const before = await readFile(path.join(source, 'state.db'));
    const report = await importHistory(source, instance, { paths });
    expect(report).toMatchObject({ importedSessions: 1, importedMessages: 1 });
    expect(await readFile(path.join(source, 'state.db'))).toEqual(before);
  });

  it('merges and deduplicates without touching the native DB or leaking content in reports', async () => {
    const { source, instance } = await homes();
    createSource(source);
    const original = await readFile(path.join(source, 'state.db'));
    const originalNames = (await readdir(source)).sort();
    const report = await importHistory(source, instance, {
      paths,
      environment: { ...process.env, ORIA_CORE_HOME: source, TMPDIR: source },
    });
    expect(report).toMatchObject({
      sourceSchema: 32,
      targetSchema: 32,
      importedSessions: 1,
      importedMessages: 1,
    });
    expect(JSON.stringify(report)).not.toContain('SECRET-MESSAGE');
    expect(JSON.stringify(report)).not.toContain(source);
    expect(await readFile(path.join(source, 'state.db'))).toEqual(original);
    expect((await readdir(source)).sort()).toEqual(originalNames);
    const repeated = await importHistory(source, instance, { paths });
    expect(repeated).toMatchObject({
      importedSessions: 0,
      skippedSessions: 1,
      conflictSessions: 0,
    });
  }, 30_000);
  it('cancels a running helper before activation and permits a clean retry', async () => {
    const { source, instance } = await homes();
    createSource(source);
    const original = await readFile(path.join(source, 'state.db'));
    const controller = new AbortController();
    const outcome = importHistory(source, instance, { paths, signal: controller.signal }).then(
      (report) => ({ report, error: undefined }),
      (error) => ({ report: undefined, error })
    );
    const deadline = Date.now() + 10_000;
    while (!existsSync(path.join(instance, '.history-import.lock')) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(existsSync(path.join(instance, '.history-import.lock'))).toBe(true);
    controller.abort();
    expect((await outcome).error).toMatchObject({ code: 'CANCELLED' });
    expect(existsSync(path.join(instance, 'state.db'))).toBe(false);
    expect(existsSync(path.join(instance, '.history-import.lock'))).toBe(false);
    expect(await readFile(path.join(source, 'state.db'))).toEqual(original);
    expect((await importHistory(source, instance, { paths })).importedSessions).toBe(1);
  }, 30_000);

  it('returns a typed, redacted error for malformed databases and keeps target absent', async () => {
    const { source, instance } = await homes();
    await writeFile(path.join(source, 'state.db'), 'SECRET-MESSAGE');
    await expect(importHistory(source, instance, { paths })).rejects.toMatchObject({
      code: 'INVALID_DATABASE',
    });
    expect(existsSync(path.join(instance, 'state.db'))).toBe(false);
  });
});
