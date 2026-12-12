#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = join(root, 'test-results', 'unified-permission-engine-verification');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxCommand = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const permissionUnitTests = readdirSync(join(root, 'tests', 'unit'))
  .filter((name) => /^execution-policy-.*\.test\.(?:ts|tsx)$/.test(name))
  .filter((name) => name !== 'execution-policy-branding.test.ts')
  .sort()
  .map((name) => `tests/unit/${name}`);

const commands = [
  {
    name: 'focused permission unit matrix',
    command: npxCommand,
    args: [
      'vitest',
      'run',
      ...permissionUnitTests,
      'tests/unit/approval-manager-lifecycle.test.ts',
      'tests/unit/tool-registry-ipc-ownership.test.ts',
      'tests/unit/automation-authorization-security.test.ts',
      'tests/unit/known-task-toolchain.test.ts',
    ],
  },
  {
    name: 'independent product branding gate',
    command: npxCommand,
    args: ['vitest', 'run', 'tests/unit/execution-policy-branding.test.ts'],
  },
  { name: 'TypeScript project references', command: npmCommand, args: ['run', 'typecheck'] },
  { name: 'ESLint', command: npmCommand, args: ['run', 'lint'] },
  { name: 'renderer boundaries', command: npmCommand, args: ['run', 'check:boundaries'] },
  { name: 'Electron production build', command: npmCommand, args: ['run', 'build'] },
  {
    name: 'real Agent terminal-state evidence',
    command: npxCommand,
    args: [
      'playwright',
      'test',
      'tests/electron/backend-driven-ui-parity.spec.ts',
      '--config',
      'playwright.electron.config.ts',
      '--grep',
      'real Agent runtime events persist to SQLite and advance the live App Protocol publisher',
    ],
    env: { NEW_CC_SKIP_PACKAGED_E2E: '1' },
  },
  {
    name: 'real Electron permission acceptance',
    command: npxCommand,
    args: [
      'playwright',
      'test',
      'tests/electron/unified-permission-engine.spec.ts',
      'tests/electron/oria-core-approval-lifecycle.spec.ts',
      'tests/electron/oria-core-team-lineage.spec.ts',
      '--config',
      'playwright.electron.config.ts',
    ],
    env: { NEW_CC_SKIP_PACKAGED_E2E: '1' },
  },
];

if (process.argv.includes('--list')) {
  for (const item of commands) {
    process.stdout.write(`${item.name}: ${item.command} ${item.args.join(' ')}\n`);
  }
  process.exit(0);
}

mkdirSync(outputDirectory, { recursive: true });
const summary = {
  startedAt: new Date().toISOString(),
  platform: process.platform,
  node: process.version,
  commands: [],
};

function writeSummary() {
  // Playwright clears its test-results root when a run starts, so the
  // verification directory may disappear after the Electron gates finish.
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(outputDirectory, 'summary.json'), JSON.stringify(summary, null, 2));
}

for (const item of commands) {
  const startedAt = Date.now();
  process.stdout.write(`\n[permission-engine] ${item.name}\n`);
  const result = spawnSync(item.command, item.args, {
    cwd: root,
    env: { ...process.env, ...(item.env ?? {}) },
    stdio: 'inherit',
  });
  const exitCode = result.status ?? (result.error ? 1 : 0);
  summary.commands.push({
    name: item.name,
    command: [item.command, ...item.args],
    exitCode,
    durationMs: Date.now() - startedAt,
    ...(result.error ? { error: result.error.message } : {}),
  });
  if (exitCode !== 0) {
    summary.completedAt = new Date().toISOString();
    summary.ok = false;
    writeSummary();
    process.exit(exitCode);
  }
}

summary.completedAt = new Date().toISOString();
summary.ok = true;
writeSummary();
process.stdout.write('\n[permission-engine] all verification gates passed\n');
