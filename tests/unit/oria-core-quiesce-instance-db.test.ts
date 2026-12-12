import { spawn, spawnSync } from 'node:child_process';
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  quiesceInstanceDb,
  QuiesceInstanceDbError,
} from '../../electron/modules/oria-engine/quiesce-instance-db';
import { resolveHostRuntimePython } from './helpers/oria-core-host-python';

const { hostPythonExecutable, hostRuntimeAvailable } = resolveHostRuntimePython();

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

/** Run trusted setup code under the host runtime; assert a clean exit. */
function runPython(code: string, ...args: string[]): string {
  const result = spawnSync(hostPythonExecutable!, ['-I', '-B', '-c', code, ...args], {
    encoding: 'utf8',
  });
  expect(result.status, result.stderr ?? '').toBe(0);
  return result.stdout.trim();
}

interface QuiesceFixture {
  root: string;
  home: string;
  options: Parameters<typeof quiesceInstanceDb>[1];
}

/**
 * Isolated instance home (marker + state.db location) with a real bundled
 * Python. `pythonExecutable` can be swapped to a bogus path to prove a code
 * path never spawns the helper.
 */
async function quiesceFixture(prefix: string): Promise<QuiesceFixture> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  tempDirs.push(root);
  const home = path.join(root, 'home');
  await mkdir(home);
  await writeFile(path.join(home, '.newcc-initialized.json'), '{"version":1}\n');
  return {
    root,
    home,
    options: {
      paths: {
        pythonExecutable: hostPythonExecutable!,
        sourceRoot: path.resolve('runtime/oria-engine'),
      },
      environment: { HOME: root },
    },
  };
}

/** Relative names in the instance home other than the database and marker. */
async function sidecars(home: string): Promise<string[]> {
  return (await readdir(home)).filter(
    (name) => name !== 'state.db' && name !== '.newcc-initialized.json'
  );
}

/** Create state.db and leave whatever the requested close order leaves behind. */
const MAKE_LEFTOVERS = `
import os, sqlite3, sys
mode, home = sys.argv[1], sys.argv[2]
db = os.path.join(home, 'state.db')
conn = sqlite3.connect(db, isolation_level=None)
conn.execute('PRAGMA journal_mode = WAL')
conn.execute('CREATE TABLE t (x)')
conn.execute('INSERT INTO t VALUES (7)')
conn.commit()
if mode == 'abrupt':
    os._exit(0)
reader = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
reader.execute('SELECT * FROM t').fetchall()
if mode == 'reader-last':
    conn.close()
    reader.close()
else:
    reader.close()
    conn.close()
`;

/**
 * A genuinely hot rollback journal: the uncommitted write spills past the page
 * cache so modified pages reach the database file before the process dies.
 */
const MAKE_HOT_JOURNAL = `
import os, sqlite3, sys
db = os.path.join(sys.argv[1], 'state.db')
conn = sqlite3.connect(db)
conn.execute('PRAGMA journal_mode = DELETE')
conn.execute('PRAGMA cache_size = 1')
conn.execute('CREATE TABLE t (x)')
conn.execute('INSERT INTO t VALUES (7)')
conn.commit()
conn.execute('INSERT INTO t SELECT 8 FROM (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) a, (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) b, (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) c, (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) d, (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) e, (SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4) f')
os._exit(0)
`;

function rows(home: string): number[] {
  const out = runPython(
    "import sqlite3,sys;conn=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);print(','.join(str(r[0]) for r in conn.execute('SELECT x FROM t ORDER BY x')));conn.close()",
    path.join(home, 'state.db')
  );
  return out ? out.split(',').map(Number) : [];
}

async function expectQuiesceFailure(
  fixture: QuiesceFixture,
  code: QuiesceInstanceDbError['code']
): Promise<QuiesceInstanceDbError> {
  let caught: unknown;
  try {
    await quiesceInstanceDb(fixture.home, fixture.options);
  } catch (error) {
    caught = error;
  }
  expect(caught, 'expected quiesceInstanceDb to fail closed').toBeInstanceOf(
    QuiesceInstanceDbError
  );
  const failure = caught as QuiesceInstanceDbError;
  expect(failure.code, JSON.stringify(failure.diagnostic)).toBe(code);
  return failure;
}

describe('quiesceInstanceDb (closeout M1)', () => {
  it.skipIf(!hostRuntimeAvailable)(
    'is a spawnless no-op without a marker or without a state.db',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-noop-');
      // Marker only: nothing to quiesce, and the helper must not even spawn
      // (a bogus executable would fail the run if it tried).
      await quiesceInstanceDb(f.home, {
        ...f.options,
        paths: { ...f.options.paths, pythonExecutable: path.join(f.root, 'no-such-python') },
      });
      // Leftovers without a state.db stay for copyTarget's fail-closed check,
      // again without spawning.
      await writeFile(path.join(f.home, 'state.db-wal'), 'stray');
      await rm(path.join(f.home, '.newcc-initialized.json'));
      await quiesceInstanceDb(f.home, {
        ...f.options,
        paths: { ...f.options.paths, pythonExecutable: path.join(f.root, 'no-such-python') },
      });
      expect(await sidecars(f.home)).toEqual(['state.db-wal']);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'keeps a writer-last clean close clean and the data intact',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-writer-last-');
      runPython(MAKE_LEFTOVERS, 'writer-last', f.home);
      expect(await sidecars(f.home)).toEqual([]);
      await quiesceInstanceDb(f.home, f.options);
      expect(await sidecars(f.home)).toEqual([]);
      expect(rows(f.home)).toEqual([7]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'quiesces reader-last WAL/SHM leftovers without losing data',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-reader-last-');
      runPython(MAKE_LEFTOVERS, 'reader-last', f.home);
      // The closeout M1 bug state: our own gateway is gone, sidecars remain.
      expect((await sidecars(f.home)).sort()).toEqual(['state.db-shm', 'state.db-wal']);
      await quiesceInstanceDb(f.home, f.options);
      expect(await sidecars(f.home)).toEqual([]);
      expect(rows(f.home)).toEqual([7]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'quiesces abrupt-EOF WAL/SHM leftovers without losing data',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-abrupt-');
      runPython(MAKE_LEFTOVERS, 'abrupt', f.home);
      expect((await sidecars(f.home)).sort()).toEqual(['state.db-shm', 'state.db-wal']);
      await quiesceInstanceDb(f.home, f.options);
      expect(await sidecars(f.home)).toEqual([]);
      expect(rows(f.home)).toEqual([7]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'clears a leftover sidecar after an interrupted exclusive pass',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-mid-recovery-');
      // Reader-last leftovers followed by the exclusive checkpoint pass the
      // helper itself runs: the state this leaves behind must also quiesce.
      runPython(
        `${MAKE_LEFTOVERS}
import sqlite3, os
home = sys.argv[2]
db = os.path.join(home, 'state.db')
exclusive = sqlite3.connect(db, isolation_level=None, timeout=0.1)
exclusive.execute('PRAGMA locking_mode = EXCLUSIVE')
exclusive.execute('BEGIN EXCLUSIVE')
exclusive.execute('COMMIT')
exclusive.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
exclusive.close()`,
        'reader-last',
        f.home
      );
      await quiesceInstanceDb(f.home, f.options);
      expect(await sidecars(f.home)).toEqual([]);
      expect(rows(f.home)).toEqual([7]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'recovers a hot rollback journal and rolls the uncommitted write back',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-hot-journal-');
      runPython(MAKE_HOT_JOURNAL, f.home);
      expect(await sidecars(f.home)).toEqual(['state.db-journal']);
      await quiesceInstanceDb(f.home, f.options);
      expect(await sidecars(f.home)).toEqual([]);
      expect(rows(f.home)).toEqual([7]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'fails closed with INSTANCE_BUSY while an external holder is live, never unlinking sidecars',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-live-holder-');
      runPython(MAKE_LEFTOVERS, 'reader-last', f.home);
      const holder = spawn(
        hostPythonExecutable!,
        [
          '-I',
          '-B',
          '-c',
          "import sqlite3,sys;conn=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);conn.execute('SELECT * FROM t').fetchall();print('ready',flush=True);sys.stdin.read();conn.close()",
          path.join(f.home, 'state.db'),
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      try {
        await new Promise<void>((resolve, reject) => {
          if (holder.exitCode !== null) return reject(new Error('holder exited before ready'));
          holder.stdout.setEncoding('utf8');
          holder.stdout.on('data', (chunk: string) => {
            if (chunk.includes('ready')) resolve();
          });
          holder.once('error', reject);
          holder.once('exit', () => reject(new Error('holder exited before ready')));
        });
        const failure = await expectQuiesceFailure(f, 'INSTANCE_BUSY');
        expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: 'state.db' });
        // Fail closed means data and sidecars stay exactly in place.
        expect((await sidecars(f.home)).sort()).toEqual(['state.db-shm', 'state.db-wal']);
        expect(rows(f.home)).toEqual([7]);
      } finally {
        holder.stdin.end();
        await new Promise<void>((resolve) => {
          if (holder.exitCode !== null) return resolve();
          holder.once('exit', () => resolve());
        });
      }
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'fails closed with INVALID_DATABASE on a corrupt state.db',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-corrupt-');
      await writeFile(path.join(f.home, 'state.db'), 'this is definitely not a sqlite database\n');
      const failure = await expectQuiesceFailure(f, 'INVALID_DATABASE');
      expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: 'state.db' });
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'fails closed with UNSAFE_PATH on a symlinked state.db, without spawning',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-symlink-');
      await mkdir(path.join(f.root, 'elsewhere'));
      await writeFile(path.join(f.root, 'elsewhere', 'state.db'), 'linked\n');
      await symlink(path.join(f.root, 'elsewhere', 'state.db'), path.join(f.home, 'state.db'));
      // The lstat gate rejects before any helper runs (bogus executable proof).
      const failure = await expectQuiesceFailure(
        {
          ...f,
          options: {
            ...f.options,
            paths: { ...f.options.paths, pythonExecutable: path.join(f.root, 'no-such-python') },
          },
        },
        'UNSAFE_PATH'
      );
      expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: 'state.db' });
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'never auto-deletes .history-import.lock (a different protocol)',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-import-lock-');
      runPython(MAKE_LEFTOVERS, 'reader-last', f.home);
      await writeFile(path.join(f.home, '.history-import.lock'), 'held\n');
      const failure = await expectQuiesceFailure(f, 'INSTANCE_BUSY');
      expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: '.history-import.lock' });
      // Lock and sidecars untouched.
      expect((await sidecars(f.home)).sort()).toEqual([
        '.history-import.lock',
        'state.db-shm',
        'state.db-wal',
      ]);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'fails closed with UNSAFE_PATH on a hard-linked WAL, leaving both names unchanged',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-hardlink-wal-');
      runPython(MAKE_LEFTOVERS, 'abrupt', f.home);
      const wal = path.join(f.home, 'state.db-wal');
      const outside = path.join(f.root, 'outside-wal');
      await link(wal, outside);
      const beforeWal = await readFile(wal);
      const beforeOutside = await readFile(outside);
      expect(beforeWal.byteLength).toBeGreaterThan(0);
      expect(beforeWal.equals(beforeOutside)).toBe(true);
      expect((await stat(wal)).nlink).toBe(2);
      // The nlink gate rejects before any helper runs (bogus executable proof).
      const failure = await expectQuiesceFailure(
        {
          ...f,
          options: {
            ...f.options,
            paths: { ...f.options.paths, pythonExecutable: path.join(f.root, 'no-such-python') },
          },
        },
        'UNSAFE_PATH'
      );
      expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: 'state.db-wal' });
      expect(await readFile(wal)).toEqual(beforeWal);
      expect(await readFile(outside)).toEqual(beforeOutside);
      expect((await stat(wal)).nlink).toBe(2);
      expect((await stat(outside)).nlink).toBe(2);
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'fails closed with UNSAFE_PATH on a hard-linked state.db, leaving both names unchanged',
    async () => {
      const f = await quiesceFixture('newcc-quiesce-hardlink-db-');
      runPython(MAKE_LEFTOVERS, 'writer-last', f.home);
      const db = path.join(f.home, 'state.db');
      const outside = path.join(f.root, 'outside-db');
      await link(db, outside);
      const beforeDb = await readFile(db);
      const beforeOutside = await readFile(outside);
      expect(beforeDb.equals(beforeOutside)).toBe(true);
      expect((await stat(db)).nlink).toBe(2);
      const failure = await expectQuiesceFailure(
        {
          ...f,
          options: {
            ...f.options,
            paths: { ...f.options.paths, pythonExecutable: path.join(f.root, 'no-such-python') },
          },
        },
        'UNSAFE_PATH'
      );
      expect(failure.diagnostic).toMatchObject({ stage: 'stop', entry: 'state.db' });
      expect(await readFile(db)).toEqual(beforeDb);
      expect(await readFile(outside)).toEqual(beforeOutside);
      expect((await stat(db)).nlink).toBe(2);
      expect((await stat(outside)).nlink).toBe(2);
    }
  );
});
