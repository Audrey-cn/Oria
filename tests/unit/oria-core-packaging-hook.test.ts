import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { isWindowsArm64Pe } from '../../tools/windows-arm64-pe.mjs';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

describe('Windows ARM64 packaging architecture check', () => {
  it('rejects x64 binaries and invalid headers at the packaged native module boundary', () => {
    const image = Buffer.alloc(70);
    image.write('MZ');
    image.writeUInt32LE(64, 60);
    image.writeUInt32LE(0x00004550, 64);
    image.writeUInt16LE(0xaa64, 68);
    expect(isWindowsArm64Pe(image)).toBe(true);
    expect(isWindowsArm64Pe(image.subarray(0, 69))).toBe(false);
    image.writeUInt16LE(0x8664, 68);
    expect(isWindowsArm64Pe(image)).toBe(false);
    image.writeUInt32LE(0xffffffff, 60);
    expect(isWindowsArm64Pe(image)).toBe(false);
  });
});

describe('macOS packaging hook', () => {
  it('selects system LZMA only for a default Mac disk image', async () => {
    const { configureDiskImage } = await import('../../tools/after-pack.mjs');
    const targets = [
      { name: 'zip', options: {} },
      { name: 'dmg', options: {} },
    ];
    configureDiskImage({ electronPlatformName: 'win32', targets });
    expect(targets[1].options).toEqual({});
    configureDiskImage({ electronPlatformName: 'darwin', targets });
    expect(targets[0].options).toEqual({});
    expect(targets[1].options).toEqual({ format: 'ULMO' });
    targets[1].options = { format: 'UDZO' };
    configureDiskImage({ electronPlatformName: 'darwin', targets });
    expect(targets[1].options).toEqual({ format: 'UDZO' });
  });

  it('is wired into the electron-builder lifecycle', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));

    expect(pkg.build.afterPack).toBe('./tools/after-pack.mjs');
  });

  it.skipIf(process.platform !== 'darwin').each([
    { arch: 3, target: 'arm64', fileMarker: 'arm64' },
    { arch: 1, target: 'x64', fileMarker: 'x86_64' },
  ])(
    'repairs and verifies the $target packaged spawn-helper (macOS Mach-O only)',
    async ({ arch, target, fileMarker }) => {
      const root = await mkdtemp(path.join(os.tmpdir(), `newcc-after-pack-${target}-`));
      temporaryRoots.push(root);
      const appOutDir = path.join(root, `mac-${target}`);
      const helperPath = path.join(
        appOutDir,
        'New CC.app',
        'Contents',
        'Resources',
        'app.asar.unpacked',
        'node_modules',
        'node-pty',
        'prebuilds',
        `darwin-${target}`,
        'spawn-helper'
      );
      await mkdir(path.dirname(helperPath), { recursive: true });
      await copyFile(
        path.join('node_modules/node-pty/prebuilds', `darwin-${target}`, 'spawn-helper'),
        helperPath
      );
      await chmod(helperPath, 0o644);

      const hook = await import('../../tools/after-pack.mjs');
      await hook.repairPackagedNodePtyHelper({
        appOutDir,
        arch,
        electronPlatformName: 'darwin',
        packager: { appInfo: { productFilename: 'New CC' } },
        outDir: root,
        targets: [],
      });

      expect((await stat(helperPath)).mode & 0o111).toBe(0o111);
      const inspected = spawnSync('/usr/bin/file', [helperPath], { encoding: 'utf8' });
      expect(inspected.status).toBe(0);
      expect(inspected.stdout).toContain('Mach-O');
      expect(inspected.stdout).toContain(fileMarker);
    }
  );
});
