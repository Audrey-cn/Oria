import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '@electron/services/database';
import { initializeSchema } from '@electron/services/database-schema';

const electron = vi.hoisted(() => ({ userData: '', showErrorBox: vi.fn() }));
vi.mock('electron', () => ({
  app: { whenReady: async () => {}, getPath: () => electron.userData },
  dialog: { showErrorBox: electron.showErrorBox },
}));

let service: DatabaseService;
let dbPath: string;
let jsonPath: string;

beforeEach(() => {
  electron.userData = mkdtempSync(join(tmpdir(), 'oria-database-'));
  dbPath = join(electron.userData, 'oria.db');
  jsonPath = join(electron.userData, 'oria-store.json');
  service = new DatabaseService();
  electron.showErrorBox.mockClear();
});

afterEach(() => {
  service.close();
  vi.doUnmock('better-sqlite3');
  rmSync(electron.userData, { recursive: true, force: true });
});

describe('SQLite history resilience', () => {
  it('migrates the main database and committed rows left in a hot legacy WAL', async () => {
    const legacy = join(electron.userData, 'new-cc.db');
    const driver = createRequire(import.meta.url).resolve('better-sqlite3');
    execFileSync(process.execPath, [
      '-e',
      `const Database = require(process.argv[1]);
       const db = new Database(process.argv[2]);
       db.pragma('journal_mode = WAL');
       db.pragma('wal_autocheckpoint = 0');
       db.exec('CREATE TABLE history (n INTEGER); INSERT INTO history VALUES (1)');
       db.pragma('wal_checkpoint(TRUNCATE)');
       db.exec('INSERT INTO history VALUES (2)');
       process.exit(0);`,
      driver,
      legacy,
    ]);
    expect(statSync(legacy + '-wal').size).toBeGreaterThan(0);
    // A copy without sidecars sees only the checkpointed row.
    const mainFile = join(electron.userData, 'main-file-copy.db');
    writeFileSync(mainFile, readFileSync(legacy));
    const main = new Database(mainFile);
    try {
      expect(main.prepare('SELECT n FROM history').all()).toEqual([{ n: 1 }]);
    } finally {
      main.close();
    }

    await service.ready();
    expect(service.sqlite().prepare('SELECT n FROM history ORDER BY n').all()).toEqual([
      { n: 1 },
      { n: 2 },
    ]);
    expect(existsSync(dbPath)).toBe(true);
    for (const suffix of ['', '-wal', '-shm']) {
      expect(existsSync(legacy + suffix)).toBe(false);
    }
  });

  it('removes empty legacy sidecars and keeps a symlinked sidecar intact', async () => {
    const legacy = join(electron.userData, 'new-cc.db');
    new Database(legacy).close();
    const target = join(electron.userData, 'target');
    writeFileSync(target, '');
    symlinkSync(target, legacy + '-wal');
    writeFileSync(legacy + '-shm', '');

    await service.ready();

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(legacy + '-shm')).toBe(false);
    expect(existsSync(legacy + '-wal')).toBe(true);
  });

  it('prefers the existing canonical database and leaves legacy bytes intact', async () => {
    const current = new Database(dbPath);
    current.exec('CREATE TABLE history (n INTEGER); INSERT INTO history VALUES (1)');
    current.close();
    const legacy = join(electron.userData, 'new-cc.db');
    writeFileSync(legacy, 'legacy history');

    await service.ready();

    expect(service.sqlite().prepare('SELECT n FROM history').all()).toEqual([{ n: 1 }]);
    expect(readFileSync(legacy, 'utf8')).toBe('legacy history');
  });

  it('ignores a symlinked legacy database without opening or moving its target', async () => {
    const target = join(electron.userData, 'other.db');
    writeFileSync(target, 'unrelated file');
    const legacy = join(electron.userData, 'new-cc.db');
    symlinkSync(target, legacy);

    await service.ready();

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(legacy)).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('unrelated file');
  });

  it('keeps using the legacy database when a peer prevents leaving WAL mode', async () => {
    const legacy = join(electron.userData, 'new-cc.db');
    const peer = new Database(legacy);
    try {
      peer.pragma('journal_mode = WAL');
      peer.exec('CREATE TABLE history (n INTEGER); INSERT INTO history VALUES (1)');
      await service.ready();
      expect(service.sqlite().prepare('SELECT n FROM history').all()).toEqual([{ n: 1 }]);
      expect(existsSync(dbPath)).toBe(false);
      expect(existsSync(legacy)).toBe(true);
    } finally {
      peer.close();
    }
  });

  it('reports corrupt legacy history at its original path', async () => {
    const legacy = join(electron.userData, 'new-cc.db');
    writeFileSync(legacy, 'damaged history'.repeat(100));
    await expect(service.ready()).rejects.toMatchObject({ code: 'SQLITE_NOTADB' });
    expect(service.openFailure).toMatchObject({ kind: 'corrupt', dbPath: legacy });
    expect(existsSync(dbPath)).toBe(false);
  });

  it('adopts the legacy JSON store and reads the existing sessions', () => {
    const legacy = join(electron.userData, 'new-cc-store.json');
    writeFileSync(legacy, JSON.stringify({ sessions: [{ id: 'legacy', title: 'History' }] }));

    service.fileBackend.init();

    expect(service.fileBackend.sessions.get('legacy')?.title).toBe('History');
    expect(existsSync(jsonPath)).toBe(true);
    expect(existsSync(legacy)).toBe(false);
  });

  it('waits for the first legacy request and initializes once for concurrent reads', async () => {
    const { app } = await import('electron');
    await app.whenReady();
    expect(readdirSync(electron.userData)).toEqual([]);
    const ready = vi.spyOn(app, 'whenReady');
    try {
      await expect(
        Promise.all([service.getAllSessions(), service.getArchivedSessions()])
      ).resolves.toEqual([[], []]);
      expect(ready).toHaveBeenCalledOnce();
      expect(existsSync(dbPath)).toBe(true);
    } finally {
      ready.mockRestore();
    }
  });

  it('blocks corrupted history, preserves the original and keeps the first backup across restarts', async () => {
    const bytes = Buffer.from('damaged SQLite history'.repeat(100));
    writeFileSync(dbPath, bytes);
    const firstFallback = vi.spyOn(service.fileBackend, 'init');
    await expect(service.ready()).rejects.toMatchObject({ code: 'SQLITE_NOTADB' });
    await expect(service.getAllSessions()).rejects.toMatchObject({ code: 'SQLITE_NOTADB' });
    expect(firstFallback).not.toHaveBeenCalled();
    const backup = dbPath + '.corrupt.bak';
    expect(service.openFailure).toMatchObject({
      kind: 'corrupt',
      code: 'SQLITE_NOTADB',
      dbPath,
      backupPath: backup,
    });
    expect(electron.showErrorBox).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.stringContaining(backup)
    );
    expect(readFileSync(dbPath)).toEqual(bytes);
    expect(readFileSync(backup)).toEqual(bytes);

    const secondContents = Buffer.from('still corrupt'.repeat(200));
    writeFileSync(dbPath, secondContents);
    await expect(new DatabaseService().ready()).rejects.toMatchObject({ code: 'SQLITE_NOTADB' });
    expect(readFileSync(backup)).toEqual(bytes);
    expect(readFileSync(dbPath)).toEqual(secondContents);
    expect(readdirSync(electron.userData).sort()).toEqual(['oria.db', 'oria.db.corrupt.bak']);
  });

  it('rejects a non-ok integrity result on an otherwise readable SQLite database', async () => {
    const db = new Database(dbPath);
    db.exec('CREATE TABLE history (n INTEGER); INSERT INTO history VALUES (1)');
    db.close();
    const original = readFileSync(dbPath);
    // The header advertises one free page but its freelist is empty.
    original.writeUInt32BE(1, 36);
    writeFileSync(dbPath, original);
    const reader = new Database(dbPath);
    try {
      expect(reader.prepare('SELECT n FROM history').get()).toEqual({ n: 1 });
    } finally {
      reader.close();
    }
    await expect(service.ready()).rejects.toThrow(/integrity check failed/i);
    expect(service.openFailure?.kind).toBe('corrupt');
    expect(readFileSync(dbPath)).toEqual(original);
    expect(readFileSync(dbPath + '.corrupt.bak')).toEqual(original);
    expect(existsSync(jsonPath)).toBe(false);
  });

  it('reports a failed backup and still blocks access to the damaged history', async () => {
    const original = Buffer.from('damaged history'.repeat(100));
    writeFileSync(dbPath, original);
    mkdirSync(dbPath + '.corrupt.bak');
    await expect(service.ready()).rejects.toMatchObject({ code: 'SQLITE_NOTADB' });
    expect(service.openFailure).toMatchObject({ kind: 'corrupt', backupError: expect.any(String) });
    expect(service.openFailure?.backupPath).toBeUndefined();
    expect(electron.showErrorBox).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Backup failed')
    );
    expect(readFileSync(dbPath)).toEqual(original);
    expect(existsSync(jsonPath)).toBe(false);
  });

  it('blocks on real open errors without initializing the JSON backend', async () => {
    writeFileSync(dbPath, 'x');
    const profile = electron.userData;
    // Use a regular file as the parent of the database to force an OS open failure.
    electron.userData = dbPath;
    try {
      await expect(service.ready()).rejects.toThrow();
      expect(service.openFailure).toMatchObject({
        kind: 'open-failed',
        dbPath: join(dbPath, 'oria.db'),
      });
      expect(electron.showErrorBox).toHaveBeenCalledOnce();
      expect(existsSync(jsonPath)).toBe(false);
    } finally {
      electron.userData = profile;
    }
  });

  it.each(['MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED'])(
    'keeps JSON available for driver load error %s',
    async (code) => {
      vi.doMock('better-sqlite3', () => ({
        default: class {
          constructor() {
            throw Object.assign(new Error('Unable to load native binding'), { code });
          }
        },
      }));
      await service.ready();
      expect(service.backend).toBe('file');
      expect(existsSync(jsonPath)).toBe(true);
      expect(electron.showErrorBox).not.toHaveBeenCalled();
    }
  );

  it('configures the file connection and waits for another writer to commit', async () => {
    await service.ready();
    const db = service.sqlite();
    for (const [pragma, expected] of Object.entries({
      journal_mode: 'wal',
      foreign_keys: 1,
      synchronous: 1,
    })) {
      expect(db.prepare(`PRAGMA ${pragma}`).get()).toEqual({ [pragma]: expected });
    }
    expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    db.exec('CREATE TABLE writer_test (n INTEGER)');
    const worker = new Worker(
      `
      const { parentPort, workerData } = require('node:worker_threads');
      const Database = require(workerData.driver);
      const db = new Database(workerData.path);
      db.exec('BEGIN IMMEDIATE; INSERT INTO writer_test VALUES (1)');
      parentPort.once('message', () => setTimeout(() => {
        db.exec('COMMIT');
        db.close();
      }, 150));
      parentPort.postMessage('locked');
    `,
      {
        eval: true,
        workerData: {
          path: dbPath,
          driver: createRequire(import.meta.url).resolve('better-sqlite3'),
        },
      }
    );
    try {
      await once(worker, 'message');
      worker.postMessage('commit');
      db.exec('INSERT INTO writer_test VALUES (2)');
      expect(db.prepare('SELECT n FROM writer_test ORDER BY n').all()).toEqual([
        { n: 1 },
        { n: 2 },
      ]);
    } finally {
      await worker.terminate();
    }
  });

  it('keeps an in-memory database usable with the same connection settings', () => {
    const db = new Database(':memory:');
    try {
      initializeSchema(db);
      expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'memory' });
      expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
  });

  it.each([
    ['during migration', 'BEFORE DELETE ON terminal_sessions'],
    ['during the version insert', 'BEFORE INSERT ON schema_migrations WHEN NEW.version = 9'],
  ])('rolls back only the failed migration %s and can retry on restart', async (_name, trigger) => {
    const db = new Database(dbPath);
    try {
      db.exec(`
        CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
        INSERT INTO schema_migrations VALUES (7, 'prior-version', 'yesterday');
        CREATE TABLE terminal_sessions (id TEXT PRIMARY KEY, name TEXT, cwd TEXT, shell TEXT, created_at TEXT);
        INSERT INTO terminal_sessions VALUES ('old', 'old', '/', 'sh', 'yesterday');
        CREATE TRIGGER fail_migration ${trigger} BEGIN SELECT RAISE(ABORT, 'migration failure'); END;
      `);
      await expect(service.ready()).rejects.toThrow('migration failure');
      expect(existsSync(jsonPath)).toBe(false);
      expect(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([
        { version: 7 },
        { version: 8 },
      ]);
      const columns = db.prepare('PRAGMA table_info(terminal_sessions)').all() as {
        name: string;
      }[];
      expect(columns.map(({ name }) => name)).toEqual(['id', 'name', 'cwd', 'shell', 'created_at']);
      expect(db.prepare('SELECT id FROM terminal_sessions').all()).toEqual([{ id: 'old' }]);

      db.exec('DROP TRIGGER fail_migration');
      service = new DatabaseService();
      await service.ready();
      expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 9').get()).toEqual({
        version: 9,
      });
      expect(db.prepare('SELECT id FROM terminal_sessions').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
