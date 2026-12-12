#!/usr/bin/env node

import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isOriaCoreGeneratedPath } from './oria-core-generated-paths.mjs';
import {
  inspectOriaCoreRegularFile,
  parseOriaCoreLocalizations,
  verifyLocalizedOriaCoreTree,
} from './oria-core-localizations.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function listAuditedFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolutePath = path.join(current, entry.name);
    const relative = path.relative(root, absolutePath).split(path.sep).join('/');
    if (isOriaCoreGeneratedPath(relative)) continue;
    if (entry.isDirectory()) files.push(...(await listAuditedFiles(root, absolutePath)));
    else files.push(relative);
  }
  return files.sort();
}

function localizationPathSets(localizations) {
  return {
    modified: new Set(localizations.modified.map((item) => item.path)),
    added: new Set(localizations.added.map((item) => item.path)),
    deleted: new Set(localizations.deleted.map((item) => item.path)),
  };
}

function compareSets(kind, discovered, classified, problems) {
  for (const relative of discovered) {
    if (!classified.has(relative)) problems.push(`unclassified ${kind}: ${relative}`);
  }
  for (const relative of classified) {
    if (!discovered.has(relative)) problems.push(`stale ${kind}: ${relative}`);
  }
}

async function writeJsonAtomic(targetPath, value) {
  const temporaryPath = `${targetPath}.tmp-${process.pid}`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, targetPath);
}

export async function refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath }) {
  const upstream = JSON.parse(await readFile(upstreamPath, 'utf8'));
  const localizations = parseOriaCoreLocalizations(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (upstream.baseCommit !== localizations.baseCommit) {
    throw new Error(
      `localization base commit mismatch: expected ${upstream.baseCommit}, received ${localizations.baseCommit}`
    );
  }

  const upstreamRecords = new Map(
    upstream.files
      .filter((item) => !isOriaCoreGeneratedPath(item.path))
      .map((item) => [item.path, item])
  );
  const actualPaths = await listAuditedFiles(sourceRoot);
  const actual = new Map();
  for (const relative of actualPaths) {
    const { sha256, executable } = await inspectOriaCoreRegularFile(sourceRoot, relative);
    actual.set(relative, { sha256, executable });
  }

  const discovered = {
    modified: new Set(),
    added: new Set(),
    deleted: new Set(),
  };
  const modeDrift = [];
  for (const [relative, current] of actual) {
    const source = upstreamRecords.get(relative);
    if (!source) {
      discovered.added.add(relative);
    } else if (current.sha256 !== source.sha256) {
      discovered.modified.add(relative);
      if (current.executable !== Boolean(source.executable)) modeDrift.push(relative);
    } else if (current.executable !== Boolean(source.executable)) {
      modeDrift.push(relative);
    }
  }
  for (const relative of upstreamRecords.keys()) {
    if (!actual.has(relative)) discovered.deleted.add(relative);
  }

  const classified = localizationPathSets(localizations);
  const problems = modeDrift.map((relative) => `unsupported executable-mode change: ${relative}`);
  compareSets('modified path', discovered.modified, classified.modified, problems);
  compareSets('added path', discovered.added, classified.added, problems);
  compareSets('deleted path', discovered.deleted, classified.deleted, problems);
  if (problems.length) {
    throw new Error(
      `Oria Core localization refresh refused to rewrite the manifest:\n${problems.join('\n')}`
    );
  }

  const refreshed = {
    ...localizations,
    modified: localizations.modified.map((item) => ({
      ...item,
      upstreamSha256: upstreamRecords.get(item.path).sha256,
      currentSha256: actual.get(item.path).sha256,
    })),
    added: localizations.added.map((item) => ({
      ...item,
      currentSha256: actual.get(item.path).sha256,
      executable: actual.get(item.path).executable,
    })),
    deleted: localizations.deleted.map((item) => ({
      ...item,
      upstreamSha256: upstreamRecords.get(item.path).sha256,
    })),
  };
  const result = await verifyLocalizedOriaCoreTree({
    sourceRoot,
    upstream,
    localizations: refreshed,
  });
  await writeJsonAtomic(manifestPath, refreshed);
  return result;
}

function parseArguments(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid argument sequence near ${name ?? '<end>'}`);
    }
    if (!['--source-root', '--upstream', '--manifest'].includes(name)) {
      throw new Error(`Unsupported argument: ${name}`);
    }
    values.set(name, value);
  }
  return values;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  const sourceRoot = path.resolve(
    args.get('--source-root') ?? path.join(projectRoot, 'runtime/oria-engine')
  );
  const upstreamPath = path.resolve(
    args.get('--upstream') ?? path.join(projectRoot, 'runtime/engine-upstream-files.json')
  );
  const manifestPath = path.resolve(
    args.get('--manifest') ?? path.join(projectRoot, 'runtime/engine-localizations.json')
  );
  const result = await refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath });
  process.stdout.write(
    `Refreshed Oria Core localizations (${result.counts.modified} modified, ${result.counts.added} added, ${result.counts.deleted} deleted; runtime ${result.runtimeSourceSha256}).\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
