#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { availableParallelism, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { installRpeRuntime } from './rpe-runtime.mjs';
import { pruneOriaCorePython } from './prune-oria-core-python.mjs';
import { listPackagedSource } from './packaged-oria-core-source.mjs';

import { withOriaCoreVerificationIsolation } from './oria-core-verification-isolation.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(scriptDirectory, '..');

export const supportedTargets = new Set([
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'win32-arm64',
  'win32-x64',
]);
const removedPythonEnvironmentNames = [
  'PYTHONHOME',
  'PYTHONPATH',
  'PYTHONUSERBASE',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'UV_PROJECT_ENVIRONMENT',
];

// Relative exclude-newer spans and package-level false require a modern uv parser.
// A legacy parser can interpret the lock's compatibility timestamp as year 0001.
export function assertPackagingUvVersion(output) {
  const match = /^uv (\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(output.trim());
  if (!match) throw new Error('Cannot determine uv version');
  const [major, minor, patch] = match.slice(1).map(Number);
  if (major === 0 && (minor < 13 || (minor === 13 && patch < 6))) {
    throw new Error(
      'Oria Core packaging requires uv >= 0.13.6; upgrade uv before using --locked (do not bypass with --frozen)'
    );
  }
}

// Intel macOS needs the hardened-runtime ctypes fix in a newer CPython patch.
export function resolvePythonArtifact(python, target) {
  const artifact = python.artifacts[target];
  if (!artifact) throw new Error(`Runtime manifest has no Python artifact for ${target}`);
  return { version: python.version, distributionRelease: python.distributionRelease, ...artifact };
}

export function pythonRuntimeIdentity(version) {
  if (typeof version !== 'string' || !/^3\.\d+\.\d+$/.test(version)) {
    throw new Error('Python runtime version must be an exact Python 3 release');
  }
  return {
    pythonMinor: version.split('.').slice(0, 2).join('.'),
    pythonVersionTuple: version.split('.').join(', '),
  };
}

export function pythonRuntimeExecutable(pythonRoot, target, pythonMinor) {
  return path.join(
    pythonRoot,
    target.startsWith('win32-') ? 'python.exe' : `bin/python${pythonMinor}`
  );
}

export function packagedPythonAlias(pythonRoot, target) {
  return path.join(pythonRoot, target.startsWith('win32-') ? 'oria-engine.exe' : 'bin/oria-engine');
}

export function isWindowsPeForTarget(binary, target) {
  const machine = { 'win32-arm64': 0xaa64, 'win32-x64': 0x8664 }[target];
  if (!machine || binary.length < 64 || binary.toString('ascii', 0, 2) !== 'MZ') return false;
  const peOffset = binary.readUInt32LE(60);
  return (
    peOffset >= 64 &&
    peOffset + 6 <= binary.length &&
    binary.readUInt32LE(peOffset) === 0x00004550 &&
    binary.readUInt16LE(peOffset + 4) === machine
  );
}

export function oriaCoreSourcePathEntry(
  sitePackages,
  runtimeRoot,
  sourceDirectory = 'oria-engine'
) {
  return path
    .relative(sitePackages, path.join(runtimeRoot, sourceDirectory))
    .split(path.sep)
    .join('/');
}

export function sanitizePythonEnvironment(source = process.env) {
  const env = { ...source };
  for (const name of removedPythonEnvironmentNames) delete env[name];
  env.PYTHONDONTWRITEBYTECODE = '1';
  env.PYTHONNOUSERSITE = '1';
  return env;
}

function argumentValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

// Large compileall lists and JSON manifests can stall when spawnSync and
// Python wait for each other on a pipe. A completed file gives stdin a fixed EOF.
function withCommandInput(input, environment, run) {
  if (input == null) return run('ignore');
  const directory = mkdtempSync(path.join(environment.TMPDIR || tmpdir(), 'oria-core-input-'));
  try {
    const file = path.join(directory, 'stdin');
    writeFileSync(file, input, { mode: 0o600, flag: 'wx' });
    const fd = openSync(file, 'r');
    try {
      return run(fd);
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function runCommand(command, args, options = {}) {
  const environment = sanitizePythonEnvironment(options.env);
  if (options.uvProjectEnvironment) {
    environment.UV_PROJECT_ENVIRONMENT = options.uvProjectEnvironment;
  }
  const result = withCommandInput(options.input, environment, (stdin) =>
    spawnSync(command, args, {
      cwd: options.cwd ?? projectRoot,
      env: environment,
      encoding: 'utf8',
      shell: false,
      stdio: [stdin, 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    })
  );
  if (result.status !== 0) {
    const label = options.label ?? `${command} ${args.join(' ')}`;
    throw new Error(
      `${label} failed with exit code ${result.status}:\n${result.stdout ?? ''}${result.stderr ?? ''}`
    );
  }
  return result.stdout;
}

// Overrides must carry the exported lock's exact pins and hashes, otherwise
// uv's --require-hashes mode rejects upstream's range-only override entries.
export function selectLockedOverrides(requirements, overrides) {
  const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
  const names = new Set(
    overrides.map((line) => normalize(/^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)?.[1] ?? ''))
  );
  const selected = [];
  const lines = requirements.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    let block = lines[index];
    const name = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(block)?.[1];
    while (block.trimEnd().endsWith('\\') && index + 1 < lines.length) {
      block += '\n' + lines[++index];
    }
    if (!name || !names.has(normalize(name))) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*==[^\s;]+/.test(block) || !block.includes('--hash=sha256:')) {
      throw new Error(`Lock override ${name} must have an exact pin and SHA-256 hashes`);
    }
    selected.push(block);
  }
  return selected.length ? selected.join('\n') + '\n' : '';
}

// Delegate override policy to the vendored upstream implementation. Unknown or
// truncated reports fail closed; no dependency failures are globally ignored.
export function validateDependencyReport({ python, sourceRoot, report }) {
  runCommand(
    python,
    [
      '-I',
      '-B',
      '-c',
      [
        'import pathlib, runpy, sys',
        'root = pathlib.Path(sys.argv[1]).resolve()',
        "policy = runpy.run_path(str(root / 'pm/pip_check.py'))",
        "unexpected = policy['unexpected_incompatibilities'](sys.stdin.read(), root / 'uv.lock')",
        "assert unexpected == [], 'Unexpected dependency incompatibilities: ' + repr(unexpected)",
      ].join(';'),
      sourceRoot,
    ],
    { label: 'validate locked dependency overrides', input: report }
  );
}

export async function hashFile(filePath) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest('hex');
}

async function listRuntimeEntries(root, current = root) {
  const entries = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolutePath = path.join(current, entry.name);
    const relativePath = path.relative(root, absolutePath).split(path.sep).join('/');
    if (relativePath === 'runtime-artifact.json' || relativePath === 'oria-engine') continue;
    if (entry.isDirectory()) entries.push(...(await listRuntimeEntries(root, absolutePath)));
    else entries.push(relativePath);
  }
  return entries.sort();
}

async function removeGeneratedPythonCaches(root, current = root) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolutePath = path.join(current, entry.name);
    if (entry.isDirectory() && entry.name === '__pycache__') {
      await rm(absolutePath, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      await removeGeneratedPythonCaches(root, absolutePath);
    } else if (/\.py[co]$/.test(entry.name)) {
      await rm(absolutePath, { force: true });
    }
  }
}

export async function hashRuntimeTree(
  root,
  { pythonOnly = false, omitPythonBytecode = false } = {}
) {
  const digest = createHash('sha256');
  for (const relativePath of await listRuntimeEntries(root)) {
    if (pythonOnly && !relativePath.startsWith('python/')) continue;
    if (
      omitPythonBytecode &&
      relativePath.startsWith('python/') &&
      (relativePath.split('/').includes('__pycache__') || /\.py[co]$/.test(relativePath))
    )
      continue;
    const absolutePath = path.join(root, relativePath);
    const entry = await lstat(absolutePath);
    digest.update(relativePath);
    digest.update('\0');
    digest.update(entry.isSymbolicLink() ? 'symlink' : 'file');
    digest.update('\0');
    digest.update(String(Boolean(entry.mode & 0o111)));
    digest.update('\0');
    digest.update(
      entry.isSymbolicLink() ? await readlink(absolutePath) : await readFile(absolutePath)
    );
    digest.update('\0');
  }
  return digest.digest('hex');
}

// CPython appends an atomic-write suffix to .pyc paths. Even when the source
// fits MAX_PATH the cache may not. Use the same extended Windows path for
// compileall's strip prefix, input list and subsequent cache normalization.
function compilerPath(root, file = '') {
  return path.toNamespacedPath(path.resolve(root, file));
}

// compileall uses the compiler host's path separator in code objects. Normalize
// it (including nested functions) so Windows artifacts can be repackaged using
// a native compiler on another host without changing the sealed cache bytes.
export function normalizeOriaCoreBytecodePaths({
  python,
  sourceRoot,
  prefix,
  modules,
  environment,
}) {
  if (!modules.length) return;
  runCommand(
    python,
    [
      '-I',
      '-B',
      '-c',
      [
        'import importlib.util, json, marshal, pathlib, sys, types',
        'def normalize(code, filename):',
        '    return code.replace(co_filename=filename, co_consts=tuple(normalize(value, filename) if isinstance(value, types.CodeType) else value for value in code.co_consts))',
        'root = pathlib.Path(sys.argv[1])',
        'prefix = sys.argv[2]',
        'for relative in json.load(sys.stdin):',
        '    cache = pathlib.Path(importlib.util.cache_from_source(str(root / relative)))',
        '    data = cache.read_bytes()',
        '    code = normalize(marshal.loads(data[16:]), sys.intern(prefix + "/" + relative))',
        '    cache.write_bytes(data[:16] + marshal.dumps(code))',
      ].join('\n'),
      compilerPath(sourceRoot),
      prefix,
    ],
    {
      label: `normalize ${prefix} bytecode paths`,
      env: environment,
      input: JSON.stringify(modules),
    }
  );
}

// CPython caches are portable between our targets, but not Python releases.
// Never launch a foreign target binary just to compile its Python sources.
export async function compileOriaCoreBytecode({
  target,
  runtimeRoot = path.join(projectRoot, 'runtime/python', target),
  sourceRoot = path.join(projectRoot, 'runtime/oria-engine'),
  pythonVersion,
  nativeRuntimeRoot = path.join(
    projectRoot,
    'runtime/python',
    `${process.platform}-${process.arch}`
  ),
  filters,
}) {
  assertTarget(target);
  const { pythonMinor, pythonVersionTuple } = pythonRuntimeIdentity(pythonVersion);
  const nativeTarget = `${process.platform}-${process.arch}`;
  assertTarget(nativeTarget);
  const canExecuteTargetDirectly =
    target === nativeTarget || (nativeTarget === 'darwin-arm64' && target === 'darwin-x64');
  const compilerTarget = canExecuteTargetDirectly ? target : nativeTarget;
  const compilerRoot = canExecuteTargetDirectly ? runtimeRoot : nativeRuntimeRoot;
  const python = pythonRuntimeExecutable(
    path.join(compilerRoot, 'python'),
    compilerTarget,
    pythonMinor
  );
  try {
    await access(python);
  } catch {
    throw new Error(
      `Bytecode preparation requires native managed Python ${pythonVersion} for ${nativeTarget}: ${python}`
    );
  }
  if (!filters) {
    const pkg = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
    filters = pkg.build.extraResources.find(
      (resource) => resource.from === 'runtime/oria-engine'
    ).filter;
  }
  const roots = [
    { root: sourceRoot, prefix: 'oria-engine', filters },
    {
      root: path.join(runtimeRoot, 'python'),
      prefix: 'python',
      filters: ['**/*', '!**/__pycache__/**'],
    },
  ];
  for (const group of roots) {
    group.modules = (await listPackagedSource(group.root, group.filters)).filter((file) =>
      file.endsWith('.py')
    );
    for (const file of group.modules) {
      if (/[\r\n]/.test(file)) throw new Error(`Unsupported Python source filename: ${file}`);
      const cacheDirectory = path.join(group.root, path.dirname(file), '__pycache__');
      try {
        if ((await lstat(cacheDirectory)).isSymbolicLink()) {
          throw new Error(`Python cache directory must not be a symlink: ${cacheDirectory}`);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  return withOriaCoreVerificationIsolation((environment) => {
    const identity = JSON.parse(
      runCommand(
        python,
        [
          '-I',
          '-B',
          '-c',
          [
            'import json, sys',
            `assert sys.version_info[:3] == (${pythonVersionTuple}), 'Python compiler version mismatch'`,
            "assert sys.implementation.name == 'cpython', 'CPython compiler required'",
            'print(json.dumps({"cacheTag": sys.implementation.cache_tag}))',
          ].join(';'),
        ],
        { label: `verify native managed Python version ${pythonVersion}`, env: environment }
      )
    );
    for (const group of roots) {
      if (!group.modules.length) continue;
      runCommand(
        python,
        [
          '-I',
          '-B',
          '-m',
          'compileall',
          '-q',
          '-f',
          '--invalidation-mode',
          'checked-hash',
          '-s',
          compilerPath(group.root),
          '-p',
          group.prefix,
          '-i',
          '-',
        ],
        {
          label: `compile ${group.prefix} bytecode`,
          env: environment,
          input: group.modules.map((file) => compilerPath(group.root, file)).join('\n') + '\n',
        }
      );
      normalizeOriaCoreBytecodePaths({
        python,
        sourceRoot: group.root,
        prefix: group.prefix,
        modules: group.modules,
        environment,
      });
    }
    return {
      moduleCount: roots[0].modules.length,
      pythonModuleCount: roots[1].modules.length,
      cacheTag: identity.cacheTag,
    };
  });
}

// Validate immutable Python inputs before replacing derived caches. This also
// upgrades legacy cache-free artifacts without blessing unrelated changes.
export async function compileOriaCoreRuntimeBytecode(options) {
  const runtimeRoot =
    options.runtimeRoot ?? path.join(projectRoot, 'runtime/python', options.target);
  const artifactPath = path.join(runtimeRoot, 'runtime-artifact.json');
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  const uncompiledTreeSha256 = await hashRuntimeTree(runtimeRoot, {
    pythonOnly: true,
    omitPythonBytecode: true,
  });
  const expectedBase = artifact.bytecode?.uncompiledTreeSha256 ?? artifact.treeSha256;
  if (uncompiledTreeSha256 !== expectedBase)
    throw new Error('Prepared Python input tree digest mismatch before bytecode compilation');
  await removeGeneratedPythonCaches(path.join(runtimeRoot, 'python'));
  const result = await compileOriaCoreBytecode({ ...options, runtimeRoot });
  const treeSha256 = await hashRuntimeTree(runtimeRoot, { pythonOnly: true });
  if (artifact.bytecode && treeSha256 !== artifact.treeSha256) {
    throw new Error('Regenerated Python bytecode tree digest mismatch');
  }
  artifact.treeSha256 = treeSha256;
  artifact.bytecode = {
    uncompiledTreeSha256,
    cacheTag: result.cacheTag,
    invalidationMode: 'checked-hash',
  };
  await writeFile(artifactPath, JSON.stringify(artifact, null, 2) + '\n');
  return result;
}

async function downloadVerifiedArtifact({ url, sha256, cachePath }) {
  await mkdir(path.dirname(cachePath), { recursive: true });
  try {
    await access(cachePath);
    if ((await hashFile(cachePath)) === sha256) return cachePath;
    await rm(cachePath, { force: true });
  } catch {
    // A missing cache entry is downloaded below.
  }

  const temporaryPath = `${cachePath}.download-${process.pid}`;
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Python artifact download failed (${response.status} ${response.statusText})`);
  }
  await pipeline(response.body, createWriteStream(temporaryPath, { mode: 0o600 }));
  const actualSha256 = await hashFile(temporaryPath);
  if (actualSha256 !== sha256) {
    await rm(temporaryPath, { force: true });
    throw new Error(
      `Python artifact checksum mismatch: expected ${sha256}, received ${actualSha256}`
    );
  }
  await rename(temporaryPath, cachePath);
  return cachePath;
}

async function prepareDarwinX64OpenSsl({ manifest, buildRoot, cacheRoot, stagingRoot }) {
  const artifact = manifest.buildDependencies?.['darwin-x64']?.openssl;
  if (!artifact) throw new Error('Runtime manifest has no darwin-x64 OpenSSL build dependency');

  const installRoot = path.join(buildRoot, 'toolchains', `openssl-${artifact.version}-darwin-x64`);
  const markerPath = path.join(installRoot, '.newcc-build.json');
  try {
    const marker = JSON.parse(await readFile(markerPath, 'utf8'));
    if (marker.sourceSha256 === artifact.sha256) {
      await access(path.join(installRoot, 'lib/libssl.a'));
      await access(path.join(installRoot, 'lib/libcrypto.a'));
      return installRoot;
    }
  } catch {
    await rm(installRoot, { recursive: true, force: true });
  }

  const archivePath = await downloadVerifiedArtifact({
    url: artifact.url,
    sha256: artifact.sha256,
    cachePath: path.join(cacheRoot, `openssl-${artifact.version}.tar.gz`),
  });
  const sourceParent = path.join(stagingRoot, 'openssl-source');
  await mkdir(sourceParent, { recursive: true });
  runCommand('/usr/bin/tar', ['-xzf', archivePath, '-C', sourceParent], {
    label: 'extract verified OpenSSL source',
  });
  const sourceRoot = path.join(sourceParent, `openssl-${artifact.version}`);
  const temporaryInstallRoot = `${installRoot}.building-${process.pid}`;
  await rm(temporaryInstallRoot, { recursive: true, force: true });
  await mkdir(path.dirname(installRoot), { recursive: true });

  runCommand(
    './Configure',
    [
      'darwin64-x86_64-cc',
      'no-shared',
      'no-tests',
      'no-module',
      `--prefix=${temporaryInstallRoot}`,
      `--openssldir=${temporaryInstallRoot}/ssl`,
    ],
    { cwd: sourceRoot, label: 'configure x64 OpenSSL' }
  );
  runCommand('make', [`-j${Math.max(1, Math.min(availableParallelism(), 8))}`], {
    cwd: sourceRoot,
    label: 'build x64 OpenSSL',
  });
  runCommand('make', ['install_sw'], { cwd: sourceRoot, label: 'install x64 OpenSSL' });
  await writeFile(
    path.join(temporaryInstallRoot, '.newcc-build.json'),
    `${JSON.stringify(
      { version: artifact.version, sourceSha256: artifact.sha256, target: 'darwin-x64' },
      null,
      2
    )}\n`,
    'utf8'
  );
  await rm(installRoot, { recursive: true, force: true });
  await rename(temporaryInstallRoot, installRoot);
  return installRoot;
}

function assertTarget(target) {
  if (!target || !supportedTargets.has(target)) {
    throw new Error(`--target must be one of: ${[...supportedTargets].join(', ')}`);
  }
}

// The lock records PyPI artifact metadata. A user's default mirror can omit
// upload times and make uv reject otherwise valid pins under exclude-newer.
const lockIndexArgs = ['--default-index', 'https://pypi.org/simple'];
const oriaCoreRuntimeExtras = ['mcp', 'messaging', 'feishu', 'dingtalk', 'wecom'];

export function oriaCoreDependencyExportArgs({ sourceRoot, python, outputFile }) {
  return [
    'export',
    ...lockIndexArgs,
    '--project',
    sourceRoot,
    '--python',
    python,
    '--locked',
    '--no-dev',
    ...oriaCoreRuntimeExtras.flatMap((extra) => ['--extra', extra]),
    '--no-emit-project',
    '--format',
    'requirements.txt',
    '--output-file',
    outputFile,
  ];
}

export async function verifyOriaCoreLock(python = '3.14') {
  assertPackagingUvVersion(runCommand('uv', ['--version']));
  const sourceRoot = path.join(projectRoot, 'runtime/oria-engine');
  const manifest = JSON.parse(
    await readFile(path.join(projectRoot, 'runtime/engine-manifest.json'), 'utf8')
  );
  const expected = manifest.oriaCore.dependencyLockSha256;
  if ((await hashFile(path.join(sourceRoot, 'uv.lock'))) !== expected)
    throw new Error('Oria Core dependency lock digest mismatch');
  const temporary = await mkdtemp(path.join(projectRoot, '.oria-core-lock-check-'));
  try {
    runCommand(
      'uv',
      oriaCoreDependencyExportArgs({
        sourceRoot,
        python,
        outputFile: path.join(temporary, 'requirements.txt'),
      }),
      {
        label: 'verify Oria Core uv export --locked',
        uvProjectEnvironment: path.join(temporary, 'environment'),
      }
    );
    if ((await hashFile(path.join(sourceRoot, 'uv.lock'))) !== expected)
      throw new Error('uv export changed the lock');
    process.stdout.write('ORIA_CORE_LOCKED_EXPORT_OK\n');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function prepareOriaCorePython({ target, cacheDirectory }) {
  assertTarget(target);
  const manifest = JSON.parse(
    await readFile(path.join(projectRoot, 'runtime/engine-manifest.json'), 'utf8')
  );
  const artifact = resolvePythonArtifact(manifest.python, target);
  const { pythonMinor, pythonVersionTuple } = pythonRuntimeIdentity(artifact.version);

  const buildRoot = path.join(projectRoot, 'runtime/oria-core-build');
  const cacheRoot = cacheDirectory ?? path.join(buildRoot, 'downloads');
  const archiveName = `${target}-cpython-${artifact.version}-${artifact.distributionRelease}.tar.gz`;
  const archivePath = await downloadVerifiedArtifact({
    url: artifact.url,
    sha256: artifact.sha256,
    cachePath: path.join(cacheRoot, archiveName),
  });

  await mkdir(buildRoot, { recursive: true });
  const stagingRoot = await mkdtemp(path.join(buildRoot, `${target}-staging-`));
  const extractRoot = path.join(stagingRoot, 'extract');
  const runtimeRoot = path.join(stagingRoot, 'runtime');
  const requirementsPath = path.join(stagingRoot, 'requirements.txt');

  try {
    await mkdir(extractRoot, { recursive: true });
    runCommand(
      process.platform === 'win32' ? 'tar.exe' : '/usr/bin/tar',
      ['-xzf', archivePath, '-C', extractRoot],
      {
        label: 'extract python-build-standalone archive',
      }
    );
    const extractedPythonRoot = path.join(extractRoot, 'python');
    const pythonExecutable = pythonRuntimeExecutable(extractedPythonRoot, target, pythonMinor);
    await access(pythonExecutable);
    await chmod(pythonExecutable, 0o755);
    await verifyOriaCoreLock(pythonExecutable);

    runCommand(
      'uv',
      oriaCoreDependencyExportArgs({
        sourceRoot: path.join(projectRoot, 'runtime/oria-engine'),
        python: pythonExecutable,
        outputFile: requirementsPath,
      }),
      {
        label: 'uv export',
        uvProjectEnvironment: path.join(stagingRoot, 'uv-project-environment'),
      }
    );
    const dependencyBuildEnvironment = { ...process.env };
    if (target === 'darwin-x64') {
      const openSslRoot = await prepareDarwinX64OpenSsl({
        manifest,
        buildRoot,
        cacheRoot,
        stagingRoot,
      });
      dependencyBuildEnvironment.OPENSSL_DIR = openSslRoot;
      dependencyBuildEnvironment.OPENSSL_STATIC = '1';
      // python-build-standalone bakes its build-host llvm-ar path into sysconfig.
      // Point AR/RANLIB at macOS system tools so source-built wheels (e.g. brotlicffi) link cleanly.
      dependencyBuildEnvironment.AR ||= '/usr/bin/ar';
      dependencyBuildEnvironment.RANLIB ||= '/usr/bin/ranlib';
    }
    const sourceRoot = path.join(projectRoot, 'runtime/oria-engine');
    const overridesPath = path.join(stagingRoot, 'overrides.txt');
    const overrides = runCommand(
      pythonExecutable,
      [
        '-I',
        '-B',
        '-c',
        [
          'import pathlib, runpy, sys',
          'root = pathlib.Path(sys.argv[1])',
          "policy = runpy.run_path(str(root / 'pm/pip_check.py'))",
          "print('\\n'.join(policy['override_requirements'](root / 'uv.lock')))",
        ].join(';'),
        sourceRoot,
      ],
      { label: 'read locked dependency overrides' }
    );
    await writeFile(
      overridesPath,
      selectLockedOverrides(
        await readFile(requirementsPath, 'utf8'),
        overrides.trim().split('\n').filter(Boolean)
      ),
      'utf8'
    );
    runCommand(
      'uv',
      [
        'pip',
        'install',
        ...lockIndexArgs,
        '--python',
        pythonExecutable,
        '--system',
        '--strict',
        '--require-hashes',
        '--overrides',
        overridesPath,
        '--requirements',
        requirementsPath,
      ],
      {
        label: 'uv pip install locked dependencies',
        env: dependencyBuildEnvironment,
      }
    );

    installRpeRuntime(pythonExecutable, sanitizePythonEnvironment(dependencyBuildEnvironment));
    // uv's console wrapper embeds the staging interpreter's absolute path.
    // Host and MCP both invoke the module directly through the packaged alias.
    await rm(
      path.join(
        extractedPythonRoot,
        target.startsWith('win32-') ? 'Scripts/rpe-harness.exe' : 'bin/rpe-harness'
      ),
      { force: true }
    );

    const check = spawnSync(
      'uv',
      ['pip', 'check', '--no-config', '--color', 'never', '--python', pythonExecutable],
      { env: sanitizePythonEnvironment(dependencyBuildEnvironment), encoding: 'utf8', shell: false }
    );
    if (check.status !== 0) {
      if (check.status !== 1) throw new Error(`uv pip check failed with exit code ${check.status}`);
      validateDependencyReport({
        python: pythonExecutable,
        sourceRoot,
        report: `${check.stdout ?? ''}\n${check.stderr ?? ''}`,
      });
    }

    const sitePackages = runCommand(
      pythonExecutable,
      ['-I', '-B', '-c', "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
      { label: 'resolve standalone Python site-packages' }
    ).trim();
    if (!path.resolve(sitePackages).startsWith(path.resolve(extractedPythonRoot))) {
      throw new Error(`Standalone site-packages escaped the extracted runtime: ${sitePackages}`);
    }
    await writeFile(
      path.join(sitePackages, 'oria_core_source.pth'),
      oriaCoreSourcePathEntry(sitePackages, extractRoot) + '\n',
      'utf8'
    );

    await mkdir(runtimeRoot, { recursive: true });
    await rename(extractedPythonRoot, path.join(runtimeRoot, 'python'));
    await symlink(
      path.join(projectRoot, 'runtime/oria-engine'),
      path.join(runtimeRoot, 'oria-engine'),
      process.platform === 'win32' ? 'junction' : undefined
    );
    const pruning = await pruneOriaCorePython(path.join(runtimeRoot, 'python'));
    process.stdout.write(`Python debug symbols removed: ${pruning.removedDebugBytes} bytes.\n`);
    const stagedPythonRoot = path.join(runtimeRoot, 'python');
    const stagedPythonExecutable = pythonRuntimeExecutable(stagedPythonRoot, target, pythonMinor);
    const processAlias = packagedPythonAlias(stagedPythonRoot, target);
    // A separate executable image makes the OS report the Oria Engine process name.
    await copyFile(stagedPythonExecutable, processAlias);
    await withOriaCoreVerificationIsolation((environment) =>
      runCommand(
        processAlias,
        [
          '-I',
          '-B',
          '-c',
          `import sys, oria_core_cli, tui_gateway.entry; assert sys.version_info[:3] == (${pythonVersionTuple}); print('bundled-oria-core-ok')`,
        ],
        { label: 'verify bundled Oria Core import', env: environment }
      )
    );

    await removeGeneratedPythonCaches(path.join(runtimeRoot, 'python'));
    const uncompiledTreeSha256 = await hashRuntimeTree(runtimeRoot, { pythonOnly: true });
    const bytecode = await compileOriaCoreBytecode({
      target,
      runtimeRoot,
      sourceRoot,
      pythonVersion: artifact.version,
    });
    process.stdout.write(
      `Compiled Oria Core bytecode for ${bytecode.moduleCount} source and ${bytecode.pythonModuleCount} Python modules.\n`
    );
    const treeSha256 = await hashRuntimeTree(runtimeRoot);
    await writeFile(
      path.join(runtimeRoot, 'runtime-artifact.json'),
      `${JSON.stringify(
        {
          schemaVersion: 2,
          target,
          pythonVersion: artifact.version,
          distributionRelease: artifact.distributionRelease,
          sourceArchiveSha256: artifact.sha256,
          oriaCoreVersion: manifest.oriaCore.version,
          oriaCoreCommit: manifest.oriaCore.commit,
          upstreamSourceSha256: manifest.oriaCore.upstreamSourceSha256,
          runtimeSourceSha256: manifest.oriaCore.runtimeSourceSha256,
          dependencyLockSha256: manifest.oriaCore.dependencyLockSha256,
          treeSha256,
          bytecode: {
            uncompiledTreeSha256,
            cacheTag: bytecode.cacheTag,
            invalidationMode: 'checked-hash',
          },
          builtAt: new Date().toISOString(),
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    const targetRoot = path.join(projectRoot, 'runtime/python', target);
    await rm(targetRoot, { recursive: true, force: true });
    await mkdir(path.dirname(targetRoot), { recursive: true });
    await rm(path.join(runtimeRoot, 'oria-engine'), { force: true });
    await rename(runtimeRoot, targetRoot);
    if (process.platform === 'win32') {
      await symlink(sourceRoot, path.join(targetRoot, 'oria-engine'), 'junction');
    } else {
      await symlink('../../oria-engine', path.join(targetRoot, 'oria-engine'));
    }
    process.stdout.write(`Prepared Oria Core Python ${artifact.version} for ${target}.\n`);
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--verify-lock')) return verifyOriaCoreLock();
  const target = argumentValue(argv, '--target');
  if (argv.includes('--compile-bytecode-only')) {
    const manifest = JSON.parse(
      await readFile(path.join(projectRoot, 'runtime/engine-manifest.json'), 'utf8')
    );
    const result = await compileOriaCoreRuntimeBytecode({
      target,
      pythonVersion: resolvePythonArtifact(manifest.python, target).version,
    });
    process.stdout.write(
      `Compiled Oria Core bytecode for ${result.moduleCount} source and ${result.pythonModuleCount} Python modules (${result.cacheTag}).\n`
    );
    return;
  }
  const cacheDirectory = argumentValue(argv, '--cache-dir');
  await prepareOriaCorePython({ target, cacheDirectory });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
