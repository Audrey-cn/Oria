#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  hashRuntimeTree,
  isWindowsPeForTarget,
  projectRoot,
  pythonRuntimeExecutable,
  pythonRuntimeIdentity,
  resolvePythonArtifact,
  sanitizePythonEnvironment,
  supportedTargets,
} from './prepare-oria-core-python.mjs';
import { verifyRpeRuntime } from './rpe-runtime.mjs';
import {
  runPythonVerification,
  withOriaCoreVerificationIsolation,
} from './oria-core-verification-isolation.mjs';

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch: expected ${expected}, received ${actual}`);
  }
}

function defaultOriaCorePythonTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'arm64') return 'win32-arm64';
  if (platform === 'win32' && arch === 'x64') return 'win32-x64';
  throw new Error(
    `Unsupported platform for Oria Core Python verify default: ${platform}/${arch} (pass --target explicitly)`
  );
}

export { defaultOriaCorePythonTarget };

async function verify() {
  const target = argumentValue('--target') ?? defaultOriaCorePythonTarget();
  if (!supportedTargets.has(target)) {
    throw new Error(`--target must be one of: ${[...supportedTargets].join(', ')}`);
  }

  const manifest = JSON.parse(
    await readFile(path.join(projectRoot, 'runtime/engine-manifest.json'), 'utf8')
  );
  const pinned = resolvePythonArtifact(manifest.python, target);
  const { pythonMinor, pythonVersionTuple } = pythonRuntimeIdentity(pinned.version);
  const runtimeRoot = path.join(projectRoot, 'runtime/python', target);
  const artifact = JSON.parse(
    await readFile(path.join(runtimeRoot, 'runtime-artifact.json'), 'utf8')
  );
  const pythonExecutable = pythonRuntimeExecutable(
    path.join(runtimeRoot, 'python'),
    target,
    pythonMinor
  );
  await access(pythonExecutable);

  assertEqual(artifact.schemaVersion, 2, 'runtime artifact schema');
  assertEqual(artifact.target, target, 'runtime target');
  assertEqual(artifact.pythonVersion, pinned.version, 'Python version');
  assertEqual(artifact.distributionRelease, pinned.distributionRelease, 'Python release');
  assertEqual(artifact.sourceArchiveSha256, pinned.sha256, 'archive digest');
  assertEqual(artifact.oriaCoreVersion, manifest.oriaCore.version, 'Oria Core version');
  assertEqual(artifact.oriaCoreCommit, manifest.oriaCore.commit, 'Oria Core commit');
  assertEqual(
    artifact.upstreamSourceSha256,
    manifest.oriaCore.upstreamSourceSha256,
    'Oria Core upstream source digest'
  );
  assertEqual(
    artifact.runtimeSourceSha256,
    manifest.oriaCore.runtimeSourceSha256,
    'Oria Core runtime source digest'
  );
  assertEqual(
    artifact.dependencyLockSha256,
    manifest.oriaCore.dependencyLockSha256,
    'Oria Core lock digest'
  );
  assertEqual(await hashRuntimeTree(runtimeRoot), artifact.treeSha256, 'runtime tree digest');

  await withOriaCoreVerificationIsolation((env) =>
    verifyRpeRuntime(pythonExecutable, sanitizePythonEnvironment(env))
  );
  const result = await withOriaCoreVerificationIsolation((environment) =>
    runPythonVerification(
      pythonExecutable,
      [
        '-I',
        '-B',
        '-c',
        [
          'import json, site, sys',
          'out = sys.stdout',
          'import oria_core_cli, tui_gateway.entry',
          `assert sys.version_info[:3] == (${pythonVersionTuple})`,
          'assert site.ENABLE_USER_SITE is False',
          "out.write(json.dumps({'version': sys.version.split()[0], 'prefix': sys.prefix}) + '\\n')",
          'out.flush()',
        ].join(';'),
      ],
      {
        cwd: path.join(projectRoot, 'runtime/oria-engine'),
        env: sanitizePythonEnvironment(environment),
        label: 'Bundled Oria Core Python import',
      }
    )
  );
  const identity = JSON.parse(result.stdout.trim());
  assertEqual(identity.version, pinned.version, 'runtime Python identity');
  if (!path.resolve(identity.prefix).startsWith(path.resolve(runtimeRoot, 'python'))) {
    throw new Error(`Bundled Python escaped runtime root: ${identity.prefix}`);
  }

  if (target.startsWith('win32-')) {
    if (!isWindowsPeForTarget(await readFile(pythonExecutable), target)) {
      throw new Error(`Expected a ${target} Python executable: ${pythonExecutable}`);
    }
  } else {
    const fileResult = spawnSync('/usr/bin/file', [pythonExecutable], {
      encoding: 'utf8',
      shell: false,
    });
    if (fileResult.status !== 0) throw new Error('Unable to inspect Python architecture');
    const architecture =
      target === 'darwin-arm64' ? 'arm64' : target === 'darwin-x64' ? 'x86_64' : 'x86-64';
    if (!fileResult.stdout.includes(architecture)) {
      throw new Error(
        `Python executable does not contain ${architecture}: ${fileResult.stdout.trim()}`
      );
    }
  }

  process.stdout.write(
    `Verified Oria Core Python ${identity.version} for ${target} (${artifact.treeSha256}).\n`
  );
}

const entryPath = process.argv[1];
const normalizedEntryPath = entryPath ? path.normalize(path.resolve(entryPath)) : '';
const normalizedModulePath = path.normalize(fileURLToPath(import.meta.url));
const comparablePath = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
const entryBasename = entryPath ? path.basename(entryPath) : '';
const hasExpectedEntryBasename =
  process.platform === 'win32'
    ? entryBasename.toLowerCase() === 'verify-oria-core-python.mjs'
    : entryBasename === 'verify-oria-core-python.mjs';
const isDirectRun =
  Boolean(entryPath) &&
  hasExpectedEntryBasename &&
  comparablePath(normalizedEntryPath) === comparablePath(normalizedModulePath);
if (isDirectRun) {
  verify().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
