import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  gatherRepoMapFiles,
  clearRepoMapCache,
} from '@electron/modules/context-engine/repo-map-source';

let root = '';

beforeEach(async () => {
  clearRepoMapCache();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'repo-map-src-'));
});

afterEach(async () => {
  clearRepoMapCache();
  await fs.rm(root, { recursive: true, force: true });
});

async function write(rel: string, content: string) {
  const full = path.join(root, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
}

describe('gatherRepoMapFiles', () => {
  it('collects source files and skips generated/hidden dirs, .d.ts, and oversized files', async () => {
    await write('src/a.ts', 'export function a() {}');
    await write('src/nested/b.py', 'def b():\n    pass');
    await write('node_modules/pkg/junk.ts', 'export function junk() {}');
    await write('.git/config', '[core]');
    await write('dist/bundle.js', 'export function built() {}');
    await write('src/types.d.ts', 'export declare function typed(): void;');
    await write('src/huge.ts', `export function huge() {}\n${'x'.repeat(150_000)}`);
    await write('README.md', '# not source');

    const files = await gatherRepoMapFiles(root);
    const rels = files.map((f) => f.relPath.replace(/\\/g, '/')).sort();

    expect(rels).toContain('src/a.ts');
    expect(rels).toContain('src/nested/b.py');
    expect(rels).not.toContain('node_modules/pkg/junk.ts');
    expect(rels).not.toContain('dist/bundle.js');
    expect(rels).not.toContain('src/types.d.ts');
    expect(rels).not.toContain('src/huge.ts');
    expect(rels.some((r) => r.endsWith('.md'))).toBe(false);
    // Content is carried through for symbol extraction downstream.
    expect(files.find((f) => f.relPath.replace(/\\/g, '/') === 'src/a.ts')?.content).toContain(
      'export function a'
    );
  });

  it('serves a cached result on the second call within the TTL', async () => {
    await write('src/one.ts', 'export function one() {}');
    const first = await gatherRepoMapFiles(root);
    // Add a file after the first walk; cached call must not see it yet.
    await write('src/two.ts', 'export function two() {}');
    const second = await gatherRepoMapFiles(root);
    expect(second.length).toBe(first.length);

    clearRepoMapCache();
    const third = await gatherRepoMapFiles(root);
    expect(third.length).toBe(first.length + 1);
  });
});
