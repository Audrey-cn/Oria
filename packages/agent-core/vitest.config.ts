import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // This workspace has different transform settings from the desktop suite.
    fsModuleCachePath: fileURLToPath(new URL('./node_modules/.vitest-cache', import.meta.url)),
    include: ['src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['**/*.d.ts', '**/*.test.ts', '**/index.ts'],
      thresholds: {
        // Current baseline ~89/81/95/91 — keep a modest ratchet so regressions fail CI.
        statements: 85,
        branches: 75,
        functions: 90,
        lines: 85,
      },
    },
  },
});
