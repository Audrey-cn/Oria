import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: resolve('.'),
  plugins: [react()],
  // Visual tests navigate explicitly. Background source changes and newly
  // discovered dependencies must not reload the page mid-assertion.
  server: {
    hmr: false,
    watch: null,
    // Transform the shell before the first fixture starts loading its lazy routes.
    warmup: {
      clientFiles: [
        './src/main.tsx',
        './src/modules/oria-shell/components/OriaCoreChatShell.tsx',
        './tests/screenshots/fixtures/object-bots.ts',
      ],
    },
  },
  optimizeDeps: {
    entries: ['index.html', 'tests/screenshots/fixtures/settings-shell.html'],
  },
  resolve: {
    alias: {
      '@': resolve('src'),
    },
  },
});
