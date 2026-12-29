// Runs only on disposable, GitHub-hosted release runners. No tag or publication.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  readdirSync,
  rmSync,
  renameSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  chmodSync,
} from 'node:fs';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyLinuxPty } from './rpe-preflight/linux-pty.mjs';
import { upgradeBaseline } from './rpe-preflight/upgrade-baseline.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const legacy = process.env.ORIA_LEGACY_BASELINE === 'true';
const beta15 = process.env.ORIA_BETA15_BASELINE === 'true';
const { previous, checksums, schema, rpe, offlineRestore } = upgradeBaseline({
  legacy,
  beta15,
  beta16: process.env.ORIA_BETA16_BASELINE === 'true',
  direct: process.argv.includes('--direct-downgrade'),
  platform: process.platform,
});
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
assert.notEqual(version, previous);
const desktopV1 = schema === 1;
const win = process.platform === 'win32',
  mac = process.platform === 'darwin';
const intel = process.argv.includes('--intel');
const arch = mac && intel ? 'x64' : process.arch;
const translated = mac && intel && process.arch === 'arm64';
if (translated) {
  const result = execFileSync(
    '/usr/bin/arch',
    ['-x86_64', '/usr/sbin/sysctl', '-in', 'sysctl.proc_translated'],
    { encoding: 'utf8', timeout: 15_000 }
  );
  assert.equal(result.trim(), '1', 'Rosetta could not run an Intel process on this host');
  console.log('Verified Rosetta translation on Apple silicon');
}
const suffix = win ? '.exe' : mac ? '-' + arch + '.zip' : '.AppImage';
const name = (v) => (win ? 'Oria-Setup-' : 'Oria-') + v + suffix;
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oria-upgrade-')));
const baseline = join(root, name(previous));
const candidate = resolve('release-upload', name(version));
const install = join(root, 'desktop');
// Include both the workspace and the entire profile in the desktop-v1 restore.
const data = join(root, 'Isolated Profile');
const profile = desktopV1 ? join(data, 'User Data') : data;
const workspaceRoot = desktopV1 ? data : root;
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
const stages = [];
function mount(file) {
  if (win) {
    // NSIS /D must be last and unquoted.
    assert(!/\s/.test(install));
    run(file, ['/S', '/D=' + install], { windowsVerbatimArguments: true, timeout: 420000 });
    return join(install, 'Oria.exe');
  }
  if (files.has(file)) return files.get(file);
  const stage = mkdtempSync(join(root, 'stage-'));
  stages.push(stage);
  if (mac) run('ditto', ['-x', '-k', file, stage]);
  else {
    const image = join(stage, 'Oria.AppImage');
    copyFileSync(file, image);
    chmodSync(image, 0o755);
    run(image, ['--appimage-extract'], { cwd: stage, stdio: ['ignore', 'ignore', 'inherit'] });
    verifyLinuxPty(join(stage, 'squashfs-root', 'oria'));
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
      if (!win && info.isSymbolicLink()) {
        // Copy POSIX links verbatim and compare their text without following them.
        hash.update(JSON.stringify([file.slice(dir.length), 'link', readlinkSync(file)]));
        continue;
      }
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
const workspace = join(workspaceRoot, 'Delivery');
const outputDigests = () =>
  Promise.all(['out.json', 'out.csv'].map((file) => digest(join(workspace, file))));
let expectedOutputs;
run(process.execPath, [
  'node_modules/typescript/bin/tsc',
  '-b',
  'tsconfig.electron.json',
  '--force',
]);
const { default: sandbox } =
  await import('../dist/electron/modules/rpe-workflow/component-sandbox.js');
const { receipts } = await import('./rpe-preflight/receipts.mjs');
const upgradedDb = join(profile, 'rpe-workflow', 'desktop-v1', 'host.sqlite');
const dbPath = desktopV1 ? upgradedDb : join(profile, 'rpe-workflow', 'host.sqlite');
function installedPython(executable) {
  return join(
    dirname(executable),
    mac ? '../Resources' : 'resources',
    'oria-engine',
    'python',
    win ? 'oria-engine.exe' : 'bin/oria-engine'
  );
}
// Both ZIPs are extracted once. Restores and fresh profiles reuse the same binaries.
const launchedExecutables = new Set();
function launch(executable, profile, v, seed) {
  const translatedCold = translated && !launchedExecutables.has(executable);
  launchedExecutables.add(executable);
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
      timeout: translatedCold ? 630000 : 240000,
      env: {
        ...process.env,
        ORIA_INSTALLED_EXE: executable,
        ORIA_UPGRADE_TRANSLATED_COLD: translatedCold ? '1' : '0',
        ORIA_UPGRADE_PROFILE: profile,
        ORIA_UPGRADE_VERSION: v,
        ORIA_UPGRADE_CANDIDATE: String(v === version),
        ORIA_UPGRADE_SEED: String(seed),
      },
    }
  );
}
let newer;
mkdirSync(profile, { recursive: true });
for (const [index, v] of [previous, version, previous, version].entries()) {
  console.log('Installation step', index + 1, v);
  if (offlineRestore && index === 1) {
    original = await snapshot(data);
    renameSync(data, backup);
    cpSync(backup, data, {
      recursive: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true,
    });
    assert.equal(await snapshot(data), original);
    console.log('Verified offline pre-upgrade copy');
  }
  if (offlineRestore && index === 2 && !desktopV1 && win) {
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
  }
  if (offlineRestore && index === 2) {
    upgraded = await snapshot(data);
    renameSync(data, saved);
    assert.equal(await snapshot(backup), original);
    renameSync(backup, data);
    assert.equal(await snapshot(data), original);
    console.log('Verified offline restore of original profile', previous);
  }
  const executable = mount(v === previous ? baseline : candidate);
  assert(existsSync(executable));
  if (mac) run('lipo', [executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64']);
  if (translated) {
    const slices = execFileSync('lipo', ['-archs', executable], { encoding: 'utf8' });
    assert.equal(
      slices.trim(),
      'x86_64',
      'A universal binary could run natively instead of under Rosetta'
    );
  }
  launch(executable, profile, v, index === 0);
  const python = installedPython(executable);
  if (index === 0) {
    mkdirSync(workspace);
    mkdirSync(dirname(dbPath), { recursive: true });
    await sandbox.verifyProbeDelivery(python, workspace, rpe, dbPath, desktopV1);
    expectedOutputs = await outputDigests();
    expected = receipts(dbPath, schema, python);
    assert.equal(expected.length, 2);
  }
  assert.deepEqual(await outputDigests(), expectedOutputs);
  if (desktopV1 && index === 2) {
    assert(!existsSync(join(workspaceRoot, 'Delivery-1')));
    assert(existsSync(join(saved, 'Delivery-1')));
  }
  const retained = receipts(dbPath, schema, python);
  assert.deepEqual(retained, expected);
  console.log('Retained RPE', rpe, 'task, proposal, confirmation and run IDs verified');
  if (index === 1 || index === 3) {
    const before = desktopV1 ? retained : receipts(upgradedDb, 1, python);
    assert.deepEqual(before, index === 1 || offlineRestore ? expected : newer);
    const next = join(workspaceRoot, 'Delivery-' + index);
    mkdirSync(next);
    await sandbox.verifyProbeDelivery(python, next, '2.5.0', upgradedDb, true);
    newer = receipts(upgradedDb, 1, python);
    assert.equal(newer.length, before.length + 2);
    assert.deepEqual(
      newer.filter((row) => before.some((b) => b[0] === row[0])),
      before
    );
    if (!desktopV1) assert.deepEqual(receipts(dbPath, 0, python), expected);
    console.log('New RPE 2.5.0 deliveries verified', newer.length);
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
// NSIS launches a temporary uninstaller. Wait for its descendants before
// checking removal. ZIP and AppImage installs live in disposable stages.
const beforeRemoval = await snapshot(data);
if (win) {
  run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$p = Start-Process -FilePath $env:ORIA_UNINSTALLER -ArgumentList /S -Wait -PassThru; exit $p.ExitCode',
    ],
    {
      env: { ...process.env, ORIA_UNINSTALLER: join(install, 'Uninstall Oria.exe') },
    }
  );
  assert(!existsSync(join(install, 'Oria.exe')));
} else {
  for (const stage of stages) {
    rmSync(stage, { recursive: true, maxRetries: 3 });
    assert(!existsSync(stage));
  }
}
assert.equal(await snapshot(data), beforeRemoval);
if (offlineRestore) assert.equal(await snapshot(saved), upgraded);
console.log('Verified uninstall and retained profile and workspace');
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
