import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractSymbolsWithTreeSitter,
  attachTreeSitterSymbols,
  resolveTreeSitterWasmPaths,
  __resetTreeSitterForTests,
} from '@electron/modules/context-engine/repo-map-treesitter';

const temporaryDirectories: string[] = [];

beforeEach(() => __resetTreeSitterForTests());
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

async function writeTreeSitterAssets(nodeModulesRoot: string): Promise<void> {
  const runtimeDirectory = join(nodeModulesRoot, 'web-tree-sitter');
  const grammarDirectory = join(nodeModulesRoot, '@repomix', 'tree-sitter-wasms', 'out');
  await Promise.all([
    mkdir(runtimeDirectory, { recursive: true }),
    mkdir(grammarDirectory, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(runtimeDirectory, 'web-tree-sitter.wasm'), ''),
    writeFile(join(grammarDirectory, 'tree-sitter-typescript.wasm'), ''),
  ]);
}

describe('resolveTreeSitterWasmPaths', () => {
  it('resolves development assets from cwd', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'new-cc-tree-sitter-dev-'));
    temporaryDirectories.push(cwd);
    const nodeModulesRoot = join(cwd, 'node_modules');
    await writeTreeSitterAssets(nodeModulesRoot);

    expect(resolveTreeSitterWasmPaths('typescript', { cwd })).toEqual({
      runtime: join(nodeModulesRoot, 'web-tree-sitter', 'web-tree-sitter.wasm'),
      grammar: join(
        nodeModulesRoot,
        '@repomix',
        'tree-sitter-wasms',
        'out',
        'tree-sitter-typescript.wasm'
      ),
    });
  });

  it('prefers physical app.asar.unpacked assets in a packaged application', async () => {
    const root = await mkdtemp(join(tmpdir(), 'new-cc-tree-sitter-packaged-'));
    temporaryDirectories.push(root);
    const resourcesPath = join(root, 'Resources');
    const nodeModulesRoot = join(resourcesPath, 'app.asar.unpacked', 'node_modules');
    await writeTreeSitterAssets(nodeModulesRoot);

    expect(
      resolveTreeSitterWasmPaths('typescript', {
        cwd: join(root, 'unrelated-launch-directory'),
        resourcesPath,
      })
    ).toEqual({
      runtime: join(nodeModulesRoot, 'web-tree-sitter', 'web-tree-sitter.wasm'),
      grammar: join(
        nodeModulesRoot,
        '@repomix',
        'tree-sitter-wasms',
        'out',
        'tree-sitter-typescript.wasm'
      ),
    });
  });

  it('supports Electron virtual app.asar paths when assets are not unpacked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'new-cc-tree-sitter-asar-'));
    temporaryDirectories.push(root);
    const resourcesPath = join(root, 'Resources');
    const nodeModulesRoot = join(resourcesPath, 'app.asar', 'node_modules');
    await writeTreeSitterAssets(nodeModulesRoot);

    expect(
      resolveTreeSitterWasmPaths('typescript', {
        cwd: join(root, 'unrelated-launch-directory'),
        resourcesPath,
      })
    ).toEqual({
      runtime: join(nodeModulesRoot, 'web-tree-sitter', 'web-tree-sitter.wasm'),
      grammar: join(
        nodeModulesRoot,
        '@repomix',
        'tree-sitter-wasms',
        'out',
        'tree-sitter-typescript.wasm'
      ),
    });
  });
});

describe('extractSymbolsWithTreeSitter', () => {
  it('extracts TS functions, classes, interfaces, methods (incl. class methods the heuristic misses)', async () => {
    const code = `export function foo(a: number) { return a; }
export class Bar {
  greet() { return 'hi'; }
}
export interface Baz { x: number }
export const arrow = () => 1;
export type Id = string;`;
    const symbols = await extractSymbolsWithTreeSitter('src/a.ts', code);
    expect(symbols).not.toBeNull();
    const byKind = (k: string) => symbols!.filter((s) => s.kind === k).map((s) => s.name);
    expect(byKind('function')).toEqual(expect.arrayContaining(['foo', 'arrow']));
    expect(byKind('class')).toContain('Bar');
    expect(byKind('interface')).toContain('Baz');
    expect(byKind('method')).toContain('greet'); // tree-sitter advantage
    expect(byKind('type')).toContain('Id');
  });

  it('extracts Python functions and classes', async () => {
    const code = `def top_level():
    pass

class Widget:
    def render(self):
        pass`;
    const symbols = await extractSymbolsWithTreeSitter('w.py', code);
    expect(symbols).not.toBeNull();
    expect(symbols!.map((s) => s.name)).toEqual(
      expect.arrayContaining(['top_level', 'Widget', 'render'])
    );
  });

  it('returns null for unsupported languages (→ heuristic fallback)', async () => {
    expect(await extractSymbolsWithTreeSitter('a.txt', 'hello')).toBeNull();
    expect(await extractSymbolsWithTreeSitter('a.md', '# title')).toBeNull();
  });

  it('returns null for oversized content', async () => {
    expect(await extractSymbolsWithTreeSitter('big.ts', 'x'.repeat(300_000))).toBeNull();
  });

  it('reports initialization failures before using the heuristic fallback', async () => {
    const cwd = process.cwd();
    const emptyRoot = await mkdtemp(join(tmpdir(), 'new-cc-tree-sitter-missing-'));
    temporaryDirectories.push(emptyRoot);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      process.chdir(emptyRoot);
      expect(await extractSymbolsWithTreeSitter('missing.ts', 'function fallback() {}')).toBeNull();
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0]?.[0]).toMatch(
        /^\[RepoMap] Tree-sitter .+; using heuristic fallback\.$/
      );
      expect(warning.mock.calls[0]?.[1]).toContain(emptyRoot);
    } finally {
      process.chdir(cwd);
      warning.mockRestore();
    }
  });
});

describe('attachTreeSitterSymbols', () => {
  it('attaches symbols to supported files and leaves others untouched', async () => {
    const files = [
      { relPath: 'a.ts', content: 'export function alpha() {}' },
      { relPath: 'readme.md', content: '# hi' },
    ];
    const attached = await attachTreeSitterSymbols(files);
    const ts = attached.find((f) => f.relPath === 'a.ts')!;
    const md = attached.find((f) => f.relPath === 'readme.md')!;
    expect(ts.symbols?.map((s) => s.name)).toContain('alpha');
    expect(md.symbols).toBeUndefined(); // left for the heuristic
  });
});
