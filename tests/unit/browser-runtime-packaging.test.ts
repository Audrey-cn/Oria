import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import { valid } from 'semver';
import { describe, expect, it } from 'vitest';
import electronViteConfig from '../../electron.vite.config';

interface PackageManifest {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

interface PackageLock {
  packages: Record<
    string,
    {
      version?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      dev?: boolean;
    }
  >;
}

describe('production browser runtime packaging', () => {
  it('ships every externalized Playwright runtime as a production dependency', async () => {
    const repoRoot = process.cwd();
    const manifest = JSON.parse(
      await readFile(join(repoRoot, 'package.json'), 'utf8')
    ) as PackageManifest;
    const lock = JSON.parse(
      await readFile(join(repoRoot, 'package-lock.json'), 'utf8')
    ) as PackageLock;
    const config = electronViteConfig as {
      main?: { build?: { rolldownOptions?: { external?: string[] } } };
    };
    const externals = config.main?.build?.rolldownOptions?.external ?? [];
    const cdpClient = await readFile(
      join(repoRoot, 'electron/modules/browser/CDPClient.ts'),
      'utf8'
    );

    expect(cdpClient).toContain("await import('playwright')");
    expect(externals).toContain('playwright');
    const pinned = manifest.dependencies.playwright;
    expect(valid(pinned)).toBe(pinned);
    expect(manifest.devDependencies).not.toHaveProperty('playwright');

    expect(lock.packages[''].dependencies?.playwright).toBe(pinned);
    expect(lock.packages[''].devDependencies).not.toHaveProperty('playwright');
    const playwright = lock.packages['node_modules/playwright'];
    expect(playwright.version).toBe(pinned);
    expect(playwright.dev).not.toBe(true);
    expect(playwright.dependencies?.['playwright-core']).toBe(pinned);

    // The test runner can hoist a different core. Verify the production runtime's own resolution.
    const load = createRequire(join(repoRoot, 'package.json'));
    const playwrightManifest = load.resolve('playwright/package.json');
    expect(load(playwrightManifest).version).toBe(pinned);
    const coreManifest = createRequire(playwrightManifest).resolve('playwright-core/package.json');
    expect(load(coreManifest).version).toBe(pinned);
    const coreKey = relative(repoRoot, coreManifest).split(sep).slice(0, -1).join('/');
    expect(lock.packages[coreKey].version).toBe(pinned);
    expect(lock.packages[coreKey].dev).not.toBe(true);
  });
});
