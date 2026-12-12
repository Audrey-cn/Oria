import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const outputDir = path.resolve(root, '..', '.log', 'test-environment');
const reportPath = path.join(outputDir, 'latest.json');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    ...options,
  });
  return {
    command: [command, ...args].join(' '),
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error?.message,
  };
}

async function exists(filePath) {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function edgePath() {
  if (process.platform === 'darwin') {
    return '/Applications/Microsoft Edge.app';
  }
  if (process.platform === 'win32') {
    return 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  }
  return '/usr/bin/microsoft-edge';
}

const checks = [];

function add(name, ok, details = {}) {
  checks.push({ name, ok, ...details });
}

const nodeVersion = run('node', ['--version']);
add('node', nodeVersion.ok, { command: nodeVersion.command, version: nodeVersion.stdout });

const npmVersion = run('npm', ['--version']);
add('npm', npmVersion.ok, { command: npmVersion.command, version: npmVersion.stdout });

const npxVersion = run('npx', ['--version']);
add('npx', npxVersion.ok, { command: npxVersion.command, version: npxVersion.stdout });

const playwrightVersion = run('npx', ['playwright', '--version']);
add('playwright', playwrightVersion.ok, {
  command: playwrightVersion.command,
  version: playwrightVersion.stdout,
  stderr: playwrightVersion.stderr,
});

const edge = edgePath();
add('microsoft-edge', await exists(edge), { path: edge });

const electronBinary =
  process.platform === 'darwin'
    ? path.join(root, 'node_modules/electron/dist/Electron.app')
    : path.join(root, 'node_modules/electron/dist/electron');
add('electron-binary', await exists(electronBinary), { path: electronBinary });

const browserRuntimeMock = path.join(root, 'src/dev/browserRuntimeMock.ts');
add('browser-runtime-mock', await exists(browserRuntimeMock), { path: browserRuntimeMock });

const visualConfig = path.join(root, 'playwright.config.ts');
add('playwright-visual-config', await exists(visualConfig), { path: visualConfig });

const electronConfig = path.join(root, 'playwright.electron.config.ts');
add('playwright-electron-config', await exists(electronConfig), { path: electronConfig });

const pwcli = path.join(os.homedir(), '.codex/skills/playwright/scripts/playwright_cli.sh');
// The project invokes Playwright directly. A personal Codex wrapper is optional.
const localCli = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'playwright.cmd' : 'playwright'
);
add('project-playwright-cli', await exists(localCli), { path: localCli });
const wrapperAvailable = await exists(pwcli);

const allPassed = checks.every((check) => check.ok);
const report = {
  ok: allPassed,
  platform: process.platform,
  edgeChannel: 'msedge',
  optional: { codexPlaywrightWrapper: { path: pwcli, available: wrapperAvailable } },
  recommendedCommands: {
    browserPreview: 'npm run dev',
    visualEdge: 'npm run test:visual:edge',
    uiVerifyEdge: 'npm run verify:ui:edge',
    electronSmoke: 'npm run verify:electron',
    electronPlaywright: 'npm run test:electron:headed',
  },
  checks,
};

await mkdir(outputDir, { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(JSON.stringify(report, null, 2));
process.exit(allPassed ? 0 : 1);
