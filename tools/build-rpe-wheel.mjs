#!/usr/bin/env node
// Usage: node tools/build-rpe-wheel.mjs [--source ../rpe-harness] [--output /tmp/rpe-wheels]
// Optional: --python /path/to/python (or PYTHON); RPE_HARNESS_ROOT configures the source.
import { spawnSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = {
  source: process.env.RPE_HARNESS_ROOT || path.resolve(root, '../rpe-harness'),
  output: path.resolve(root, 'dist/rpe-wheels'),
  python: process.env.PYTHON || 'python3',
};

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed (${result.status}):\n${result.stderr || result.stdout}`);
  return result.stdout;
}

// Never follow links out of the two permitted inputs, or copy build/cache debris.
const excluded = new Set(['reports', 'scripts', 'tests', '__pycache__', '.git', '.pytest_cache']);
async function checkSource(entry) {
  const stat = await lstat(entry);
  if (stat.isSymbolicLink()) throw new Error(`Source symlink is not allowed: ${entry}`);
  if (stat.isDirectory()) {
    for (const name of await readdir(entry)) {
      if (!excluded.has(name)) await checkSource(path.join(entry, name));
    }
  } else if (!stat.isFile()) throw new Error(`Unsupported source entry: ${entry}`);
}

let staging;
try {
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i].replace(/^--/, '');
    if (!process.argv[i].startsWith('--') || !Object.hasOwn(options, key) || !process.argv[i + 1])
      throw new Error('Expected --source PATH, --output PATH or --python EXECUTABLE');
    options[key] = process.argv[i + 1];
  }
  const source = path.resolve(options.source);
  const output = path.resolve(options.output);
  // Refuse modified or untracked package inputs; unrelated reports do not matter.
  const dirty = run(
    'git',
    [
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--',
      'src/rpe_harness',
      'pyproject.toml',
      'LICENSE',
    ],
    source
  );
  if (dirty.trim()) throw new Error(`RPE package inputs must be clean:\n${dirty}`);
  run(
    'git',
    ['ls-files', '--error-unmatch', 'pyproject.toml', 'src/rpe_harness/__init__.py'],
    source
  );
  for (const entry of ['pyproject.toml', 'LICENSE', 'src', 'src/rpe_harness']) {
    if ((await lstat(path.join(source, entry))).isSymbolicLink())
      throw new Error(`Source symlink is not allowed: ${entry}`);
  }
  await checkSource(path.join(source, 'src/rpe_harness'));
  staging = await mkdtemp(path.join(tmpdir(), 'oria-rpe-wheel-'));
  const inputs = path.join(staging, 'source');
  const wheels = path.join(staging, 'wheels');
  await mkdir(path.join(inputs, 'src'), { recursive: true });
  await cp(path.join(source, 'pyproject.toml'), path.join(inputs, 'pyproject.toml'));
  await cp(path.join(source, 'LICENSE'), path.join(inputs, 'LICENSE'));
  const readmePath = path.join(source, 'README.md');
  try {
    const readmeStat = await lstat(readmePath);
    if (readmeStat.isSymbolicLink())
      throw new Error(`Source symlink is not allowed: ${readmePath}`);
    if (readmeStat.isFile()) await cp(readmePath, path.join(inputs, 'README.md'));
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      // Optional README.md not present.
    } else {
      throw err;
    }
  }
  await cp(path.join(source, 'src/rpe_harness'), path.join(inputs, 'src/rpe_harness'), {
    recursive: true,
    filter: (entry) =>
      !excluded.has(path.basename(entry)) &&
      !/\.(py[co])$/.test(entry) &&
      !path.basename(entry).endsWith('.egg-info'),
  });
  // Only the isolated two-input tree is presented to the project's build backend.
  run(
    'uv',
    [
      'build',
      '--offline',
      '--no-config',
      '--no-python-downloads',
      '--python',
      options.python,
      '--wheel',
      '--out-dir',
      wheels,
      inputs,
    ],
    staging
  );
  const artifacts = (await readdir(wheels)).filter((name) => name.endsWith('.whl'));
  if (artifacts.length !== 1) throw new Error(`Expected one wheel, found ${artifacts.length}`);
  const wheel = path.join(wheels, artifacts[0]);
  const report = run(
    options.python,
    [
      '-c',
      `
import sys, zipfile
from pathlib import PurePosixPath
with zipfile.ZipFile(sys.argv[1]) as wheel:
    names = wheel.namelist()
    assert names, 'Empty wheel'
    for name in names:
        parts = PurePosixPath(name).parts
        assert not ({'reports', 'tests', 'scripts', '__pycache__'} & set(parts)), name
        assert not name.startswith('/') and '..' not in parts, name
        assert parts[0] == 'rpe_harness' or parts[0].endswith('.dist-info'), name
    assert 'rpe_harness/__init__.py' in names, 'Missing package'
    assert any(name.endswith('.dist-info/RECORD') for name in names), 'Missing wheel RECORD'
    assert any(name.endswith('/licenses/LICENSE') for name in names), 'Missing license'
    print(f'Validated slim wheel: {len(names)} entries; zero reports/tests/scripts files')
`,
      wheel,
    ],
    staging
  );
  // Publish only after inspecting the newly built archive, never an old output.
  await mkdir(output, { recursive: true });
  const destination = path.join(output, artifacts[0]);
  await cp(wheel, destination);
  console.log(`${report.trim()}\n${destination}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (staging) await rm(staging, { recursive: true, force: true });
}
