import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPackage } from '@electron/asar';
import { expect, it } from 'vitest';
import { checkAsar, checkOutput, verifyPins } from '../../tools/verify-engine-binding.mjs';

const bytes = Buffer.from('{"engine":1}\n');
const pin = createHash('sha256').update(bytes).digest('hex');
const guard = (digest: string) =>
  `if (target && hash("sha256").update(data).digest('hex') !== "${digest}") {
    throw mismatch("engine-manifest.json");
  }`;

it('requires one actual manifest comparison, even when another literal has the right hash', () => {
  expect(verifyPins([guard(pin)], bytes)).toBe(pin);
  for (const sources of [
    [],
    [`// ${guard(pin).replaceAll('\n', ' ')}`],
    [guard(pin), guard(pin)],
    [guard('a'.repeat(64)), `const unrelated = "${pin}"`],
    [guard(pin).replace('sha256', 'sha1')],
    [guard(pin).replace('engine-manifest.json', 'another.json')],
  ])
    expect(() => verifyPins(sources, bytes)).toThrow(/manifest guard/);
});

it('checks the main chunk in the archive independently of a later rebuild', async () => {
  const root = await mkdtemp(join(tmpdir(), 'manifest-binding-'));
  try {
    const app = join(root, 'app');
    const chunks = join(app, 'out', 'main', 'chunks');
    const manifest = join(app, 'runtime', 'engine-manifest.json');
    await mkdir(chunks, { recursive: true });
    await mkdir(join(app, 'runtime'));
    await writeFile(manifest, bytes);
    const main = join(chunks, 'app.mjs');
    await writeFile(main, guard(pin));
    expect(await checkOutput(app)).toBe(pin);
    await createPackage(app, join(root, 'app.asar'));
    expect(checkAsar(root, bytes)).toBe(pin);
    const updated = Buffer.from(bytes.toString().trim());
    await writeFile(manifest, updated);
    await expect(checkOutput(app)).rejects.toThrow(/manifest guard/);
    const next = createHash('sha256').update(updated).digest('hex');
    await writeFile(main, guard(next));
    expect(await checkOutput(app)).toBe(next);
    expect(() => checkAsar(root, updated)).toThrow(/manifest guard/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('checks after compilation and inside the shared builder hook for all desktop packages', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  expect(pkg.scripts.build.split(' && ')).toEqual(
    expect.arrayContaining(['electron-vite build', 'node tools/verify-engine-binding.mjs'])
  );
  expect(pkg.scripts.build.indexOf('electron-vite build')).toBeLessThan(
    pkg.scripts.build.indexOf('node tools/verify-engine-binding.mjs')
  );
  for (const name of ['package', 'package:win'])
    expect(pkg.scripts[name]).toMatch(/^npm run build && electron-builder\b/);
  expect(pkg.scripts['build:release'].split(' && ')).toContain('npm run build');
  expect(pkg.build.afterPack).toBe('./tools/after-pack.mjs');
  expect(await readFile(pkg.build.afterPack, 'utf8')).toContain(
    'checkAsar(resources, manifestContents)'
  );
});
