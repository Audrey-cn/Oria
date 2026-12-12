import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const commandMocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  spawnSync: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  const patched = {
    ...original,
    execFileSync: commandMocks.execFileSync,
    spawnSync: commandMocks.spawnSync,
  };
  return {
    ...patched,
    default: patched,
  };
});

import { getCuaDriverRuntime } from '../../electron/modules/computer-use/cua-driver-runtime';

const temporaryDirectories: string[] = [];
let originalPlatform: PropertyDescriptor | undefined;
let originalHome: string | undefined;

function createRuntime(binary: string): void {
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, 'runtime fixture', 'utf8');
  chmodSync(binary, 0o755);
}

beforeEach(() => {
  originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  originalHome = process.env.HOME;
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: true,
    value: 'darwin',
  });
  commandMocks.execFileSync.mockReset();
  commandMocks.spawnSync.mockReset();
  commandMocks.execFileSync.mockImplementation((command: string) =>
    JSON.stringify({
      schema_version: '1',
      binary_path: command,
      binary_version: '0.12.6',
      mcp_invocation: { command, args: ['mcp'] },
    })
  );
  commandMocks.spawnSync.mockImplementation((_command: string, args: string[]) => ({
    status: 0,
    stdout: '',
    stderr: args[0] === '-dv' ? 'Identifier=com.trycua.driver\nTeamIdentifier=YCK386LBJ7\n' : '',
  }));
});

afterEach(() => {
  if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('CUA Driver macOS runtime identity', () => {
  it('trusts a signed managed app bundle only inside the configured releases root', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-cua-mac-trust-'));
    temporaryDirectories.push(root);
    const managedRoot = join(root, 'user-data', 'runtimes', 'cua-driver', 'releases');
    const bundle = join(managedRoot, '0.12.6', 'CuaDriver.app');
    const binary = join(bundle, 'Contents', 'MacOS', 'cua-driver');
    createRuntime(binary);
    const canonicalBundle = realpathSync(bundle);

    expect(getCuaDriverRuntime([binary], { managedRoots: [managedRoot] })).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'managed-state',
      version: '0.12.6',
      binaryPath: binary,
    });
    expect(commandMocks.spawnSync).toHaveBeenCalledWith(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', canonicalBundle],
      expect.any(Object)
    );
    expect(commandMocks.spawnSync).toHaveBeenCalledWith(
      '/usr/sbin/spctl',
      ['--assess', '--type', 'execute', '--verbose=4', canonicalBundle],
      expect.any(Object)
    );
  });

  it('keeps a signed user Applications bundle classified as external system provenance', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-cua-mac-system-'));
    temporaryDirectories.push(root);
    process.env.HOME = join(root, 'home');
    const bundle = join(process.env.HOME, 'Applications', 'CuaDriver.app');
    const binary = join(bundle, 'Contents', 'MacOS', 'cua-driver');
    createRuntime(binary);

    expect(getCuaDriverRuntime([binary], { managedRoots: [] })).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'verified-system',
      version: '0.12.6',
      binaryPath: binary,
    });
  });
});
