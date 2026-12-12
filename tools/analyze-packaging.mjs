#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createGzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { listPackage, statFile } from '@electron/asar';
import { listPackagedSource } from './packaged-oria-core-source.mjs';

export async function analyzeAsar(archive) {
  const groups = {};
  for (const entry of listPackage(archive)) {
    const file = entry.replace(/^\//, '');
    const info = statFile(archive, file);
    if (!info.size || info.unpacked) continue;
    const parts = file.split('/');
    const group =
      parts[0] === 'node_modules'
        ? parts.slice(1, parts[1].startsWith('@') ? 3 : 2).join('/')
        : parts.slice(0, 2).join('/');
    groups[group] = (groups[group] ?? 0) + info.size;
  }
  const bytes = (await stat(archive)).size;
  return {
    bytes,
    limit: 105_000_000,
    passes: bytes <= 105_000_000,
    groups: Object.entries(groups).sort((a, b) => b[1] - a[1]),
  };
}

// Solid gzip is a transparent compression proxy, not a DMG measurement. DMG
// block layout, signing, architecture-specific wheels and metadata add variance.
export async function analyzeTree(root, filters) {
  const files = await listPackagedSource(root, filters);
  let bytes = 0;
  const gzip = createGzip({ level: 9 });
  let gzipBytes = 0;
  const consume = (async () => {
    for await (const chunk of gzip) gzipBytes += chunk.length;
  })();
  async function* chunks() {
    for (const file of files) {
      bytes += (await stat(path.join(root, file))).size;
      for await (const chunk of createReadStream(path.join(root, file))) yield chunk;
    }
  }
  await pipeline(Readable.from(chunks()), gzip);
  await consume;
  return { files: files.length, bytes, gzipBytes };
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => args[args.indexOf(name) + 1];
  const report = {};
  if (args.includes('--asar')) report.asar = await analyzeAsar(path.resolve(option('--asar')));
  if (args.includes('--tree')) report.tree = await analyzeTree(path.resolve(option('--tree')));
  if (args.includes('--oria-core-source')) {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    const resource = pkg.build.extraResources.find((r) => r.from === 'runtime/oria-engine');
    report.oriaCoreSource = await analyzeTree(resource.from, resource.filter);
  }
  if (!Object.keys(report).length)
    throw new Error(
      'Usage: node tools/analyze-packaging.mjs --asar PATH | --tree PATH | --oria-core-source'
    );
  console.log(JSON.stringify(report, null, 2));
  if (report.asar && !report.asar.passes) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
