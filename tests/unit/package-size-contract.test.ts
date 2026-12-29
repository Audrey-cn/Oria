import { access, readdir, readFile } from 'fs/promises';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const SUPPORTED_TREE_SITTER_GRAMMARS = [
  'typescript',
  'tsx',
  'javascript',
  'python',
  'go',
  'rust',
  'java',
] as const;

interface PackageConfiguration {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  build: {
    files: string[];
    asarUnpack: string[];
    mac?: { files?: string[] };
    win?: { files?: string[] };
    linux?: { files?: string[] };
  };
}

async function readPackageConfiguration(): Promise<PackageConfiguration> {
  return JSON.parse(
    await readFile(join(process.cwd(), 'package.json'), 'utf8')
  ) as PackageConfiguration;
}

describe('packaged application size contract', () => {
  it('exposes a hard-failing packaged runtime smoke verifier', async () => {
    const packageJson = await readPackageConfiguration();

    expect(packageJson.scripts.package).toBe(
      'npm run build && electron-builder && npm run verify:package-runtime && npm run test:electron:packaged'
    );
    expect(packageJson.scripts['test:electron:packaged']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=0 node tools/run-electron-tests.mjs --category packaged --profile default'
    );
    expect(packageJson.scripts['test:electron:packaged:cua-live']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=0 NEW_CC_E2E_LIVE_CUA=1 node tools/run-electron-tests.mjs --category packaged --profile cua-live -- --trace on --output=test-results/electron-cua-live'
    );
    expect(packageJson.scripts['verify:package-runtime']).toBe(
      'node tools/verify-package-runtime.mjs'
    );
    const verifier = await readFile(
      join(process.cwd(), 'tools', 'verify-package-runtime.mjs'),
      'utf8'
    );
    expect(verifier).toContain('PACKAGED_TREE_SITTER_OK');
    expect(verifier).toContain('PACKAGED_CLASSIC_LEVEL_OK');
    expect(verifier).toContain('Packaged ClassicLevel prebuild boundary mismatch');
    expect(verifier).toContain('packagedMainEntries');
    expect(verifier).toContain("entry.startsWith('out/main/')");
    expect(verifier).toContain("entry.endsWith('.mjs')");
    expect(verifier).toContain(
      'Packaged main bundle does not contain the Tree-sitter app.asar resolver'
    );
  });

  it('verifies the Windows prebuilt package before staging its release attachments', async () => {
    const workflow = parse(
      await readFile(join(process.cwd(), '.github/workflows/release.yml'), 'utf8')
    );
    const stepsFor = (job: string) =>
      workflow.jobs[job].steps
        .map((step: { run?: string }) => step.run)
        .filter(Boolean) as string[];
    const windows = stepsFor('release-win');
    const build = 'npx electron-builder --win nsis --x64 --config.npmRebuild=false --publish never';
    const start = windows.indexOf(build);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(windows.slice(start, start + 3)).toEqual([
      build,
      'npm run verify:package-runtime',
      'node tools/verify-release-assets.mjs windows',
    ]);
    for (const job of ['release-mac', 'release-linux']) {
      expect(stepsFor(job).join(' ')).not.toContain('npmRebuild=false');
    }
    const verifier = await readFile(
      join(process.cwd(), 'tools/verify-package-runtime.mjs'),
      'utf8'
    );
    expect(verifier).toContain('PACKAGED_WINDOWS_NATIVE_OK');
    expect(verifier).toContain('PACKAGED_NODE_PTY_OK');
    expect(verifier).toContain('PACKAGED_CLASSIC_LEVEL_OK');
  });

  it('omits non-runtime dependency artifacts while preserving runtime packages', async () => {
    const packageJson = await readPackageConfiguration();

    expect(packageJson.build.files).toEqual(
      expect.arrayContaining([
        '!node_modules/**/*.map',
        '!node_modules/**/*.d.cts',
        '!node_modules/**/*.d.mts',
        '!node_modules/better-sqlite3/build/**/*',
        '!node_modules/better-sqlite3/deps/**/*',
        '!node_modules/better-sqlite3/src/**/*',
        '!node_modules/better-sqlite3/node_modules/node-addon-api/**/*',
      ])
    );
    expect(packageJson.dependencies.playwright).toBeDefined();
  });

  it('keeps renderer-only packages out of the packaged production dependency tree', async () => {
    const packageJson = await readPackageConfiguration();
    const rendererOnlyPackages = [
      '@sentry/react',
      '@xterm/addon-fit',
      '@xterm/xterm',
      'katex',
      'lucide-react',
      'mermaid',
      'react',
      'react-dom',
      'react-markdown',
      'react-router',
      'rehype-katex',
      'remark-gfm',
      'remark-math',
      'shiki',
      'zustand',
    ];

    for (const dependency of rendererOnlyPackages) {
      expect(packageJson.dependencies[dependency]).toBeUndefined();
      expect(packageJson.devDependencies[dependency]).toBeDefined();
    }
    expect(packageJson.dependencies['classic-level']).toBeUndefined();
    expect(packageJson.devDependencies['classic-level']).toBe('3.0.0');
  });

  it('packages only grammars supported by the repo-map module', async () => {
    const packageJson = await readPackageConfiguration();
    const grammarPath = (grammar: string) =>
      `node_modules/@repomix/tree-sitter-wasms/out/tree-sitter-${grammar}.wasm`;

    expect(packageJson.build.asarUnpack).toEqual([
      'node_modules/web-tree-sitter/*.wasm',
      ...SUPPORTED_TREE_SITTER_GRAMMARS.map(grammarPath),
      'node_modules/node-pty/build/Release/**/*',
      'node_modules/node-pty/prebuilds/**/*',
      'node_modules/get-windows/**/*',
    ]);
    const directory = 'node_modules/@repomix/tree-sitter-wasms/out';
    const packaged = (await readdir(join(process.cwd(), directory)))
      .filter((file) => file.endsWith('.wasm'))
      .map((file) => `${directory}/${file}`)
      .filter((file) => !packageJson.build.files.includes(`!${file}`));
    expect(packaged.sort()).toEqual(SUPPORTED_TREE_SITTER_GRAMMARS.map(grammarPath).sort());
  });

  it('keeps only target-compatible better-sqlite3 prebuilds per platform', async () => {
    const packageJson = await readPackageConfiguration();

    for (const platform of ['mac', 'win', 'linux'] as const) {
      expect(packageJson.build[platform]?.files?.[0]).toBe('out/**/*');
    }
    expect(packageJson.build.mac?.files).toContain(
      '!node_modules/better-sqlite3/prebuilds/!(darwin-${arch}).node'
    );
    expect(packageJson.build.win?.files).toContain(
      '!node_modules/better-sqlite3/prebuilds/!(win32-${arch}).node'
    );
    expect(packageJson.build.linux?.files).toContain(
      '!node_modules/better-sqlite3/prebuilds/!(linux-${arch}|linuxmusl-${arch}).node'
    );
  });

  it('hard-fails when packaged app.asar contains project sources or test artifacts', async () => {
    const verifier = await readFile(
      join(process.cwd(), 'tools', 'verify-package-runtime.mjs'),
      'utf8'
    );

    expect(verifier).toContain('PACKAGED_ASAR_BOUNDARY_OK');
    expect(verifier).toContain('Unexpected packaged app.asar top-level entries');
    expect(verifier).toContain('PACKAGED_RUNTIME_DEPENDENCY_BOUNDARY_OK');
    expect(verifier).toContain('Renderer-only dependency leaked into packaged runtime');
    expect(verifier).toContain('PACKAGED_ASAR_SIZE_OK');
    expect(verifier).toContain('Packaged app.asar exceeds 105000000 bytes');
    expect(verifier).toContain('PACKAGED_DMG_SIZE_OK');
    expect(verifier).toContain('assertDmgBudget(dmgBytes)');
  });

  it('ships and smoke-tests the node-pty native runtime', async () => {
    const packageJson = await readPackageConfiguration();
    const verifier = await readFile(
      join(process.cwd(), 'tools', 'verify-package-runtime.mjs'),
      'utf8'
    );

    expect(packageJson.dependencies['node-pty']).toBe('1.1.0');
    expect(packageJson.scripts['rebuild:native']).toBe(
      'electron-rebuild -f -w better-sqlite3,node-pty'
    );
    expect(packageJson.build.asarUnpack).toEqual(
      expect.arrayContaining([
        'node_modules/node-pty/build/Release/**/*',
        'node_modules/node-pty/prebuilds/**/*',
      ])
    );
    for (const platform of ['mac', 'win', 'linux'] as const) {
      expect(packageJson.build[platform]?.files?.[0]).toBe('out/**/*');
    }
    expect(verifier).toContain('PACKAGED_ASAR_BOUNDARY_OK');
    expect(verifier).toContain('PACKAGED_NODE_PTY_OK');
  });

  it('excludes node-pty build sources and Windows debug symbols from release artifacts', async () => {
    const packageJson = await readPackageConfiguration();

    expect(packageJson.build.files).toEqual(
      expect.arrayContaining([
        '!node_modules/node-pty/binding.gyp',
        '!node_modules/node-pty/deps/**/*',
        '!node_modules/node-pty/node-addon-api/**/*',
        '!node_modules/node-pty/scripts/**/*',
        '!node_modules/node-pty/src/**/*',
        '!node_modules/node-pty/third_party/**/*',
        '!node_modules/node-pty/typings/**/*',
        '!node_modules/node-pty/prebuilds/**/*.pdb',
      ])
    );
  });

  it('makes missing KaTeX woff2 files a hard build failure', async () => {
    const packageJson = await readPackageConfiguration();

    expect(packageJson.scripts.build).toBe(
      'npm run verify:ponytail && electron-vite build && node tools/verify-engine-binding.mjs && node tools/verify-renderer-assets.mjs'
    );
    const verifier = await readFile(
      join(process.cwd(), 'tools', 'verify-renderer-assets.mjs'),
      'utf8'
    );
    expect(verifier).toContain('KATEX_FONT_ASSETS_OK');
    expect(verifier).toContain('Missing renderer font asset');
    expect(verifier).toContain('KaTeX woff2 asset count mismatch');
    expect(verifier).toContain('Renderer JavaScript chunk exceeds 2500000 bytes');
    expect(verifier).toContain('RENDERER_ASSET_BUDGET_OK');
    expect(verifier).toContain('Renderer asset budget exceeds 21500000 bytes');

    const viteConfig = await readFile(join(process.cwd(), 'electron.vite.config.ts'), 'utf8');
    expect(viteConfig).toContain('oria-katex-woff2-only');
    expect(viteConfig).toContain('chunkSizeWarningLimit: 2500');
    await expect(access(join(process.cwd(), 'vite.config.ts'))).rejects.toThrow();
  });
});
