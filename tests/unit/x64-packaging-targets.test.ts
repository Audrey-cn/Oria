import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  pythonRuntimeExecutable,
  supportedTargets,
} from '../../tools/prepare-oria-core-python.mjs';
import { defaultOriaCorePythonTarget } from '../../tools/verify-oria-core-python.mjs';
import { defaultPackagedOriaCoreApp } from '../../tools/verify-packaged-oria-core-runtime.mjs';

const targets = [
  ['darwin', 'arm64', 'darwin-arm64', 'bin/python3.14', 'mac-arm64/Oria.app'],
  ['darwin', 'x64', 'darwin-x64', 'bin/python3.14', 'mac/Oria.app'],
  ['linux', 'x64', 'linux-x64', 'bin/python3.14', 'linux-unpacked'],
  ['win32', 'arm64', 'win32-arm64', 'python.exe', 'win-arm64-unpacked'],
  ['win32', 'x64', 'win32-x64', 'python.exe', 'win-unpacked'],
];

describe('Hermes packaging targets', () => {
  it('supports all five runtime targets', () => {
    expect([...supportedTargets].sort()).toEqual(targets.map((row) => row[2]).sort());
  });

  it.each(targets)(
    'resolves %s/%s to %s with the matching interpreter and package directory',
    (platform, arch, target, executable, appDirectory) => {
      const root = path.resolve('example-build-root');
      expect(defaultOriaCorePythonTarget(platform, arch)).toBe(target);
      expect(pythonRuntimeExecutable(root, target, '3.14')).toBe(path.join(root, executable));
      expect(defaultPackagedOriaCoreApp(target, root)).toBe(
        path.join(root, 'release', appDirectory)
      );
    }
  );

  it('rejects unsupported package targets', () => {
    expect(() => defaultPackagedOriaCoreApp('win32-ia32')).toThrow(/Unsupported/);
  });

  it('wires the x64 prepare command and architecture-dependent Windows resources', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    expect(pkg.scripts['oria-core:python:prepare:win-x64']).toBe(
      'node tools/prepare-oria-core-python.mjs --target win32-x64'
    );
    expect(pkg.build.win.target).toContain('nsis');
    expect(pkg.build.win.defaultArch).toBeUndefined();
    expect(pkg.build.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'runtime/python/${platform}-${arch}/python',
          to: 'oria-engine/python',
        }),
        expect.objectContaining({
          from: 'runtime/python/${platform}-${arch}/runtime-artifact.json',
          to: 'oria-engine/runtime-artifact.json',
        }),
      ])
    );
    expect(pkg.build.win.extraResources).toContainEqual(
      expect.objectContaining({
        from: 'node_modules/classic-level/prebuilds/win32-${arch}',
        to: 'plugins/builtin/runtime/node_modules/classic-level/prebuilds/win32-${arch}',
      })
    );
    expect(pkg.build.win.files).toEqual(
      expect.arrayContaining([
        '!node_modules/better-sqlite3/prebuilds/!(win32-${arch}).node',
        '!node_modules/node-pty/prebuilds/!(win32-${arch})/**/*',
      ])
    );
  });
});
