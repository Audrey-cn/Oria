// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stageReleaseAssets } from '../../tools/verify-release-assets.mjs';

const version = '1.0.0-beta.2';
const binary = Buffer.from('synthetic installer');
const sha512 = createHash('sha512').update(binary).digest('base64');
const exe = 'Oria Setup ' + version + '.exe';
const safeName = exe.replaceAll(' ', '-');
let root: string;
let source: string;
let staged: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'oria-publish-'));
  source = path.join(root, 'builder');
  staged = path.join(root, 'upload');
  await mkdir(source);
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function metadata(name: string, urls: string[]) {
  await writeFile(
    path.join(source, name),
    stringify({
      version,
      files: urls.map((url) => ({ url, size: binary.length, sha512 })),
      path: urls[0],
      sha512,
    })
  );
}

describe('release attachment verification', () => {
  it.each([exe, safeName])(
    'normalizes the installer and blockmap when YAML names %s',
    async (url) => {
      await metadata('latest.yml', [url]);
      await writeFile(path.join(source, exe), binary);
      await writeFile(path.join(source, exe + '.blockmap'), 'map');
      await writeFile(path.join(source, 'Oria Setup 1.0.0-beta.1.exe'), 'prior release');
      await stageReleaseAssets('windows', source, staged, version);
      expect((await readdir(staged)).sort()).toEqual(
        [safeName, safeName + '.blockmap', 'SHA256SUMS-windows.txt', 'latest.yml'].sort()
      );
      const info = parse(await readFile(path.join(staged, 'latest.yml'), 'utf8'));
      expect(info.path).toBe(safeName);
      expect(info.files[0].url).toBe(safeName);
      const sums = (await readFile(path.join(staged, 'SHA256SUMS-windows.txt'), 'utf8'))
        .trimEnd()
        .split('\n');
      for (const line of sums) {
        const [sha, name] = line.split('  ');
        expect(sha).toBe(
          createHash('sha256')
            .update(await readFile(path.join(staged, name)))
            .digest('hex')
        );
      }
      expect(sums).toHaveLength(3);
      expect(await readFile(path.join(source, exe))).toEqual(binary);
    }
  );

  it.each(['hash', 'size', 'blockmap', 'ambiguous'])(
    'rejects a %s failure without retaining a partial stage',
    async (failure) => {
      await metadata('latest.yml', [safeName]);
      await writeFile(
        path.join(source, exe),
        failure === 'hash'
          ? Buffer.alloc(binary.length)
          : failure === 'size'
            ? Buffer.alloc(1)
            : binary
      );
      if (failure !== 'blockmap') await writeFile(path.join(source, exe + '.blockmap'), 'map');
      if (failure === 'ambiguous') await writeFile(path.join(source, safeName), binary);
      await expect(stageReleaseAssets('windows', source, staged, version)).rejects.toThrow();
      await expect(readdir(staged)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );

  it.each([
    { platform: 'mac', manifest: 'latest-mac.yml', suffixes: ['arm64.zip', 'arm64.dmg'] },
    {
      platform: 'mac',
      manifest: 'latest-mac.yml',
      suffixes: ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'],
    },
    { platform: 'linux', manifest: 'latest-linux.yml', suffixes: ['x64.AppImage'] },
  ])(
    'stages $platform updater files and checks metadata version',
    async ({ platform, manifest, suffixes }) => {
      const names = suffixes.map((suffix) => 'Oria-' + version + '-' + suffix);
      await metadata(manifest, names);
      for (const name of names) {
        await writeFile(path.join(source, name), binary);
        if (platform === 'mac') await writeFile(path.join(source, name + '.blockmap'), 'map');
      }
      await expect(stageReleaseAssets(platform, source, staged, '1.0.0-beta.1')).rejects.toThrow();
      await stageReleaseAssets(platform, source, staged, version);
      expect(await readdir(staged)).toContain(manifest);
      await expect(stageReleaseAssets(platform, source, staged, version)).rejects.toMatchObject({
        code: 'EEXIST',
      });
    }
  );
});
