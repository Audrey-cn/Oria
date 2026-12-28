import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../../vitest.config.mts';

const manifestPath = join(process.cwd(), 'tests/config/vm-pool-files.json');

describe('VM pool manifest', () => {
  const files = JSON.parse(readFileSync(manifestPath, 'utf8')) as string[];

  it('contains unique sorted existing test files', () => {
    expect(files).toEqual([...new Set(files)].sort());
    expect(files.every((file) => /^tests\/.*\.test\.(ts|tsx)$/.test(file))).toBe(true);
    expect(files.every((file) => existsSync(join(process.cwd(), file)))).toBe(true);
  });

  it('keeps the manifest guard outside the migrated pool', () => {
    expect(files).not.toContain('tests/unit/vitest-pool-manifest.test.ts');
  });

  it('keeps the whole VM suite out of worker threads on Node 22', () => {
    expect(config.test?.projects).toContainEqual(
      expect.objectContaining({
        test: expect.objectContaining({
          name: 'jsdom-vm',
          include: files,
          pool: process.versions.node.startsWith('22.') ? 'vmForks' : 'vmThreads',
        }),
      })
    );
  });
});
