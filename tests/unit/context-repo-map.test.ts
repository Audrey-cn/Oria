import { describe, expect, it } from 'vitest';
import { buildRepoMap, extractSymbols } from '@electron/modules/context-engine/repo-map';
import type { RepoMapFileInput } from '@electron/modules/context-engine/repo-map';

describe('extractSymbols', () => {
  it('extracts top-level TS/JS definitions with kinds and signatures', () => {
    const symbols = extractSymbols(
      'src/foo.ts',
      [
        'export function buildThing(x: number): string {',
        'export class Widget extends Base {',
        'export interface Shape {',
        'export type Id = string;',
        'export const helper = () => {};',
        'function internal() {}',
      ].join('\n')
    );
    const byName = Object.fromEntries(symbols.map((s) => [s.name, s.kind]));
    expect(byName).toMatchObject({
      buildThing: 'function',
      Widget: 'class',
      Shape: 'interface',
      Id: 'type',
      helper: 'const',
      internal: 'function',
    });
    // Signature drops the trailing brace and keeps the declaration head.
    expect(symbols.find((s) => s.name === 'buildThing')?.signature).toBe(
      'export function buildThing(x: number): string'
    );
  });

  it('distinguishes Python functions from indented methods', () => {
    const symbols = extractSymbols(
      'a/b.py',
      ['def top_level(a, b):', 'class Service:', '    def method_one(self):'].join('\n')
    );
    expect(symbols.find((s) => s.name === 'top_level')?.kind).toBe('function');
    expect(symbols.find((s) => s.name === 'Service')?.kind).toBe('class');
    expect(symbols.find((s) => s.name === 'method_one')?.kind).toBe('method');
  });

  it('returns nothing for non-code files', () => {
    expect(extractSymbols('README.md', '# Title\nexport function x() {}')).toEqual([]);
  });
});

describe('buildRepoMap', () => {
  const util: RepoMapFileInput = {
    relPath: 'core/util.ts',
    content: 'export function sharedUtil() { return 1; }',
  };
  const lonely: RepoMapFileInput = {
    relPath: 'lonely.ts',
    content: 'export function lonelyThing() { return 2; }',
  };
  const a: RepoMapFileInput = {
    relPath: 'a.ts',
    content: "import { sharedUtil } from './core/util';\nsharedUtil();",
  };
  const b: RepoMapFileInput = {
    relPath: 'b.ts',
    content: "import { sharedUtil } from './core/util';\nconst v = sharedUtil();",
  };

  it('ranks a widely-referenced file above an unreferenced one', () => {
    const result = buildRepoMap([util, lonely, a, b]);
    // Only files that define symbols appear; util is referenced by a.ts + b.ts.
    expect(result.files[0].relPath).toBe('core/util.ts');
    const lonelyEntry = result.files.find((f) => f.relPath === 'lonely.ts');
    expect(result.files[0].score).toBeGreaterThan(lonelyEntry?.score ?? 0);
    expect(result.text).toContain('core/util.ts');
    expect(result.text).toContain('export function sharedUtil');
  });

  it('boosts focus paths to the top of the ranking', () => {
    const x: RepoMapFileInput = { relPath: 'x.ts', content: 'export function alphaThing() {}' };
    const y: RepoMapFileInput = { relPath: 'y.ts', content: 'export function betaThing() {}' };
    const r1: RepoMapFileInput = { relPath: 'r1.ts', content: 'alphaThing();' };
    const r2: RepoMapFileInput = { relPath: 'r2.ts', content: 'betaThing();' };

    const neutral = buildRepoMap([x, y, r1, r2]);
    const focused = buildRepoMap([x, y, r1, r2], { focusPaths: ['y.ts'] });

    // Without focus the two are near-tied; with focus, y.ts is decisively first.
    expect(focused.files[0].relPath).toBe('y.ts');
    expect(focused.files.find((f) => f.relPath === 'y.ts')!.score).toBeGreaterThan(
      neutral.files.find((f) => f.relPath === 'y.ts')!.score
    );
  });

  it('truncates the rendered map to the token budget', () => {
    const files: RepoMapFileInput[] = Array.from({ length: 12 }, (_, i) => ({
      relPath: `mod/file${i}.ts`,
      content: `export function exported${i}() { return ${i}; }`,
    }));
    // A hub that references every exported symbol so every file has a score.
    files.push({
      relPath: 'hub.ts',
      content: files.map((_, i) => `exported${i}();`).join('\n'),
    });

    const tiny = buildRepoMap(files, { tokenBudget: 20 });
    expect(tiny.truncated).toBe(true);
    expect(tiny.renderedFileCount).toBeGreaterThanOrEqual(1);
    expect(tiny.renderedFileCount).toBeLessThan(tiny.files.length);
    expect(tiny.estimatedTokens).toBeLessThanOrEqual(40);
  });

  it('ignores oversized (likely minified) files', () => {
    const huge: RepoMapFileInput = {
      relPath: 'bundle.ts',
      content: `export function realButHuge() {}\n${'x'.repeat(250_000)}`,
    };
    const small: RepoMapFileInput = { relPath: 'ok.ts', content: 'export function okThing() {}' };
    const result = buildRepoMap([huge, small]);
    expect(result.files.some((f) => f.relPath === 'bundle.ts')).toBe(false);
    expect(result.files.some((f) => f.relPath === 'ok.ts')).toBe(true);
  });
});
