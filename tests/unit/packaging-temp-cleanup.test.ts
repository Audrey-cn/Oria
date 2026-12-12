import { closeSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const builderRequire = createRequire(import.meta.url);
const fromBuilder = createRequire(builderRequire.resolve('app-builder-lib'));
const fromSquirrel = createRequire(fromBuilder.resolve('electron-builder-squirrel-windows'));
const fromInstaller = createRequire(fromSquirrel.resolve('electron-winstaller'));
const temp = fromInstaller('temp');
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'oria-packager-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('Windows packager dependency compatibility', () => {
  it.each(['callback', 'sync'])('cleans only tracked literal paths via %s', async (mode) => {
    temp.track();
    const tracked = temp.openSync({ dir: root, prefix: 'tracked-' });
    closeSync(tracked.fd);
    const directory = temp.mkdirSync({ dir: root, prefix: 'nested-' });
    await writeFile(path.join(directory, 'payload'), 'temporary');

    // temp can still track an already-removed path. Its name must never be expanded as a glob.
    const missing = temp.mkdirSync({ dir: root, prefix: '[ab]-' });
    await rm(missing, { recursive: true });
    const sibling = missing.replace('[ab]-', 'a-');
    await writeFile(sibling, 'keep');

    const target = path.join(root, 'outside-tracked-directory');
    await mkdir(target);
    await writeFile(path.join(target, 'payload'), 'keep');
    const linked = temp.mkdirSync({ dir: root, prefix: 'linked-' });
    await rm(linked, { recursive: true });
    await symlink(target, linked, process.platform === 'win32' ? 'junction' : 'dir');

    const counts =
      mode === 'sync'
        ? temp.cleanupSync()
        : await new Promise((resolve, reject) => {
            temp.cleanup((error: Error | null, result: unknown) => {
              if (error) reject(error);
              else resolve(result);
            });
          });
    expect(counts).toEqual({ files: 1, dirs: 3 });
    await Promise.all(
      [tracked.path, directory, missing, linked].map((entry) =>
        expect(access(entry)).rejects.toMatchObject({ code: 'ENOENT' })
      )
    );
    expect(await readFile(sibling, 'utf8')).toBe('keep');
    expect(await readFile(path.join(target, 'payload'), 'utf8')).toBe('keep');
  });

  it('loads the Squirrel installer and reads package metadata using its ASAR dependency', async () => {
    const installer = fromSquirrel('electron-winstaller');
    expect(typeof installer.createWindowsInstaller).toBe('function');
    const asar = fromInstaller('@electron/asar');
    const app = path.join(root, 'app');
    const archive = path.join(root, 'app.asar');
    await mkdir(app);
    const metadata = JSON.stringify({ name: 'packaging-fixture', version: '1.0.0' });
    await writeFile(path.join(app, 'package.json'), metadata);
    await asar.createPackage(app, archive);
    expect(asar.extractFile(archive, 'package.json').toString('utf8')).toBe(metadata);
  });
});
