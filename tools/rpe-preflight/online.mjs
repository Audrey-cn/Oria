// Production verifier, downloader and Host runner. Only the catalog revision
// changes on PRs. Neither a test signing key nor a locally supplied wheel is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import catalog from '../../dist/electron/modules/rpe-workflow/component-catalog.js';
import manager from '../../dist/electron/modules/rpe-workflow/component-manager.js';
import sandbox from '../../dist/electron/modules/rpe-workflow/component-sandbox.js';

const { BUNDLED, CHANNEL_URL, RELEASE_URL, downloadComponent, releaseURL, readCatalog, hash } =
  catalog;
const ref = process.env.ORIA_REVIEW_SHA || 'master';
assert.match(ref, /^(?:master|[a-f0-9]{40})$/);
const url = CHANNEL_URL.replace('/master/', '/' + ref + '/');
const expected = readCatalog(
  JSON.parse(readFileSync('runtime/rpe-wheels/channel-v2.json', 'utf8'))
);
const [entry] = catalog.offers(expected, BUNDLED, 'preview');
assert.equal(entry.version, '2.5.0rc1');
assert.equal(entry.database, 'isolated-v1');
assert.equal(entry.track, 'preview');
assert.equal(BUNDLED.version, '2.4.2');
const basePython = process.env.ORIA_VERIFY_RPE_PYTHON;
assert(basePython && isAbsolute(basePython));
// Native realpath expands Windows 8.3 names and macOS /var aliases.
// The Python host and MCP proposals must agree on the same absolute path.
const temporary = mkdtempSync(join(tmpdir(), 'oria-online-'));
const root = realpathSync.native(temporary);
const resolved = execFileSync(
  basePython,
  [
    '-I',
    '-B',
    '-c',
    'import pathlib,sys; sys.stdout.buffer.write(str(pathlib.Path(sys.argv[1]).resolve(strict=True)).encode("utf-8"))',
    temporary,
  ],
  { encoding: 'utf8' }
);
console.log('Workspace normalization', {
  legacyDiffers: realpathSync(temporary) !== resolved,
  nativeMatches: root === resolved,
});
assert(root === resolved, 'Native workspace does not match the Host');
const dbPath = join(root, 'original.sqlite');
let python = basePython;
let ledger = dbPath;
let consent = false;
let downloads = 0;
let catalogs = 0;
const prompts = [];
const options = {
  development: false,
  basePython,
  dbPath,
  activate(runtime, file = dbPath) {
    python = runtime;
    ledger = file;
  },
  async chooseFile() {
    throw new Error('Offline import is forbidden in this test');
  },
  changed() {},
  async confirm(_target, mode) {
    prompts.push(mode);
    return consent;
  },
  async download(endpoint, limit, progress) {
    if (endpoint === CHANNEL_URL) {
      const raw = await downloadComponent(url, limit, progress);
      assert.deepEqual(JSON.parse(raw.toString()), expected.signed);
      catalogs++;
      return raw;
    }
    if (endpoint === RELEASE_URL) return downloadComponent(endpoint, limit, progress);
    assert.equal(endpoint, releaseURL(entry));
    const wheel = await downloadComponent(endpoint, limit, progress);
    assert.equal(hash(wheel), entry.sha256);
    downloads++;
    return wheel;
  },
};
function receipts(file, version) {
  const code = `import json,sys,sqlite3,pathlib
db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True)
assert db.execute('PRAGMA user_version').fetchone()[0]==int(sys.argv[2])
assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert not db.execute('PRAGMA foreign_key_check').fetchall()
print(json.dumps(db.execute('SELECT operation_id, proposal_id, confirmation_id, run_id FROM rpe_operations ORDER BY operation_id').fetchall()))
db.close()`;
  return JSON.parse(
    execFileSync(basePython, ['-I', '-B', '-c', code, file, String(version)], { encoding: 'utf8' })
  );
}
async function deliver(label, version) {
  const folder = join(root, label);
  mkdirSync(folder);
  await sandbox.verifyProbeDelivery(python, folder, version, ledger, ledger !== dbPath);
}
let live = new manager.RpeComponentManager(options);
async function run(type, fields = {}) {
  const state = await live.dispatch({ type, ...fields });
  assert.equal(state.problem, null, type + ' failed: ' + state.problem);
  return state;
}
try {
  const stable = await run('check');
  assert.equal(catalogs, 1);
  assert.equal(stable.channel, 'verified');
  assert.equal(stable.current.version, BUNDLED.version);
  assert.deepEqual(stable.available, []);
  assert.equal(stable.notice, false);
  assert.deepEqual((await run('channel', { channel: 'upstream' })).available, []);
  const preview = await run('channel', { channel: 'preview' });
  assert.equal(preview.notice, true);
  assert.deepEqual(
    preview.available.map((item) => item.sha256),
    [entry.sha256]
  );
  const target = { sha256: entry.sha256 };
  assert.equal((await run('install', target)).current.version, BUNDLED.version);
  assert.equal(downloads, 0);
  console.log('Signed discovery, stable isolation and decline passed', ref);
  await deliver('original', BUNDLED.version);
  const original = receipts(dbPath, 0);
  const settings = join(root, 'components', 'settings.json');
  const originalPrefs = JSON.parse(readFileSync(settings, 'utf8'));
  assert.equal(original.length, 2);
  consent = true;
  assert.equal((await run('install', target)).current.version, entry.version);
  assert.equal(downloads, 1);
  assert.notEqual(python, basePython);
  const migrated = ledger;
  assert.notEqual(migrated, dbPath);
  assert.deepEqual(receipts(migrated, 1), original);
  await deliver('candidate', entry.version);
  const candidate = receipts(migrated, 1);
  assert.equal(candidate.length, 4);
  assert.deepEqual(receipts(dbPath, 0), original);
  console.log('GitHub wheel, copied receipts and isolated deliveries passed', entry.sha256);
  python = basePython;
  ledger = dbPath;
  live = new manager.RpeComponentManager(options);
  assert.equal((await run('state')).current.version, entry.version);
  assert.equal(ledger, migrated);
  assert.notEqual(python, basePython);
  // Simulate Beta.12 replacing unknown preferences, then declining and accepting recovery.
  writeFileSync(
    settings,
    JSON.stringify({ ...originalPrefs, channel: 'verified', catalog: null, recoveryHold: true })
  );
  consent = false;
  python = basePython;
  ledger = dbPath;
  live = new manager.RpeComponentManager(options);
  assert.equal((await live.dispatch({ type: 'state' })).problem, 'review-required');
  await assert.rejects(live.use(async () => true, 'capabilities'));
  assert.equal(ledger, dbPath);
  consent = true;
  live = new manager.RpeComponentManager(options);
  assert.equal((await run('state')).current.version, entry.version);
  assert.equal(ledger, migrated);
  assert.deepEqual(receipts(ledger, 1), candidate);
  assert.deepEqual(receipts(dbPath, 0), original);
  console.log('Declined recovery paused RPE and confirmed recovery reconnected the correct ledger');
  assert.equal((await run('rollback')).current.version, BUNDLED.version);
  assert.equal(ledger, dbPath);
  assert.equal(python, basePython);
  assert.deepEqual(receipts(dbPath, 0), original);
  await deliver('restored', BUNDLED.version);
  const restored = receipts(dbPath, 0);
  assert.equal(restored.length, 4);
  assert.deepEqual(receipts(migrated, 1), candidate);
  assert.deepEqual(prompts, ['upgrade', 'upgrade', 'resume', 'resume', 'restore']);
  assert.equal(downloads, 1);
  assert.deepEqual((await run('channel', { channel: 'verified' })).available, []);
  live = new manager.RpeComponentManager(options);
  const final = await run('state');
  assert.equal(final.current.version, BUNDLED.version);
  assert.equal(final.channel, 'verified');
  assert.deepEqual(final.available, []);
  assert.deepEqual(receipts(dbPath, 0), restored);
  console.log(
    'Restart, rollback, preserved candidate and restored deliveries passed',
    process.platform
  );
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
