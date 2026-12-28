import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'path';

const vmPoolFiles = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'tests/config/vm-pool-files.json'), 'utf8')
) as string[];

// Both suites cold-start real Python gateways. Competing cold boots can exhaust
// their production readiness windows even when both instances are healthy.
const realGatewayFiles = [
  'tests/unit/oria-core-instance-live.test.ts',
  'tests/unit/oria-engine-scope-live.test.ts',
];

const sharedTestConfig = {
  globals: true,
  environment: 'jsdom',
  setupFiles: ['tests/setup.ts'],
  testTimeout: 15_000,
  server: {
    deps: {
      inline: [/\/tools\//],
    },
  },
};

const coverageConfig = {
  provider: 'v8',
  reporter: ['text', 'lcov'],
  include: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
  exclude: ['**/*.d.ts', '**/*.test.*', '**/index.ts'],
  thresholds: {
    statements: 54,
    branches: 51,
    functions: 48,
    lines: 56,
  },
};

export default defineConfig({
  plugins: [react()],
  test: {
    ...sharedTestConfig,
    coverage: coverageConfig,
    projects: [
      {
        test: {
          ...sharedTestConfig,
          name: 'jsdom-vm',
          include: vmPoolFiles,
          // On Node 22, terminating a thread with pending VM finalizers can
          // abort the runner during Environment::CleanupHandles. Keep VM
          // isolation and worker reuse, but stop child processes instead.
          pool: process.versions.node.startsWith('22.') ? 'vmForks' : 'vmThreads',
        },
      },
      {
        test: {
          ...sharedTestConfig,
          name: 'jsdom-forks',
          include: [
            'tests/**/*.test.ts',
            'tests/**/*.test.tsx',
            // Colocated tests that live beside their implementation.
            'src/**/*.test.ts',
            'src/**/*.test.tsx',
            'electron/**/*.test.ts',
            'electron/**/*.test.tsx',
          ],
          exclude: [...vmPoolFiles, ...realGatewayFiles],
          pool: 'forks',
        },
      },
      {
        test: {
          ...sharedTestConfig,
          name: 'real-gateway',
          include: realGatewayFiles,
          pool: 'forks',
          sequence: { groupOrder: 1 },
          fileParallelism: false,
        },
      },
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      // Resolve the published package before matching the local @electron alias.
      '@electron/asar': createRequire(import.meta.url).resolve('@electron/asar'),
      '@electron': path.resolve(import.meta.dirname, 'electron'),
      '@oria/agent-core': path.resolve(import.meta.dirname, 'packages/agent-core/src'),
    },
  },
});
