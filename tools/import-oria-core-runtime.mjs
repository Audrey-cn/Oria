#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isOriaCoreGeneratedPath } from './oria-core-generated-paths.mjs';
import { computeRuntimeTreeDigest } from './oria-core-localizations.mjs';

export const ORIA_CORE_COMMIT = 'b200f5bc60e31588ba2cb60e288029c4a54ba5fa';
export const ORIA_CORE_VERSION = '0.22.7';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, '..');
const encoder = new TextEncoder();
const defaultFilesystem = Object.freeze({
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
});

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^[a-f0-9]{40}$/;
const nonRuntimeDirectories = [
  'tests',
  'apps/desktop',
  'website',
  'contributors',
  'ui-tui',
  'evals',
  'web',
  'nix',
  'acp_adapter',
];
const nonRuntimeScripts = new Set([
  'batch_runner.py',
  'mini_swe_runner.py',
  'trajectory_compressor.py',
]);
// Normal gateway sessions and file tools import this helper. Keep it and
// its package initializer in sync with the Electron extraResources filter.
const runtimeApprovalFiles = new Set(['acp_adapter/__init__.py', 'acp_adapter/edit_approval.py']);

function isRuntimeImportPath(relativePath) {
  return (
    runtimeApprovalFiles.has(relativePath) ||
    (!nonRuntimeScripts.has(relativePath) &&
      !nonRuntimeDirectories.some(
        (directory) => relativePath === directory || relativePath.startsWith(`${directory}/`)
      ))
  );
}

function parseArguments(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid argument sequence near ${name ?? '<end>'}`);
    }
    if (!['--source', '--destination', '--expected-commit', '--expected-version'].includes(name)) {
      throw new Error(`Unsupported argument: ${name}`);
    }
    values.set(name, value);
  }
  return values;
}

function runGit(source, args, encoding = 'utf8') {
  const result = spawnSync('git', ['-C', source, ...args], {
    encoding,
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr).trim()}`);
  }
  return result.stdout;
}

function assertSafeDestination(destination) {
  const relative = path.relative(projectRoot, destination);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Destination must be inside the New CC repository: ${destination}`);
  }
}

function assertSafeTrackedPath(relativePath) {
  if (
    !relativePath ||
    path.isAbsolute(relativePath) ||
    relativePath.split('/').some((segment) => segment === '..' || segment === '.git')
  ) {
    throw new Error(`Unsafe tracked path from upstream: ${relativePath}`);
  }
}

export function hashBuffer(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function computeTreeDigest(root, relativePaths, filesystem = defaultFilesystem) {
  const digest = createHash('sha256');
  for (const relativePath of [...relativePaths].sort()) {
    const absolutePath = path.join(root, relativePath);
    const file = await filesystem.readFile(absolutePath);
    digest.update(encoder.encode(relativePath));
    digest.update(Buffer.from([0]));
    digest.update(file);
    digest.update(Buffer.from([0]));
  }
  return digest.digest('hex');
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Existing Oria Core runtime manifest ${field} must be an object`);
  }
  return value;
}

function exactKeys(value, keys, field) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) {
      throw new Error(`Existing Oria Core runtime manifest ${field}.${key} is not allowed`);
    }
  }
  for (const key of keys) {
    if (!(key in value)) {
      throw new Error(`Existing Oria Core runtime manifest ${field}.${key} is required`);
    }
  }
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Existing Oria Core runtime manifest ${field} must be a non-empty string`);
  }
  return value;
}

function sha256(value, field) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`Existing Oria Core runtime manifest ${field} must be a lowercase SHA-256 digest`);
  }
  return value;
}

async function readExistingManifest(manifestPath, destinationRoot, filesystem) {
  let value;
  try {
    value = JSON.parse(await filesystem.readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `Existing Oria Core runtime manifest is unreadable: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  const root = object(value, '$');
  exactKeys(root, ['schemaVersion', 'oriaCore', 'python', 'buildDependencies', 'entrypoint'], '$');
  if (root.schemaVersion !== 2) {
    throw new Error('Existing Oria Core runtime manifest schemaVersion must equal 2');
  }
  const oriaCore = object(root.oriaCore, 'oriaCore');
  exactKeys(
    oriaCore,
    [
      'version',
      'commit',
      'sourceRoot',
      'upstreamSourceSha256',
      'runtimeSourceSha256',
      'dependencyLockSha256',
    ],
    'oriaCore'
  );
  nonEmptyString(oriaCore.version, 'oriaCore.version');
  if (typeof oriaCore.commit !== 'string' || !GIT_OBJECT_ID_PATTERN.test(oriaCore.commit)) {
    throw new Error(
      'Existing Oria Core runtime manifest oriaCore.commit must be a 40-character lowercase Git object ID'
    );
  }
  const expectedSourceRoot = path.relative(projectRoot, destinationRoot).split(path.sep).join('/');
  if (oriaCore.sourceRoot !== expectedSourceRoot) {
    throw new Error(
      `Existing Oria Core runtime manifest oriaCore.sourceRoot must equal ${expectedSourceRoot}`
    );
  }
  sha256(oriaCore.upstreamSourceSha256, 'oriaCore.upstreamSourceSha256');
  sha256(oriaCore.runtimeSourceSha256, 'oriaCore.runtimeSourceSha256');
  sha256(oriaCore.dependencyLockSha256, 'oriaCore.dependencyLockSha256');

  const python = object(root.python, 'python');
  nonEmptyString(python.version, 'python.version');
  nonEmptyString(python.distributionRelease, 'python.distributionRelease');
  object(python.artifacts, 'python.artifacts');
  const buildDependencies = object(root.buildDependencies, 'buildDependencies');
  const entrypoint = object(root.entrypoint, 'entrypoint');
  nonEmptyString(entrypoint.module, 'entrypoint.module');
  nonEmptyString(entrypoint.protocol, 'entrypoint.protocol');

  return {
    python: structuredClone(python),
    buildDependencies: structuredClone(buildDependencies),
    entrypoint: structuredClone(entrypoint),
  };
}

async function pathExists(targetPath, filesystem) {
  try {
    await filesystem.lstat(targetPath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function removeArtifact(targetPath, filesystem) {
  await filesystem.rm(targetPath, { recursive: true, force: true });
}

async function cleanupStagedArtifacts(artifacts, filesystem) {
  await Promise.all(artifacts.map((artifact) => removeArtifact(artifact.staged, filesystem)));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function cleanupArtifactsWithRetry(artifacts, pathForArtifact, phase, filesystem) {
  const issues = [];
  for (const artifact of artifacts) {
    const artifactPath = pathForArtifact(artifact);
    try {
      await removeArtifact(artifactPath, filesystem);
    } catch (error) {
      let recovered = false;
      let retryError;
      try {
        await removeArtifact(artifactPath, filesystem);
        recovered = true;
      } catch (secondError) {
        retryError = secondError;
      }
      issues.push({
        warning: {
          phase,
          artifact: artifact.name,
          path: artifactPath,
          error: errorMessage(error),
          recovered,
          ...(retryError ? { retryError: errorMessage(retryError) } : {}),
        },
        causes: retryError ? [error, retryError] : [error],
      });
    }
  }
  return issues;
}

function failureWithCleanup(primaryError, cleanupIssues, context) {
  if (!cleanupIssues.length) return primaryError;
  return new AggregateError(
    [primaryError, ...cleanupIssues.flatMap((issue) => issue.causes)],
    `${context}: ${errorMessage(primaryError)}; cleanup encountered ${cleanupIssues.length} issue(s)`
  );
}

async function assertRequiredLiveArtifact(targetPath, name, kind, filesystem) {
  let metadata;
  try {
    metadata = await filesystem.lstat(targetPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Required live Oria Core package ${name} is missing: ${targetPath}`);
    }
    throw error;
  }
  const hasRequiredKind = kind === 'directory' ? metadata.isDirectory() : metadata.isFile();
  if (!hasRequiredKind) {
    throw new Error(`Required live Oria Core package ${name} must be a ${kind}: ${targetPath}`);
  }
}

async function commitPackageTransaction(artifacts, filesystem) {
  const backedUp = [];
  const promoted = [];
  const runtime = artifacts.find((artifact) => artifact.name === 'runtime');
  const promotionOrder = [
    ...artifacts.filter((artifact) => artifact !== runtime),
    ...(runtime ? [runtime] : []),
  ];

  try {
    for (const artifact of artifacts) {
      if (!(await pathExists(artifact.live, filesystem))) continue;
      await filesystem.rename(artifact.live, artifact.backup);
      backedUp.push(artifact);
    }
    for (const artifact of promotionOrder) {
      await filesystem.rename(artifact.staged, artifact.live);
      promoted.push(artifact);
    }
  } catch (error) {
    const rollbackIssues = await cleanupArtifactsWithRetry(
      [...promoted].reverse(),
      (artifact) => artifact.live,
      'rollback promoted cleanup',
      filesystem
    );
    for (const artifact of [...backedUp].reverse()) {
      try {
        await filesystem.rename(artifact.backup, artifact.live);
      } catch (rollbackError) {
        rollbackIssues.push({
          warning: {
            phase: 'rollback backup restore',
            artifact: artifact.name,
            path: artifact.live,
            error: errorMessage(rollbackError),
            recovered: false,
          },
          causes: [rollbackError],
        });
      }
    }
    rollbackIssues.push(
      ...(await cleanupArtifactsWithRetry(
        artifacts,
        (artifact) => artifact.staged,
        'rollback staging cleanup',
        filesystem
      ))
    );
    throw failureWithCleanup(error, rollbackIssues, 'Oria Core package transaction failed');
  }

  const cleanupIssues = await cleanupArtifactsWithRetry(
    backedUp,
    (artifact) => artifact.backup,
    'post-commit backup cleanup',
    filesystem
  );
  return { cleanupWarnings: cleanupIssues.map((issue) => issue.warning) };
}

async function inspectTrackedFiles(sourceRoot, trackedPaths, filesystem) {
  const files = new Map();
  for (const relativePath of trackedPaths) {
    assertSafeTrackedPath(relativePath);
    const sourceStat = await filesystem.lstat(path.join(sourceRoot, relativePath));
    if (sourceStat.isSymbolicLink()) {
      throw new Error(`Tracked symbolic links are not allowed: ${relativePath}`);
    }
    if (!sourceStat.isFile()) {
      throw new Error(`Tracked entry is not a regular file: ${relativePath}`);
    }
    files.set(relativePath, sourceStat);
  }
  return files;
}

async function copyTrackedFile(sourceRoot, destinationRoot, relativePath, sourceStat, filesystem) {
  assertSafeTrackedPath(relativePath);
  const sourcePath = path.join(sourceRoot, relativePath);
  const destinationPath = path.join(destinationRoot, relativePath);
  await filesystem.mkdir(path.dirname(destinationPath), { recursive: true });

  await filesystem.copyFile(sourcePath, destinationPath);
  const executable = (sourceStat.mode & 0o111) !== 0;
  await filesystem.chmod(destinationPath, executable ? 0o755 : 0o644);
  const content = await filesystem.readFile(sourcePath);
  return { executable, sha256: hashBuffer(content), size: content.byteLength };
}

export async function importOriaCoreRuntime({
  source,
  destination,
  expectedCommit,
  expectedVersion = ORIA_CORE_VERSION,
  runGit: runGitOverride,
  filesystem: filesystemOverride,
}) {
  const sourceRoot = path.resolve(source);
  const destinationRoot = path.resolve(destination);
  assertSafeDestination(destinationRoot);

  if (typeof expectedCommit !== 'string' || !GIT_OBJECT_ID_PATTERN.test(expectedCommit)) {
    throw new Error('Expected commit must be a 40-character lowercase Git object ID');
  }
  if (expectedCommit !== ORIA_CORE_COMMIT) {
    throw new Error(`Expected commit must be the approved Oria Core pin ${ORIA_CORE_COMMIT}`);
  }
  if (expectedVersion !== ORIA_CORE_VERSION) {
    throw new Error(`Expected version must be the approved Oria Core pin ${ORIA_CORE_VERSION}`);
  }

  const executeGit = runGitOverride ?? runGit;
  const filesystem = { ...defaultFilesystem, ...filesystemOverride };
  const actualCommit = String(executeGit(sourceRoot, ['rev-parse', 'HEAD'])).trim();
  if (actualCommit !== ORIA_CORE_COMMIT) {
    throw new Error(`Oria Core commit mismatch: expected ${ORIA_CORE_COMMIT}, received ${actualCommit}`);
  }

  const dirty = String(
    executeGit(sourceRoot, ['status', '--porcelain', '--untracked-files=all'])
  ).trim();
  if (dirty) {
    throw new Error(`Oria Core source checkout must be clean before import:\n${dirty}`);
  }

  const trackedOutput = executeGit(sourceRoot, ['ls-files', '-z'], 'buffer');
  const trackedPaths = trackedOutput
    .toString('utf8')
    .split('\0')
    .filter((relativePath) => relativePath && isRuntimeImportPath(relativePath))
    .sort();
  if (!trackedPaths.includes('LICENSE') || !trackedPaths.includes('pyproject.toml')) {
    throw new Error('Oria Core source is missing LICENSE or pyproject.toml');
  }
  const trackedFiles = await inspectTrackedFiles(sourceRoot, trackedPaths, filesystem);

  const pyproject = await filesystem.readFile(path.join(sourceRoot, 'pyproject.toml'), 'utf8');
  const version = /^version\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1];
  // Upstream release identity is pinned by the approved Git commit. Newer
  // releases keep the package metadata at 0.0.0 and derive identity at runtime.
  if (version !== expectedVersion && version !== '0.0.0') {
    throw new Error(
      `Oria Core package version mismatch: expected ${expectedVersion}, received ${version}`
    );
  }

  const runtimeRoot = path.dirname(destinationRoot);
  const manifestPath = path.join(runtimeRoot, 'engine-manifest.json');
  const upstreamPath = path.join(runtimeRoot, 'engine-upstream-files.json');
  const localizationsPath = path.join(runtimeRoot, 'engine-localizations.json');
  const licenseDirectory = path.join(runtimeRoot, 'licenses');
  const licensePath = path.join(licenseDirectory, 'THIRD_PARTY_HERMES_MIT.txt');
  for (const [artifactPath, name, kind] of [
    [destinationRoot, 'runtime directory', 'directory'],
    [manifestPath, 'runtime manifest', 'file'],
    [upstreamPath, 'upstream inventory', 'file'],
    [localizationsPath, 'localization manifest', 'file'],
    [licenseDirectory, 'license parent directory', 'directory'],
    [licensePath, 'license file', 'file'],
  ]) {
    await assertRequiredLiveArtifact(artifactPath, name, kind, filesystem);
  }
  const preserved = await readExistingManifest(manifestPath, destinationRoot, filesystem);
  const transactionId = `${process.pid}-${randomUUID()}`;
  const artifacts = [
    { name: 'runtime', live: destinationRoot },
    { name: 'manifest', live: manifestPath },
    { name: 'upstream', live: upstreamPath },
    { name: 'localizations', live: localizationsPath },
    { name: 'license', live: licensePath },
  ].map((artifact) => ({
    ...artifact,
    staged: `${artifact.live}.import-${transactionId}`,
    backup: `${artifact.live}.backup-${transactionId}`,
  }));
  for (const artifact of artifacts) {
    assertSafeDestination(artifact.live);
    if (
      path.dirname(artifact.staged) !== path.dirname(artifact.live) ||
      path.dirname(artifact.backup) !== path.dirname(artifact.live)
    ) {
      throw new Error(`Oria Core transaction artifacts must be siblings: ${artifact.live}`);
    }
  }
  const stagingRoot = artifacts[0].staged;

  const files = [];
  let manifest;
  try {
    await cleanupStagedArtifacts(artifacts, filesystem);
    await filesystem.mkdir(stagingRoot, { recursive: true });
    for (const relativePath of trackedPaths) {
      const record = await copyTrackedFile(
        sourceRoot,
        stagingRoot,
        relativePath,
        trackedFiles.get(relativePath),
        filesystem
      );
      files.push({ path: relativePath, ...record });
    }
    const sourceSha256 = await computeTreeDigest(stagingRoot, trackedPaths, filesystem);
    const auditedPaths = trackedPaths.filter(
      (relativePath) => !isOriaCoreGeneratedPath(relativePath)
    );
    const runtimeSourceSha256 = await computeRuntimeTreeDigest(stagingRoot, auditedPaths);
    const dependencyLockSha256 = hashBuffer(
      await filesystem.readFile(path.join(stagingRoot, 'uv.lock'))
    );

    const sourceRootRelative = path
      .relative(projectRoot, destinationRoot)
      .split(path.sep)
      .join('/');
    manifest = {
      schemaVersion: 2,
      oriaCore: {
        version: expectedVersion,
        commit: expectedCommit,
        sourceRoot: sourceRootRelative,
        upstreamSourceSha256: sourceSha256,
        runtimeSourceSha256,
        dependencyLockSha256,
      },
      ...preserved,
    };

    const stagedManifestPath = artifacts.find((artifact) => artifact.name === 'manifest').staged;
    const stagedUpstreamPath = artifacts.find((artifact) => artifact.name === 'upstream').staged;
    const stagedLocalizationsPath = artifacts.find(
      (artifact) => artifact.name === 'localizations'
    ).staged;
    const stagedLicensePath = artifacts.find((artifact) => artifact.name === 'license').staged;
    await filesystem.writeFile(
      stagedManifestPath,
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    );
    await filesystem.writeFile(
      stagedUpstreamPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          baseCommit: ORIA_CORE_COMMIT,
          sourceSha256,
          files,
        },
        null,
        2
      )}\n`,
      'utf8'
    );
    await filesystem.writeFile(
      stagedLocalizationsPath,
      `${JSON.stringify(
        {
          schemaVersion: 2,
          baseCommit: ORIA_CORE_COMMIT,
          reasons: {},
          modified: [],
          added: [],
          deleted: [],
        },
        null,
        2
      )}\n`,
      'utf8'
    );
    await filesystem.copyFile(path.join(sourceRoot, 'LICENSE'), stagedLicensePath);
  } catch (error) {
    const cleanupIssues = await cleanupArtifactsWithRetry(
      artifacts,
      (artifact) => artifact.staged,
      'staging cleanup',
      filesystem
    );
    throw failureWithCleanup(error, cleanupIssues, 'Oria Core package staging failed');
  }

  const transaction = await commitPackageTransaction(artifacts, filesystem);
  return {
    manifest,
    fileCount: files.length,
    committed: true,
    cleanupWarnings: transaction.cleanupWarnings,
  };
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  const source = args.get('--source');
  if (!source) throw new Error('--source is required');
  const destination = args.get('--destination') ?? path.join(projectRoot, 'runtime/oria-engine');
  const expectedCommit = args.get('--expected-commit') ?? ORIA_CORE_COMMIT;
  const expectedVersion = args.get('--expected-version') ?? ORIA_CORE_VERSION;
  const result = await importOriaCoreRuntime({
    source,
    destination,
    expectedCommit,
    expectedVersion,
  });
  process.stdout.write(
    `Imported Oria Core ${result.manifest.oriaCore.version} (${result.manifest.oriaCore.commit}) with ${result.fileCount} tracked files.\n`
  );
  for (const warning of result.cleanupWarnings) {
    process.stderr.write(
      `Oria Core import committed with cleanup warning for ${warning.artifact}: ${warning.error}` +
        `${warning.recovered ? ' (cleanup retry succeeded)' : ''}\n`
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
