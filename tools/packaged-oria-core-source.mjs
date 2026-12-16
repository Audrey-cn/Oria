import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { minimatch } from 'minimatch';
import { computeRuntimeTreeDigest } from './oria-core-localizations.mjs';

export async function listPackagedSource(
  root,
  filters = ['**/*'],
  { rejectSymlinks = false } = {}
) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (rejectSymlinks && entry.isSymbolicLink())
        throw new Error(`Unexpected packaged source symlink: ${relative}`);
      if (entry.isDirectory()) await walk(file);
      else if (
        entry.isFile() &&
        filters.reduce(
          (keep, pattern) =>
            pattern.startsWith('!')
              ? keep && !minimatch(relative, pattern.slice(1), { dot: true })
              : keep || minimatch(relative, pattern, { dot: true }),
          false
        )
      )
        files.push(relative);
    }
  }
  await walk(root);
  return files.sort();
}

// The audited-source digest deliberately rejects generated files. Packaged
// schema 2 seals the full payload, including trusted precompiled caches.
async function computePackagedSourceDigest(root, files) {
  const digest = createHash('sha256').update('newcc-packaged-hermes-source-v2\0');
  for (const relative of files) {
    const file = path.join(root, relative);
    const entry = await lstat(file);
    if (!entry.isFile()) throw new Error(`Packaged source must be a regular file: ${relative}`);
    digest.update(relative).update('\0');
    digest.update(String(Boolean(entry.mode & 0o111))).update('\0');
    digest.update(
      createHash('sha256')
        .update(await readFile(file))
        .digest()
    );
  }
  return digest.digest('hex');
}

export async function sealPackagedOriaCoreSource({
  sourceRoot,
  runtimeRoot,
  filters,
  manifest,
  bytecode,
  bundleWhatsApp = false,
  beforeSeal,
}) {
  const packagedRoot = path.join(runtimeRoot, 'core');
  const expected = await listPackagedSource(sourceRoot, filters);
  let actual = await listPackagedSource(packagedRoot, ['**/*'], { rejectSymlinks: true });
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    throw new Error('Packaged Oria Core source file boundary mismatch');
  const expectedDigest = await computeRuntimeTreeDigest(sourceRoot, expected);
  if ((await computeRuntimeTreeDigest(packagedRoot, actual)) !== expectedDigest)
    throw new Error('Packaged Oria Core source content mismatch');
  // Compile only after the copied source has passed its audited boundary.
  // Include generated caches in the seal so they cannot become an unchecked
  // executable override of the verified Python sources.
  if (bytecode) {
    const { compileOriaCoreRuntimeBytecode } = await import('./prepare-oria-core-python.mjs');
    await compileOriaCoreRuntimeBytecode({
      ...bytecode,
      sourceRoot: packagedRoot,
      runtimeRoot,
      filters: ['**/*'],
    });
  }
  if (bundleWhatsApp) {
    const { stageWhatsAppBridge } = await import('./stage-whatsapp-bridge.mjs');
    await stageWhatsAppBridge(packagedRoot);
  }
  const sealedPayload = Boolean(bytecode || bundleWhatsApp);
  if (sealedPayload) {
    actual = await listPackagedSource(packagedRoot, ['**/*'], { rejectSymlinks: true });
  }
  await beforeSeal?.();
  await writeFile(
    path.join(runtimeRoot, 'source-artifact.json'),
    JSON.stringify(
      {
        schemaVersion: sealedPayload ? 2 : 1,
        runtimeSourceSha256: manifest.oriaCore.runtimeSourceSha256,
        treeSha256: sealedPayload
          ? await computePackagedSourceDigest(packagedRoot, actual)
          : expectedDigest,
        fileCount: actual.length,
      },
      null,
      2
    ) + '\n'
  );
}

export async function verifyPackagedOriaCoreSource(runtimeRoot, manifest) {
  const artifact = JSON.parse(
    await readFile(path.join(runtimeRoot, 'source-artifact.json'), 'utf8')
  );
  if (
    ![1, 2].includes(artifact.schemaVersion) ||
    artifact.runtimeSourceSha256 !== manifest.oriaCore.runtimeSourceSha256
  )
    throw new Error('Packaged source provenance mismatch');
  const sourceRoot = path.join(runtimeRoot, 'core');
  const files = await listPackagedSource(sourceRoot, ['**/*'], { rejectSymlinks: true });
  if (
    files.length !== artifact.fileCount ||
    (await (artifact.schemaVersion === 2
      ? computePackagedSourceDigest(sourceRoot, files)
      : computeRuntimeTreeDigest(sourceRoot, files))) !== artifact.treeSha256
  )
    throw new Error('Packaged Oria Core source tree digest mismatch');
}
