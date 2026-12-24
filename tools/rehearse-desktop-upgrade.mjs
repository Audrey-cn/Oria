// Runs only on disposable, GitHub-hosted release runners. No tag or publication.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  readdirSync,
  renameSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  chmodSync,
} from 'node:fs';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const legacy = process.env.ORIA_LEGACY_BASELINE === 'true';
const previous = legacy ? '1.0.0-beta.12' : '1.0.0-beta.14';
// Both older Windows desktops have returned RECOVERY_REQUIRED when asked to
// open the newer profile. Exercise the supported offline restore explicitly.
// A diagnostic run may still request a direct downgrade on this disposable host.
const offlineRestore = process.platform === 'win32' && !process.argv.includes('--direct-downgrade');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
assert.notEqual(version, previous);
const win = process.platform === 'win32',
  mac = process.platform === 'darwin';
const arch = mac && process.argv.includes('--intel') ? 'x64' : process.arch;
const suffix = win ? '.exe' : mac ? '-' + arch + '.zip' : '.AppImage';
const name = (v) => (win ? 'Oria-Setup-' : 'Oria-') + v + suffix;
const checksums = legacy
  ? {
      '.exe': 'ab64afea8a96335d28cb6655fb70bc347e61bb759b49ad9451b66ecba9bea848',
      '-arm64.zip': '499fb604dfac313677ec0cc181b257917012c7efcc90d9172624b803042b5c49',
      '-x64.zip': '377c67a694c9bfe090179ad466dda99217373e3242980a0b256125c6668d464d',
      '.AppImage': '8e1b80b214946c807833dcfc57a7c84f07063aa0d889ff859b6fbd4cbd211d3b',
    }
  : {
      '.exe': '485eb00b07abe80a2a2f2a936edc3ec37321b0fd1b8b5d261c7d94b1def84f7b',
      '-arm64.zip': 'd8a7c252630aa169b925dea9b0c5c86f24a1a3835809ba7392fc4e3d6820295b',
      '-x64.zip': '35a35a5a207d8e42524c3dc733c2d701b3c1c53c294e2059ce65ff83075cf45b',
      '.AppImage': '013bdd44e40b528583e1d55c002630b1494d9c86118cda06eaa0abdd94feb2d1',
    };
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oria-upgrade-')));
const baseline = join(root, name(previous));
const candidate = resolve('release-upload', name(version));
const install = join(root, 'desktop');
const profile = join(root, 'Isolated Profile');
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: 'inherit', timeout: 240000, ...options });
run('curl', [
  '--fail',
  '--silent',
  '--show-error',
  '--location',
  '--retry',
  '2',
  '--output',
  baseline,
  'https://github.com/Audrey-cn/Oria/releases/download/v' + previous + '/' + name(previous),
]);
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
assert.equal(await digest(baseline), checksums[suffix]);
console.log('Verified baseline SHA-256', checksums[suffix], 'candidate', await digest(candidate));
const files = new Map();
function mount(file) {
  if (win) {
    // NSIS /D must be last and unquoted.
    assert(!/\s/.test(install));
    run(file, ['/S', '/D=' + install], { windowsVerbatimArguments: true, timeout: 420000 });
    return join(install, 'Oria.exe');
  }
  if (files.has(file)) return files.get(file);
  const stage = mkdtempSync(join(root, 'stage-'));
  if (mac) run('ditto', ['-x', '-k', file, stage]);
  else {
    chmodSync(file, 0o755);
    run(file, ['--appimage-extract'], { cwd: stage, stdio: ['ignore', 'ignore', 'inherit'] });
    const helper = join(stage, 'squashfs-root', 'chrome-sandbox');
    assert(lstatSync(helper).isFile());
    run('sudo', ['chown', 'root:root', helper]);
    run('sudo', ['chmod', '4755', helper]);
  }
  const executable = mac
    ? join(stage, 'Oria.app', 'Contents', 'MacOS', 'Oria')
    : join(stage, 'squashfs-root', 'oria');
  files.set(file, executable);
  return executable;
}
// The original Windows build can reject a newer profile with RECOVERY_REQUIRED.
// Preserve the pre-upgrade directory intact and exercise an offline restore.
// Check all file names and bytes, not just the database used by the sentinel.
async function snapshot(dir) {
  const hash = createHash('sha256');
  async function visit(folder) {
    for (const name of readdirSync(folder).sort()) {
      const file = join(folder, name);
      const info = lstatSync(file);
      assert(info.isFile() || info.isDirectory(), 'Unexpected profile entry');
      hash.update(JSON.stringify([file.slice(dir.length), info.isDirectory()]));
      if (info.isDirectory()) await visit(file);
      else hash.update(await digest(file));
    }
  }
  await visit(dir);
  return hash.digest('hex');
}
const backup = join(root, 'Before Upgrade');
const saved = join(root, 'After Upgrade');
let original, upgraded, expected;
run(process.execPath, [
  'node_modules/typescript/bin/tsc',
  '-b',
  'tsconfig.electron.json',
  '--force',
]);
const { default: sandbox } =
  await import('../dist/electron/modules/rpe-workflow/component-sandbox.js');
const { receipts } = await import('./rpe-preflight/receipts.mjs');
const dbPath = join(profile, 'rpe-workflow', 'host.sqlite');
function installedPython(executable) {
  return join(
    dirname(executable),
    mac ? '../Resources' : 'resources',
    'oria-engine',
    'python',
    win ? 'oria-engine.exe' : 'bin/oria-engine'
  );
}
function launch(executable, profile, v, seed) {
  run(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      'tests/electron/oria-core-packaged-runtime.spec.ts',
      '--config',
      'playwright.electron.config.ts',
      '--reporter=list',
    ],
    {
      env: {
        ...process.env,
        ORIA_INSTALLED_EXE: executable,
        ORIA_UPGRADE_PROFILE: profile,
        ORIA_UPGRADE_VERSION: v,
        ORIA_UPGRADE_CANDIDATE: String(v === version),
        ORIA_UPGRADE_SEED: String(seed),
      },
    }
  );
}
const upgradedDb = join(profile, 'rpe-workflow', 'desktop-v1', 'host.sqlite');
let newer;
mkdirSync(profile);
for (const [index, v] of [previous, version, previous, version].entries()) {
  console.log('Installation step', index + 1, v);
  if (offlineRestore && index === 1) {
    original = await snapshot(profile);
    renameSync(profile, backup);
    cpSync(backup, profile, { recursive: true, force: false, errorOnExist: true });
    assert.equal(await snapshot(profile), original);
    console.log('Verified offline pre-upgrade copy');
  }
  if (offlineRestore && index === 2) {
    // Compare the two metadata sources used by the old reader without logging paths.
    run(join(install, 'resources/oria-engine/python/oria-engine.exe'), [
      '-I',
      '-B',
      '-X',
      'utf8',
      '-c',
      `
import os, pathlib, sys
files = different = markers = 0
for file in pathlib.Path(sys.argv[1]).rglob("*"):
    if not file.is_file() or file.is_symlink():
        continue
    with file.open("rb") as stream:
        files += 1
        if file.lstat().st_ctime_ns != os.fstat(stream.fileno()).st_ctime_ns:
            different += 1
            markers += int(file.name in (".oria-compatibility.json", ".oria-initialized.json"))
print("Path/handle ctime diagnostic: files, differences, affected markers", files, different, markers)
`,
      join(profile, 'oria-core'),
    ]);
    upgraded = await snapshot(profile);
    renameSync(profile, saved);
    assert.equal(await snapshot(backup), original);
    renameSync(backup, profile);
    assert.equal(await snapshot(profile), original);
    console.log('Verified offline restore of original profile', previous);
  }
  const executable = mount(v === previous ? baseline : candidate);
  assert(existsSync(executable));
  if (mac) run('lipo', [executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64']);
  launch(executable, profile, v, index === 0);
  const python = installedPython(executable);
  if (index === 0) {
    const workspace = join(root, 'Delivery');
    mkdirSync(workspace);
    mkdirSync(dirname(dbPath), { recursive: true });
    await sandbox.verifyProbeDelivery(python, workspace, '2.4.2', dbPath);
    expected = receipts(dbPath, 0, python);
    assert.equal(expected.length, 2);
  }
  assert.deepEqual(receipts(dbPath, 0, python), expected);
  console.log('Retained RPE 2.4.2 task, proposal, confirmation and run IDs verified');
  if (index === 1 || index === 3) {
    const before = receipts(upgradedDb, 1, python);
    assert.deepEqual(before, index === 1 || offlineRestore ? expected : newer);
    const next = join(root, 'Delivery-' + index);
    mkdirSync(next);
    await sandbox.verifyProbeDelivery(python, next, '2.5.0', upgradedDb, true);
    newer = receipts(upgradedDb, 1, python);
    assert.equal(newer.length, before.length + 2);
    assert.deepEqual(
      newer.filter((row) => before.some((b) => b[0] === row[0])),
      before
    );
    assert.deepEqual(receipts(dbPath, 0, python), expected);
    console.log('Isolated migration and new 2.5.0 deliveries verified', newer.length);
  }
  if (!legacy && index === 3) {
    const clean = join(root, 'Fresh Candidate');
    mkdirSync(clean);
    launch(executable, clean, version, true);
    console.log('Fresh candidate boot verified');
    assert.deepEqual(
      receipts(join(clean, 'rpe-workflow', 'desktop-v1', 'host.sqlite'), 1, python),
      []
    );
  }
}
if (offlineRestore) {
  assert.equal(await snapshot(saved), upgraded);
  console.log('Verified preserved post-upgrade profile remained unchanged');
}
console.log(
  'Installed',
  previous,
  '→ candidate →',
  previous,
  '→ candidate passed',
  process.platform,
  arch,
  'runner',
  process.arch,
  offlineRestore ? 'offline profile restore' : 'same profile'
);
