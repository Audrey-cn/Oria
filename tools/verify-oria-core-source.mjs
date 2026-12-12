#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ORIA_CORE_COMMIT, ORIA_CORE_VERSION, hashBuffer } from './import-oria-core-runtime.mjs';
import { verifyLocalizedOriaCoreTree } from './oria-core-localizations.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(projectRoot, relativePath), 'utf8'));
}

// NTFS and some shared filesystems cannot represent both POSIX modes.
// Probe the repository filesystem so those development
// checkouts can still verify content while preserving strict mode checks on
// POSIX-native filesystems.
async function canVerifyExecutableModes() {
  const probeRoot = await mkdtemp(path.join(projectRoot, '.oria-core-mode-probe-'));
  try {
    const probeFile = path.join(probeRoot, 'regular-file');
    await writeFile(probeFile, '', { mode: 0o600 });
    await chmod(probeFile, 0o600);
    const nonExecutable = (await stat(probeFile)).mode;
    await chmod(probeFile, 0o700);
    const executable = (await stat(probeFile)).mode;
    return (nonExecutable & 0o111) === 0 && (executable & 0o111) !== 0;
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch: expected ${expected}, received ${actual}`);
  }
}

async function verify() {
  const manifest = await readJson('runtime/engine-manifest.json');
  const provenance = await readJson('runtime/engine-upstream-files.json');
  const localizations = await readJson('runtime/engine-localizations.json');

  assertEqual(manifest.schemaVersion, 2, 'manifest schemaVersion');
  assertEqual(manifest.oriaCore.commit, ORIA_CORE_COMMIT, 'Oria Core commit');
  assertEqual(manifest.oriaCore.version, ORIA_CORE_VERSION, 'Oria Core version');
  assertEqual(provenance.baseCommit, ORIA_CORE_COMMIT, 'provenance baseCommit');
  assertEqual(localizations.baseCommit, ORIA_CORE_COMMIT, 'localization baseCommit');
  assertEqual(
    provenance.sourceSha256,
    manifest.oriaCore.upstreamSourceSha256,
    'upstream source digest provenance'
  );

  const sourceRoot = path.resolve(projectRoot, manifest.oriaCore.sourceRoot);
  const modeAuthoritative = await canVerifyExecutableModes();
  if (!modeAuthoritative) {
    process.stderr.write(
      'Filesystem cannot preserve executable bits; verifying Oria Core content with manifest modes.\n'
    );
  }
  const verified = await verifyLocalizedOriaCoreTree({
    sourceRoot,
    upstream: provenance,
    localizations,
    modeAuthoritative,
  });
  assertEqual(
    verified.runtimeSourceSha256,
    manifest.oriaCore.runtimeSourceSha256,
    'localized Oria Core source tree digest'
  );

  const lockDigest = createHash('sha256')
    .update(await readFile(path.join(sourceRoot, 'uv.lock')))
    .digest('hex');
  assertEqual(lockDigest, manifest.oriaCore.dependencyLockSha256, 'uv.lock digest');

  const upstreamLicense = await readFile(path.join(sourceRoot, 'LICENSE'));
  const packagedLicense = await readFile(path.join(projectRoot, 'runtime/licenses/THIRD_PARTY_HERMES_MIT.txt'));
  assertEqual(hashBuffer(packagedLicense), hashBuffer(upstreamLicense), 'upstream license');

  process.stdout.write(
    `Verified Oria Core ${manifest.oriaCore.version} source ${manifest.oriaCore.commit} (${provenance.files.length - verified.counts.deleted + verified.counts.added} audited files: ${verified.counts.modified} modified, ${verified.counts.added} added, ${verified.counts.deleted} deleted, 0 unlisted).\n`
  );
}

verify().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
