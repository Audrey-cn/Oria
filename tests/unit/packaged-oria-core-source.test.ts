import { mkdtemp, mkdir, writeFile, rm, cp, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';

it('seals selected source and detects extra files and subsequent corruption', async () => {
  const { sealPackagedOriaCoreSource, verifyPackagedOriaCoreSource } =
    await import('../../tools/packaged-oria-core-source.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-source-'));
  try {
    const sourceRoot = path.join(root, 'source');
    const runtimeRoot = path.join(root, 'runtime');
    const target = path.join(runtimeRoot, 'core');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(sourceRoot, 'run.py'), 'print(1)');
    await cp(path.join(sourceRoot, 'run.py'), path.join(target, 'run.py'));
    const manifest = { oriaCore: { runtimeSourceSha256: 'audited-full-source' } };
    const input = { sourceRoot, runtimeRoot, filters: ['**/*'], manifest };
    await sealPackagedOriaCoreSource(input);
    await verifyPackagedOriaCoreSource(runtimeRoot, manifest);
    await writeFile(path.join(target, 'extra.py'), '');
    await expect(sealPackagedOriaCoreSource(input)).rejects.toThrow(/boundary/);
    await rm(path.join(target, 'extra.py'));
    await symlink('run.py', path.join(target, 'alias.py'));
    await expect(verifyPackagedOriaCoreSource(runtimeRoot, manifest)).rejects.toThrow(/symlink/);
    await rm(path.join(target, 'alias.py'));
    await writeFile(path.join(target, 'run.py'), 'tampered');
    await expect(verifyPackagedOriaCoreSource(runtimeRoot, manifest)).rejects.toThrow(/digest/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
