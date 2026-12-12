import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export default defineConfig({
  root: repoRoot,
  test: {
    // A nested failure probe must not invalidate its parent Vitest run's cache.
    fsModuleCache: false,
    environment: 'node',
    include: ['tests/unit/helpers/d7-failure-diagnostics-lifecycle.fixture.ts'],
    testTimeout: 80,
    hookTimeout: 2_000,
    fileParallelism: false,
    reporters: ['verbose'],
  },
});
