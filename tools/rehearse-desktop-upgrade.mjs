// Runs only on disposable, GitHub-hosted release runners. No tag or publication.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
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
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const previous = '1.0.0-beta.12';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
assert.notEqual(version, previous);
const win = process.platform === 'win32',
  mac = process.platform === 'darwin';
const suffix = win ? '.exe' : mac ? '-' + process.arch + '.zip' : '.AppImage';
const name = (v) => (win ? 'Oria-Setup-' : 'Oria-') + v + suffix;
const checksums = {
  '.exe': 'ab64afea8a96335d28cb6655fb70bc347e61bb759b49ad9451b66ecba9bea848',
  '-arm64.zip': '499fb604dfac313677ec0cc181b257917012c7efcc90d9172624b803042b5c49',
  '-x64.zip': '377c67a694c9bfe090179ad466dda99217373e3242980a0b256125c6668d464d',
  '.AppImage': '8e1b80b214946c807833dcfc57a7c84f07063aa0d889ff859b6fbd4cbd211d3b',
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
    run(file, ['/S', '/D=' + install], { windowsVerbatimArguments: true });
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
mkdirSync(profile);
for (const [index, v] of [previous, version, previous, version].entries()) {
  console.log('Installation step', index + 1, v);
  const executable = mount(v === previous ? baseline : candidate);
  assert(existsSync(executable));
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
        ORIA_UPGRADE_SEED: String(index === 0),
      },
    }
  );
}
console.log(
  'Installed Beta.12 → candidate → Beta.12 → candidate passed',
  process.platform,
  process.arch
);
