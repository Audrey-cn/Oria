import { existsSync } from 'fs';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => '/workspace/new-cc'),
    getPath: vi.fn(() => '/tmp/new-cc-test'),
    isPackaged: false,
  },
}));

import {
  BUILTIN_DEFINITIONS,
  findVersionedPluginBundle,
  resolveBundledPluginsRoot,
} from '../../electron/modules/plugins/builtin-plugins';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('built-in plugin resource contract', () => {
  it('loads one shared ClassicLevel runtime for Browser and Chrome bundles', async () => {
    const builtinRoot = join(process.cwd(), 'resources', 'plugins', 'builtin');
    const sharedRuntime = join(builtinRoot, 'runtime', 'classic-level.mjs');
    const browserClients = [
      join(builtinRoot, 'browser', '26.715.72359', 'scripts', 'browser-client.mjs'),
      join(builtinRoot, 'chrome', '26.715.31925', 'scripts', 'browser-client.mjs'),
    ];

    const runtimeModule = (await import(pathToFileURL(sharedRuntime).href)) as {
      ClassicLevel?: unknown;
    };
    expect(typeof runtimeModule.ClassicLevel).toBe('function');

    for (const client of browserClients) {
      const plugin = dirname(dirname(dirname(client)));
      if (!existsSync(plugin)) {
        expect(findVersionedPluginBundle(builtinRoot, relative(builtinRoot, plugin))).toBeNull();
        continue;
      }
      const source = await readFile(client, 'utf8');
      const expectedImport = relative(dirname(client), sharedRuntime).replaceAll('\\', '/');
      expect(source).toContain(
        `from"${expectedImport.startsWith('.') ? expectedImport : `./${expectedImport}`}"`
      );
      expect(source).not.toContain('./node_modules/classic-level.mjs');
    }
  });

  it('resolves source-tree resources in development even when Electron exposes resourcesPath', () => {
    expect(
      resolveBundledPluginsRoot({
        isPackaged: false,
        appPath: '/workspace/new-cc',
        resourcesPath: '/Applications/Electron.app/Contents/Resources',
      })
    ).toBe(join('/workspace/new-cc', 'resources', 'plugins', 'builtin'));
  });

  it('finds source-tree resources when the dev entrypoint makes appPath point at out/main', async () => {
    const root = await mkdtemp(join(tmpdir(), 'new-cc-dev-app-path-'));
    temporaryDirectories.push(root);
    const appPath = join(root, 'out', 'main');
    const bundledRoot = join(root, 'resources', 'plugins', 'builtin');
    await Promise.all([
      mkdir(appPath, { recursive: true }),
      mkdir(bundledRoot, { recursive: true }),
    ]);

    expect(
      resolveBundledPluginsRoot({
        isPackaged: false,
        appPath,
        resourcesPath: '/Applications/Electron.app/Contents/Resources',
      })
    ).toBe(bundledRoot);
  });

  it('resolves extraResources in a packaged application', () => {
    expect(
      resolveBundledPluginsRoot({
        isPackaged: true,
        appPath: '/Applications/New CC.app/Contents/Resources/app.asar',
        resourcesPath: '/Applications/New CC.app/Contents/Resources',
      })
    ).toBe(join('/Applications/New CC.app/Contents/Resources', 'plugins', 'builtin'));
  });

  it('selects the newest numeric bundle and never the latest alias', async () => {
    const root = await mkdtemp(join(tmpdir(), 'new-cc-builtin-plugin-'));
    temporaryDirectories.push(root);
    const pluginRoot = join(root, 'builtin', 'chrome');
    await Promise.all(
      ['latest', '26.715.31925', '27.100.0'].map((version) =>
        mkdir(join(pluginRoot, version), { recursive: true })
      )
    );

    expect(findVersionedPluginBundle(root, 'builtin/chrome')).toBe(join(pluginRoot, '27.100.0'));
  });

  it('packages built-in plugins as extraResources', async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')) as {
      build: {
        files: string[];
        extraResources?: Array<{ from: string; to: string; filter?: string[] }>;
        electronLanguages?: string[];
        mac?: {
          electronLanguages?: string[];
          extraResources?: Array<{ from: string; to: string; filter?: string[] }>;
        };
        win?: { extraResources?: Array<{ from: string; to: string; filter?: string[] }> };
        linux?: { extraResources?: Array<{ from: string; to: string; filter?: string[] }> };
      };
    };

    expect(packageJson.build.files).not.toContain('resources/**/*');
    expect(packageJson.build.electronLanguages).toEqual(['en-US', 'zh-CN']);
    // macOS locale directories use Electron's lproj names; electron-builder does not normalize them.
    expect(packageJson.build.mac?.electronLanguages).toEqual(['en', 'zh_CN']);
    expect(packageJson.build.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'resources/plugins/builtin',
          to: 'plugins/builtin',
          filter: expect.arrayContaining(['**/*', '!**/node_modules/**']),
        }),
        expect.objectContaining({
          from: 'node_modules',
          to: 'plugins/builtin/runtime/node_modules',
          filter: expect.arrayContaining([
            'abstract-level/**/*',
            'base64-js/**/*',
            'buffer/**/*',
            'classic-level/*.js',
            'ieee754/**/*',
            'node-gyp-build/**/*',
          ]),
        }),
      ])
    );
    expect(packageJson.build.mac?.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'node_modules/classic-level/prebuilds/darwin-x64+arm64',
        }),
      ])
    );
    expect(packageJson.build.win?.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'node_modules/classic-level/prebuilds/win32-${arch}',
        }),
      ])
    );
    expect(packageJson.build.linux?.extraResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'node_modules/classic-level/prebuilds/linux-${arch}',
        }),
      ])
    );
  });

  it('backs every bundled definition with a versioned manifest in packaged resources', async () => {
    const root = join(process.cwd(), 'resources', 'plugins', 'builtin');
    const bundledDefinitions = BUILTIN_DEFINITIONS.filter(
      (definition) => definition.cachedSourcePath
    );

    expect(bundledDefinitions.map((definition) => definition.id)).toContain('superpowers');
    for (const definition of bundledDefinitions) {
      const bundle = findVersionedPluginBundle(root, definition.cachedSourcePath!);
      if (
        ['visualize', 'browser', 'chrome'].includes(definition.id) &&
        !existsSync(join(root, definition.id))
      ) {
        expect(bundle).toBeNull();
        continue;
      }
      expect(bundle, `missing bundle for ${definition.id}`).not.toBeNull();
      await expect(
        readFile(join(bundle!, '.codex-plugin', 'plugin.json'), 'utf8')
      ).resolves.toContain(`"name"`);
    }
  });

  it('keeps only the versioned Chrome bundle as the source of packaged resources', async () => {
    const builtinRoot = join(process.cwd(), 'resources', 'plugins', 'builtin');
    const chromeRoot = join(builtinRoot, 'chrome');
    if (!existsSync(chromeRoot)) {
      expect(findVersionedPluginBundle(builtinRoot, 'chrome')).toBeNull();
      await expect(readdir(chromeRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    const directories = (await readdir(chromeRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(directories).not.toContain('latest');
    const selected = findVersionedPluginBundle(builtinRoot, 'chrome');
    expect(selected).not.toBeNull();
    const manifest = JSON.parse(
      await readFile(join(selected!, '.codex-plugin', 'plugin.json'), 'utf8')
    ) as { name: string; version: string };
    expect(manifest).toMatchObject({ name: 'chrome', version: selected!.split(/[\\/]/).at(-1) });
  });
});
