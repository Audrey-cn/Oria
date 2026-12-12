import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const officialHarness = vi.hoisted(() => ({
  userDataPath: '',
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => officialHarness.userDataPath,
    getAppPath: () => join(officialHarness.userDataPath, 'app'),
  },
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: {
    setPluginCapabilities: vi.fn(),
    setPluginPath: vi.fn(),
    removePluginPath: vi.fn(),
  },
}));

function runGit(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', timeout: 60_000 });
}

function readGit(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 }).trim();
}

const runOfficialNetworkTest = process.env.NEW_CC_RUN_OFFICIAL_PLUGIN_TESTS === '1';

describe.skipIf(!runOfficialNetworkTest)(
  'official OpenAI plugin marketplace network lifecycle',
  () => {
    afterEach(() => {
      if (officialHarness.userDataPath) {
        const temporaryUserDataPath = officialHarness.userDataPath;
        rmSync(temporaryUserDataPath, { recursive: true, force: true });
        expect(existsSync(temporaryUserDataPath)).toBe(false);
        officialHarness.userDataPath = '';
      }
      delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
      delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
      vi.resetModules();
    });

    it('adds, sparsely discovers, installs, disables, updates, uninstalls, and removes magicpath', async () => {
      officialHarness.userDataPath = mkdtempSync(join(tmpdir(), 'newcc-official-plugin-'));
      process.env.NEW_CC_CODEX_BUNDLED_ROOT = join(officialHarness.userDataPath, 'bundled');
      process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(officialHarness.userDataPath, 'cache');
      const { pluginRegistryService } = await import('@electron/modules/plugins/service');

      const sources = await pluginRegistryService.addMarketplaceSource({
        source: 'https://github.com/openai/plugins',
        sparsePaths: 'plugins/magicpath',
      });
      const source = sources.find(
        (candidate) => candidate.source === 'https://github.com/openai/plugins'
      );
      expect(source).toMatchObject({
        kind: 'git',
        pluginCount: 1,
        sparsePaths: 'plugins/magicpath',
      });
      expect(source?.id).toMatch(/^custom-.+-[0-9a-f]{16}$/);
      expect(source?.localPath).toBeTruthy();
      expect(readGit(['remote', 'get-url', 'origin'], source!.localPath!)).toBe(
        'https://github.com/openai/plugins'
      );
      expect(existsSync(join(source!.localPath!, 'plugins', 'github'))).toBe(false);

      const manifestPath = join(
        source!.localPath!,
        'plugins',
        'magicpath',
        '.codex-plugin',
        'plugin.json'
      );
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        version: string;
        license?: string;
        author?: { name?: string };
      };
      // HEAD is a moving release. The manifest is the authority for its
      // version, and it must be newer than the pinned historical package.
      const currentRevision = readGit(['rev-parse', 'HEAD'], source!.localPath!);
      expect(source!.lastCommit).toBe(currentRevision);
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(manifest.version.localeCompare('0.1.0', 'en', { numeric: true })).toBeGreaterThan(0);
      expect(manifest).toMatchObject({
        license: 'UNLICENSED',
        author: { name: 'MagicPathAI' },
      });
      expect(
        (await pluginRegistryService.listMarketplace()).find((item) => item.id === 'magicpath')
      ).toMatchObject({
        version: manifest.version,
        compatibility: 'supported',
        installation: 'AVAILABLE',
        installed: false,
        sourceId: source!.id,
      });

      runGit(['fetch', '--unshallow', 'origin'], source!.localPath!);
      runGit(['checkout', '149d9c5c05f2'], source!.localPath!);
      expect(
        (await pluginRegistryService.listMarketplace()).find((item) => item.id === 'magicpath')
      ).toMatchObject({ version: '0.1.0' });

      // The registry pins the source revision. A manually rewound checkout
      // must be rejected. Replay the two authentic releases via a temporary
      // branch instead, so both installations use registry-approved commits.
      await expect(pluginRegistryService.installFromMarketplace('magicpath')).rejects.toThrow(
        'Marketplace Git source revision could not be validated'
      );
      const historicalRevision = readGit(['rev-parse', 'HEAD'], source!.localPath!);
      runGit(
        ['merge-base', '--is-ancestor', historicalRevision, currentRevision],
        source!.localPath!
      );
      const refName = 'fixture-release';
      runGit(['branch', refName, historicalRevision], source!.localPath!);
      runGit(['config', '--local', 'uploadpack.allowFilter', 'true'], source!.localPath!);
      const releaseUrl = `git+${pathToFileURL(source!.localPath!).href}`;
      const releases = (
        await pluginRegistryService.addMarketplaceSource({
          source: releaseUrl,
          refName,
          sparsePaths: 'plugins/magicpath',
        })
      ).find((candidate) => candidate.source === releaseUrl);
      expect(releases).toMatchObject({
        kind: 'git',
        pluginCount: 1,
        lastCommit: historicalRevision,
      });

      const installed = await pluginRegistryService.installFromMarketplace('magicpath');
      const installedPath = installed.plugins.find((item) => item.id === 'magicpath')?.path;
      expect(installed.plugins.find((item) => item.id === 'magicpath')).toMatchObject({
        version: '0.1.0',
        enabled: true,
        marketplaceSourceId: releases!.id,
      });
      await pluginRegistryService.setEnabled('magicpath', false);

      // Only the sparse local origin is available for replay. The update
      // must not need a second promisor remote for unrelated plugin blobs.
      runGit(['branch', '-f', refName, currentRevision], source!.localPath!);
      const refreshed = await pluginRegistryService.refreshMarketplaceSource(releases!.id);
      const refreshedSource = refreshed.find((candidate) => candidate.id === releases!.id);
      expect(refreshedSource?.error).toBeUndefined();
      expect(refreshedSource).toMatchObject({
        lastCommit: currentRevision,
        remoteCommit: currentRevision,
        canUpgrade: false,
      });
      expect(
        (await pluginRegistryService.listMarketplace()).find((item) => item.id === 'magicpath')
      ).toMatchObject({ version: manifest.version, installed: true });
      const updated = await pluginRegistryService.updateFromMarketplace('magicpath');
      expect(updated.plugins.find((item) => item.id === 'magicpath')).toMatchObject({
        version: manifest.version,
        enabled: false,
        marketplaceSourceId: releases!.id,
      });

      await pluginRegistryService.remove('magicpath');
      expect(existsSync(installedPath!)).toBe(false);
      expect(
        (await pluginRegistryService.listMarketplace()).find((item) => item.id === 'magicpath')
      ).toMatchObject({ installed: false });

      await pluginRegistryService.removeMarketplaceSource(releases!.id);
      expect(existsSync(releases!.localPath!)).toBe(false);

      // Restore exactly the revision pinned at discovery. The refresh and
      // fast-forward above already exercise both releases. Fetching HEAD again
      // here could silently select a third release mid-test.
      runGit(['checkout', '--detach', currentRevision], source!.localPath!);
      expect(readGit(['rev-parse', 'HEAD'], source!.localPath!)).toBe(source!.lastCommit);
      expect(readGit(['remote', 'get-url', 'origin'], source!.localPath!)).toBe(source!.source);
      const direct = await pluginRegistryService.installFromMarketplace('magicpath');
      expect(direct.plugins.find((item) => item.id === 'magicpath')).toMatchObject({
        version: manifest.version,
        marketplaceSourceId: source!.id,
      });
      await pluginRegistryService.remove('magicpath');
      expect(existsSync(installedPath!)).toBe(false);
      await pluginRegistryService.removeMarketplaceSource(source!.id);
      expect(existsSync(source!.localPath!)).toBe(false);
      expect(
        (await pluginRegistryService.listMarketplaceSources()).find(
          (candidate) => candidate.id === source!.id
        )
      ).toBeUndefined();
    }, 120_000);
  }
);
