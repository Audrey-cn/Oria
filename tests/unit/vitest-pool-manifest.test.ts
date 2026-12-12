import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const manifestPath = join(process.cwd(), 'tests/config/vm-pool-files.json');

describe('vmThreads migration manifest', () => {
  const files = JSON.parse(readFileSync(manifestPath, 'utf8')) as string[];

  it('contains unique sorted existing test files', () => {
    expect(files).toEqual([...new Set(files)].sort());
    expect(files.every((file) => /^tests\/.*\.test\.(ts|tsx)$/.test(file))).toBe(true);
    expect(files.every((file) => existsSync(join(process.cwd(), file)))).toBe(true);
  });

  it('keeps the manifest guard outside the migrated pool', () => {
    expect(files).not.toContain('tests/unit/vitest-pool-manifest.test.ts');
  });
});
