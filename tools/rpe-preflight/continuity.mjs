// Disposable catalog only. RC1 must match its published signature and the target
// wheel is the same artifact that the caller verifies for this run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import catalog from '../../dist/electron/modules/rpe-workflow/component-catalog.js';
import manager from '../../dist/electron/modules/rpe-workflow/component-manager.js';
import sandbox from '../../dist/electron/modules/rpe-workflow/component-sandbox.js';
import { receipts } from './receipts.mjs';

const { LEGACY_BUNDLE: BUNDLED, CHANNEL_URL, RELEASE_URL, hash, releaseURL } = catalog;
const basePython = process.env.ORIA_VERIFY_RPE_PYTHON;
assert(basePython);
const baseline = catalog.readCatalog(
  JSON.parse(readFileSync('runtime/rpe-wheels/channel-v2.json', 'utf8'))
);
const rc = baseline.entries.find((e) => e.version === '2.5.0rc1');
assert.equal(rc.base, BUNDLED.sha256);
const preview = process.env.ORIA_RPE_RC1
  ? readFileSync(process.env.ORIA_RPE_RC1)
  : await catalog.downloadComponent(releaseURL(rc), rc.size);
catalog.verifyWheel(rc, preview);
const bytes = readFileSync(process.env.ORIA_RPE_CANDIDATE);
const target = {
  ...rc,
  track: 'verified',
  version: process.env.ORIA_RPE_VERSION,
  revision: process.env.RPE_REVISION,
  sha256: hash(bytes),
  size: bytes.length,
};
assert(catalog.newer(target.version, rc.version));
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
async function exercise(root, seeded) {
  const dbPath = join(root, 'original.sqlite');
  let python = basePython,
    ledger = dbPath,
    future = false,
    consent = true,
    fail = false;
  const prompts = [];
  const options = {
    development: false,
    basePython,
    dbPath,
    publicKey,
    changed() {},
    async confirm(_build, mode) {
      prompts.push(mode);
      return consent;
    },
    activate(p, file = dbPath) {
      if (fail) throw new Error('simulated activation failure');
      python = p;
      ledger = file;
    },
    async download(url) {
      if (url === CHANNEL_URL) {
        const data = Buffer.from(
          JSON.stringify({
            schema: 1,
            sequence: future ? 32 : 31,
            entries: future ? [target, rc] : [rc],
          })
        );
        return Buffer.from(
          JSON.stringify({
            payload: data.toString('base64'),
            signature: sign(null, data, keys.privateKey).toString('base64'),
          })
        );
      }
      if (url === RELEASE_URL)
        return Buffer.from(
          JSON.stringify({
            tag_name: 'v' + (future ? target : BUNDLED).version,
            prerelease: false,
            draft: false,
          })
        );
      if (url === releaseURL(rc)) return preview;
      assert.equal(url, releaseURL(target));
      return bytes;
    },
  };
  let live = new manager.RpeComponentManager({ ...options, legacyBase: true });
  async function run(type, fields = {}) {
    const state = await live.dispatch({ type, ...fields });
    assert.equal(state.problem, null, type + ' failed: ' + state.problem);
    return state;
  }
  async function restart(build, file) {
    python = basePython;
    ledger = dbPath;
    live = new manager.RpeComponentManager({ ...options, legacyBase: true });
    assert.equal((await run('state')).current.version, build.version);
    assert.equal(ledger, file);
  }
  async function deliver(label, build) {
    const folder = join(root, label);
    mkdirSync(folder);
    await sandbox.verifyProbeDelivery(python, folder, build.version, ledger, ledger !== dbPath);
  }
  await run('state');
  if (seeded) await deliver('original', BUNDLED);
  const original = seeded ? receipts(dbPath, 0) : [];
  assert.equal(original.length, seeded ? 2 : 0);
  await run('channel', { channel: 'preview' });
  await run('check');
  await run('install', { sha256: rc.sha256 });
  const previous = ledger;
  assert.notEqual(previous, dbPath);
  assert.deepEqual(receipts(previous, 1), original);
  await deliver('preview', rc);
  const prior = receipts(previous, 1);
  assert.equal(prior.length, original.length + 2);
  await restart(rc, previous);
  if (seeded && process.env.ORIA_RPE_NEXT_PYTHON) {
    // Open the actual RC1 selection with the new offline desktop. The old
    // process must still be able to resume its own database afterwards.
    const bundled = process.env.ORIA_RPE_NEXT_PYTHON;
    const branch = join(root, 'desktop-v1', 'host.sqlite');
    const boot = async (allow, expected) => {
      let selected;
      const app = new manager.RpeComponentManager({
        ...options,
        basePython: bundled,
        activate(p, file) {
          assert.equal(p, bundled);
          selected = file;
        },
        async confirm(_, mode) {
          assert.equal(mode, 'resume');
          return allow;
        },
        async download() {
          throw new Error('offline');
        },
      });
      const result = await app.dispatch({ type: 'state' });
      assert.equal(result.problem, expected ? null : 'review-required');
      assert.equal(selected, expected ? branch : undefined);
      if (!expected) await assert.rejects(app.use(async () => true));
      else assert.equal(result.current.version, '2.5.0');
    };
    const prefs = join(root, 'components', 'settings.json');
    const originalPrefs = readFileSync(prefs);
    writeFileSync(prefs, JSON.stringify({ ...JSON.parse(originalPrefs), pinned: true }));
    await boot(false, false);
    assert(!existsSync(branch));
    writeFileSync(prefs, originalPrefs);
    await boot(false, true);
    assert.deepEqual(receipts(branch, 1), prior);
    const fresh = join(root, 'bundle-delivery');
    mkdirSync(fresh);
    await sandbox.verifyProbeDelivery(bundled, fresh, '2.5.0', branch, true);
    const isolated = receipts(branch, 1);
    assert.equal(isolated.length, prior.length + 2);
    assert.deepEqual(receipts(previous, 1), prior);
    await boot(false, true);
    const marker = join(root, 'desktop-v1', 'origin.json');
    const saved = readFileSync(marker);
    writeFileSync(marker, '{');
    await boot(false, false);
    writeFileSync(marker, JSON.stringify({ version: 1, source: 'changed' }));
    await boot(false, false);
    await boot(true, true);
    assert.deepEqual(readFileSync(marker), saved);
    assert.deepEqual(readFileSync(prefs), originalPrefs);
    assert.deepEqual(receipts(branch, 1), isolated);
    console.log(
      'RC1 desktop copy, pin, interrupted marker, consent and independent delivery passed'
    );
    execFileSync(
      python,
      [
        '-I',
        '-B',
        'tools/rpe-preflight/check-approval-upgrade.py',
        process.env.ORIA_RPE_NEXT_PYTHON,
        rc.version,
      ],
      { stdio: 'inherit' }
    );
  }
  future = true;
  await run('channel', { channel: 'verified' });
  assert.deepEqual(
    (await run('check')).available.map((item) => item.sha256),
    [target.sha256]
  );
  const install = { sha256: target.sha256 };
  consent = false;
  assert.equal((await run('install', install)).current.version, rc.version);
  assert.equal(ledger, previous);
  consent = true;
  if (seeded) {
    fail = true;
    assert.equal((await live.dispatch({ type: 'install', ...install })).problem, 'failed');
    fail = false;
    await restart(rc, previous);
  }
  assert.equal((await run('install', install)).current.version, target.version);
  assert.equal(prompts.at(-1), 'upgrade');
  const current = ledger;
  assert.notEqual(current, previous);
  assert.deepEqual(receipts(current, 1), prior);
  await deliver('stable', target);
  const after = receipts(current, 1);
  assert.equal(after.length, prior.length + 2);
  assert.deepEqual(receipts(previous, 1), prior);
  await restart(target, current);
  if (seeded) {
    const link = current + '.parent.json';
    const saved = readFileSync(link);
    const broken = JSON.parse(saved);
    broken.parent.id = broken.child.id;
    writeFileSync(link, JSON.stringify(broken));
    assert((await live.dispatch({ type: 'rollback' })).problem);
    assert.equal(ledger, current);
    writeFileSync(link, saved);
  }
  assert.equal((await run('rollback')).current.version, rc.version);
  assert.equal(prompts.at(-1), 'restore');
  assert.equal(ledger, previous);
  assert.deepEqual(receipts(previous, 1), prior);
  await restart(rc, previous);
  if (seeded) {
    await deliver('after-rollback', rc);
    const resumed = receipts(previous, 1);
    assert.equal(resumed.length, prior.length + 2);
    assert.notDeepEqual(resumed, after);
    await run('install', install);
    assert.notEqual(ledger, current);
    assert.deepEqual(receipts(ledger, 1), resumed);
    await run('restore');
  } else await run('rollback');
  await restart(BUNDLED, dbPath);
  assert.equal((await run('state')).previous, null);
  assert.equal((await live.dispatch({ type: 'rollback' })).problem, 'incompatible');
  assert.equal(ledger, dbPath);
  assert.equal(existsSync(dbPath), seeded);
  if (seeded) assert.deepEqual(receipts(dbPath, 0), original);
  assert.deepEqual(receipts(current, 1), after);
  console.log(
    'Ledger continuity and rollback passed',
    process.platform,
    original.length,
    prior.length,
    after.length,
    target.sha256
  );
}
for (const seeded of [true, false]) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oria-continuity-')));
  try {
    await exercise(root, seeded);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
