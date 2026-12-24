// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { RpeComponentManager } from '../../electron/modules/rpe-workflow/component-manager';
import { LEGACY_BUNDLE as BUNDLED } from '../../electron/modules/rpe-workflow/component-catalog';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkProbeDelivery,
  checkCopiedReceipts,
  prepareRpeComponent,
  verifyProbeDelivery,
  snapshotRpeDatabase,
} from '../../electron/modules/rpe-workflow/component-sandbox';
import { RPE_PYTHON_FLAGS, rpePythonEnvironment } from '../../electron/modules/rpe-workflow/runner';

describe('component delivery checks', () => {
  const expected = 'private-output';
  const good = { status: 'succeeded', artifact: { path: expected, published: true } };

  it('requires success, publication and an exact match for the output path', () => {
    expect(() => checkProbeDelivery(good, expected)).not.toThrow();
    expect(() => checkProbeDelivery({ ...good, status: 'failed' }, expected)).toThrow(
      'delivery status=failed published=true pathMatches=true'
    );
    expect(() => checkProbeDelivery({ ...good, artifact: { path: expected } }, expected)).toThrow(
      'delivery status=succeeded published=false pathMatches=true'
    );
    const other = { ...good, artifact: { path: 'private-other', published: true } };
    expect(() => checkProbeDelivery(other, expected)).toThrow(
      'delivery status=succeeded published=true pathMatches=false'
    );
  });

  it('reports the Windows execution failure without the raw Host message', () => {
    const error = { code: 'execution_failed', type: 'OSError', message: 'private-output' };
    const result = { status: 'failed', run: { stage: 'execute', error } };
    expect(() => checkProbeDelivery(result, expected)).toThrow(
      new Error(
        'RPE component check failed (delivery status=failed published=false pathMatches=false stage=execute code=execution_failed type=OSError).'
      )
    );
  });

  it('uses the execution error when there is no run receipt', () => {
    const error = { code: 'harness_timeout', type: 'RuntimeError', message: 'private-output' };
    const result = { status: 'failed', execution_result: { error } };
    expect(() => checkProbeDelivery(result, expected)).toThrow(
      new Error(
        'RPE component check failed (delivery status=failed published=false pathMatches=false stage=unknown code=harness_timeout type=RuntimeError).'
      )
    );
  });

  it('keeps untrusted values and paths out of the entire diagnostic', () => {
    const result = {
      status: 'untrusted',
      artifact: { path: 'private-other', published: true },
      run: {
        stage: 'execute\nprivate-output',
        error: { code: 'private-code', type: 'private-type', message: 'private-message' },
      },
    };
    expect(() => checkProbeDelivery(result, expected)).toThrow(
      new Error(
        'RPE component check failed (delivery status=unknown published=true pathMatches=false stage=unknown code=unknown type=unknown).'
      )
    );
  });
});

const provided = process.env.ORIA_VERIFY_RPE_PYTHON;
const binary = process.platform === 'win32' ? 'oria-engine.exe' : 'bin/oria-engine';
const bundled =
  provided ?? resolve('runtime/python', process.platform + '-' + process.arch, 'python', binary);
const wheels = resolve('tests/fixtures/rpe-legacy');
const version = BUNDLED.version;
const fixtureVersion = version.replace(/\d+$/, (n) => String(Number(n) + 1));
const wheelPath = join(wheels, 'rpe_harness-' + version + '-py3-none-any.whl');
const wheel = readFileSync(wheelPath);
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sha256 = digest(wheel);
let root: string;
let basePython = bundled;

function python(script: string, args: string[], executable = basePython) {
  return execFileSync(executable, [...RPE_PYTHON_FLAGS, '-c', script, ...args], {
    env: rpePythonEnvironment(),
    cwd: root,
    timeout: 30_000,
    windowsHide: true,
  });
}

// Rebuild RECORD, so the guard under test is reached even for a correctly
// hashed but incompatible component, including unauthorized transport changes.
function variant(change: string) {
  return python(
    String.raw`
import base64, csv, hashlib, io, sys, zipfile
change = sys.argv[2]
with zipfile.ZipFile(sys.argv[1]) as archive:
    files = {m.filename:archive.read(m) for m in archive.infolist()}
record, = (n for n in files if n.endswith('/RECORD'))
del files[record]
if change == 'fixture':
    old, new = sys.argv[3:]
    files = {n.replace(old+'.dist-info/', new+'.dist-info/'): (d.replace(old.encode(),new.encode()) if n.endswith(('__init__.py','METADATA')) else d) for n,d in files.items()}
    record = record.replace(old+'.dist-info/', new+'.dist-info/')
elif change == 'approval':
    name = 'rpe_harness/host_api.py'
    files[name] = files[name].replace(b"'automatic_confirmation': False", b"'automatic_confirmation': True")
elif change == 'integrity':
    pass
else:
    files[change] = b'unsafe'
b = io.BytesIO()
with zipfile.ZipFile(b, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    rows = io.StringIO()
    writer = csv.writer(rows)
    for name,data in files.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b'=').decode()
        writer.writerow([name,'sha256='+digest,len(data)])
        if name == 'rpe_harness/link.py':
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o120777 << 16
            archive.writestr(info, data)
        else:
            if change == 'integrity' and name == 'rpe_harness/__init__.py':
                data += b'\n'
            archive.writestr(name, data)
    writer.writerow([record,'',''])
    archive.writestr(record, rows.getvalue())
sys.stdout.buffer.write(b.getvalue())
`,
    [wheelPath, change, version, fixtureVersion]
  );
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'oria-rpe-isolated-')));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('rejects an untrusted location or changed bytes before provisioning', async () => {
  const directory = join(root, 'invalid');
  const input = { basePython, directory, wheel, version, sha256 };
  await expect(prepareRpeComponent({ ...input, basePython: 'python' })).rejects.toThrow();
  await expect(prepareRpeComponent({ ...input, directory: 'relative' })).rejects.toThrow();
  await expect(prepareRpeComponent({ ...input, sha256: '0'.repeat(64) })).rejects.toThrow();
  await expect(prepareRpeComponent({ ...input, version: '../' + version })).rejects.toThrow();
  expect(existsSync(directory)).toBe(false);
});

it('never cleans an existing installation even when preparation fails', async () => {
  const marker = join(root, 'keep');
  await writeFile(marker, 'keep');
  await expect(
    prepareRpeComponent({ basePython, directory: root, wheel, version, sha256 })
  ).rejects.toThrow();
  expect(await readFile(marker, 'utf8')).toBe('keep');
});

describe.skipIf(provided === undefined && !existsSync(bundled))('offline RPE runtime', () => {
  beforeAll(() => {
    if (provided !== undefined) return;
    // Older development runtimes predate RPE. Reproduce a packaged prefix in a
    // disposable directory, never install into the original or use sibling envs.
    const fixture = join(root, 'packaged');
    python(
      String.raw`
import hashlib, pathlib, shutil, sys, sysconfig, zipfile
prefix, target, wheels = pathlib.Path(sys.base_prefix), *map(pathlib.Path, sys.argv[1:])
shutil.copytree(prefix, target, symlinks=True, ignore=shutil.ignore_patterns('site-packages', '__pycache__'))
site = target / pathlib.Path(sysconfig.get_path("purelib")).relative_to(prefix)
for line in (wheels / 'requirements.txt').read_text().splitlines():
    package, sha = line.split(' --hash=sha256:')
    name, version = package.split('==')
    root = wheels if name=='rpe-harness' else wheels.parents[2]/'runtime'/'rpe-wheels'
    wheel, = root.glob(name.replace('-', '_') + '-' + version + '-*.whl')
    assert hashlib.sha256(wheel.read_bytes()).hexdigest() == sha
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(site)
`,
      [fixture, wheels],
      bundled
    );
    basePython = join(fixture, binary);
  }, 35_000);

  it('refuses missing or substituted receipts before switching to a valid database', async () => {
    const source = join(root, 'before.sqlite');
    const copy = join(root, 'after.sqlite');
    python(
      `
import sqlite3,sys
for n, path in enumerate(sys.argv[1:]):
    db = sqlite3.connect(path)
    with db:
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA user_version='+str(n))
        db.execute('CREATE TABLE rpe_operations(operation_id,proposal_id,confirmation_id,run_id,cancelled)')
        db.execute("INSERT INTO rpe_operations VALUES ('a','b','c','d',0)")
    db.close()
`,
      [source, copy]
    );
    await checkCopiedReceipts(basePython, source, copy, 0);
    for (const suffix of ['-wal', '-shm']) expect(existsSync(source + suffix)).toBe(false);
    await expect(checkCopiedReceipts(basePython, source, copy, 1)).rejects.toThrow();
    for (const sql of [
      "UPDATE rpe_operations SET confirmation_id='other'",
      'DELETE FROM rpe_operations',
    ]) {
      python(
        'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2]); db.commit()',
        [copy, sql]
      );
      await expect(checkCopiedReceipts(basePython, source, copy, 0)).rejects.toThrow();
    }
  });

  it('exercises real MCP and Host delivery from the new prefix, and removes probe data', async () => {
    const directory = join(root, '新 环境');
    const interpreter = await prepareRpeComponent({
      basePython,
      directory,
      wheel,
      version,
      sha256,
    });
    expect(interpreter).toBe(
      join(directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    );
    const origin = python(
      'import pathlib,rpe_harness;print(pathlib.Path(rpe_harness.__file__).resolve())',
      [],
      interpreter
    );
    expect(origin.toString().trim()).toContain(directory);
    expect(
      (await readdir(directory, { recursive: true })).filter((name) =>
        /probe|host\.sqlite|\.csv$|\.json$/.test(name)
      )
    ).toEqual([]);
  }, 90_000);

  it.each([
    '../escape.py',
    'rpe_harness/../../escape.py',
    'rpe_harness/link.py',
    'rpe_harness/__INIT__.py',
    'boot.pth',
    'integrity',
  ])('rejects unsafe wheel %s and cleans partial installations', async (member) => {
    const directory = join(root, 'partial');
    const modified = variant(member);
    await expect(
      prepareRpeComponent({
        basePython,
        directory,
        wheel: modified,
        version,
        sha256: digest(modified),
      })
    ).rejects.toThrow();
    expect(existsSync(directory)).toBe(false);
  });

  it('refuses a real Host advertising automatic approval before testing delivery', async () => {
    const directory = join(root, 'approval');
    const modified = variant('approval');
    await expect(
      prepareRpeComponent({
        basePython,
        directory,
        version,
        wheel: modified,
        sha256: digest(modified),
      })
    ).rejects.toThrow('capabilities');
    expect(existsSync(directory)).toBe(false);
  }, 60_000);

  it('rejects a version mismatch even when the original package is importable', async () => {
    const directory = join(root, 'mismatch');
    await expect(
      prepareRpeComponent({ basePython, directory, wheel, version: fixtureVersion, sha256 })
    ).rejects.toThrow();
    expect(existsSync(directory)).toBe(false);
  });

  it('leaves missing databases absent and fails closed on unrecognized state', async () => {
    const dbPath = join(root, 'unknown.sqlite');
    const backupPath = join(root, 'unknown-snapshot.sqlite');
    const input = { basePython, dbPath, backupPath };
    expect(await snapshotRpeDatabase(input)).toBe('empty');
    expect(existsSync(dbPath)).toBe(false);
    python("import sqlite3, sys;sqlite3.connect(sys.argv[1]).execute('CREATE TABLE unknown(id)')", [
      dbPath,
    ]);
    expect(await snapshotRpeDatabase(input)).toBe('busy');
    expect(existsSync(backupPath)).toBe(false);
  });

  it('blocks pending approval, unconsumed confirmation, admission and uncertain worker cleanup', async () => {
    const dbPath = join(root, 'pending.sqlite');
    const backupPath = join(root, 'pending-backup.sqlite');
    const snapshot = () => snapshotRpeDatabase({ basePython, dbPath, backupPath });
    const isolated: string[] = [];
    const upgrade = () =>
      snapshotRpeDatabase({
        basePython,
        dbPath,
        backupPath,
        onPending: (ids) => isolated.push(...ids),
      });
    const helper = String.raw`
import pathlib,sqlite3,sys
from rpe_harness.host_api import HostAPI,TrustedHostAction
p = pathlib.Path(sys.argv[1])
api = HostAPI(p)
db = sqlite3.connect(p)
`;
    python(
      helper +
        String.raw`
(p.parent / 'test.json').write_text('{"one":1}')
task = 'Normalize JSON'
draft = {'capability':'json.normalize','constraints':[],'unresolved':[],
    'execution':{'input_path':'test.json','output_path':'out.json','style':'pretty'},
    'requirements':[{'text':task,'quote':task,'fields':['/capability','/constraints',
        '/execution/input_path','/execution/output_path','/execution/style']}]}
op = api.start_task({'task':task,'draft':draft}, {'owner':'probe','session_id':'test','workspace':str(p.parent)})
assert op['status'] == 'awaiting_confirmation'
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    python(
      helper +
        String.raw`
op,digest = db.execute('SELECT operation_id,proposal_id FROM rpe_operations').fetchone()
result = api.confirm_task(op,digest,TrustedHostAction('probe',op,1,digest))
assert result['status'] == 'confirmed'
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    python(
      helper +
        String.raw`
cid, = db.execute('SELECT confirmation_id FROM rpe_operations').fetchone()
db.execute('INSERT INTO rpe_proposal_executions VALUES(?,?,NULL)',(cid,'review-'+cid))
db.commit()
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    expect(await upgrade()).toBe('busy');
    expect(isolated).toEqual([]);
    python(
      helper +
        String.raw`
import json
cid,pid = db.execute('SELECT confirmation_id,proposal_id FROM rpe_operations').fetchone()
doc = {'status':'failed','confirmation_id':cid,'proposal_id':pid,'worker_cleanup':{'cleanup_complete':False}}
db.execute('UPDATE rpe_proposal_executions SET result=?',(json.dumps(doc),))
db.commit()
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    expect(await upgrade()).toBe('busy');
    expect(isolated).toEqual([]);
    expect(existsSync(backupPath)).toBe(false);
  });

  it('includes committed data still in WAL and never rewrites the original database', async () => {
    const dbPath = join(root, 'wal.sqlite');
    const backupPath = join(root, 'wal-backup.sqlite');
    python(
      String.raw`
import os,sqlite3,sys
from rpe_harness.host_api import HostAPI
api = HostAPI(sys.argv[1])
db = sqlite3.connect(sys.argv[1])
db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
db.execute('PRAGMA wal_autocheckpoint=0')
db.execute("INSERT INTO events VALUES(1,'test','event','h','{}',0)")
db.commit()
os._exit(0)
`,
      [dbPath]
    );
    const before = await readFile(dbPath);
    const wal = await readFile(dbPath + '-wal');
    expect(wal.length).toBeGreaterThan(0);
    expect(await snapshotRpeDatabase({ basePython, dbPath, backupPath })).toBe('ready');
    expect(await readFile(dbPath)).toEqual(before);
    expect(await readFile(dbPath + '-wal')).toEqual(wal);
    python(
      String.raw`
import sqlite3,sys
db = sqlite3.connect(sys.argv[1])
assert db.execute('SELECT event_id FROM events').fetchall() == [('event',)]
`,
      [backupPath]
    );
  });

  it('blocks unresolved drafts and in-flight runs, then backs up cancelled and terminal history once', async () => {
    const dbPath = join(root, '档案 #1.sqlite');
    const backupPath = join(root, 'backup.sqlite');
    const snapshot = () => snapshotRpeDatabase({ basePython, dbPath, backupPath });
    python(
      String.raw`
import pathlib,sys
from rpe_harness.host_api import HostAPI
p = pathlib.Path(sys.argv[1])
api = HostAPI(p)
op = api.start_task('Please clarify', {'owner':'probe','workspace':str(p.parent),'session_id':'temp'})
assert op['status'] == 'needs_context'
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    expect(existsSync(backupPath)).toBe(false);
    python(
      String.raw`
import sqlite3,sys
from rpe_harness.host_api import HostAPI
db = sqlite3.connect(sys.argv[1])
op, = db.execute('SELECT operation_id FROM rpe_operations').fetchone()
HostAPI(sys.argv[1]).cancel_task(op, 1, owner='probe')
db.execute("INSERT INTO events VALUES (1,'test','event','h','{}',0)")
db.execute("INSERT INTO runs(run_id,event_fk,status,owner_pid,started_at) VALUES ('r',1,'running',1,0)")
db.commit()
`,
      [dbPath]
    );
    expect(await snapshot()).toBe('busy');
    expect(existsSync(backupPath)).toBe(false);
    python(
      `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("UPDATE runs SET status='interrupted',finished_at=1")`,
      [dbPath]
    );
    const original = await readFile(dbPath);
    expect(await snapshot()).toBe('ready');
    expect(await readFile(dbPath)).toEqual(original);
    expect(
      python(
        `import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('SELECT status FROM runs').fetchone()[0])`,
        [backupPath]
      )
        .toString()
        .trim()
    ).toBe('interrupted');
    await expect(snapshot()).rejects.toThrow();
  });
  // A real previous Oria wheel is needed here. Its same-number upstream tag predates
  // Oria's approval digest changes. Exercise only JSON on the affected Windows build.
  const previousPython = process.env.ORIA_RPE_PREVIOUS_PYTHON;
  if (previousPython) {
    const host = String.raw`
import json, pathlib, sqlite3, sys
from rpe_harness.host_api import HostAPI, TrustedHostAction
p = pathlib.Path(sys.argv[1])
api = HostAPI(p)
owner = 'oria-component-probe'
`;
    const seedTask = (db: string, label: string) =>
      python(
        host +
          String.raw`
from importlib.metadata import version
assert version('rpe-harness') == sys.argv[3]
label = sys.argv[2]
src, dst = label + '.json', label + '-out.json'
(p.parent / src).write_text('{"one":1}')
task = 'Normalize JSON'
draft = {'capability':'json.normalize','constraints':[],'unresolved':[],
    'execution':{'input_path':src,'output_path':dst,'style':'pretty'},
    'requirements':[{'text':task,'quote':task,'fields':['/capability','/constraints',
        '/execution/input_path','/execution/output_path','/execution/style']}]}
op = api.start_task({'task':task,'draft':draft}, {'owner':owner,'session_id':'probe','workspace':str(p.parent)})
oid, digest = op['operation_id'], op['digest']
assert op['status'] == 'awaiting_confirmation'
if label == 'bot':
    child = api.handoff_task(oid, owner, {'owner':'desktop','session_id':'target','workspace':str(p.parent)})
    assert child['status'] == 'awaiting_confirmation'
    owner, oid, digest = 'desktop', child['operation_id'], child['digest']
if label not in ('pending', 'fresh'):
    result = api.confirm_task(oid, digest, TrustedHostAction(owner, oid, 1, digest))
    assert result['status'] == 'confirmed'
    if label != 'confirmed':
        receipt = api.execute_task(oid, owner, confirmation_id=result['confirmation_id'])
        assert receipt['status'] == 'succeeded' and receipt['artifact']['published']
        assert json.loads((p.parent / dst).read_text()) == {'one':1}
print(op['operation_id'])
`,
        [db, label, label === 'fresh' ? version : '2.3.2'],
        label === 'fresh' ? basePython : previousPython
      )
        .toString()
        .trim();

    it('preserves Host receipts across the previous Oria bundle, current bundle and rollback', async () => {
      const home = await mkdtemp(join(root, 'previous-'));
      const db = join(home, 'host.sqlite');
      const read = (executable: string) =>
        JSON.parse(
          python(
            host +
              String.raw`
with sqlite3.connect(p) as conn:
    schema = conn.execute("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").fetchall()
    rows = conn.execute('SELECT operation_id,proposal_id,confirmation_id,run_id FROM rpe_operations ORDER BY operation_id').fetchall()
for oid, digest, approval, run in rows:
    state = api.show_task(oid, owner)
    assert state['status'] == 'succeeded' and state['digest'] == digest
    assert state['confirmation_id'] == approval and state['run_id'] == run
print(json.dumps([schema,rows]))
`,
            [db],
            executable
          ).toString()
        ) as [unknown, string[][]];
      seedTask(db, 'before');
      const [schema, first] = read(previousPython);
      expect(first).toHaveLength(1);
      expect(read(basePython)).toEqual([schema, first]);
      const folder = join(home, 'current');
      await mkdir(folder);
      await verifyProbeDelivery(basePython, folder, version, db);
      const [updated, second] = read(basePython);
      expect(updated).toEqual(schema);
      expect(second).toHaveLength(3);
      expect(second).toEqual(expect.arrayContaining(first));
      expect(read(previousPython)).toEqual([schema, second]);
      seedTask(db, 'after');
      const [restored, third] = read(basePython);
      expect(restored).toEqual(schema);
      expect(third).toHaveLength(4);
      expect(third).toEqual(expect.arrayContaining(second));
      expect(
        await snapshotRpeDatabase({
          basePython,
          dbPath: db,
          backupPath: join(home, 'backup.sqlite'),
        })
      ).toBe('ready');
    }, 120_000);

    it('isolates old approvals and Bot sources without blocking new work after restart', async () => {
      const home = await mkdtemp(join(root, 'approvals-'));
      const dbPath = join(home, 'host.sqlite');
      const ids = ['pending', 'confirmed', 'bot'].map((label) => seedTask(dbPath, label));
      const start = () =>
        new RpeComponentManager({
          legacyBase: true,
          basePython,
          dbPath,
          development: false,
          activate: () => {},
          changed: () => {},
          confirm: async () => false,
          chooseFile: async () => null,
        });
      let manager = start();
      const fresh = await manager.use(async () => seedTask(dbPath, 'fresh'), 'start');
      manager = start();
      for (const id of ids) {
        for (const command of ['confirm', 'execute', 'handoff'])
          await expect(manager.use(async () => 'unexpected', command, id)).rejects.toThrow(
            'review-required'
          );
        await expect(manager.use(async () => 'visible', 'show', id)).resolves.toBe('visible');
      }
      await expect(manager.use(async () => 'mcp')).resolves.toBe('mcp');
      expect(
        await snapshotRpeDatabase({ basePython, dbPath, backupPath: join(home, 'switch.sqlite') })
      ).toBe('busy');
      const cancel = async (id: string) =>
        manager.use(
          async () =>
            python(
              host +
                String.raw`
oid = sys.argv[2]
generation = api.show_task(oid, owner)['generation']
assert api.cancel_task(oid, generation, owner=owner)['status'] == 'cancelled'
`,
              [dbPath, id]
            ),
          'cancel',
          id
        );
      for (const [i, id] of ids.entries()) {
        await cancel(id);
        const prefs = JSON.parse(await readFile(join(home, 'components', 'settings.json'), 'utf8'));
        expect((prefs.legacyOperations ?? []).sort()).toEqual(ids.slice(i + 1).sort());
        await expect(manager.use(async () => 'allowed', 'confirm', fresh)).resolves.toBe('allowed');
      }
      await manager.use(
        async () =>
          python(
            host +
              String.raw`
oid = sys.argv[2]
op = api.show_task(oid, owner)
action = TrustedHostAction(owner, oid, op['generation'], op['digest'])
assert api.confirm_task(oid, op['digest'], action)['status'] == 'confirmed'
`,
            [dbPath, fresh]
          ),
        'confirm',
        fresh
      );
      await cancel(fresh);
      await expect(manager.use(async () => 'ready', 'start')).resolves.toBe('ready');
      expect(
        await snapshotRpeDatabase({ basePython, dbPath, backupPath: join(home, 'settled.sqlite') })
      ).toBe('ready');
      for (const name of ['pending', 'confirmed'])
        expect(existsSync(join(home, name + '-out.json'))).toBe(false);
    }, 60_000);
  }
  it('switches from bundled to candidate and back on one disposable ledger', async () => {
    // A local fixture only changes its version. CI supplies the actual upstream artifact instead.
    const supplied = process.env.ORIA_RPE_CANDIDATE;
    const isolated = !!supplied && process.env.ORIA_RPE_DATABASE === 'isolated-v1';
    const bytes = supplied ? await readFile(supplied) : variant('fixture');
    const nextVersion = supplied ? process.env.ORIA_RPE_VERSION! : fixtureVersion;
    const sha256 = digest(bytes);
    const keys = generateKeyPairSync('ed25519');
    const home = await mkdtemp(join(root, 'switch-'));
    const file = join(home, 'test.oria-rpe');
    const dbPath = join(home, 'host.sqlite');
    const payload = Buffer.from(
      JSON.stringify({
        schema: 1,
        sequence: 2,
        entries: [
          {
            version: nextVersion,
            sha256,
            track: nextVersion.includes('rc') ? 'preview' : 'verified',
            size: bytes.length,
            revision: 'b'.repeat(40),
            base: BUNDLED.sha256,
            notes: 'Test only',
            database: isolated ? 'isolated-v1' : 'bidirectional-v1',
            host: 'rpe.host/v1',
          },
        ],
      })
    );
    const catalog = {
      payload: payload.toString('base64'),
      signature: sign(null, payload, keys.privateKey).toString('base64'),
    };
    await writeFile(file, JSON.stringify({ catalog, sha256, wheel: bytes.toString('base64') }));
    let runtime = basePython;
    let activeDb = dbPath;
    const options: ConstructorParameters<typeof RpeComponentManager>[0] = {
      basePython,
      dbPath,
      activate: (value, ledger = dbPath) => {
        activeDb = ledger;
        runtime = value;
      },
      development: false,
      publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      changed: () => {},
      confirm: async () => true,
      chooseFile: async () => file,
    };
    let manager = new RpeComponentManager({ ...options, legacyBase: true });
    const delivery = async (label: string, expected: string) => {
      const folder = join(home, label);
      await mkdir(folder);
      await verifyProbeDelivery(runtime, folder, expected, activeDb, activeDb !== dbPath);
      return JSON.parse(
        python(
          String.raw`
import json,sqlite3,sys
db=sqlite3.connect(sys.argv[1])
print(json.dumps([db.execute("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").fetchall(),db.execute('SELECT operation_id,proposal_id FROM rpe_operations ORDER BY operation_id').fetchall()]))
`,
          [activeDb]
        ).toString()
      ) as [unknown, string[][]];
    };
    const [schema, first] = await delivery('old', version);
    expect(first).toHaveLength(2);
    if (nextVersion.includes('rc')) await manager.dispatch({ type: 'channel', channel: 'preview' });
    expect(await manager.dispatch({ type: 'import' })).toMatchObject({
      problem: null,
      current: { version: nextVersion },
    });
    expect(runtime).not.toBe(basePython);
    const [updated, second] = await delivery('new', nextVersion);
    const generation = activeDb;
    if (isolated) {
      expect(updated).not.toEqual(schema);
      expect(generation).not.toBe(dbPath);
      runtime = basePython;
      activeDb = dbPath;
      manager = new RpeComponentManager({ ...options, legacyBase: true });
      expect(await manager.dispatch({ type: 'state' })).toMatchObject({
        problem: null,
        current: { version: nextVersion },
      });
      expect(activeDb).toBe(generation);
      expect(runtime).not.toBe(basePython);
    } else expect(updated).toEqual(schema);
    expect(second).toHaveLength(4);
    expect(second).toEqual(expect.arrayContaining(first));
    expect(await manager.dispatch({ type: 'rollback' })).toMatchObject({
      problem: null,
      current: BUNDLED,
    });
    expect(runtime).toBe(basePython);
    const [restored, third] = await delivery('restored', version);
    expect(restored).toEqual(schema);
    expect(activeDb).toBe(dbPath);
    expect(third).toHaveLength(isolated ? 4 : 6);
    expect(third).toEqual(expect.arrayContaining(isolated ? first : second));
    if (isolated) {
      expect(existsSync(generation)).toBe(true);
      expect(await manager.dispatch({ type: 'import' })).toMatchObject({
        problem: null,
        current: { version: nextVersion },
      });
      expect(activeDb).not.toBe(generation);
      const [, fourth] = await delivery('again', nextVersion);
      expect(fourth).toHaveLength(6);
      expect(fourth).toEqual(expect.arrayContaining(third));
      const settings = join(home, 'components', 'settings.json');
      const persisted = JSON.parse(await readFile(settings, 'utf8'));
      persisted.ledger.id = 'f890a15b-6ade-4dec-a536-c496c7acc408';
      await writeFile(settings, JSON.stringify(persisted));
      manager = new RpeComponentManager({ ...options, legacyBase: true });
      expect(await manager.dispatch({ type: 'state' })).toMatchObject({
        problem: 'review-required',
      });
      await expect(manager.use(async () => 'unsafe', 'start')).rejects.toThrow();
      await writeFile(settings, '{');
      manager = new RpeComponentManager({ ...options, legacyBase: true });
      expect(await manager.dispatch({ type: 'state' })).toMatchObject({
        problem: 'review-required',
      });
      await expect(manager.use(async () => 'unsafe', 'start')).rejects.toThrow();
      expect(await readFile(settings, 'utf8')).toBe('{');
    }
    expect(
      (await readdir(join(home, 'components'))).filter((n) => n.startsWith('backup-'))
    ).toHaveLength(isolated ? 3 : 2);
  }, 240_000);
});
