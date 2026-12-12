import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import runtimeManifest from '../../runtime/engine-manifest.json';
import {
  compileOriaCoreBytecode,
  compileOriaCoreRuntimeBytecode,
  hashRuntimeTree,
  normalizeOriaCoreBytecodePaths,
  resolvePythonArtifact,
} from '../../tools/prepare-oria-core-python.mjs';

const nativeTarget = `${process.platform}-${process.arch}`;
const managedPython = path.resolve(
  'runtime/python',
  nativeTarget,
  'python',
  process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
);
const foreignTarget = process.platform === 'linux' ? 'darwin-arm64' : 'linux-x64';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-bytecode-'));
  const sourceRoot = path.join(root, 'source');
  const runtimeRoot = path.join(root, 'runtime');
  const python = path.join(
    runtimeRoot,
    'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
  );
  await mkdir(sourceRoot, { recursive: true });
  await mkdir(path.dirname(python), { recursive: true });
  await symlink(managedPython, python, process.platform === 'win32' ? 'file' : undefined);
  await mkdir(path.join(sourceRoot, 'tests'));
  await writeFile(path.join(sourceRoot, 'main.py'), 'answer = 41\n');
  await writeFile(path.join(sourceRoot, 'tests', 'invalid.py'), 'invalid syntax !\n');
  return {
    root,
    sourceRoot,
    runtimeRoot,
    pyc: path.join(sourceRoot, '__pycache__', 'main.cpython-314.pyc'),
    options: {
      target: nativeTarget,
      sourceRoot,
      runtimeRoot,
      pythonVersion: resolvePythonArtifact(runtimeManifest.python, nativeTarget).version,
      filters: ['**/*', '!tests/**', '!**/__pycache__/**', '!**/*.pyc'],
    },
  };
}

describe.skipIf(!existsSync(managedPython))('Oria Core source bytecode preparation', () => {
  it.skipIf(process.platform === 'win32')(
    'provides a finite large manifest without waiting for pipe EOF and cleans up on failure',
    async () => {
      const value = await fixture();
      try {
        const scratch = path.join(value.root, 'scratch');
        await mkdir(scratch);
        const probe = path.join(value.root, 'probe');
        await writeFile(
          probe,
          `#!/bin/sh
exec "$TEST_PYTHON" -I -B -c '
import json, os, sys
assert sys.stdin.seekable(), "manifest still depends on a live pipe"
assert json.load(sys.stdin) == ["包/" + "a" * 80 + ".py"] * 18000
sys.exit(int(os.environ["TEST_EXIT"]))
'`,
          { mode: 0o700 }
        );
        const run = (exit: number) =>
          normalizeOriaCoreBytecodePaths({
            python: probe,
            sourceRoot: value.sourceRoot,
            prefix: 'python',
            modules: Array(18_000).fill(`包/${'a'.repeat(80)}.py`),
            environment: {
              ...process.env,
              TMPDIR: scratch,
              TEST_PYTHON: managedPython,
              TEST_EXIT: String(exit),
            },
          });
        run(0);
        expect(await readdir(scratch)).toEqual([]);
        expect(() => run(23)).toThrow('normalize python bytecode paths failed with exit code 23');
        expect(await readdir(scratch)).toEqual([]);
      } finally {
        await rm(value.root, { recursive: true, force: true });
      }
    }
  );

  it('compiles packaged modules without importing them or changing the prepared Python digest', async () => {
    const value = await fixture();
    try {
      const marker = path.join(value.root, 'module-executed');
      await writeFile(
        path.join(value.sourceRoot, 'main.py'),
        `from pathlib import Path\nPath(${JSON.stringify(marker)}).touch()\nanswer = 41\n`
      );
      const originalDigest = await hashRuntimeTree(value.runtimeRoot);
      await compileOriaCoreBytecode(value.options);
      const bytecode = await readFile(value.pyc);
      expect(bytecode.readUInt32LE(4)).toBe(3); // PEP 552 checked-hash cache.
      await expect(access(marker)).rejects.toThrow();
      await expect(access(path.join(value.sourceRoot, 'tests', '__pycache__'))).rejects.toThrow();
      expect(await hashRuntimeTree(value.runtimeRoot)).toBe(originalDigest);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('compiles and normalizes caches in deep staging directories without embedding the build path', async () => {
    const value = await fixture();
    try {
      const deepRoot = path.join(value.root, ...Array(8).fill('nested-build-directory-1234567890'));
      await mkdir(deepRoot, { recursive: true });
      await copyFile(path.join(value.sourceRoot, 'main.py'), path.join(deepRoot, 'main.py'));
      const deepCache = path.join(deepRoot, '__pycache__', path.basename(value.pyc));
      expect(deepCache.length).toBeGreaterThan(260);
      await compileOriaCoreBytecode(value.options);
      await compileOriaCoreBytecode({ ...value.options, sourceRoot: deepRoot });
      expect(await readFile(deepCache)).toEqual(await readFile(value.pyc));
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('produces identical caches across build paths and mtimes and rejects stale source contents', async () => {
    const first = await fixture();
    const second = await fixture();
    try {
      await utimes(path.join(second.sourceRoot, 'main.py'), 1, 1);
      await compileOriaCoreBytecode(first.options);
      await compileOriaCoreBytecode(second.options);
      expect(await readFile(first.pyc)).toEqual(await readFile(second.pyc));
      const inspect = spawnSync(
        managedPython,
        [
          '-I',
          '-B',
          '-c',
          'import marshal, pathlib, sys; print(marshal.loads(pathlib.Path(sys.argv[1]).read_bytes()[16:]).co_filename)',
          first.pyc,
        ],
        { encoding: 'utf8' }
      );
      expect(inspect.status, inspect.stderr).toBe(0);
      expect(inspect.stdout.trim()).toBe('oria-engine/main.py');
      await writeFile(path.join(first.sourceRoot, 'main.py'), 'answer = 42\n');
      const imported = spawnSync(
        managedPython,
        [
          '-I',
          '-B',
          '-c',
          'import importlib.util, sys; spec = importlib.util.spec_from_file_location("main", sys.argv[1]); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); print(module.answer)',
          path.join(first.sourceRoot, 'main.py'),
        ],
        { encoding: 'utf8' }
      );
      expect(imported.status, imported.stderr).toBe(0);
      expect(imported.stdout.trim()).toBe('42');
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  });

  it('fails before writing caches when the managed compiler version mismatches the target', async () => {
    const value = await fixture();
    try {
      await expect(
        compileOriaCoreBytecode({ ...value.options, pythonVersion: '3.14.8' })
      ).rejects.toThrow(/Python.*version|version.*Python/i);
      await expect(access(path.join(value.sourceRoot, '__pycache__'))).rejects.toThrow();
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('uses a native managed compiler for foreign targets without running their binaries', async () => {
    const value = await fixture();
    try {
      const foreignRuntime = path.join(value.root, 'foreign');
      const foreignPython = path.join(foreignRuntime, 'python', 'bin/python3.14');
      const marker = path.join(value.root, 'foreign-executed');
      await mkdir(path.dirname(foreignPython), { recursive: true });
      await writeFile(foreignPython, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
      await chmod(foreignPython, 0o755);
      await compileOriaCoreBytecode({
        ...value.options,
        target: foreignTarget,
        runtimeRoot: foreignRuntime,
        nativeRuntimeRoot: value.runtimeRoot,
      });
      await access(value.pyc);
      await expect(access(marker)).rejects.toThrow();
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('fails clearly when cross preparation has no matching native managed compiler', async () => {
    const value = await fixture();
    try {
      await expect(
        compileOriaCoreBytecode({
          ...value.options,
          target: foreignTarget,
          nativeRuntimeRoot: path.join(value.root, 'missing-native-runtime'),
        })
      ).rejects.toThrow(/native managed Python.*3\.14\.9/i);
      await expect(access(value.pyc)).rejects.toThrow();
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('rejects a syntax error in a module selected for packaging', async () => {
    const value = await fixture();
    try {
      await writeFile(path.join(value.sourceRoot, 'main.py'), 'invalid syntax !\n');
      await expect(compileOriaCoreBytecode(value.options)).rejects.toThrow(/compile.*bytecode/i);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('bakes filtered package caches before sealing and detects later bytecode tampering', async () => {
    const value = await fixture();
    try {
      const { sealPackagedOriaCoreSource, verifyPackagedOriaCoreSource } =
        await import('../../tools/packaged-oria-core-source.mjs');
      const packagedSource = path.join(value.runtimeRoot, 'core');
      await mkdir(packagedSource);
      await copyFile(path.join(value.sourceRoot, 'main.py'), path.join(packagedSource, 'main.py'));
      const manifest = {
        oriaCore: { runtimeSourceSha256: 'audited-source' },
      };
      await writeFile(
        path.join(value.runtimeRoot, 'runtime-artifact.json'),
        JSON.stringify({
          treeSha256: await hashRuntimeTree(value.runtimeRoot, { pythonOnly: true }),
        })
      );
      await sealPackagedOriaCoreSource({
        sourceRoot: value.sourceRoot,
        runtimeRoot: value.runtimeRoot,
        filters: value.options.filters,
        manifest,
        bytecode: { target: nativeTarget, pythonVersion: value.options.pythonVersion },
      });
      const packagedCache = path.join(packagedSource, '__pycache__', 'main.cpython-314.pyc');
      await access(packagedCache);
      await verifyPackagedOriaCoreSource(value.runtimeRoot, manifest);
      const artifact = JSON.parse(
        await readFile(path.join(value.runtimeRoot, 'source-artifact.json'), 'utf8')
      );
      expect(artifact.fileCount).toBe(2);
      await writeFile(packagedCache, 'tampered');
      await expect(verifyPackagedOriaCoreSource(value.runtimeRoot, manifest)).rejects.toThrow(
        /digest/
      );
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('seals Python library caches and regenerates the same artifact after packaging removes them', async () => {
    const prepared = await fixture();
    const packaged = await fixture();
    try {
      for (const value of [prepared, packaged]) {
        await mkdir(path.join(value.runtimeRoot, 'python', 'lib'), { recursive: true });
        await writeFile(
          path.join(value.runtimeRoot, 'python', 'lib', 'payload.py'),
          'answer = 7\n'
        );
      }
      const baseDigest = await hashRuntimeTree(prepared.runtimeRoot);
      await writeFile(
        path.join(prepared.runtimeRoot, 'runtime-artifact.json'),
        JSON.stringify({ treeSha256: baseDigest })
      );
      await compileOriaCoreRuntimeBytecode(prepared.options);
      const receipt = JSON.parse(
        await readFile(path.join(prepared.runtimeRoot, 'runtime-artifact.json'), 'utf8')
      );
      expect(receipt.treeSha256).not.toBe(baseDigest);
      expect(receipt.treeSha256).toBe(await hashRuntimeTree(prepared.runtimeRoot));
      expect(receipt.bytecode.uncompiledTreeSha256).toBe(baseDigest);
      await writeFile(
        path.join(packaged.runtimeRoot, 'runtime-artifact.json'),
        JSON.stringify(receipt)
      );
      await compileOriaCoreRuntimeBytecode(packaged.options);
      expect(await hashRuntimeTree(packaged.runtimeRoot)).toBe(receipt.treeSha256);
      const cache = path.join(
        packaged.runtimeRoot,
        'python',
        'lib',
        '__pycache__',
        'payload.cpython-314.pyc'
      );
      const inspected = spawnSync(
        managedPython,
        [
          '-I',
          '-B',
          '-c',
          'import marshal, pathlib, sys; print(marshal.loads(pathlib.Path(sys.argv[1]).read_bytes()[16:]).co_filename)',
          cache,
        ],
        { encoding: 'utf8' }
      );
      expect(inspected.status, inspected.stderr).toBe(0);
      expect(inspected.stdout.trim()).toBe('python/lib/payload.py');
    } finally {
      await rm(prepared.root, { recursive: true, force: true });
      await rm(packaged.root, { recursive: true, force: true });
    }
  });

  it('rejects modified Python inputs before regenerating or blessing bytecode', async () => {
    const value = await fixture();
    try {
      const originalArtifact = JSON.stringify({
        treeSha256: await hashRuntimeTree(value.runtimeRoot),
      });
      await writeFile(path.join(value.runtimeRoot, 'runtime-artifact.json'), originalArtifact);
      await writeFile(path.join(value.runtimeRoot, 'python', 'tampered.py'), 'answer = 99\n');
      await expect(compileOriaCoreRuntimeBytecode(value.options)).rejects.toThrow(
        /Python.*digest|digest.*Python/i
      );
      expect(await readFile(path.join(value.runtimeRoot, 'runtime-artifact.json'), 'utf8')).toBe(
        originalArtifact
      );
      await expect(access(path.join(value.runtimeRoot, 'python', '__pycache__'))).rejects.toThrow();
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it('normalizes Windows-style code filenames including nested functions for cross-host regeneration', async () => {
    const value = await fixture();
    try {
      await writeFile(path.join(value.sourceRoot, 'main.py'), 'def nested():\n    return 7\n');
      const compiled = spawnSync(
        managedPython,
        [
          '-I',
          '-B',
          '-c',
          'import py_compile, sys; py_compile.compile(sys.argv[1], dfile="oria-engine\\\\main.py", invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH, doraise=True)',
          path.join(value.sourceRoot, 'main.py'),
        ],
        { encoding: 'utf8' }
      );
      expect(compiled.status, compiled.stderr).toBe(0);
      await normalizeOriaCoreBytecodePaths({
        python: managedPython,
        sourceRoot: value.sourceRoot,
        prefix: 'oria-engine',
        modules: ['main.py'],
      });
      const inspected = spawnSync(
        managedPython,
        [
          '-I',
          '-B',
          '-c',
          'import marshal, pathlib, sys, types; code = marshal.loads(pathlib.Path(sys.argv[1]).read_bytes()[16:]); print(code.co_filename); print(next(value for value in code.co_consts if isinstance(value, types.CodeType)).co_filename)',
          value.pyc,
        ],
        { encoding: 'utf8' }
      );
      expect(inspected.status, inspected.stderr).toBe(0);
      expect(inspected.stdout.trim().split('\n')).toEqual([
        'oria-engine/main.py',
        'oria-engine/main.py',
      ]);
      const normalized = await readFile(value.pyc);
      await compileOriaCoreBytecode(value.options);
      expect(await readFile(value.pyc)).toEqual(normalized);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });
});
