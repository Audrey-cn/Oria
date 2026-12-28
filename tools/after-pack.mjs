import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runPythonVerification,
  withOriaCoreVerificationIsolation,
} from './oria-core-verification-isolation.mjs';
import { checkAsar } from './verify-engine-binding.mjs';
import { stageMacSpeechHelper } from './stage-macos-speech-helper.mjs';
import { verifyRpeRuntime } from './rpe-runtime.mjs';
import { sealPackagedOriaCoreSource } from './packaged-oria-core-source.mjs';
import {
  hashRuntimeTree,
  oriaCoreSourcePathEntry,
  isWindowsPeForTarget,
  packagedPythonAlias,
  pythonRuntimeExecutable,
  pythonRuntimeIdentity,
  resolvePythonArtifact,
} from './prepare-oria-core-python.mjs';

const electronBuilderArchitectures = new Map([
  [1, { name: 'x64', fileMarker: 'x86_64' }],
  [3, { name: 'arm64', fileMarker: 'arm64' }],
]);

// Our Electron build requires macOS 13+. Use the system's LZMA disk image
// encoder before dmgbuild signs the image and computes its update blockmap.
// The builder config schema predates ULMO, but dmgbuild passes it to hdiutil.
export function configureDiskImage(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const dmg = context.targets.find((target) => target.name === 'dmg');
  if (dmg?.options && !dmg.options.format) dmg.options.format = 'ULMO';
}

export async function repairPackagedNodePtyHelper(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const architecture = electronBuilderArchitectures.get(context.arch);
  if (!architecture) {
    throw new Error(`Unsupported macOS electron-builder architecture: ${context.arch}`);
  }

  const productFilename = context.packager.appInfo.productFilename;
  const helperPath = path.join(
    context.appOutDir,
    `${productFilename}.app`,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'node_modules',
    'node-pty',
    'prebuilds',
    `darwin-${architecture.name}`,
    'spawn-helper'
  );
  const current = await stat(helperPath);
  if (!current.isFile()) throw new Error(`Packaged node-pty helper is not a file: ${helperPath}`);
  await chmod(helperPath, current.mode | 0o111);
  await access(helperPath, constants.X_OK);

  const inspected = spawnSync('/usr/bin/file', [helperPath], {
    encoding: 'utf8',
    shell: false,
  });
  const output = `${inspected.stdout ?? ''}${inspected.stderr ?? ''}`.trim();
  if (
    inspected.status !== 0 ||
    !output.includes('Mach-O') ||
    !output.includes(architecture.fileMarker)
  ) {
    throw new Error(`Packaged node-pty helper is not Mach-O ${architecture.fileMarker}: ${output}`);
  }
}

function windowsPackagingTarget(context) {
  const architecture = electronBuilderArchitectures.get(context.arch);
  if (!architecture) {
    throw new Error(`Unsupported Windows electron-builder architecture: ${context.arch}`);
  }
  return `win32-${architecture.name}`;
}

export async function stageWindowsClassicLevel(context, resources) {
  if (context.electronPlatformName !== 'win32') return;
  const target = windowsPackagingTarget(context);
  const moduleRoot = path.resolve(context.packager.projectDir, 'node_modules/classic-level');
  let binding = path.join(moduleRoot, 'prebuilds', target, 'classic-level.node');
  let binary;
  try {
    binary = await readFile(binding);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // classic-level distributes x64 prebuilds; ARM64 currently needs a local build.
    binding = path.join(moduleRoot, 'build/Release/classic_level.node');
    binary = await readFile(binding);
  }
  if (!isWindowsPeForTarget(binary, target)) {
    throw new Error(`Expected a ${target} ClassicLevel binding: ${binding}`);
  }
  const destination = path.join(
    resources,
    'plugins',
    'builtin',
    'runtime',
    'node_modules',
    'classic-level',
    'prebuilds',
    target
  );
  await mkdir(destination, { recursive: true });
  await copyFile(binding, path.join(destination, path.basename(binding)));
}

export async function verifyPreparedOriaCoreRuntime(context, resources, manifest) {
  const architecture = electronBuilderArchitectures.get(context.arch);
  if (!architecture) throw new Error('Unsupported packaged runtime architecture');
  const target = `${context.electronPlatformName}-${architecture.name}`;
  const runtimeRoot = path.join(resources, 'oria-engine');
  const artifact = JSON.parse(
    await readFile(path.join(runtimeRoot, 'runtime-artifact.json'), 'utf8')
  );
  const pinned = resolvePythonArtifact(manifest.python, target);
  if (
    artifact.target !== target ||
    artifact.pythonVersion !== pinned.version ||
    artifact.distributionRelease !== pinned.distributionRelease ||
    artifact.sourceArchiveSha256 !== pinned.sha256 ||
    artifact.runtimeSourceSha256 !== manifest.oriaCore.runtimeSourceSha256 ||
    artifact.dependencyLockSha256 !== manifest.oriaCore.dependencyLockSha256 ||
    artifact.oriaCoreVersion !== manifest.oriaCore.version ||
    artifact.oriaCoreCommit !== manifest.oriaCore.commit
  ) {
    throw new Error(`${target} package requires the pinned, prepared Oria Core runtime`);
  }
  if (
    context.electronPlatformName === 'win32' &&
    !isWindowsPeForTarget(await readFile(path.join(runtimeRoot, 'python', 'python.exe')), target)
  ) {
    throw new Error(`${target} package requires the pinned, prepared Oria Core runtime`);
  }
}

async function transformPackagedPython({ pythonRoot, sitePackages, target, pythonMinor }) {
  // The copied runtime and regenerated caches have now passed both digest
  // checks. Relocate and compact only the staging tree, before sealing it.
  const host = `${process.platform}-${process.arch}`;
  const runDirectly = host === target || (host === 'darwin-arm64' && target === 'darwin-x64');
  const compiler = pythonRuntimeExecutable(
    runDirectly ? pythonRoot : path.resolve('runtime/python', host, 'python'),
    runDirectly ? target : host,
    pythonMinor
  );
  await withOriaCoreVerificationIsolation((env) => {
    const relocation = runPythonVerification(
      compiler,
      [
        '-I',
        '-B',
        '-S',
        fileURLToPath(new URL('./relocate-python-entrypoints.py', import.meta.url)),
        sitePackages,
        pythonRoot,
        target,
        pythonMinor,
      ],
      { env, timeout: 120_000, label: 'Relocate packaged Python entry points' }
    );
    console.log(relocation.stdout.trim());
    runPythonVerification(
      compiler,
      [
        '-I',
        '-B',
        '-S',
        fileURLToPath(new URL('./compact-messaging-sdks.py', import.meta.url)),
        sitePackages,
        pythonRoot,
      ],
      { env, timeout: 180_000, label: 'Compact packaged messaging SDKs' }
    );
  });
}

export async function stagePackagedPython(runtimeRoot, target, pythonVersion, transform) {
  const pythonRoot = path.join(runtimeRoot, 'python');
  const windows = target.startsWith('win32-');
  const source = path.join(pythonRoot, windows ? 'python.exe' : 'bin/python3');
  const { pythonMinor } = pythonRuntimeIdentity(pythonVersion);
  const sitePackages = path.join(
    pythonRoot,
    windows ? 'Lib' : `lib/python${pythonMinor}`,
    'site-packages'
  );
  const artifactPath = path.join(runtimeRoot, 'runtime-artifact.json');
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  // Copy the executable bytes so the OS starts a distinct process image.
  const processAlias = packagedPythonAlias(pythonRoot, target);
  // The staged tree can already have a development alias.
  await rm(processAlias, { force: true });
  await copyFile(source, processAlias, constants.COPYFILE_EXCL);
  // Isolated Python loads the package from this file even when launched outside core.
  await writeFile(
    path.join(sitePackages, 'oria_core_source.pth'),
    oriaCoreSourcePathEntry(sitePackages, runtimeRoot, 'core') + '\n'
  );
  if (transform) await transform({ pythonRoot, sitePackages, target, pythonMinor });
  artifact.treeSha256 = await hashRuntimeTree(runtimeRoot, { pythonOnly: true });
  if (artifact.bytecode) {
    artifact.bytecode.uncompiledTreeSha256 = await hashRuntimeTree(runtimeRoot, {
      pythonOnly: true,
      omitPythonBytecode: true,
    });
  }
  await writeFile(artifactPath, JSON.stringify(artifact, null, 2) + '\n');
}

export default async function afterPack(context) {
  configureDiskImage(context);
  const checked = spawnSync(process.execPath, ['tools/verify-oria-core-source.mjs'], {
    encoding: 'utf8',
    shell: false,
  });
  if (checked.status !== 0)
    throw new Error(`Oria Core source verification failed: ${checked.stderr}`);
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents/Resources'
        )
      : path.join(context.appOutDir, 'resources');
  const runtimeRoot = path.join(resources, 'oria-engine');
  const manifestContents = await readFile(path.join(runtimeRoot, 'engine-manifest.json'));
  if (!manifestContents.equals(await readFile('runtime/engine-manifest.json'))) {
    throw new Error('Packaged Oria engine manifest does not match the verified source manifest');
  }
  checkAsar(resources, manifestContents);
  const manifest = JSON.parse(manifestContents.toString('utf8'));
  const target = `${context.electronPlatformName}-${electronBuilderArchitectures.get(context.arch)?.name}`;
  const pythonVersion = resolvePythonArtifact(manifest.python, target).version;
  await verifyPreparedOriaCoreRuntime(context, resources, manifest);
  const checkedPonytail = spawnSync(
    process.execPath,
    ['tools/verify-ponytail-release.mjs', path.join(resources, 'oria-core-skills', 'ponytail')],
    { encoding: 'utf8', shell: false }
  );
  if (checkedPonytail.status !== 0)
    throw new Error(`Packaged Ponytail verification failed: ${checkedPonytail.stderr}`);
  await sealPackagedOriaCoreSource({
    sourceRoot: path.resolve('runtime/oria-engine'),
    runtimeRoot,
    filters: pkg.build.extraResources.find((resource) => resource.from === 'runtime/oria-engine')
      .filter,
    manifest,
    bytecode: { target, pythonVersion },
    bundleWhatsApp: process.env.ORIA_BUNDLE_WHATSAPP_BRIDGE === '1',
    // Validate and regenerate the pinned Python tree before changing it.
    beforeSeal: () =>
      stagePackagedPython(runtimeRoot, target, pythonVersion, transformPackagedPython),
  });
  verifyRpeRuntime(packagedPythonAlias(path.join(runtimeRoot, 'python'), target), process.env);
  if (context.electronPlatformName === 'darwin') {
    await stageMacSpeechHelper(resources, electronBuilderArchitectures.get(context.arch)?.name);
  }
  await repairPackagedNodePtyHelper(context);
  await stageWindowsClassicLevel(context, resources);
}
