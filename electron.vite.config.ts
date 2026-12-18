import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { publicDesktopClientIds } from './electron/modules/oria-engine/desktop-oauth-clients';

function sanitizeEmitName(name: string): string {
  return name
    .replace(/hermes/gi, (match) => (match[0] === 'H' ? 'Oria' : 'oria'))
    .replace(/newcc/gi, (match) => (match[0] === 'N' ? 'Oria' : 'oria'));
}

function katexWoff2OnlyPlugin() {
  return {
    name: 'oria-katex-woff2-only',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (!id.replace(/\\/g, '/').endsWith('/katex/dist/katex.min.css')) return null;
      return source.replace(
        /(src:url\([^)]+\.woff2\) format\("woff2"\)),url\([^)]+\.woff\) format\("woff"\),url\([^)]+\.ttf\) format\("truetype"\)/g,
        '$1'
      );
    },
  };
}

function mermaidElkStubPlugin() {
  const stubPath = resolve('tools/mermaid-elk-stub.mjs');

  return {
    name: 'oria-mermaid-elk-stub',
    enforce: 'pre' as const,
    resolveId(source: string) {
      const importId = source.split('?')[0];
      if (importId === 'elkjs' || importId.startsWith('elkjs/')) {
        return stubPath;
      }
      return null;
    },
  };
}

export default defineConfig({
  main: {
    // Only publisher-provided public client IDs are embedded at build time.
    // Unset or malformed IDs stay absent. Keep these definitions main-only.
    define: {
      __ORIA_DESKTOP_CLIENT_IDS__: JSON.stringify(publicDesktopClientIds(process.env)),
      // Bind the desktop build to the same manifest bytes verified by afterPack.
      __ORIA_ENGINE_MANIFEST_SHA256__: JSON.stringify(
        createHash('sha256')
          .update(readFileSync(resolve(import.meta.dirname, 'runtime/engine-manifest.json')))
          .digest('hex')
      ),
    },
    resolve: {
      alias: {
        // Bundle the owned agent-core package from source into the main process
        // (it is a workspace source package, not an externalized dependency).
        '@oria/agent-core': resolve('packages/agent-core/src'),
      },
    },
    build: {
      rolldownOptions: {
        input: {
          index: resolve('electron/main.ts'),
        },
        external: [
          'electron-updater',
          'better-sqlite3',
          'node-pty',
          'chromium-bidi',
          'playwright-core',
          'playwright',
          // PDF.js loads its worker relative to the installed module.
          'pdfjs-dist/legacy/build/pdf.mjs',
        ],
        output: {
          format: 'es',
          chunkFileNames: (chunkInfo) => `chunks/${sanitizeEmitName(chunkInfo.name)}-[hash].mjs`,
          // Map the main process's external Electron imports after dependency externalization.
          paths: { electron: 'electron/main' },
        },
      },
    },
  },
  preload: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve('electron/preload.ts'),
          'quick-preload': resolve('electron/quick-preload.ts'),
        },
        output: {
          format: 'cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve('.'),
    // Scanning every HTML file in the repo also picks up test fixtures,
    // previous build output and the engine's independent web applications.
    optimizeDeps: { entries: ['index.html', 'quick.html'] },
    resolve: {
      alias: {
        '@': resolve('src'),
      },
    },
    server: {
      host: '127.0.0.1',
      port: Number(process.env.PORT || 5173),
    },
    build: {
      minify: 'oxc',
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 2500,
      rolldownOptions: {
        input: {
          index: resolve('index.html'),
          quick: resolve('quick.html'),
        },
        output: {
          chunkFileNames: (chunkInfo) => `assets/${sanitizeEmitName(chunkInfo.name)}-[hash].js`,
          assetFileNames: (assetInfo) => {
            const raw = assetInfo.names?.[0] ?? assetInfo.name ?? 'asset';
            return `assets/${sanitizeEmitName(raw.replace(/\.[^.]+$/, ''))}-[hash][extname]`;
          },
          // Keep shared Markdown and icons separate from the lazy diagram and highlighting bundles.
          codeSplitting: {
            groups: [
              {
                name: 'vendor',
                test: /node_modules\/(lucide-react|zustand|micromark|mdast|remark|rehype|unified|unist-|vfile|hast|property-information|devlop|style-to-js|comma-separated-tokens|estree-util|@ungap)\//,
              },
            ],
          },
        },
      },
    },
    plugins: [react(), katexWoff2OnlyPlugin(), mermaidElkStubPlugin()],
  },
});
