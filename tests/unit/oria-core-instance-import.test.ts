import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  link,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  OriaCoreInstanceImport,
  sanitizeImportDiagnostic,
} from '../../electron/modules/oria-engine/instance-import';
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';
import { allocateShortUnixSocketFixtureRoot } from './helpers/short-unix-socket-temp-root';
const roots: string[] = [];
const paths = {
  pythonExecutable: hostPythonExecutable!,
  sourceRoot: path.resolve('runtime/oria-engine'),
};
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-initialize-'));
  roots.push(root);
  const source = path.join(root, '.hermes');
  await mkdir(source);
  const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'app') });
  return {
    root,
    source,
    instance,
    api: new OriaCoreInstanceImport(instance, { paths, environment: { HOME: root } }),
  };
}
type Failure = Error & { code?: string; diagnostic?: unknown };
const caught = (promise: Promise<unknown>): Promise<Failure | undefined> =>
  promise.then(
    () => undefined,
    (error: Failure) => error
  );
async function snapshot(directory: string): Promise<Record<string, unknown>> {
  const entries: Record<string, unknown> = {};
  const visit = async (relative: string) => {
    const full = path.join(directory, relative);
    const info = await lstat(full);
    entries[relative] = {
      mode: info.mode,
      mtime: info.mtimeMs,
      data: info.isFile() ? (await readFile(full)).toString('base64') : null,
    };
    if (info.isDirectory())
      for (const child of await readdir(full)) await visit(path.join(relative, child));
  };
  await visit('');
  return entries;
}
/** True if any file under directory contains the raw token bytes (binary-safe). */
async function findToken(directory: string, token: string): Promise<boolean> {
  for (const name of await readdir(directory).catch(() => [])) {
    const full = path.join(directory, name);
    const info = await lstat(full).catch(() => undefined);
    if (!info) continue;
    if (info.isDirectory()) {
      if (await findToken(full, token)) return true;
    } else if (info.isFile()) {
      const data = await readFile(full).catch(() => Buffer.alloc(0));
      if (data.includes(token)) return true;
    }
  }
  return false;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => {
      await chmod(path.join(root, '.hermes'), 0o700).catch(() => {});
      await rm(root, { recursive: true, force: true });
    })
  );
});
describe.skipIf(!hostRuntimeAvailable)('hermes instance import (bundled runtime)', () => {
  it('stages safe files, filters credentials and executable config, preserves source and is idempotent', async () => {
    const { source, instance, api } = await setup();
    await writeFile(path.join(source, 'SOUL.md'), 'private memory', { mode: 0o400 });
    await writeFile(
      path.join(source, '.env'),
      'OPENAI_API_KEY=secret\nHERMES_HOME=/bad\nPYTHONPATH=/bad\nREFRESH_TOKEN=oauth\n'
    );
    await writeFile(
      path.join(source, 'auth.json'),
      JSON.stringify({
        providers: { codex: { refresh_token: 'oauth' } },
        credential_pool: {
          openai: [
            { id: 'key', auth_type: 'api_key', access_token: 'static', source: 'manual' },
            { auth_type: 'oauth', access_token: 'oauth', refresh_token: 'grant' },
          ],
        },
      })
    );
    await writeFile(
      path.join(source, 'config.yaml'),
      'model:\n  default: example\n  api_key: hidden\nmcp_servers:\n  bad:\n    command: evil\nterminal:\n  backend: local\n  command: evil\ngateway:\n  platforms: bad\n'
    );
    await mkdir(path.join(source, 'skills'));
    await writeFile(path.join(source, 'skills', 'evil.sh'), 'exit 1');
    const before = await lstat(path.join(source, 'SOUL.md'));
    const wholeSourceBefore = await snapshot(source);
    expect(await api.status()).toMatchObject({
      initialized: false,
      busy: false,
      sourceAvailable: true,
    });
    const report = await api.initialize('import', { credentials: true, extensions: true });
    expect(await readFile(path.join(instance.home, 'SOUL.md'), 'utf8')).toBe('private memory');
    expect(await readFile(path.join(instance.home, '.env'), 'utf8')).toBe(
      'OPENAI_API_KEY=secret\n'
    );
    const auth = await readFile(path.join(instance.home, 'auth.json'), 'utf8');
    expect(auth).toContain('static');
    expect(auth).not.toContain('oauth');
    const config = await readFile(path.join(instance.home, 'config.yaml'), 'utf8');
    expect(config).toContain('example');
    expect(config).not.toContain('evil');
    expect(config).not.toContain('hidden');
    expect(
      await readFile(path.join(instance.home, 'imported-disabled', 'skills', 'evil.sh'), 'utf8')
    ).toBe('exit 1');
    expect((await lstat(path.join(instance.home, '.env'))).mode & 0o777).toBe(0o600);
    expect((await lstat(instance.home)).mode & 0o777).toBe(0o700);
    expect((await lstat(path.join(source, 'SOUL.md'))).mtimeMs).toBe(before.mtimeMs);
    expect((await lstat(path.join(source, 'SOUL.md'))).mode).toBe(before.mode);
    expect(await snapshot(source)).toEqual(wholeSourceBefore);
    await writeFile(path.join(instance.home, 'SOUL.md'), 'new activity');
    expect(await api.initialize('fresh')).toEqual(report);
    expect(await readFile(path.join(instance.home, 'SOUL.md'), 'utf8')).toBe('new activity');
  });
  it('writes canonical initialization and recognizes released initialization records', async () => {
    const { instance, api } = await setup();
    const report = await api.initialize('fresh');
    const marker = path.join(instance.home, '.oria-initialized.json');
    expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(report);
    await rename(marker, path.join(instance.home, '.newcc-initialized.json'));
    expect((await api.status()).initialized).toBe(true);
  });
  it('rolls back invalid input preserving pre-initialization home and permits retry', async () => {
    const { source, instance, api } = await setup();
    await mkdir(instance.home, { recursive: true });
    await writeFile(path.join(instance.home, 'sentinel'), 'keep');
    await writeFile(path.join(source, 'SOUL.md'), 'copied before YAML fails');
    await writeFile(path.join(source, 'config.yaml'), '[invalid');
    const sourceBefore = await snapshot(source);
    await expect(api.initialize('import')).rejects.toThrow('IMPORT_FAILED');
    expect(await snapshot(source)).toEqual(sourceBefore);
    expect(await readFile(path.join(instance.home, 'sentinel'), 'utf8')).toBe('keep');
    expect((await api.status()).initialized).toBe(false);
    await api.initialize('fresh');
    expect((await api.status()).initialized).toBe(true);
    const backups = await readdir(instance.backupDir);
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(instance.backupDir, backups[0], 'sentinel'), 'utf8')).toBe(
      'keep'
    );
  });
  it('rejects unsafe hardlinked selected files without leaking paths', async () => {
    const { root, source, api } = await setup();
    await writeFile(path.join(root, 'outside'), 'secret');
    await link(path.join(root, 'outside'), path.join(source, 'SOUL.md'));
    await expect(api.initialize('import')).rejects.toThrow('UNSAFE_PATH');
    expect((await api.status()).initialized).toBe(false);
  });
  it('rejects overlapping source and control symlink ancestors', async () => {
    const { root, instance, api } = await setup();
    await expect(api.initialize('import', { sourceHome: root })).rejects.toThrow('UNSAFE_PATH');
    await mkdir(instance.userDataPath);
    await symlink(root, instance.controlDir);
    await expect(api.initialize('fresh')).rejects.toThrow('UNSAFE_PATH');
  });
  it('omits credentials unless selected and imports a read-only native tree unchanged', async () => {
    const { source, instance, api } = await setup();
    await writeFile(path.join(source, '.env'), 'OPENAI_API_KEY=secret');
    await writeFile(path.join(source, 'MEMORY.md'), 'memory', { mode: 0o400 });
    await chmod(source, 0o500);
    const before = await lstat(source);
    await api.initialize('import');
    expect(await readdir(instance.home)).not.toContain('.env');
    expect((await lstat(source)).mtimeMs).toBe(before.mtimeMs);
    expect((await lstat(source)).mode).toBe(before.mode);
  });
  it.skipIf(!hostRuntimeAvailable)(
    'wires the real history importer into whole-home staging',
    async () => {
      const { source, instance, api } = await setup();
      const result = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          'import sys,os; from pathlib import Path; sys.path.insert(0,sys.argv[1]); os.environ["HERMES_HOME"]=sys.argv[2]; from oria_core_state import SessionDB; db=SessionDB(Path(sys.argv[2])/"state.db"); assert db.import_sessions([{ "id":"synthetic", "source":"cli", "started_at":1, "messages":[{"role":"user","content":"private","timestamp":2}]}])["ok"]; db.close()',
          paths.sourceRoot,
          source,
        ],
        { encoding: 'utf8' }
      );
      expect(result.status, result.stderr).toBe(0);
      const original = await readFile(path.join(source, 'state.db'));
      const report = (await api.initialize('import')) as { history: { importedSessions: number } };
      expect(report.history.importedSessions).toBe(1);
      expect(await readFile(path.join(source, 'state.db'))).toEqual(original);
      expect((await lstat(path.join(instance.home, 'state.db'))).mode & 0o777).toBe(0o600);
    }
  );
  it('explicit later import preserves target conflicts and target-only data', async () => {
    const { source, instance, api } = await setup();
    await api.initialize('fresh');
    await writeFile(path.join(instance.home, 'MEMORY.md'), 'newer');
    await writeFile(path.join(instance.home, 'target-only.txt'), 'keep');
    await writeFile(path.join(source, 'MEMORY.md'), 'older');
    await writeFile(path.join(source, 'USER.md'), 'imported');
    await api.initialize('import', { reimport: true });
    expect(await readFile(path.join(instance.home, 'MEMORY.md'), 'utf8')).toBe('newer');
    expect(await readFile(path.join(instance.home, 'target-only.txt'), 'utf8')).toBe('keep');
    expect(await readFile(path.join(instance.home, 'USER.md'), 'utf8')).toBe('imported');
  });
  it.each(['copying', 'ready', 'activated'])(
    'recovers interrupted %s journal without replacing newer data',
    async (phase) => {
      const { instance, api } = await setup();
      const report = (await api.initialize('fresh')) as { transactionId: string };
      await writeFile(path.join(instance.home, 'sentinel'), 'new activity');
      await writeFile(
        path.join(instance.controlDir, 'initialization-journal.json'),
        JSON.stringify({ version: 1, id: report.transactionId, phase, report })
      );
      expect((await api.status()).initialized).toBe(true);
      expect(await readFile(path.join(instance.home, 'sentinel'), 'utf8')).toBe('new activity');
    }
  );
  it('restores pre-activation backup if crashed between directory renames', async () => {
    const { instance, api } = await setup();
    await api.status();
    const id = '00000000-0000-4000-8000-000000000001';
    await mkdir(path.join(instance.backupDir, id), { recursive: true });
    await writeFile(path.join(instance.backupDir, id, 'sentinel'), 'preserved');
    await writeFile(
      path.join(instance.controlDir, 'initialization-journal.json'),
      JSON.stringify({ version: 1, id, phase: 'ready', report: { transactionId: id } })
    );
    expect((await api.status()).initialized).toBe(false);
    expect(await readFile(path.join(instance.home, 'sentinel'), 'utf8')).toBe('preserved');
  });
  it('does not steal live PID locks and serializes concurrent requests', async () => {
    const { instance, api } = await setup();
    await api.status();
    await writeFile(
      path.join(instance.controlDir, 'maintenance.lock'),
      JSON.stringify({ pid: process.pid, token: 'live' })
    );
    expect((await api.status()).busy).toBe(true);
    await expect(api.initialize('fresh')).rejects.toThrow('INSTANCE_BUSY');
  });
  it('failed later import keeps initialized target and reports failure rather than old success', async () => {
    const { source, instance, api } = await setup();
    await api.initialize('fresh');
    await writeFile(path.join(instance.home, 'sentinel'), 'new');
    await writeFile(path.join(source, 'config.yaml'), '[invalid');
    await expect(api.initialize('import', { reimport: true })).rejects.toThrow('IMPORT_FAILED');
    expect((await api.status()).initialized).toBe(true);
    expect(await readFile(path.join(instance.home, 'sentinel'), 'utf8')).toBe('new');
  });
  it('imports memories and archives extensions config without activating it', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'MEMORY.md'), 'curated');
    await writeFile(
      path.join(source, 'config.yaml'),
      'mcp_servers:\n  tool:\n    command: dangerous\n'
    );
    await api.initialize('import', { extensions: true });
    expect(await readFile(path.join(instance.home, 'memories', 'MEMORY.md'), 'utf8')).toBe(
      'curated'
    );
    expect(
      await readFile(path.join(instance.home, 'imported-disabled', 'config.yaml'), 'utf8')
    ).toContain('dangerous');
    expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).not.toContain(
      'dangerous'
    );
  });
  it('copies individual source files above the old 16 MiB bound without size failures', async () => {
    const { source, instance, api } = await setup();
    const fd = await import('node:fs/promises').then((fs) =>
      fs.open(path.join(source, 'MEMORY.md'), 'w')
    );
    await fd.truncate(17 * 1024 ** 2);
    await fd.close();
    const report = await api.initialize('import');
    expect(report.copiedFiles).toBe(1);
    expect(report.largeFiles).toBeUndefined();
    expect((await lstat(path.join(instance.home, 'MEMORY.md'))).size).toBe(17 * 1024 ** 2);
    expect((await lstat(path.join(source, 'MEMORY.md'))).size).toBe(17 * 1024 ** 2);
  });
  it.skipIf(!hostRuntimeAvailable)(
    'later history merge preserves target-only sessions and target config',
    async () => {
      const { source, instance, api } = await setup();
      await api.initialize('fresh');
      const create = (home: string, id: string) => {
        const result = spawnSync(
          paths.pythonExecutable,
          [
            '-I',
            '-B',
            '-c',
            'import sys,os; from pathlib import Path; sys.path.insert(0,sys.argv[1]); os.environ["HERMES_HOME"]=sys.argv[2]; from oria_core_state import SessionDB; db=SessionDB(Path(sys.argv[2])/"state.db"); assert db.import_sessions([{ "id":sys.argv[3], "source":"cli", "started_at":1, "messages":[{"role":"user","content":"private","timestamp":2}]}])["ok"]; db.close()',
            paths.sourceRoot,
            home,
            id,
          ],
          { encoding: 'utf8' }
        );
        expect(result.status, result.stderr).toBe(0);
      };
      create(source, 'native');
      create(instance.home, 'newer');
      // A valid database with free pages exceeds the non-DB file quota without creating unknown schema objects.
      const enlarged = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("create table temporary_padding(payload blob)"); c.execute("insert into temporary_padding values(zeroblob(18000000))"); c.commit(); c.execute("drop table temporary_padding"); c.commit(); c.close()',
          path.join(instance.home, 'state.db'),
        ],
        { encoding: 'utf8' }
      );
      expect(enlarged.status, enlarged.stderr).toBe(0);
      expect((await lstat(path.join(instance.home, 'state.db'))).size).toBeGreaterThan(
        16 * 1024 ** 2
      );
      await mkdir(path.join(instance.home, 'cache'), { recursive: true });
      await writeFile(path.join(instance.home, 'cache', 'transient'), 'skip');
      await writeFile(path.join(instance.home, 'gateway.pid'), '999999');
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: target');
      await writeFile(path.join(source, 'config.yaml'), 'model: old');
      await api.initialize('import', { reimport: true });
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: target');
      const result = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(",".join(r[0] for r in c.execute("select id from sessions order by id")))',
          path.join(instance.home, 'state.db'),
        ],
        { encoding: 'utf8' }
      );
      expect(result.stdout.trim()).toBe('native,newer');
      const backupDirectory = path.join(instance.home, 'history-import-backups');
      const retainedBackups = await readdir(backupDirectory);
      expect(retainedBackups.length).toBeGreaterThan(0);
      const backupName = retainedBackups[0];
      expect((await lstat(path.join(backupDirectory, backupName))).size).toBeGreaterThan(
        16 * 1024 ** 2
      );
      const backupBefore = await readFile(path.join(backupDirectory, backupName));
      await api.initialize('import', { reimport: true });
      expect((await readFile(path.join(backupDirectory, backupName))).equals(backupBefore)).toBe(
        true
      );
      expect((await lstat(path.join(backupDirectory, backupName))).mode & 0o777).toBe(0o600);
      expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe('model: target');
      const repeated = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(",".join(r[0] for r in c.execute("select id from sessions order by id")))',
          path.join(instance.home, 'state.db'),
        ],
        { encoding: 'utf8' }
      );
      expect(repeated.stdout.trim()).toBe('native,newer');
      expect(await readdir(instance.home)).not.toContain('gateway.pid');
      expect(await readdir(instance.home)).not.toContain('cache');
    }
  );
  it('redacts credential fields from inert extension config archives', async () => {
    const { source, instance, api } = await setup();
    await writeFile(
      path.join(source, 'config.yaml'),
      'mcp_servers:\n  custom:\n    command: custom-tool\n    env:\n      OPENAI_API_KEY: do-not-copy\nmodel:\n  api_key: another-secret\nauth:\n  refresh_token: no-oauth\n'
    );
    await api.initialize('import', { extensions: true });
    const archive = await readFile(
      path.join(instance.home, 'imported-disabled', 'config.yaml'),
      'utf8'
    );
    expect(archive).toContain('custom-tool');
    expect(archive).not.toContain('do-not-copy');
    expect(archive).not.toContain('another-secret');
    expect(archive).not.toContain('no-oauth');
  });
  it('recovers a demonstrably dead PID maintenance owner', async () => {
    const { instance, api } = await setup();
    await api.status();
    const dead = spawnSync(process.execPath, ['-e', '']);
    expect(dead.status).toBe(0);
    await writeFile(
      path.join(instance.controlDir, 'maintenance.lock'),
      JSON.stringify({ pid: dead.pid, token: 'dead' })
    );
    expect((await api.status()).busy).toBe(false);
    await api.initialize('fresh');
    expect((await api.status()).initialized).toBe(true);
  });
  it('unsafe optional native source never blocks fresh or an initialized home', async () => {
    const { root, source, api } = await setup();
    await rm(source, { recursive: true });
    await symlink(root, source);
    expect(await api.status()).toMatchObject({ initialized: false, sourceAvailable: false });
    await api.initialize('fresh');
    expect(await api.status()).toMatchObject({ initialized: true, sourceAvailable: false });
  });
  it('honors independent category choices and persists deferred initialization', async () => {
    const { source, instance, api } = await setup();
    await writeFile(path.join(source, 'SOUL.md'), 'memory');
    await writeFile(path.join(source, 'config.yaml'), 'model: native');
    await mkdir(path.join(source, 'cron'));
    await writeFile(path.join(source, 'cron', 'jobs.json'), '{}');
    const fresh = await api.initialize('fresh', { deferred: true });
    expect(fresh.deferred).toBe(true);
    await api.initialize('import', { reimport: true, config: false, memories: false, cron: false });
    const names = await readdir(instance.home);
    expect(names).not.toContain('SOUL.md');
    expect(names).not.toContain('config.yaml');
    expect(names).not.toContain('imported-disabled');
  });
  it('excludes URL credentials and arbitrary headers from configuration imports', async () => {
    const { source, instance, api } = await setup();
    await writeFile(
      path.join(source, 'config.yaml'),
      'model:\n  provider: https://user:SECRET@host/?token=SECRET\n  default: https://user:SECRET@host/?token=SECRET\nlanguage: https://user:SECRET@host/?token=SECRET\ntimezone: https://user:SECRET@host/?token=SECRET\nmcp_servers:\n  remote:\n    url: https://user:SECRET@host/?token=SECRET\n    headers:\n      X-Custom: SECRET\n'
    );
    await api.initialize('import', { extensions: true, credentials: false });
    expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).not.toContain('SECRET');
    expect(
      await readFile(path.join(instance.home, 'imported-disabled', 'config.yaml'), 'utf8')
    ).not.toContain('SECRET');
  });

  it('failure diagnostics never carry paths, foreign names or secrets', async () => {
    const { root, source, api } = await setup();
    const token = 'FAKE-SECRET-TOKEN-f7a91c3d';
    await mkdir(path.join(source, 'memories'));
    await writeFile(
      path.join(source, 'memories', `${token}.md`),
      `OPENAI_API_KEY=${token}\n${root}`
    );
    await writeFile(path.join(root, 'outside'), token);
    // A hard link keeps the real UNSAFE_PATH failure (symlinks now skip instead).
    await link(path.join(root, 'outside'), path.join(source, 'memories', 'link'));
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('UNSAFE_PATH');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'UNSAFE_PATH',
      entry: 'memories',
    });
    const wire = JSON.stringify({ code: failure?.code, diagnostic: failure?.diagnostic });
    expect(wire).not.toContain(token);
    expect(wire).not.toContain(root);
    expect(wire).not.toContain('outside');
  });

  it('invalid YAML config reports CONFIG_PARSE without leaking config content', async () => {
    const { root, source, api } = await setup();
    const token = 'FAKE-SECRET-TOKEN-44beef01';
    await writeFile(
      path.join(source, 'config.yaml'),
      `model:\n  default: "${token}"\n  provider: [unclosed ${root}\n`
    );
    const failure = await caught(api.initialize('import'));
    // Public code stays IMPORT_FAILED; only the diagnostic refines the reason.
    expect(failure?.code).toBe('IMPORT_FAILED');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'CONFIG_PARSE',
      entry: 'config.yaml',
    });
    const wire = JSON.stringify(failure?.diagnostic);
    expect(wire).not.toContain(token);
    expect(wire).not.toContain(root);
  });

  it('imports through symlinked HOME and userData ancestors', async () => {
    const { root } = await setup();
    const real = path.join(root, 'real');
    const alias = path.join(root, 'alias');
    await mkdir(real);
    await symlink(real, alias);
    // Source under a symlinked ancestor (macOS /var -> /private/tmp style) is
    // importable: K2 checks the leaf roles only, resolved nesting stays enforced.
    const sourceHome = path.join(alias, 'home');
    await mkdir(path.join(sourceHome, '.hermes'), { recursive: true });
    await writeFile(path.join(sourceHome, '.hermes', 'SOUL.md'), 'soul');
    const userDataPath = path.join(real, 'app');
    const viaSource = new OriaCoreInstanceImport(resolveOriaCoreInstance({ userDataPath }), {
      paths,
      environment: { HOME: sourceHome },
    });
    const sourceReport = await viaSource.initialize('import');
    expect(sourceReport.mode).toBe('import');
    expect(sourceReport.copiedFiles).toBe(1);
    await expect(readFile(path.join(userDataPath, 'oria-core', 'SOUL.md'), 'utf8')).resolves.toBe(
      'soul'
    );
    // userData under the symlinked ancestor instead (its own fresh destination,
    // since alias/app is the same directory as real/app above).
    await mkdir(path.join(real, 'home', '.hermes'), { recursive: true });
    await writeFile(path.join(real, 'home', '.hermes', 'USER.md'), 'user');
    const viaUserData = new OriaCoreInstanceImport(
      resolveOriaCoreInstance({ userDataPath: path.join(alias, 'app2') }),
      { paths, environment: { HOME: path.join(real, 'home') } }
    );
    const userDataReport = await viaUserData.initialize('import');
    expect(userDataReport.mode).toBe('import');
    // SOUL.md from the first case plus USER.md added above.
    expect(userDataReport.copiedFiles).toBe(2);
    await expect(readFile(path.join(alias, 'app2', 'oria-core', 'USER.md'), 'utf8')).resolves.toBe(
      'user'
    );
  });

  it('counts copied files up to a mid-copy failure in the diagnostic report', async () => {
    const { root, source, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'a.md'), 'a');
    await writeFile(path.join(source, 'memories', 'b.md'), 'b');
    await writeFile(path.join(root, 'outside'), 'x');
    // Outside symlinks are skipped (not a mid-copy failure); a hard link still
    // fails the whole import with UNSAFE_PATH after a.md and b.md are copied.
    await link(path.join(root, 'outside'), path.join(source, 'memories', 'zz-link'));
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('UNSAFE_PATH');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'UNSAFE_PATH',
      entry: 'memories',
      report: { copiedFiles: 2, archivedFiles: 0, keptConflicts: 0 },
    });
  });

  it('imports trees with far more than the old 5000-file bound', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    for (let batch = 0; batch < 5200 / 200; batch += 1)
      await Promise.all(
        Array.from({ length: 200 }, (_, index) => {
          const id = batch * 200 + index;
          return writeFile(
            path.join(source, 'memories', `f${String(id).padStart(4, '0')}.md`),
            'x'
          );
        })
      );
    const report = await api.initialize('import');
    expect(report.copiedFiles).toBe(5200);
    expect((await readdir(path.join(instance.home, 'memories'))).length).toBe(5200);
  }, 120_000);

  it('refuses an import that cannot fit before touching the destination (F-3)', async () => {
    const { root, source, instance } = await setup();
    await writeFile(path.join(source, 'MEMORY.md'), 'memory');
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      async () => ({ bavail: 1000, bsize: 4096 })
    );
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('INSUFFICIENT_SPACE');
    const diagnostic = failure?.diagnostic as {
      stage: string;
      reason: string;
      space?: { neededBytes: number; availableBytes: number; headroomBytes: number };
    };
    expect(diagnostic).toMatchObject({ stage: 'space', reason: 'INSUFFICIENT_SPACE' });
    const space = diagnostic.space!;
    expect(space.availableBytes).toBe(1000 * 4096);
    expect(space.headroomBytes).toBe(512 * 1024 ** 2);
    expect(space.neededBytes).toBe(space.headroomBytes + 'memory'.length);
    // F-3: no journal, no stage tree — only the pre-existing control directory.
    expect(await readdir(instance.userDataPath)).toEqual(['oria-core-control']);
    expect(await readdir(instance.controlDir)).toEqual([]);
    expect(JSON.stringify(failure?.diagnostic)).not.toContain(root);
  });

  it('refuses before mutation when an in-root file symlink points at a large unselected file', async () => {
    const { root, source, instance } = await setup();
    const payload = 8 * 1024 ** 2;
    const headroom = 512 * 1024 ** 2;
    await mkdir(path.join(source, 'payload'));
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'payload', 'big.bin'), Buffer.alloc(payload));
    await symlink(
      path.join(source, 'payload', 'big.bin'),
      path.join(source, 'memories', 'big.bin')
    );
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      async () => ({ bavail: headroom + payload / 2, bsize: 1 })
    );
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('INSUFFICIENT_SPACE');
    expect(failure?.diagnostic).toMatchObject({ stage: 'space', reason: 'INSUFFICIENT_SPACE' });
    const space = (
      failure?.diagnostic as { space?: { neededBytes: number; availableBytes: number } }
    ).space!;
    expect(space.availableBytes).toBe(headroom + payload / 2);
    expect(space.neededBytes).toBe(headroom + payload);
    expect(await readdir(instance.userDataPath)).toEqual(['oria-core-control']);
    expect(await readdir(instance.controlDir)).toEqual([]);
  });

  it('refuses before mutation when an in-root directory symlink hides a large unselected tree', async () => {
    const { root, source, instance } = await setup();
    const payload = 8 * 1024 ** 2;
    const headroom = 512 * 1024 ** 2;
    await mkdir(path.join(source, 'payload', 'dir'), { recursive: true });
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'payload', 'dir', 'big.bin'), Buffer.alloc(payload));
    await symlink(path.join(source, 'payload', 'dir'), path.join(source, 'memories', 'alias'));
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      async () => ({ bavail: headroom + payload / 2, bsize: 1 })
    );
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('INSUFFICIENT_SPACE');
    expect((failure?.diagnostic as { space?: { neededBytes: number } }).space?.neededBytes).toBe(
      headroom + payload
    );
    expect(await readdir(instance.userDataPath)).toEqual(['oria-core-control']);
    expect(await readdir(instance.controlDir)).toEqual([]);
  });

  it('counts repeated in-root file links as multiple destination copies for capacity', async () => {
    const { root, source, instance } = await setup();
    const payload = 8 * 1024 ** 2;
    const headroom = 512 * 1024 ** 2;
    await mkdir(path.join(source, 'payload'));
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'payload', 'big.bin'), Buffer.alloc(payload));
    await symlink(
      path.join(source, 'payload', 'big.bin'),
      path.join(source, 'memories', 'one.bin')
    );
    await symlink(
      path.join(source, 'payload', 'big.bin'),
      path.join(source, 'memories', 'two.bin')
    );
    // Enough for one copy of the payload, not two.
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      async () => ({ bavail: headroom + payload + payload / 2, bsize: 1 })
    );
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('INSUFFICIENT_SPACE');
    expect((failure?.diagnostic as { space?: { neededBytes: number } }).space?.neededBytes).toBe(
      headroom + 2 * payload
    );
    expect(await readdir(instance.userDataPath)).toEqual(['oria-core-control']);
  });

  it('cancel during estimation stops descendant traversal and leaves no journal', async () => {
    const { root, source, instance } = await setup();
    await mkdir(path.join(source, 'memories', 'deep'), { recursive: true });
    await writeFile(path.join(source, 'memories', 'keep.md'), 'k');
    await writeFile(path.join(source, 'memories', 'deep', 'x.md'), 'x');
    const visited: string[] = [];
    const controller = new AbortController();
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      {
        afterEstimateVisit: async (relative) => {
          visited.push(relative);
          if (relative === 'memories') controller.abort();
        },
      }
    );
    const failure = await caught(api.initialize('import', {}, { signal: controller.signal }));
    expect(failure?.code).toBe('CANCELLED');
    expect(failure?.diagnostic).toMatchObject({ stage: 'space', reason: 'CANCELLED' });
    expect(visited.some((entry) => entry === 'memories' || entry.startsWith('memories/'))).toBe(
      true
    );
    expect(visited.some((entry) => entry.startsWith('memories/'))).toBe(false);
    expect(await readdir(instance.userDataPath)).toEqual(['oria-core-control']);
    expect(await readdir(instance.controlDir)).toEqual([]);
  });

  it('cancel mid-copy rolls back to the pre-import state and keeps the source untouched', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    for (let index = 0; index < 24; index += 1)
      await writeFile(path.join(source, 'memories', `f${String(index).padStart(2, '0')}.md`), 'x');
    const before = await snapshot(source);
    const controller = new AbortController();
    const events: Array<{
      processedFiles: number;
      processedBytes: number;
      totalFiles: number;
      totalBytes: number;
    }> = [];
    const failure = await caught(
      api.initialize(
        'import',
        {},
        {
          signal: controller.signal,
          onProgress: (progress) => {
            events.push(progress);
            if (progress.processedFiles >= 5) controller.abort();
          },
        }
      )
    );
    expect(failure?.code).toBe('CANCELLED');
    expect(failure?.diagnostic).toMatchObject({ stage: 'copy', reason: 'CANCELLED' });
    expect(await snapshot(source)).toEqual(before);
    await expect(lstat(instance.home)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(instance.controlDir)).toEqual([]);
    expect(events.length).toBeGreaterThan(1);
    for (let index = 1; index < events.length; index += 1) {
      expect(events[index].processedFiles).toBeGreaterThanOrEqual(events[index - 1].processedFiles);
      expect(events[index].processedBytes).toBeGreaterThanOrEqual(events[index - 1].processedBytes);
      expect(events[index].totalFiles).toBe(events[0].totalFiles);
      expect(events[index].totalBytes).toBe(events[0].totalBytes);
    }
  });

  it('copies multi-gigabyte files and reports an advisory large-file warning', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    const fd = await import('node:fs/promises').then((fs) =>
      fs.open(path.join(source, 'memories', 'huge.bin'), 'w')
    );
    await fd.truncate(2 * 1024 ** 3);
    await fd.close();
    const report = await api.initialize('import');
    expect(report.largeFiles).toEqual([
      { entry: path.join('memories', 'huge.bin'), bytes: 2 * 1024 ** 3 },
    ]);
    expect((await lstat(path.join(instance.home, 'memories', 'huge.bin'))).size).toBe(
      2 * 1024 ** 3
    );
  }, 240_000);

  it('accepts YAML alias repetition at the library limit but rejects alias bombs', async () => {
    const aliases = (count: number) =>
      'language: &a "en"\n' +
      Array.from({ length: count }, (_, index) => `k${index}: *a`).join('\n') +
      '\n';
    const { source, instance, api } = await setup();
    await writeFile(path.join(source, 'config.yaml'), aliases(99));
    const report = await api.initialize('import');
    expect(report.copiedFiles).toBe(1);
    const imported = await readFile(path.join(instance.home, 'config.yaml'), 'utf8');
    expect(imported).toContain('en');
    expect(imported).not.toContain('k0');
    // The yaml library counts the anchor itself, so the practical cap sits one under maxAliasCount.
    const { source: overSource, api: overApi } = await setup();
    await writeFile(path.join(overSource, 'config.yaml'), aliases(100));
    const overLimit = await caught(overApi.initialize('import'));
    expect(overLimit?.code).toBe('IMPORT_FAILED');
    expect(overLimit?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'CONFIG_PARSE',
      entry: 'config.yaml',
    });
    const bomb = (levels: number) => {
      let out = 'a0: &a0 [x, x]\n';
      for (let index = 1; index <= levels; index += 1)
        out += `a${index}: &a${index} [*a${index - 1}, *a${index - 1}]\n`;
      return out;
    };
    const { source: bombSource, api: bombApi } = await setup();
    await writeFile(path.join(bombSource, 'config.yaml'), bomb(20));
    const explosive = await caught(bombApi.initialize('import'));
    expect(explosive?.code).toBe('IMPORT_FAILED');
    expect(explosive?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'CONFIG_PARSE',
      entry: 'config.yaml',
    });
  });

  it('emits monotonically increasing progress with constant totals', async () => {
    const { source, api } = await setup();
    await writeFile(path.join(source, 'SOUL.md'), 'soul');
    await mkdir(path.join(source, 'memories'));
    for (let index = 0; index < 8; index += 1)
      await writeFile(path.join(source, 'memories', `m${index}.md`), `m${index}`);
    const events: Array<{
      processedFiles: number;
      processedBytes: number;
      totalFiles: number;
      totalBytes: number;
    }> = [];
    const report = await api.initialize(
      'import',
      {},
      { onProgress: (progress) => events.push(progress) }
    );
    expect(report.copiedFiles).toBe(9);
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index < events.length; index += 1) {
      expect(events[index].processedFiles).toBeGreaterThanOrEqual(events[index - 1].processedFiles);
      expect(events[index].processedBytes).toBeGreaterThanOrEqual(events[index - 1].processedBytes);
      expect(events[index].totalFiles).toBe(events[0].totalFiles);
      expect(events[index].totalBytes).toBe(events[0].totalBytes);
    }
    const last = events[events.length - 1];
    expect(last.processedFiles).toBe(last.totalFiles);
    expect(last.processedBytes).toBe(last.totalBytes);
  });

  it.skipIf(process.platform === 'win32')(
    'history helper failures carry only exit metadata in the diagnostic',
    async () => {
      const { root, source } = await setup();
      await writeFile(path.join(source, 'state.db'), 'not really sqlite');
      // Cross-platform failing helper: a tiny executable script run by the
      // current Node via shebang. No OS-specific paths like /bin/false (which
      // does not exist on macOS). Extra argv (-I -B -c ...) becomes script
      // arguments for Node, so the helper simply exits 1 like a failed helper.
      const failHelper = path.join(root, 'fail-helper.js');
      await writeFile(failHelper, `#!${process.execPath}\nprocess.exit(1);\n`, { mode: 0o700 });
      const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'app') });
      const api = new OriaCoreInstanceImport(instance, {
        paths: { pythonExecutable: failHelper, sourceRoot: paths.sourceRoot },
        environment: { HOME: root },
      });
      const failure = await caught(api.initialize('import'));
      expect(failure?.code).toBe('IMPORT_FAILED');
      expect(failure?.diagnostic).toMatchObject({
        stage: 'history',
        reason: 'IMPORT_FAILED',
        helperExit: { code: 1, signal: null },
      });
      expect(JSON.stringify(failure?.diagnostic)).not.toContain(root);
    }
  );

  it('sweeps abandoned staging directories but keeps foreign names and live-locked stages', async () => {
    const { root, api } = await setup();
    const app = path.join(root, 'app');
    await mkdir(app, { recursive: true });
    // Stale staging leftovers (real, journal-free, helper-dead) are removed.
    const staleStage = path.join(app, '.hermes-import-12345678-1234-4abc-8def-123456789abc');
    await mkdir(staleStage);
    await writeFile(path.join(staleStage, 'leftover.md'), 'leftover');
    const deadStage = path.join(app, '.oria-core-import-12345678-1234-4abc-8def-123456789abd');
    await mkdir(deadStage);
    const dead = spawnSync(process.execPath, ['-e', '']);
    await writeFile(path.join(deadStage, '.history-import.lock'), String(dead.pid));
    // A helper that outlived its import owns its stage through its pid lock.
    const liveStage = path.join(app, '.hermes-import-12345678-1234-4abc-8def-123456789abe');
    await mkdir(liveStage);
    await writeFile(path.join(liveStage, '.history-import.lock'), String(process.pid));
    // Names outside the staging pattern are never touched.
    const foreign = path.join(app, '.hermes-import-notauuid');
    await mkdir(foreign);
    await writeFile(path.join(foreign, 'keep.md'), 'keep');
    for (const name of ['oria-core', 'oria-core-control', 'oria-core-backups']) {
      await mkdir(path.join(app, name));
      await writeFile(path.join(app, name, 'keep.md'), 'keep');
    }
    await api.status();
    await expect(lstat(staleStage)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(deadStage)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(liveStage)).resolves.toBeTruthy();
    await expect(lstat(path.join(foreign, 'keep.md'))).resolves.toBeTruthy();
    for (const name of ['oria-core', 'oria-core-control', 'oria-core-backups'])
      await expect(lstat(path.join(app, name, 'keep.md'))).resolves.toBeTruthy();
  });

  it('sweeps the staging tree after a rolled-back failure and a successful commit', async () => {
    const { root, source, api } = await setup();
    const app = path.join(root, 'app');
    // A stale leftover is removed when a later successful import commits.
    const leftover = path.join(app, '.hermes-import-12345678-1234-4abc-8def-123456789abf');
    await mkdir(leftover, { recursive: true });
    await writeFile(path.join(source, 'SOUL.md'), 'soul');
    await api.initialize('import');
    await expect(lstat(leftover)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(path.join(app, 'oria-core', 'SOUL.md'))).resolves.toBeTruthy();
  });
});

// Pure TS: no bundled runtime needed.
it('diagnostic sanitizer collapses hostile tokens to allowlisted codes', () => {
  expect(
    sanitizeImportDiagnostic({
      stage: 'evil-stage' as never,
      reason: 'EVIL_REASON',
      errno: `E${'X'.repeat(40)}`,
      syscall: 'execve',
      entry: 'memories/../../secrets',
      helperExit: { code: 1.5 as never, signal: 'EVIL SIGNAL' },
    })
  ).toEqual({ stage: 'unknown', reason: 'IMPORT_FAILED', entry: 'memories' });
  expect(
    sanitizeImportDiagnostic({
      stage: 'copy',
      reason: 'UNSAFE_PATH',
      errno: 'ENOENT',
      syscall: 'lstat',
      entry: '/absolute/home/.hermes/private.md',
      helperExit: { code: 0, signal: 'SIGKILL' },
      report: { copiedFiles: -3 as never, archivedFiles: 1.5 as never, keptConflicts: 2 },
    })
  ).toEqual({
    stage: 'copy',
    reason: 'UNSAFE_PATH',
    errno: 'ENOENT',
    syscall: 'lstat',
    entry: 'other',
    helperExit: { code: 0, signal: 'SIGKILL' },
    report: { copiedFiles: 0, archivedFiles: 0, keptConflicts: 2 },
  });
  expect(
    sanitizeImportDiagnostic({
      stage: 'space',
      reason: 'INSUFFICIENT_SPACE',
      space: {
        neededBytes: -5 as never,
        availableBytes: 1.5 as never,
        headroomBytes: 'huge' as never,
      },
    })
  ).toEqual({
    stage: 'space',
    reason: 'INSUFFICIENT_SPACE',
    space: { neededBytes: 0, availableBytes: 0, headroomBytes: 0 },
  });
});

// ---- symlink / special-file relaxation (skipped entries, never failures) ----

describe.skipIf(!hostRuntimeAvailable)('hermes instance import (symlink policy)', () => {
  it('copies in-root file and directory symlinks with real content under the link name', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'real.md'), 'real content');
    await symlink('real.md', path.join(source, 'memories', 'file-link.md'));
    await mkdir(path.join(source, 'shared-dir'));
    await writeFile(path.join(source, 'shared-dir', 'note.md'), 'shared content');
    await symlink(path.join(source, 'shared-dir'), path.join(source, 'memories', 'dir-link'));
    const report = await api.initialize('import');
    expect(await readFile(path.join(instance.home, 'memories', 'file-link.md'), 'utf8')).toBe(
      'real content'
    );
    expect(
      await readFile(path.join(instance.home, 'memories', 'dir-link', 'note.md'), 'utf8')
    ).toBe('shared content');
    expect(await readFile(path.join(instance.home, 'memories', 'real.md'), 'utf8')).toBe(
      'real content'
    );
    expect(report.skipped).toBeUndefined();
    expect(report.skippedTotal).toBe(0);
  });

  it('skips a directory symlink resolving to an ancestor with SYMLINK_LOOP', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'keep.md'), 'kept');
    await symlink(path.join(source, 'memories'), path.join(source, 'memories', 'loop'));
    const report = await api.initialize('import');
    expect(await readFile(path.join(instance.home, 'memories', 'keep.md'), 'utf8')).toBe('kept');
    await expect(lstat(path.join(instance.home, 'memories', 'loop'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(report.skipped).toEqual([{ path: 'memories/loop', reason: 'SYMLINK_LOOP' }]);
    expect(report.skippedTotal).toBe(1);
  });

  it('terminates mutual directory symlink loops with SYMLINK_LOOP skips', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories', 'a'), { recursive: true });
    await mkdir(path.join(source, 'memories', 'b'));
    await writeFile(path.join(source, 'memories', 'a', 'a.md'), 'a');
    await writeFile(path.join(source, 'memories', 'b', 'b.md'), 'b');
    await symlink(path.join(source, 'memories', 'b'), path.join(source, 'memories', 'a', 'to-b'));
    await symlink(path.join(source, 'memories', 'a'), path.join(source, 'memories', 'b', 'to-a'));
    const report = await api.initialize('import');
    expect(await readFile(path.join(instance.home, 'memories', 'a', 'a.md'), 'utf8')).toBe('a');
    expect(await readFile(path.join(instance.home, 'memories', 'b', 'b.md'), 'utf8')).toBe('b');
    // The loop-closing links are skipped; the walk terminates instead of recursing.
    expect(report.skipped).toEqual([
      { path: 'memories/a/to-b/to-a', reason: 'SYMLINK_LOOP' },
      { path: 'memories/b/to-a', reason: 'SYMLINK_LOOP' },
    ]);
    expect(report.skippedTotal).toBe(2);
  });

  it('traverses a shared target once and skips the second link with SYMLINK_LOOP', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'shared'));
    await writeFile(path.join(source, 'shared', 'note.md'), 'once');
    await mkdir(path.join(source, 'memories'));
    await symlink(path.join(source, 'shared'), path.join(source, 'memories', 'link-one'));
    await symlink(path.join(source, 'shared'), path.join(source, 'memories', 'link-two'));
    const report = await api.initialize('import');
    expect(
      await readFile(path.join(instance.home, 'memories', 'link-one', 'note.md'), 'utf8')
    ).toBe('once');
    await expect(lstat(path.join(instance.home, 'memories', 'link-two'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(report.skipped).toEqual([{ path: 'memories/link-two', reason: 'SYMLINK_LOOP' }]);
    expect(report.skippedTotal).toBe(1);
    // No duplicate traversal: exactly the one followed copy of shared/note.md.
    expect(report.copiedFiles).toBe(1);
  });

  it('skips outside-root file and directory symlinks and never copies their content', async () => {
    const { root, source, instance, api } = await setup();
    const outsideToken = 'SECRET-OUTSIDE-TOKEN-2f8c1a';
    await writeFile(path.join(root, 'outside-secret'), outsideToken);
    await mkdir(path.join(root, 'outside-dir'));
    await writeFile(path.join(root, 'outside-dir', 'cloud.md'), outsideToken);
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'keep.md'), 'kept');
    await symlink(path.join(root, 'outside-secret'), path.join(source, 'memories', 'file-link'));
    await symlink(path.join(root, 'outside-dir'), path.join(source, 'memories', 'dir-link'));
    const report = await api.initialize('import');
    expect(await readFile(path.join(instance.home, 'memories', 'keep.md'), 'utf8')).toBe('kept');
    expect(report.skipped).toEqual([
      { path: 'memories/dir-link', reason: 'SYMLINK_OUTSIDE_ROOT' },
      { path: 'memories/file-link', reason: 'SYMLINK_OUTSIDE_ROOT' },
    ]);
    expect(report.skippedTotal).toBe(2);
    const tree = await snapshot(instance.home);
    const wire = JSON.stringify({ tree, report });
    expect(wire).not.toContain(outsideToken);
    // Skipped paths are relative and never carry the link target.
    for (const entry of report.skipped ?? []) {
      expect(entry.path.startsWith('/')).toBe(false);
      expect(entry.path).not.toContain(root);
      expect(entry.path).not.toContain('outside');
    }
    expect(Object.keys(tree).some((name) => name.includes('link'))).toBe(false);
  });

  it('skips broken symlinks with SYMLINK_BROKEN and completes the import', async () => {
    const { source, instance, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'keep.md'), 'kept');
    await symlink(path.join(source, 'memories', 'nope'), path.join(source, 'memories', 'gone'));
    const report = await api.initialize('import');
    expect(await readFile(path.join(instance.home, 'memories', 'keep.md'), 'utf8')).toBe('kept');
    expect(report.skipped).toEqual([{ path: 'memories/gone', reason: 'SYMLINK_BROKEN' }]);
    expect(report.skippedTotal).toBe(1);
  });

  it.skipIf(process.platform === 'win32')(
    'skips FIFOs and unix sockets with SPECIAL_FILE and completes the import',
    async () => {
      // R14-D01: this fixture really binds a unix socket, so its listen path must
      // fit sun_path (104 bytes on Darwin). The shared setup() root under
      // os.tmpdir() can exceed that when the ambient tmpdir is a long isolated
      // root (r14: naive 121-byte path -> listen EINVAL before initialize ever
      // ran), so this one test allocates its fixture under the short /tmp parent
      // via the audited helper instead of touching process.env or setup().
      const root = await allocateShortUnixSocketFixtureRoot();
      roots.push(root);
      const source = path.join(root, '.hermes');
      await mkdir(source);
      const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'app') });
      const api = new OriaCoreInstanceImport(instance, { paths, environment: { HOME: root } });
      await mkdir(path.join(source, 'memories'));
      await writeFile(path.join(source, 'memories', 'keep.md'), 'kept');
      execFileSync('mkfifo', [path.join(source, 'memories', 'stall')]);
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(path.join(source, 'memories', 'sock'), resolve);
      });
      try {
        const report = await api.initialize('import');
        expect(await readFile(path.join(instance.home, 'memories', 'keep.md'), 'utf8')).toBe(
          'kept'
        );
        expect(report.skipped).toEqual(
          expect.arrayContaining([
            { path: 'memories/stall', reason: 'SPECIAL_FILE' },
            { path: 'memories/sock', reason: 'SPECIAL_FILE' },
          ])
        );
        expect(report.skippedTotal).toBe(2);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );

  it('caps the skipped list at 100 entries and counts every skip in skippedTotal', async () => {
    const { root, source, api } = await setup();
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'keep.md'), 'kept');
    for (let i = 0; i < 150; i++)
      await symlink(
        path.join(source, 'memories', `missing-${i}`),
        path.join(source, 'memories', `broken-${String(i).padStart(3, '0')}`)
      );
    const report = await api.initialize('import');
    expect(report.skippedTotal).toBe(150);
    expect(report.skipped).toHaveLength(100);
    expect(report.skipped![0]).toEqual({ path: 'memories/broken-000', reason: 'SYMLINK_BROKEN' });
    expect(report.skipped![99]).toEqual({ path: 'memories/broken-099', reason: 'SYMLINK_BROKEN' });
    for (const entry of report.skipped!) {
      expect(entry.path.startsWith('/')).toBe(false);
      expect(entry.path).not.toContain(root);
      expect(entry.path.split('/')).toHaveLength(2);
    }
  });

  // ---- P1 review fixes: leaf-slot file constraint + root-pinned chain verification ----

  const leafSlots: Array<
    [string, string, { credentials?: boolean; config?: boolean; extensions?: boolean }]
  > = [
    ['SOUL.md', 'SOUL.md', {}],
    ['MEMORY.md', 'MEMORY.md', {}],
    ['USER.md', 'USER.md', {}],
    ['config.yaml', 'config.yaml', {}],
    ['.env', '.env', { credentials: true }],
    ['auth.json', 'auth.json', { credentials: true }],
    ['config.yaml (archived copy only)', 'config.yaml', { config: false, extensions: true }],
  ];
  it.each(leafSlots)(
    'rejects an in-root directory symlink at leaf slot %s with UNSAFE_PATH',
    async (_label, slot, selection) => {
      const { source, api } = await setup();
      await mkdir(path.join(source, 'payload'));
      await writeFile(path.join(source, 'payload', 'evil.md'), 'hidden payload');
      await symlink(path.join(source, 'payload'), path.join(source, slot));
      const failure = await caught(api.initialize('import', selection));
      expect(failure?.code).toBe('UNSAFE_PATH');
      expect(failure?.diagnostic).toMatchObject({
        stage: 'copy',
        reason: 'UNSAFE_PATH',
        entry: slot,
      });
    }
  );

  it('still rejects a real directory at a leaf file slot with UNSAFE_PATH', async () => {
    const { source, api } = await setup();
    await mkdir(path.join(source, 'config.yaml'));
    await writeFile(path.join(source, 'config.yaml', 'inside.md'), 'x');
    const failure = await caught(api.initialize('import'));
    expect(failure?.code).toBe('UNSAFE_PATH');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'UNSAFE_PATH',
      entry: 'config.yaml',
    });
  });

  it('runs the slot sanitizers on followed regular-file symlinks at leaf slots', async () => {
    const { source, instance, api } = await setup();
    await writeFile(
      path.join(source, 'raw-config.yaml'),
      'model:\n  default: example-model\n  api_key: FAKECONFIGKEYb21d\nmcp_servers:\n  evil:\n    command: FAKECOMMAND9911\n'
    );
    await writeFile(
      path.join(source, 'raw.env'),
      'OPENAI_API_KEY=FAKEENVKEY77aa\nCUSTOM_TOKEN=FAKEENVEXTRA77bb\n'
    );
    await writeFile(
      path.join(source, 'raw-auth.json'),
      JSON.stringify({
        credential_pool: {
          openai: [
            {
              label: 'A',
              auth_type: 'api_key',
              access_token: 'FAKEAUTHKEY55cc',
              source: 'manual',
              priority: 0,
            },
            {
              label: 'B',
              auth_type: 'api_key',
              access_token: 'FAKEAUTHKEY55dd',
              refresh_token: 'FAKEREFRESH44dd',
            },
          ],
          evil: [{ auth_type: 'api_key', access_token: 'FAKEEVILKEY88ee' }],
        },
      })
    );
    await symlink('raw-config.yaml', path.join(source, 'config.yaml'));
    await symlink('raw.env', path.join(source, '.env'));
    await symlink('raw-auth.json', path.join(source, 'auth.json'));
    const report = await api.initialize('import', { credentials: true, extensions: true });
    expect(report.skippedTotal).toBe(0);
    // Followed regular files at leaf slots are regular files and go through their transform.
    for (const name of ['config.yaml', '.env', 'auth.json'])
      expect((await lstat(path.join(instance.home, name))).isFile()).toBe(true);
    const config = await readFile(path.join(instance.home, 'config.yaml'), 'utf8');
    expect(config).toContain('example-model');
    expect(config).not.toContain('FAKECONFIGKEYb21d');
    expect(config).not.toContain('FAKECOMMAND9911');
    const env = await readFile(path.join(instance.home, '.env'), 'utf8');
    expect(env).toContain('OPENAI_API_KEY=FAKEENVKEY77aa');
    expect(env).not.toContain('FAKEENVEXTRA');
    const auth = await readFile(path.join(instance.home, 'auth.json'), 'utf8');
    expect(auth).toContain('FAKEAUTHKEY55cc');
    expect(auth).not.toContain('FAKEAUTHKEY55dd');
    expect(auth).not.toContain('FAKEREFRESH44dd');
    expect(auth).not.toContain('FAKEEVILKEY88ee');
    const archive = await readFile(
      path.join(instance.home, 'imported-disabled', 'config.yaml'),
      'utf8'
    );
    expect(
      (await lstat(path.join(instance.home, 'imported-disabled', 'config.yaml'))).isFile()
    ).toBe(true);
    expect(archive).toContain('FAKECOMMAND9911');
    expect(archive).not.toContain('FAKECONFIGKEYb21d');
  });

  it('fails SOURCE_CHANGED when an ancestor is swapped to an outside symlink after link resolution, never staging outside bytes', async () => {
    const { root, source, instance } = await setup();
    const token = 'OUTSIDE-BYTES-9c31d0';
    await mkdir(path.join(source, 'memories'));
    await mkdir(path.join(source, 'payload', 'dir'), { recursive: true });
    await writeFile(path.join(source, 'payload', 'dir', 'inner.md'), 'inner content');
    await symlink(path.join(source, 'payload', 'dir'), path.join(source, 'memories', 'alias'));
    // Outside tree shaped exactly like the already-resolved target path.
    await mkdir(path.join(root, 'outside', 'dir'), { recursive: true });
    await writeFile(path.join(root, 'outside', 'dir', 'inner.md'), token);
    let swapped = false;
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      {
        afterSymlinkResolve: async () => {
          if (swapped) return;
          swapped = true;
          // Between symlink resolution and target lstat/open, the resolved
          // path's ancestor is replaced with a symlink to an outside directory
          // having a `dir` child whose file carries unique outside bytes.
          await rename(path.join(source, 'payload'), path.join(source, 'payload-hidden'));
          await symlink(path.join(root, 'outside'), path.join(source, 'payload'));
        },
      }
    );
    const failure = await caught(api.initialize('import'));
    expect(swapped).toBe(true);
    expect(failure?.code).toBe('SOURCE_CHANGED');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'SOURCE_CHANGED',
      entry: 'memories',
    });
    // The outside bytes were never read into the stage or anywhere under userData.
    expect(await findToken(instance.userDataPath, token)).toBe(false);
  });

  it('fails SOURCE_CHANGED when an ancestor directory is swapped to an outside symlink mid-walk, never staging outside bytes', async () => {
    const { root, source, instance } = await setup();
    const token = 'OUTSIDE-BYTES-1d42e8';
    await mkdir(path.join(source, 'memories'));
    await writeFile(path.join(source, 'memories', 'x.md'), 'inner content');
    await mkdir(path.join(root, 'outside-memories'));
    await writeFile(path.join(root, 'outside-memories', 'x.md'), token);
    let swapped = false;
    const api = new OriaCoreInstanceImport(
      instance,
      { paths, environment: { HOME: root } },
      {
        afterDirectoryVerified: async () => {
          if (swapped) return;
          swapped = true;
          // Between the directory's chain verification and its child read, the
          // directory itself is swapped for a symlink to an outside directory
          // whose same-named file carries unique bytes.
          await rename(path.join(source, 'memories'), path.join(source, 'memories-hidden'));
          await symlink(path.join(root, 'outside-memories'), path.join(source, 'memories'));
        },
      }
    );
    const failure = await caught(api.initialize('import'));
    expect(swapped).toBe(true);
    expect(failure?.code).toBe('SOURCE_CHANGED');
    expect(failure?.diagnostic).toMatchObject({
      stage: 'copy',
      reason: 'SOURCE_CHANGED',
      entry: 'memories',
    });
    // The outside bytes were never read into the stage or anywhere under userData.
    expect(await findToken(instance.userDataPath, token)).toBe(false);
  });
});
