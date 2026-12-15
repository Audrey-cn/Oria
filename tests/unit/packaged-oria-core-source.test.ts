import { mkdtemp, mkdir, writeFile, rm, cp, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it, vi } from 'vitest';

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

it('rejects a WhatsApp lock with an untrusted source before running npm', async () => {
  const { stageWhatsAppBridge } = await import('../../tools/stage-whatsapp-bridge.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'oria-bridge-lock-'));
  try {
    const bridge = path.join(root, 'scripts', 'whatsapp-bridge');
    await mkdir(bridge, { recursive: true });
    await writeFile(path.join(bridge, 'package.json'), '{}');
    for (const entry of [
      { resolved: 'file:./untrusted.tgz' },
      { resolved: 'https://registry.npmjs.org/module', integrity: 'none' },
    ]) {
      await writeFile(
        path.join(bridge, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/@whiskeysockets/baileys': entry },
        })
      );
      await expect(stageWhatsAppBridge(root)).rejects.toThrow(/Unpinned/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('includes staged WhatsApp dependencies in the final source seal', async () => {
  const { sealPackagedOriaCoreSource, verifyPackagedOriaCoreSource } =
    await import('../../tools/packaged-oria-core-source.mjs');
  const stage = await import('../../tools/stage-whatsapp-bridge.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'oria-bridge-seal-'));
  const sourceRoot = path.join(root, 'source');
  const runtimeRoot = path.join(root, 'runtime');
  const bridge = path.join(runtimeRoot, 'core', 'scripts', 'whatsapp-bridge', 'node_modules');
  const packageFile = path.join(bridge, 'index.js');
  const stub = vi.spyOn(stage, 'stageWhatsAppBridge').mockImplementation(async () => {
    await mkdir(bridge, { recursive: true });
    await writeFile(packageFile, 'verified');
  });
  try {
    await mkdir(sourceRoot);
    await mkdir(path.join(runtimeRoot, 'core'), { recursive: true });
    const manifest = { oriaCore: { runtimeSourceSha256: 'audited-full-source' } };
    const input = { sourceRoot, runtimeRoot, filters: ['**/*'], manifest };
    await sealPackagedOriaCoreSource(input);
    expect(stub).not.toHaveBeenCalled();
    await sealPackagedOriaCoreSource({ ...input, bundleWhatsApp: true });
    expect(stub).toHaveBeenCalledOnce();
    await verifyPackagedOriaCoreSource(runtimeRoot, manifest);
    await writeFile(packageFile, 'changed');
    await expect(verifyPackagedOriaCoreSource(runtimeRoot, manifest)).rejects.toThrow(/digest/);
  } finally {
    stub.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
