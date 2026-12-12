import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdvisoryBindingStore } from '../../electron/modules/agent-bridge/advisory/binding-store';
import { SubAgentDoctor } from '../../electron/modules/agent-bridge/advisory/doctor';
import { buildMinimalAdvisoryEnv } from '../../electron/modules/agent-bridge/advisory/process-env';

const tempDirs: string[] = [];
const CODEX_HELP = '--sandbox --ephemeral --json --ignore-user-config';
const CLAUDE_HELP =
  '--safe-mode --strict-mcp-config --permission-mode --tools --no-session-persistence --disable-slash-commands';

function successfulCommand(executablePath: string, args: readonly string[]) {
  if (args.includes('--help')) {
    return {
      exitCode: 0,
      stdout: executablePath.endsWith('claude') ? CLAUDE_HELP : CODEX_HELP,
      stderr: '',
    };
  }
  if (args.includes('auth') || args.includes('login')) {
    return { exitCode: 0, stdout: 'authenticated', stderr: '' };
  }
  return {
    exitCode: 0,
    stdout: executablePath.endsWith('claude') ? '2.1.220 (Claude Code)' : 'codex-cli 0.145.0',
    stderr: '',
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('SubAgentDoctor', () => {
  it('prefers the login-shell candidate and reports the real symlink target', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const loginBin = join(root, 'login-bin');
    const processBin = join(root, 'process-bin');
    const versionBin = join(root, 'versions', 'codex-1', 'bin');
    await Promise.all([
      mkdir(loginBin, { recursive: true }),
      mkdir(processBin, { recursive: true }),
      mkdir(versionBin, { recursive: true }),
    ]);
    const realExecutable = join(versionBin, 'codex');
    await writeFile(realExecutable, '#!/bin/sh\n', 'utf8');
    await chmod(realExecutable, 0o755);
    await symlink(realExecutable, join(loginBin, 'codex'));
    await writeFile(join(processBin, 'codex'), '#!/bin/sh\n', 'utf8');
    await chmod(join(processBin, 'codex'), 0o755);

    const runCommand = vi.fn(successfulCommand);
    const store = new AdvisoryBindingStore(join(root, 'advisers.json'));
    const doctor = new SubAgentDoctor({
      bindingStore: store,
      getLoginShellEnv: () => ({ PATH: loginBin }),
      processEnv: { PATH: processBin },
      commonDirectories: [],
      runCommand,
    });

    const diagnostic = await doctor.diagnose('codex', { refresh: true });

    expect(diagnostic.health).toBe('ready');
    expect(diagnostic.invocationPath).toBe(join(loginBin, 'codex'));
    expect(diagnostic.resolvedPath).toBe(await realpath(realExecutable));
    expect(diagnostic.candidates.map((candidate) => candidate.source)).toEqual([
      'login-shell',
      'process',
    ]);
    expect(runCommand).toHaveBeenCalledWith(
      join(loginBin, 'codex'),
      ['--version'],
      expect.objectContaining({ timeoutMs: 3_000 })
    );
  });

  it('uses a valid saved binding before discovered PATH candidates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'codex');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const store = new AdvisoryBindingStore(join(root, 'advisers.json'));
    await store.setBinding('codex', executable);
    const doctor = new SubAgentDoctor({
      bindingStore: store,
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: successfulCommand,
    });

    const diagnostic = await doctor.diagnose('codex', { refresh: true });
    expect(diagnostic.health).toBe('ready');
    expect(diagnostic.candidates[0]?.source).toBe('saved');
  });

  it('validates a symlink by its catalog-named invocation path, not its target basename', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const target = join(root, 'unrelated-target-name');
    const invocationPath = join(root, 'codex.cmd');
    await writeFile(target, '#!/bin/sh\n', 'utf8');
    await chmod(target, 0o755);
    await symlink(target, invocationPath);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: successfulCommand,
    });

    const diagnostic = await doctor.verifyPath('codex', invocationPath);

    expect(diagnostic).toMatchObject({
      health: 'ready',
      invocationPath,
      resolvedPath: await realpath(target),
    });
  });

  it('reports a dangling saved symlink without replacing host configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const dangling = join(root, 'codex');
    await symlink(join(root, 'missing-codex'), dangling);
    const store = new AdvisoryBindingStore(join(root, 'advisers.json'));
    await store.setBinding('codex', dangling);
    const doctor = new SubAgentDoctor({
      bindingStore: store,
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: successfulCommand,
    });

    const diagnostic = await doctor.diagnose('codex', { refresh: true });
    expect(diagnostic.health).toBe('broken-link');
    expect(diagnostic.candidates[0]).toMatchObject({
      invocationPath: dangling,
      usable: false,
      isSymlink: true,
    });
  });

  it('rejects a selected path whose user-facing basename does not match the catalog', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'not-codex');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: successfulCommand,
    });

    const diagnostic = await doctor.verifyPath('codex', executable);

    expect(diagnostic.health).toBe('not-found');
    expect(diagnostic.failureStage).toBe('discovery');
    expect(diagnostic.candidates[0]).toMatchObject({ usable: false });
  });

  it('rejects an executable that does not report the selected product version', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'codex');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: async () => ({ exitCode: 0, stdout: 'Claude Code 2.1.220', stderr: '' }),
    });

    const diagnostic = await doctor.verifyPath('codex', executable);

    expect(diagnostic).toMatchObject({ health: 'version-failed', failureStage: 'version' });
  });

  it('rejects a verified product when its safety help surface is incomplete', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'codex');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: async (_path, args) => ({
        exitCode: 0,
        stdout: args.includes('--help') ? '--sandbox --ephemeral --json' : 'codex-cli 0.145.0',
        stderr: '',
      }),
    });

    const diagnostic = await doctor.verifyPath('codex', executable);

    expect(diagnostic).toMatchObject({ health: 'capability-failed', failureStage: 'capability' });
    expect(diagnostic.message).toContain('--ignore-user-config');
  });

  it('does not accept prefix-collision text as a Codex capability option', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'codex');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: async (_path, args) => ({
        exitCode: 0,
        stdout: args.includes('--help')
          ? '--sandboxed --ephemeral --json --ignore-user-config'
          : 'codex-cli 0.145.0',
        stderr: '',
      }),
    });

    const diagnostic = await doctor.verifyPath('codex', executable);

    expect(diagnostic).toMatchObject({ health: 'capability-failed', failureStage: 'capability' });
    expect(diagnostic.message).toContain('--sandbox');
  });

  it('does not accept prefix-collision text as a Claude capability option', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'claude');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand: async (_path, args) => ({
        exitCode: 0,
        stdout: args.includes('--help')
          ? '--safe-mode --strict-mcp-config --permission-mode --tools-extra --no-session-persistence --disable-slash-commands'
          : 'Claude Code 2.1.220',
        stderr: '',
      }),
    });

    const diagnostic = await doctor.verifyPath('claude-code', executable);

    expect(diagnostic).toMatchObject({ health: 'capability-failed', failureStage: 'capability' });
    expect(diagnostic.message).toContain('--tools');
  });

  it('verifies the Claude Code product and required safety help surface', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'claude');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const runCommand = vi.fn(successfulCommand);
    const doctor = new SubAgentDoctor({
      bindingStore: new AdvisoryBindingStore(join(root, 'advisers.json')),
      getLoginShellEnv: () => ({}),
      processEnv: {},
      commonDirectories: [],
      runCommand,
    });

    const diagnostic = await doctor.verifyPath('claude-code', executable);

    expect(diagnostic).toMatchObject({ health: 'ready', version: '2.1.220 (Claude Code)' });
    expect(runCommand).toHaveBeenCalledWith(executable, ['--help'], expect.any(Object));
  });

  it('accepts product-adjacent Claude Code versions and rejects unrelated dotted versions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-advisory-doctor-'));
    tempDirs.push(root);
    const executable = join(root, 'claude');
    await writeFile(executable, '#!/bin/sh\n', 'utf8');
    await chmod(executable, 0o755);
    const createDoctor = (version: string) =>
      new SubAgentDoctor({
        bindingStore: new AdvisoryBindingStore(join(root, `${version.length}.json`)),
        getLoginShellEnv: () => ({}),
        processEnv: {},
        commonDirectories: [],
        runCommand: async (_path, args) => ({
          exitCode: 0,
          stdout: args.includes('--help') ? CLAUDE_HELP : version,
          stderr: '',
        }),
      });

    await expect(
      createDoctor('Claude Code 2.1.220').verifyPath('claude-code', executable)
    ).resolves.toMatchObject({
      health: 'ready',
    });
    await expect(
      createDoctor('Claude Code launcher; Node 24.1.0').verifyPath('claude-code', executable)
    ).resolves.toMatchObject({ health: 'version-failed', failureStage: 'version' });
  });
});

describe('buildMinimalAdvisoryEnv', () => {
  it('does not include unrelated secrets in the child environment', () => {
    expect(buildMinimalAdvisoryEnv({ HOME: '/h', PATH: '/b', SECRET_TOKEN: 'nope' })).toEqual({
      HOME: '/h',
      PATH: '/b',
    });
  });
});
