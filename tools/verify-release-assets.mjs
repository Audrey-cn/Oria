import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';

const targets = {
  windows: { metadata: 'latest.yml', extensions: ['.exe'] },
  mac: { metadata: 'latest-mac.yml', extensions: ['.zip', '.dmg'] },
  linux: { metadata: 'latest-linux.yml', extensions: ['.AppImage'] },
};

async function checksum(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

export async function stageReleaseAssets(platform, source, destination, version) {
  assert(Object.hasOwn(targets, platform), 'Unsupported release platform');
  const { metadata, extensions } = targets[platform];
  const raw = await readFile(path.join(source, metadata), 'utf8');
  const info = parse(raw);
  assert.equal(info.version, version, 'Unexpected update version');
  const primary = info.files[0];
  assert.equal(info.path, primary.url, 'Update path disagrees with primary file');
  assert.equal(info.sha512, primary.sha512, 'Primary SHA-512 mismatch');
  const actualExtensions = info.files.map((file) => path.extname(file.url)).sort();
  if (platform === 'mac' && info.files.length === 4) {
    assert.deepEqual(actualExtensions, ['.dmg', '.dmg', '.zip', '.zip']);
    for (const arch of ['arm64', 'x64']) {
      for (const ext of extensions) {
        assert.equal(
          info.files.filter((file) => file.url.endsWith(`-${arch}${ext}`)).length,
          1,
          `Expected one macOS ${arch} ${ext} installer`
        );
      }
    }
  } else {
    assert.deepEqual(actualExtensions, [...extensions].sort());
  }
  assert(primary.url.endsWith(extensions[0]), 'Unexpected primary update file');

  const metadataNeedsNormalization = info.files.some((asset) => asset.url.includes(' '));
  const names = await readdir(source);
  // A fresh directory prevents mixing release versions or reusing a partial upload.
  await mkdir(destination);
  try {
    for (const asset of info.files) {
      const name = asset.url.replaceAll(' ', '-');
      assert(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name), 'Invalid update asset name');
      assert(name.includes(version), 'Installer name lacks its release version: ' + name);
      const candidates = names.filter((file) => file.replaceAll(' ', '-') === name);
      assert.equal(candidates.length, 1, 'Missing or ambiguous update asset: ' + name);
      const sourceFile = path.join(source, candidates[0]);
      const outputFile = path.join(destination, name);
      assert((await lstat(sourceFile)).isFile(), 'Expected a regular installer file');
      await copyFile(sourceFile, outputFile);
      const stat = await lstat(outputFile);
      assert(stat.size > 0 && stat.size === asset.size, 'Installer size mismatch: ' + name);
      assert.equal(
        await checksum(outputFile, 'sha512', 'base64'),
        asset.sha512,
        'Installer SHA-512 mismatch: ' + name
      );
      if (platform !== 'linux') {
        const blockmap = sourceFile + '.blockmap';
        const mapStat = await lstat(blockmap);
        assert(mapStat.isFile() && mapStat.size > 0, 'Missing blockmap for ' + name);
        await copyFile(blockmap, outputFile + '.blockmap');
      }
      asset.url = name;
    }
    info.path = primary.url;
    await writeFile(
      path.join(destination, metadata),
      metadataNeedsNormalization ? stringify(info) : raw
    );
    const lines = [];
    for (const name of (await readdir(destination)).sort()) {
      lines.push((await checksum(path.join(destination, name), 'sha256', 'hex')) + '  ' + name);
    }
    await writeFile(
      path.join(destination, 'SHA256SUMS-' + platform + '.txt'),
      lines.join('\n') + '\n'
    );
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  );
  if (process.env.GITHUB_REF_TYPE === 'tag')
    assert.equal(process.env.GITHUB_REF_NAME, 'v' + version);
  await stageReleaseAssets(process.argv[2], 'release', 'release-upload', version);
}
