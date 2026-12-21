import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runPythonVerification } from './oria-core-verification-isolation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wheels = path.join(root, 'runtime/rpe-wheels');
const lock = path.join(wheels, 'requirements.txt');

const runtimePackages = ['cloudpickle', 'et-xmlfile', 'openpyxl', 'rpe-harness'];
const exactPin = /^([a-z-]+)==([^\s]+) --hash=sha256:[a-f0-9]{64}$/;
const stableVersion = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
// Match the canonical RPE version grammar accepted by the component catalog.
const rpeVersion = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})(?:rc[1-9]\d{0,5})?$/;

function readRuntimePins() {
  const pins = new Map();
  for (const line of readFileSync(lock, 'utf8').trim().split(/\r?\n/)) {
    const pin = exactPin.exec(line);
    if (!pin) throw new Error('Invalid RPE runtime lock');
    const [, name, version] = pin;
    const versionPattern = name === 'rpe-harness' ? rpeVersion : stableVersion;
    if (!runtimePackages.includes(name) || pins.has(name) || !versionPattern.test(version)) {
      throw new Error('Invalid RPE runtime lock');
    }
    pins.set(name, version);
  }
  if (pins.size !== runtimePackages.length) throw new Error('Invalid RPE runtime lock');
  return Object.fromEntries(pins);
}

// Only called on the private staging interpreter, before runtime tree sealing.
export function installRpeRuntime(python, env) {
  readRuntimePins();
  const result = spawnSync(
    'uv',
    [
      'pip',
      'install',
      '--python',
      python,
      '--offline',
      '--no-python-downloads',
      '--no-config',
      '--no-index',
      '--no-cache',
      '--no-build',
      '--require-hashes',
      '--find-links',
      wheels,
      '--requirements',
      lock,
    ],
    { env, encoding: 'utf8', shell: false, timeout: 60_000 }
  );
  if (result.status !== 0)
    throw new Error('Offline RPE installation failed: ' + (result.error || result.stderr));
  verifyRpeRuntime(python, env);
}

export function verifyRpeRuntime(python, env) {
  const pins = readRuntimePins();
  runPythonVerification(
    python,
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      '-c',
      [
        'import json, sys, pathlib, importlib.metadata as metadata',
        'if not sys.flags.utf8_mode: sys.exit("RPE requires Python UTF-8 mode")',
        'import cloudpickle, openpyxl, et_xmlfile, rpe_harness, rpe_harness.mcp_server',
        'pins = json.loads(sys.argv[1])',
        'for module in (cloudpickle, openpyxl, et_xmlfile, rpe_harness):',
        '    name = module.__name__.replace("_", "-")',
        '    if not pathlib.Path(module.__file__).resolve().is_relative_to(pathlib.Path(sys.prefix).resolve()) or metadata.version(name) != pins[name]:',
        '        sys.exit("Unexpected RPE package origin or version: " + name)',
      ].join('\n'),
      JSON.stringify(pins),
    ],
    // A first import on Intel macOS can spend over 20 seconds in OS file scanning.
    { env, label: 'RPE runtime check', timeout: 60_000 }
  );
}

// Exercise the actual TypeScript Host bridge + MCP transport against the
// installed tree, never a development checkout or a Python from PATH.
export function verifyRpeDelivery(python, env) {
  verifyRpeRuntime(python, env);
  const version = readRuntimePins()['rpe-harness'];
  const pin = readFileSync(lock, 'utf8')
    .split(/\r?\n/)
    .find((line) => line.startsWith('rpe-harness=='));
  runPythonVerification(
    python,
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      path.join(root, 'tools/rpe-preflight/verify-wheel-origin.py'),
      path.join(wheels, 'rpe_harness-' + version + '-py3-none-any.whl'),
      pin.split(' --hash=sha256:')[1],
      version,
    ],
    { env, label: 'Installed RPE wheel verification', timeout: 60_000 }
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--no-cache',
      'tests/unit/rpe-delivery.test.ts',
    ],
    {
      cwd: root,
      env: { ...env, ORIA_VERIFY_RPE_PYTHON: python },
      encoding: 'utf8',
      shell: false,
      timeout: 90_000,
    }
  );
  if (result.status !== 0)
    throw new Error(
      'RPE delivery verification failed: ' + (result.error || result.stdout + result.stderr)
    );
  process.stdout.write(result.stdout);
}
