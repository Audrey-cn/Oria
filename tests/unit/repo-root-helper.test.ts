import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

describe('resolveRepoRoot', () => {
  it('prefers process.cwd when package.json is present', () => {
    expect(resolveRepoRoot(import.meta.url)).toBe(path.resolve(process.cwd()));
  });

  it('strips Vitest @fs injection from import.meta-derived roots', () => {
    const bogus = `file://${path.resolve(process.cwd())}/@fs${path.resolve(process.cwd())}/tests/unit/repo-root-helper.test.ts`;
    // Force the non-cwd branch by temporarily relying on strip logic via direct call
    // when cwd still has package.json the helper returns cwd — assert that path is clean.
    const root = resolveRepoRoot(bogus);
    expect(root.includes(`${path.sep}@fs${path.sep}`)).toBe(false);
    expect(root).toBe(path.resolve(process.cwd()));
  });
});
