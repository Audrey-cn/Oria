import { existsSync } from 'fs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join, relative, sep } from 'path';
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
const builtinRoot = join(process.cwd(), 'resources', 'plugins', 'builtin');

// Inventory files independently of discovery so a broken optional bundle still fails the contract.
async function resourceVersions(pluginRoot: string) {
  if (!existsSync(pluginRoot)) return [];
  const entries = await readdir(pluginRoot, { recursive: true, withFileTypes: true });
  const versions = entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(pluginRoot, join(entry.parentPath, entry.name)).split(sep)[0]);
  return [...new Set(versions)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

async function temporaryPluginRoot() {
  const root = await mkdtemp(join(tmpdir(), 'oria-builtin-plugin-'));
  temporaryDirectories.push(root);
  return root;
}

async function writeBundle(root: string, version: string) {
  const bundle = join(root, 'chrome', version);
  const manifest = join(bundle, '.codex-plugin', 'plugin.json');
  await mkdir(dirname(manifest), { recursive: true });
  await writeFile(manifest, JSON.stringify({ name: 'chrome', version, skills: './skills/' }));
  await mkdir(join(bundle, 'skills', 'control-chrome'), { recursive: true });
  await writeFile(join(bundle, 'skills', 'control-chrome', 'SKILL.md'), 'Chrome skill');
  await mkdir(join(bundle, 'scripts'));
  await writeFile(join(bundle, 'scripts', 'browser-client.mjs'), 'export {};');
  return bundle;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('built-in plugin resource contract', () => {
  it('loads one shared ClassicLevel runtime for Browser and Chrome bundles', async () => {
    const sharedRuntime = join(builtinRoot, 'runtime', 'classic-level.mjs');

    const runtimeModule = (await import(pathToFileURL(sharedRuntime).href)) as {
      ClassicLevel?: unknown;
    };
    expect(typeof runtimeModule.ClassicLevel).toBe('function');

    for (const id of ['browser', 'chrome']) {
      const plugin = join(builtinRoot, id);
      for (const version of await resourceVersions(plugin)) {
        const client = join(plugin, version, 'scripts', 'browser-client.mjs');
        const source = await readFile(client, 'utf8');
        const expectedImport = relative(dirname(client), sharedRuntime).replaceAll('\\', '/');
        expect(source).toContain(
          `from"${expectedImport.startsWith('.') ? expectedImport : `./${expectedImport}`}"`
        );
        expect(source).not.toContain('./node_modules/classic-level.mjs');
      }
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

  it('ignores empty trees and latest aliases when selecting the newest numeric bundle', async () => {
    const root = await temporaryPluginRoot();
    expect(findVersionedPluginBundle(root, 'chrome')).toBeNull();
    await mkdir(join(root, 'chrome', '28.0.0', '.codex-plugin'), { recursive: true });
    await mkdir(join(root, 'chrome', '28.0.0', 'skills', 'empty'), { recursive: true });
    expect(findVersionedPluginBundle(root, 'chrome')).toBeNull();
    await writeBundle(root, 'latest');
    expect(findVersionedPluginBundle(root, 'chrome')).toBeNull();
    await writeBundle(root, '27.9.0');
    const newest = await writeBundle(root, '27.10.0');
    expect(findVersionedPluginBundle(root, 'chrome')).toBe(newest);
  });

  it.each([
    ['missing manifest', '.codex-plugin/plugin.json', undefined],
    ['malformed JSON', '.codex-plugin/plugin.json', '{'],
    ['missing fields', '.codex-plugin/plugin.json', '{}'],
    [
      'missing skills declaration',
      '.codex-plugin/plugin.json',
      '{"name":"chrome","version":"2.0.0"}',
    ],
    [
      'wrong name',
      '.codex-plugin/plugin.json',
      '{"name":"other","version":"2.0.0","skills":"skills"}',
    ],
    [
      'wrong version',
      '.codex-plugin/plugin.json',
      '{"name":"chrome","version":"1.0.0","skills":"skills"}',
    ],
    ['missing skill', 'skills/control-chrome/SKILL.md', undefined],
    ['missing browser client', 'scripts/browser-client.mjs', undefined],
  ])('rejects a newer bundle with %s without reviving an older version', async (_, file, text) => {
    const root = await temporaryPluginRoot();
    await writeBundle(root, '1.0.0');
    const newer = await writeBundle(root, '2.0.0');
    if (text === undefined) await rm(join(newer, file));
    else await writeFile(join(newer, file), text);
    expect(await resourceVersions(join(root, 'chrome'))).toEqual(['2.0.0', '1.0.0']);
    expect(findVersionedPluginBundle(root, 'chrome')).toBeNull();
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
    const bundledDefinitions = BUILTIN_DEFINITIONS.filter(
      (definition) => definition.cachedSourcePath
    );

    expect(bundledDefinitions.map((definition) => definition.id)).toEqual(
      expect.arrayContaining([
        'superpowers',
        'excalidraw',
        'github-code-review',
        'skills-collection',
      ])
    );
    for (const definition of bundledDefinitions) {
      const pluginRoot = join(builtinRoot, definition.cachedSourcePath!);
      const versions = await resourceVersions(pluginRoot);
      const bundle = findVersionedPluginBundle(builtinRoot, definition.cachedSourcePath!);
      if (['visualize', 'browser', 'chrome'].includes(definition.id) && !versions.length) {
        expect(bundle).toBeNull();
        continue;
      }
      expect(versions, `missing bundle for ${definition.id}`).not.toHaveLength(0);
      for (const version of versions) {
        expect(version).toMatch(/^\d+(?:\.\d+)*$/);
        const path = join(pluginRoot, version);
        const manifest = JSON.parse(
          await readFile(join(path, '.codex-plugin', 'plugin.json'), 'utf8')
        );
        expect(manifest).toMatchObject({ name: definition.id, version });
        expect(await readdir(join(path, 'skills'), { recursive: true })).toContainEqual(
          expect.stringMatching(/(^|[\\/])SKILL\.md$/)
        );
      }
      expect(bundle).toBe(join(pluginRoot, versions[0]));
    }
  });

  it('does not ship a Chrome latest alias', () => {
    const chromeRoot = join(builtinRoot, 'chrome');
    expect(existsSync(join(chromeRoot, 'latest'))).toBe(false);
  });
});
