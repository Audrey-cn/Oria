import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';

it('removes build-only static archives and caches while preserving modules and licenses', async () => {
  const { pruneOriaCorePython } = await import('../../tools/prune-oria-core-python.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-prune-'));
  try {
    await mkdir(path.join(root, 'lib', '__pycache__'), { recursive: true });
    await writeFile(path.join(root, 'lib', '__pycache__', 'x.pyc'), 'cache');
    await writeFile(path.join(root, 'lib', 'libpython.a'), 'archive');
    await writeFile(path.join(root, 'lib', 'module.py'), 'runtime');
    await writeFile(path.join(root, 'lib', 'LICENSE'), 'license');
    await pruneOriaCorePython(root);
    await expect(access(path.join(root, 'lib', 'libpython.a'))).rejects.toThrow();
    await expect(access(path.join(root, 'lib', '__pycache__'))).rejects.toThrow();
    expect(await readFile(path.join(root, 'lib', 'module.py'), 'utf8')).toBe('runtime');
    expect(await readFile(path.join(root, 'lib', 'LICENSE'), 'utf8')).toBe('license');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'darwin')(
  'keeps a stripped signed Mach-O executable runnable on macOS',
  async () => {
    const { copyFile } = await import('node:fs/promises');
    const { spawnSync } = await import('node:child_process');
    const { pruneOriaCorePython } = await import('../../tools/prune-oria-core-python.mjs');
    const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-prune-native-'));
    try {
      const binary = path.join(root, 'true');
      await copyFile('/usr/bin/true', binary);
      await pruneOriaCorePython(root);
      expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', binary]).status).toBe(0);
      expect(spawnSync(binary).status).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);
