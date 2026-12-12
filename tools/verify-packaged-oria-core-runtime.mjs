#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { verifyRpeDelivery } from './rpe-runtime.mjs';
import { hashBuffer } from './import-oria-core-runtime.mjs';
import { verifyPackagedOriaCoreSource } from './packaged-oria-core-source.mjs';
import {
  hashRuntimeTree,
  isWindowsPeForTarget,
  packagedPythonAlias,
  resolvePythonArtifact,
  sanitizePythonEnvironment,
  supportedTargets,
} from './prepare-oria-core-python.mjs';
import {
  runPythonVerification,
  withOriaCoreVerificationIsolation,
} from './oria-core-verification-isolation.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function defaultPackagedOriaCoreApp(target, root = projectRoot) {
  const directories = {
    'darwin-arm64': 'mac-arm64/Oria.app',
    'darwin-x64': 'mac/Oria.app',
    'linux-x64': 'linux-unpacked',
    'win32-arm64': 'win-arm64-unpacked',
    // electron-builder omits the architecture suffix for its default x64 target.
    'win32-x64': 'win-unpacked',
  };
  if (!supportedTargets.has(target))
    throw new Error(`Unsupported Oria Core package target: ${target}`);
  return path.join(root, 'release', directories[target]);
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch: expected ${expected}, received ${actual}`);
  }
}

async function verifyGateway({ pythonExecutable, sourceRoot, env, timeoutMs }) {
  const child = spawn(pythonExecutable, ['-I', '-B', '-m', 'tui_gateway.entry'], {
    cwd: sourceRoot,
    env,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let ready = false;
  let listResponse = false;

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(
          `Packaged Oria Core Gateway timed out after ${timeoutMs} ms (ready=${ready}, list=${listResponse}):\n${stderr.slice(-16_384)}`
        )
      );
    }, timeoutMs);
    const acceptLines = () => {
      let newline;
      while ((newline = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        if (frame.method === 'event' && frame.params?.type === 'gateway.ready' && !ready) {
          ready = true;
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: 'verify-list', method: 'session.list', params: {} })}\n`
          );
        }
        if (frame.id === 'verify-list') {
          if (!Array.isArray(frame.result?.sessions)) {
            clearTimeout(timeout);
            child.kill('SIGKILL');
            reject(new Error('Packaged Oria Core session.list returned an invalid result.'));
            return;
          }
          listResponse = true;
          child.stdin.end();
        }
      }
    };
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      acceptLines();
    });
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-64 * 1024);
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      if (!ready || !listResponse || code !== 0) {
        reject(
          new Error(
            `Packaged Oria Core Gateway verification failed (ready=${ready}, list=${listResponse}, exit=${code}):\n${stderr}`
          )
        );
      } else {
        resolve();
      }
    });
  });
}

async function verify() {
  const timeoutMs = Number(argumentValue('--gateway-timeout-ms') ?? 30_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) {
    throw new Error('--gateway-timeout-ms must be an integer between 1 and 120000.');
  }
  const target = argumentValue('--target') ?? `${process.platform}-${process.arch}`;
  if (!supportedTargets.has(target)) {
    throw new Error(`--target must be one of: ${[...supportedTargets].join(', ')}`);
  }
  const appPath = path.resolve(argumentValue('--app') ?? defaultPackagedOriaCoreApp(target));
  const runtimeRoot = target.startsWith('darwin-')
    ? path.join(appPath, 'Contents/Resources/oria-engine')
    : path.join(appPath, 'resources/oria-engine');
  const sourceRoot = path.join(runtimeRoot, 'core');
  const pythonRoot = path.join(runtimeRoot, 'python');
  const pythonExecutable = packagedPythonAlias(pythonRoot, target);
  const manifest = JSON.parse(
    await readFile(path.join(runtimeRoot, 'engine-manifest.json'), 'utf8')
  );
  const artifact = JSON.parse(
    await readFile(path.join(runtimeRoot, 'runtime-artifact.json'), 'utf8')
  );

  const localizations = JSON.parse(
    await readFile(path.join(runtimeRoot, 'engine-localizations.json'), 'utf8')
  );

  await access(pythonExecutable, constants.X_OK);
  assertEqual(localizations.baseCommit, manifest.oriaCore.commit, 'localization base commit');
  assertEqual(manifest.schemaVersion, 2, 'runtime manifest schema');
  assertEqual(artifact.schemaVersion, 2, 'runtime artifact schema');
  assertEqual(artifact.target, target, 'runtime architecture');
  const pinnedPython = resolvePythonArtifact(manifest.python, target);
  assertEqual(artifact.pythonVersion, pinnedPython.version, 'bundled Python version');
  assertEqual(
    artifact.distributionRelease,
    pinnedPython.distributionRelease,
    'bundled Python release'
  );
  assertEqual(artifact.sourceArchiveSha256, pinnedPython.sha256, 'bundled Python archive digest');
  assertEqual(artifact.oriaCoreVersion, manifest.oriaCore.version, 'Oria Core version');
  assertEqual(artifact.oriaCoreCommit, manifest.oriaCore.commit, 'Oria Core commit');
  assertEqual(
    artifact.upstreamSourceSha256,
    manifest.oriaCore.upstreamSourceSha256,
    'upstream source digest'
  );
  assertEqual(
    artifact.runtimeSourceSha256,
    manifest.oriaCore.runtimeSourceSha256,
    'runtime source digest'
  );
  assertEqual(
    artifact.dependencyLockSha256,
    manifest.oriaCore.dependencyLockSha256,
    'runtime dependency lock digest'
  );

  await verifyPackagedOriaCoreSource(runtimeRoot, manifest);
  assertEqual(
    createHash('sha256')
      .update(await readFile(path.join(sourceRoot, 'uv.lock')))
      .digest('hex'),
    manifest.oriaCore.dependencyLockSha256,
    'packaged uv.lock digest'
  );
  assertEqual(
    await hashRuntimeTree(runtimeRoot, { pythonOnly: true }),
    artifact.treeSha256,
    'packaged Python tree digest'
  );
  assertEqual(
    hashBuffer(await readFile(path.join(runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'))),
    hashBuffer(await readFile(path.join(sourceRoot, 'LICENSE'))),
    'packaged upstream license'
  );

  await withOriaCoreVerificationIsolation(async (isolatedEnvironment) => {
    const env = sanitizePythonEnvironment(isolatedEnvironment);
    if (target === 'darwin-x64') {
      runPythonVerification(
        pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          [
            'import ctypes',
            "absolute = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_int)(('abs', ctypes.CDLL(None)))",
            'assert absolute(-42) == 42',
          ].join('\n'),
        ],
        { cwd: sourceRoot, env, label: 'Signed Intel Python native ctypes call' }
      );
    }
    const importResult = runPythonVerification(
      pythonExecutable,
      [
        '-I',
        '-B',
        '-c',
        'import ctypes, oria_core_cli, tui_gateway.entry; print("packaged-oria-core-ok")',
      ],
      { cwd: sourceRoot, env, label: 'Packaged Oria Core import' }
    );
    const importOutput = `${importResult.stdout}${importResult.stderr}`;
    if (!importOutput.includes('packaged-oria-core-ok')) {
      throw new Error(`Packaged Oria Core import failed:\n${importOutput}`);
    }
    runPythonVerification(
      pythonExecutable,
      [
        '-I',
        '-B',
        '-c',
        [
          'from zipimport import zipimporter',
          'from importlib.metadata import version',
          'from lark_oapi.api.im.v1 import CreateMessageRequest',
          'import lark_oapi.ws.client, lark_oapi.channel',
          'import alibabacloud_dingtalk.robot_1_0.client as robot',
          'assert CreateMessageRequest.builder() and robot.Client',
          'assert version("lark-oapi") and version("alibabacloud-dingtalk")',
          'for module in (lark_oapi.ws.client, robot):',
          '    assert isinstance(module.__loader__, zipimporter) and module.__file__.endswith(".pyc")',
        ].join('\n'),
      ],
      { cwd: sourceRoot, env, timeout: 120_000, label: 'Packaged messaging SDKs' }
    );
    const versionResult = runPythonVerification(
      pythonExecutable,
      [
        '-I',
        '-B',
        '-c',
        'import json, sys, oria_core_cli; print(json.dumps([sys.version.split()[0], oria_core_cli.__version__]))',
      ],
      { cwd: sourceRoot, env, label: 'Packaged Oria Core version probe' }
    );
    const [observedPythonVersion, observedVersion] = JSON.parse(versionResult.stdout.trim());
    assertEqual(observedPythonVersion, pinnedPython.version, 'running packaged Python version');
    assertEqual(observedVersion, manifest.oriaCore.version, 'packaged Oria Core runtime version');
    verifyRpeDelivery(pythonExecutable, env);
    await verifyGateway({ pythonExecutable, sourceRoot, env, timeoutMs });
  });
  if (target.startsWith('win32-')) {
    if (!isWindowsPeForTarget(await readFile(pythonExecutable), target)) {
      throw new Error(`Packaged Python is not a ${target} executable`);
    }
  } else {
    const architecture =
      target === 'darwin-arm64' ? 'arm64' : target === 'linux-x64' ? 'x86-64' : 'x86_64';
    const fileResult = spawnSync('/usr/bin/file', [pythonExecutable], { encoding: 'utf8' });
    if (fileResult.status !== 0 || !fileResult.stdout.includes(architecture)) {
      throw new Error(`Packaged Python is not ${architecture}: ${fileResult.stdout}`);
    }
  }
  process.stdout.write(
    `Verified packaged Oria Core ${manifest.oriaCore.version} (${manifest.oriaCore.commit}) for ${target} at ${appPath}.\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  verify().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
