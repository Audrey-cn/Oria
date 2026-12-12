import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  packaged: false,
  userData: '',
  home: '',
  runtime: {
    installed: false,
    error: 'CUA Driver executable was not found.',
  } as {
    installed: boolean;
    version?: string;
    binaryPath?: string;
    mcpCommand?: string;
    mcpArgs?: string[];
    error?: string;
  },
  preferredRuntime: undefined as
    | {
        installed: boolean;
        version?: string;
        binaryPath?: string;
        mcpCommand?: string;
        mcpArgs?: string[];
        error?: string;
      }
    | undefined,
  installCuaDriverRuntime: vi.fn(),
  managedRemovalCommitError: undefined as Error | undefined,
  migrateConfigMap: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => process.cwd()),
    getPath: vi.fn((name: string) => (name === 'home' ? mocks.home : mocks.userData)),
    get isPackaged() {
      return mocks.packaged;
    },
  },
}));

vi.mock('../../electron/modules/computer-use/cua-driver-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../electron/modules/computer-use/cua-driver-runtime')>();
  return {
    ...original,
    getCuaDriverRuntime: vi.fn((additionalCandidates: string[] = []) => {
      if (
        mocks.preferredRuntime?.binaryPath &&
        additionalCandidates.includes(mocks.preferredRuntime.binaryPath)
      ) {
        return { ...mocks.preferredRuntime };
      }
      return { ...mocks.runtime };
    }),
    getCuaDriverPermissionStatus: vi.fn(() => undefined),
  };
});

vi.mock('../../electron/modules/computer-use/cua-driver-installer', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../../electron/modules/computer-use/cua-driver-installer')
    >();
  return {
    ...original,
    beginCuaDriverManagedRemoval: (installRoot: string) => {
      const removal = original.beginCuaDriverManagedRemoval(installRoot);
      const commitError = mocks.managedRemovalCommitError;
      return commitError && removal.quarantined
        ? {
            ...removal,
            commit: () => {
              throw commitError;
            },
          }
        : removal;
    },
    installCuaDriverRuntime: mocks.installCuaDriverRuntime,
  };
});

vi.mock('../../electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    migrateConfigMap: mocks.migrateConfigMap,
  },
}));

import {
  BUILTIN_DEFINITIONS,
  BuiltinPluginStateReadError,
  installOrUpdateBuiltinPlugin,
  listEnabledBuiltinSkillSources,
  listBuiltinPlugins,
  repairBuiltinPlugin,
  listBuiltinMcpCredentialRefs,
  migrateBuiltinMcpOwnershipCredentials,
  setBuiltinPluginEnabled,
  syncAllBuiltinMcpConfigs,
  uninstallBuiltinPlugin,
} from '../../electron/modules/plugins/builtin-plugins';
import { getCuaDriverRuntime } from '../../electron/modules/computer-use/cua-driver-runtime';
import { configureMcpSettingsStorage } from '../../electron/modules/mcp/settings-store';

const temporaryDirectories: string[] = [];

beforeEach(async () => {
  mocks.userData = await mkdtemp(join(tmpdir(), 'newcc-builtin-first-run-user-'));
  mocks.home = await mkdtemp(join(tmpdir(), 'newcc-builtin-first-run-home-'));
  temporaryDirectories.push(mocks.userData, mocks.home);
  mocks.runtime = { installed: false, error: 'CUA Driver executable was not found.' };
  mocks.preferredRuntime = undefined;
  mocks.installCuaDriverRuntime.mockReset();
  mocks.managedRemovalCommitError = undefined;
  mocks.migrateConfigMap.mockReset();
  mocks.migrateConfigMap.mockImplementation(async (configs, persist) => {
    const migrated = Object.fromEntries(
      Object.entries(configs).map(([key, config]) => {
        if (config.type === 'stdio' && config.env) {
          const { env: _env, ...rest } = config;
          return [
            key,
            {
              ...rest,
              credentials: {
                kind: 'mcp-static',
                credentialRef: '11111111-1111-4111-8111-111111111111',
              },
            },
          ];
        }
        return [key, config];
      })
    );
    await persist(migrated);
    return migrated;
  });
  configureMcpSettingsStorage({
    userDataDir: mocks.userData,
    legacyHomeDir: mocks.home,
    migrateLegacy: false,
  });
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('built-in plugin first-run lifecycle', () => {
  it('migrates shadowed CUA ownership credentials and exposes their live references', async () => {
    const statePath = join(mocks.userData, 'builtin-plugins.json');
    writeFileSync(
      statePath,
      JSON.stringify({
        'cua-driver': {
          enabled: false,
          installed: true,
          mcpOwnership: {
            active: false,
            managedCuaDriver: { type: 'stdio', command: '/managed/cua-driver', args: ['mcp'] },
            hadPreviousCuaDriver: true,
            previousCuaDriver: {
              type: 'stdio',
              command: 'npx',
              args: ['user-server.mjs'],
              env: { TOKEN: 'ownership-plaintext-secret' },
            },
            hadPreviousComputerUse: false,
          },
        },
      }),
      'utf8'
    );

    await migrateBuiltinMcpOwnershipCredentials();

    const contents = readFileSync(statePath, 'utf8');
    expect(contents).not.toContain('ownership-plaintext-secret');
    expect(JSON.parse(contents)['cua-driver'].mcpOwnership.previousCuaDriver).toMatchObject({
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });
    expect(listBuiltinMcpCredentialRefs()).toEqual(
      new Set(['11111111-1111-4111-8111-111111111111'])
    );
  });

  it('fails closed and preserves a malformed built-in state file', async () => {
    const statePath = join(mocks.userData, 'builtin-plugins.json');
    const corruptContents = '{ broken builtin state';
    writeFileSync(statePath, corruptContents, 'utf8');
    const builtinModule = await import('../../electron/modules/plugins/builtin-plugins');

    expect(() => builtinModule.listBuiltinPlugins()).toThrow(
      builtinModule.BuiltinPluginStateReadError
    );
    await expect(
      builtinModule.installOrUpdateBuiltinPlugin('skills-collection')
    ).rejects.toBeInstanceOf(builtinModule.BuiltinPluginStateReadError);
    expect(readFileSync(statePath, 'utf8')).toBe(corruptContents);
  });

  it.each([
    [
      'previousCuaDriver',
      {
        hadPreviousCuaDriver: true,
        previousCuaDriver: { type: 'stdio', command: 42 },
        hadPreviousComputerUse: false,
      },
    ],
    [
      'previousComputerUse',
      {
        hadPreviousCuaDriver: false,
        hadPreviousComputerUse: true,
        previousComputerUse: { type: 'sse', url: 'file:///tmp/not-http' },
      },
    ],
  ] as const)(
    'rejects parseable state with an invalid %s snapshot before restoring MCP settings',
    (_, previousOwnership) => {
      const statePath = join(mocks.userData, 'builtin-plugins.json');
      const settingsPath = join(mocks.userData, 'mcp-settings.json');
      const managedCuaDriver = {
        type: 'stdio' as const,
        command: '/managed/cua-driver',
        args: ['mcp'],
      };
      const stateContents = JSON.stringify({
        'cua-driver': {
          enabled: false,
          installed: true,
          mcpOwnership: {
            active: true,
            managedCuaDriver,
            ...previousOwnership,
          },
        },
      });
      const settingsContents = JSON.stringify({
        mcpServers: { 'cua-driver': managedCuaDriver },
      });
      writeFileSync(statePath, stateContents, 'utf8');
      writeFileSync(settingsPath, settingsContents, 'utf8');

      expect(() => syncAllBuiltinMcpConfigs()).toThrow(BuiltinPluginStateReadError);
      expect(readFileSync(statePath, 'utf8')).toBe(stateContents);
      expect(readFileSync(settingsPath, 'utf8')).toBe(settingsContents);
    }
  );

  it('distinguishes a bundled resource from an installed and enabled plugin', () => {
    const skills = listBuiltinPlugins().find((plugin) => plugin.id === 'skills-collection');

    expect(skills).toMatchObject({
      id: 'skills-collection',
      status: 'not-installed',
      installed: false,
      installable: true,
      enabled: false,
      installationSource: 'bundled',
    });
  });

  it('installs and enables a small bundled Skills package without a network request', async () => {
    await installOrUpdateBuiltinPlugin('skills-collection');

    expect(mocks.installCuaDriverRuntime).not.toHaveBeenCalled();
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'skills-collection')).toMatchObject({
      status: 'available',
      installed: true,
      installable: true,
      enabled: true,
      installationSource: 'bundled',
    });
  });

  it('installs and enables Superpowers from the versioned bundle without cloning git', async () => {
    const beforeInstall = listBuiltinPlugins().find((plugin) => plugin.id === 'superpowers');

    expect(beforeInstall).toMatchObject({
      status: 'not-installed',
      installed: false,
      installable: true,
      enabled: false,
      installationSource: 'bundled',
      version: '6.2.0',
    });

    await installOrUpdateBuiltinPlugin('superpowers');

    expect(mocks.installCuaDriverRuntime).not.toHaveBeenCalled();
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'superpowers')).toMatchObject({
      status: 'available',
      installed: true,
      installable: true,
      enabled: true,
      installationSource: 'bundled',
      version: '6.2.0',
      path: resolve('resources', 'plugins', 'builtin', 'superpowers', '6.2.0'),
    });
  });

  it('enumerates enabled built-in Skill roots without probing an external CUA runtime', async () => {
    await installOrUpdateBuiltinPlugin('superpowers');
    vi.mocked(getCuaDriverRuntime).mockClear();

    expect(listEnabledBuiltinSkillSources()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pluginId: 'superpowers',
          rootPath: resolve('resources', 'plugins', 'builtin', 'superpowers', '6.2.0'),
        }),
      ])
    );
    expect(getCuaDriverRuntime).not.toHaveBeenCalled();
  });

  it('exposes only available local plugins in the packaged app and preserves saved choices', async () => {
    const resources = join(mocks.userData, 'resources');
    const bundle = join(resources, 'plugins', 'builtin', 'excalidraw', '1.0.0');
    const writeBundle = () => {
      mkdirSync(join(bundle, '.codex-plugin'), { recursive: true });
      writeFileSync(
        join(bundle, '.codex-plugin', 'plugin.json'),
        JSON.stringify({ name: 'excalidraw', version: '1.0.0', skills: 'skills' })
      );
      mkdirSync(join(bundle, 'skills', 'excalidraw'), { recursive: true });
      writeFileSync(join(bundle, 'skills', 'excalidraw', 'SKILL.md'), 'Excalidraw skill');
    };
    writeBundle();
    const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources });
    mocks.packaged = true;
    try {
      const initial = listBuiltinPlugins().map((p) => p.id);
      expect(initial).toContain('excalidraw');
      expect(initial).toContain('playwright-browser');
      for (const id of ['browser', 'chrome', 'visualize']) {
        expect(initial).not.toContain(id);
        await expect(installOrUpdateBuiltinPlugin(id)).rejects.toThrow(/not found/);
      }
      await installOrUpdateBuiltinPlugin('excalidraw');
      await rm(join(bundle, '.codex-plugin', 'plugin.json'));
      expect(listBuiltinPlugins().some((p) => p.id === 'excalidraw')).toBe(false);
      expect(listEnabledBuiltinSkillSources()).toEqual([]);
      await expect(installOrUpdateBuiltinPlugin('excalidraw')).rejects.toThrow(/not found/);
      await rm(join(resources, 'plugins', 'builtin', 'excalidraw'), { recursive: true });
      expect(listBuiltinPlugins().some((p) => p.id === 'excalidraw')).toBe(false);
      writeBundle();
      expect(listBuiltinPlugins().find((p) => p.id === 'excalidraw')).toMatchObject({
        enabled: true,
        installed: true,
      });
    } finally {
      mocks.packaged = false;
      if (previous) Object.defineProperty(process, 'resourcesPath', previous);
      else Reflect.deleteProperty(process, 'resourcesPath');
    }
  });

  it('gives every bundled plugin and Skill the same offline install and enable lifecycle', async () => {
    const bundledDefinitions = BUILTIN_DEFINITIONS.filter(
      (definition) => definition.kind === 'local-bundle' || definition.kind === 'skills-package'
    );
    const beforeInstall = listBuiltinPlugins();

    for (const definition of bundledDefinitions) {
      const root = resolve('resources', 'plugins', 'builtin', definition.id);
      if (
        ['visualize', 'browser', 'chrome'].includes(definition.id) &&
        (!existsSync(root) ||
          readdirSync(root, { recursive: true, withFileTypes: true }).every((entry) =>
            entry.isDirectory()
          ))
      ) {
        expect(beforeInstall.find((p) => p.id === definition.id)).toMatchObject({
          installed: false,
          installable: false,
          enabled: false,
        });
        await expect(installOrUpdateBuiltinPlugin(definition.id)).rejects.toThrow(/not found/);
        continue;
      }
      expect(beforeInstall.find((plugin) => plugin.id === definition.id)).toMatchObject({
        status: 'not-installed',
        installed: false,
        installable: true,
        enabled: false,
        installationSource: 'bundled',
      });

      expect(() => setBuiltinPluginEnabled(definition.id, true)).toThrow(/must be installed/);
      await installOrUpdateBuiltinPlugin(definition.id);
      expect(listBuiltinPlugins().find((plugin) => plugin.id === definition.id)).toMatchObject({
        status: 'available',
        installed: true,
        installable: true,
        enabled: true,
        installationSource: 'bundled',
        path: expect.any(String),
      });

      setBuiltinPluginEnabled(definition.id, false);
      expect(listBuiltinPlugins().find((plugin) => plugin.id === definition.id)?.enabled).toBe(
        false
      );
      setBuiltinPluginEnabled(definition.id, true);
      expect(listBuiltinPlugins().find((plugin) => plugin.id === definition.id)?.enabled).toBe(
        true
      );
    }

    expect(mocks.installCuaDriverRuntime).not.toHaveBeenCalled();
  });

  it('advertises a verified remote install for a missing CUA Driver', () => {
    const plugin = listBuiltinPlugins().find((candidate) => candidate.id === 'cua-driver');
    expect(plugin).toMatchObject({
      status: 'not-installed',
      installed: false,
      installable: true,
      enabled: false,
      installationSource: 'verified-release',
      approvedVersion: '0.73.1',
      releaseChannel: 'prerelease',
      runtimeHealth: { status: 'missing' },
    });
    expect(plugin).not.toHaveProperty('latestVersion');
  });

  it('converts paired installer telemetry into a safe managed-install diagnostic', async () => {
    const rawFailure = new Error('Bearer fixture-secret at /private/cua-download');
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      options.onState?.({ phase: 'resolving-release' });
      options.onState?.({ phase: 'downloading', version: '0.12.6' });
      options.onState?.({
        phase: 'failed',
        error: rawFailure.message,
        errorCode: 'checksum-mismatch',
      });
      throw rawFailure;
    });

    const diagnostic = await installOrUpdateBuiltinPlugin('cua-driver').catch((error) => error);

    expect(diagnostic).toMatchObject({
      name: 'CuaDriverManagedInstallError',
      phase: 'downloading',
      code: 'checksum-mismatch',
    });
    expect(String(diagnostic.message)).not.toContain('fixture-secret');
    expect(JSON.stringify(diagnostic)).not.toContain('/private/');
  });

  it('downloads CUA Driver, persists its exact binary, enables it, and writes private MCP config', async () => {
    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.12.6',
      'CuaDriver.app',
      'Contents',
      'MacOS',
      'cua-driver'
    );
    const installedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
      mcpArgs: ['mcp'],
    };
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      mocks.runtime = installedRuntime;
      await options.activate?.(installedRuntime);
      return installedRuntime;
    });

    await installOrUpdateBuiltinPlugin('cua-driver');

    expect(mocks.installCuaDriverRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        installRoot: join(mocks.userData, 'runtimes', 'cua-driver'),
        activate: expect.any(Function),
      })
    );
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      status: 'available',
      installed: true,
      enabled: true,
      version: '0.12.6',
      path: installedRuntime.binaryPath,
      installationSource: 'verified-release',
    });

    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(settings.mcpServers['cua-driver']).toEqual({
      type: 'stdio',
      command: installedRuntime.binaryPath,
      args: ['mcp', '--host-bundle-id', 'app.oria.desktop'],
    });
    const settingsStat = statSync(settingsPath);
    expect(settingsStat.isFile()).toBe(true);
    if (process.platform !== 'win32') {
      expect(settingsStat.mode & 0o777).toBe(0o600);
    }

    await installOrUpdateBuiltinPlugin('cua-driver');
    expect(mocks.installCuaDriverRuntime).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceReinstall: false })
    );
  });

  it('pins MCP ownership to the newly managed runtime even when the same system version exists', async () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.12.6',
      'CuaDriver.app',
      'Contents',
      'MacOS',
      'cua-driver'
    );
    mocks.runtime = {
      installed: true,
      version: '0.12.6',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    const managedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
      mcpArgs: ['mcp'],
    };
    mocks.preferredRuntime = managedRuntime;
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      await options.activate?.(managedRuntime);
      return managedRuntime;
    });

    await installOrUpdateBuiltinPlugin('cua-driver');

    const statePath = join(mocks.userData, 'builtin-plugins.json');
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8'))['cua-driver'];
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(state.binaryPath).toBe(managedBinary);
    expect(state.mcpOwnership.managedCuaDriver.command).toBe(managedBinary);
    expect(settings.mcpServers['cua-driver'].command).toBe(managedBinary);

    syncAllBuiltinMcpConfigs();

    const restartedSettings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(restartedSettings.mcpServers['cua-driver'].command).toBe(managedBinary);
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      path: managedBinary,
      installationSource: 'verified-release',
      canUninstall: true,
    });
  });

  it('adopts an exact legacy CUA config without weakening runtime identity', () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const legacyConfig = {
      type: 'stdio',
      command: systemBinary,
      args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
    };
    mocks.runtime = {
      installed: true,
      version: '0.73.1',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({ 'cua-driver': { enabled: true, installed: true } })
    );
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    writeFileSync(settingsPath, JSON.stringify({ mcpServers: { 'cua-driver': legacyConfig } }));

    syncAllBuiltinMcpConfigs();

    const managedConfig = {
      ...legacyConfig,
      args: ['mcp', '--host-bundle-id', 'app.oria.desktop'],
    };
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers['cua-driver']).toEqual(
      managedConfig
    );
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))['cua-driver']
        .mcpOwnership
    ).toEqual({
      active: true,
      managedCuaDriver: managedConfig,
      hadPreviousCuaDriver: false,
      hadPreviousComputerUse: false,
    });
  });

  it('leaves a structurally different legacy CUA config user-owned', () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const conflictingConfig = { type: 'stdio', command: systemBinary, args: ['serve'] };
    mocks.runtime = {
      installed: true,
      version: '0.73.1',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({ 'cua-driver': { enabled: true, installed: true } })
    );
    writeFileSync(
      join(mocks.userData, 'mcp-settings.json'),
      JSON.stringify({ mcpServers: { 'cua-driver': conflictingConfig } })
    );

    syncAllBuiltinMcpConfigs();

    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))['cua-driver']
        .mcpOwnership
    ).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'mcp-settings.json'), 'utf8')).mcpServers[
        'cua-driver'
      ]
    ).toEqual(conflictingConfig);
  });

  it('repairs only the CUA integration without replacing its verified runtime', async () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const previousConfig = { type: 'stdio', command: systemBinary, args: ['serve'] };
    mocks.runtime = {
      installed: true,
      trusted: true,
      provenance: 'verified-system',
      version: '0.73.1',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({ 'cua-driver': { enabled: true, installed: true } })
    );
    writeFileSync(
      join(mocks.userData, 'mcp-settings.json'),
      JSON.stringify({ mcpServers: { 'cua-driver': previousConfig } })
    );

    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      canRepairIntegration: true,
    });
    const builtinModule = await import('../../electron/modules/plugins/builtin-plugins');
    const repairIntegration = (
      builtinModule as typeof builtinModule & {
        repairBuiltinIntegration?: (id: string) => Promise<unknown> | unknown;
      }
    ).repairBuiltinIntegration;
    expect(typeof repairIntegration).toBe('function');
    if (!repairIntegration) return;

    await repairIntegration('cua-driver');

    expect(mocks.installCuaDriverRuntime).not.toHaveBeenCalled();
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))['cua-driver']
        .mcpOwnership
    ).toMatchObject({
      active: true,
      hadPreviousCuaDriver: true,
      previousCuaDriver: previousConfig,
      hadPreviousComputerUse: false,
    });
  });

  it('updates only an older enabled NewCC-managed CUA runtime', async () => {
    const builtinModule = await import('../../electron/modules/plugins/builtin-plugins');
    const updateVersionCoupledBuiltins = (
      builtinModule as typeof builtinModule & {
        updateVersionCoupledBuiltinPlugins?: () => Promise<void>;
      }
    ).updateVersionCoupledBuiltinPlugins;
    expect(typeof updateVersionCoupledBuiltins).toBe('function');
    if (!updateVersionCoupledBuiltins) return;

    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.14.2',
      'CuaDriver.app',
      'Contents',
      'MacOS',
      'cua-driver'
    );
    const managedConfig = {
      type: 'stdio',
      command: managedBinary,
      args: ['mcp', '--host-bundle-id', 'app.oria.desktop'],
    };
    mocks.preferredRuntime = {
      installed: true,
      version: '0.14.2',
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
      mcpArgs: ['mcp'],
    };
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({
        'cua-driver': {
          enabled: true,
          installed: true,
          binaryPath: managedBinary,
          installationSource: 'verified-release',
          mcpOwnership: {
            active: true,
            managedCuaDriver: managedConfig,
            hadPreviousCuaDriver: false,
            hadPreviousComputerUse: false,
          },
        },
      })
    );
    writeFileSync(
      join(mocks.userData, 'mcp-settings.json'),
      JSON.stringify({ mcpServers: { 'cua-driver': managedConfig } })
    );

    await updateVersionCoupledBuiltins();

    expect(mocks.installCuaDriverRuntime).toHaveBeenCalledOnce();
  });

  it('fails closed instead of falling back to a system runtime when pinned managed state is missing', () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.12.6',
      'CuaDriver.app',
      'Contents',
      'MacOS',
      'cua-driver'
    );
    const managedConfig = {
      type: 'stdio',
      command: managedBinary,
      args: ['mcp', '--host-bundle-id', 'app.oria.desktop'],
    };
    mocks.runtime = {
      installed: true,
      version: '0.12.6',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({
        'cua-driver': {
          enabled: true,
          installed: true,
          binaryPath: managedBinary,
          installationSource: 'verified-release',
          mcpOwnership: {
            active: true,
            managedCuaDriver: managedConfig,
            hadPreviousCuaDriver: false,
            hadPreviousComputerUse: false,
          },
        },
      })
    );
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    writeFileSync(settingsPath, JSON.stringify({ mcpServers: { 'cua-driver': managedConfig } }));

    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      installed: false,
      status: 'not-installed',
      runtimeHealth: {
        status: 'missing',
        message: expect.stringContaining('managed'),
      },
    });
    syncAllBuiltinMcpConfigs();

    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers['cua-driver']).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))['cua-driver']
        .mcpOwnership.active
    ).toBe(false);
  });

  it('retargets an inactive ownership fingerprint when installing a managed copy', async () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    mocks.runtime = {
      installed: true,
      version: '0.12.6',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };
    setBuiltinPluginEnabled('cua-driver', true);
    setBuiltinPluginEnabled('cua-driver', false);

    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.12.6',
      'CuaDriver.app',
      'Contents',
      'MacOS',
      'cua-driver'
    );
    const managedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
      mcpArgs: ['mcp'],
    };
    mocks.runtime = managedRuntime;
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      await options.activate?.(managedRuntime);
      return managedRuntime;
    });

    await installOrUpdateBuiltinPlugin('cua-driver');

    const state = JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))[
      'cua-driver'
    ];
    expect(state.enabled).toBe(false);
    expect(state.binaryPath).toBe(managedBinary);
    expect(state.mcpOwnership).toMatchObject({
      active: false,
      managedCuaDriver: { command: managedBinary },
    });
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'mcp-settings.json'), 'utf8')).mcpServers[
        'cua-driver'
      ]
    ).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'rolls managed quarantine, state, and MCP config back when state persistence fails',
    async () => {
      const mcpData = await mkdtemp(join(tmpdir(), 'newcc-builtin-first-run-mcp-'));
      temporaryDirectories.push(mcpData);
      configureMcpSettingsStorage({
        userDataDir: mcpData,
        legacyHomeDir: mocks.home,
        migrateLegacy: false,
      });
      const managedRoot = join(mocks.userData, 'runtimes', 'cua-driver');
      const managedBinary = join(
        managedRoot,
        'releases',
        '0.12.6',
        'CuaDriver.app',
        'Contents',
        'MacOS',
        'cua-driver'
      );
      mkdirSync(join(managedRoot, 'releases', '0.12.6'), { recursive: true });
      const managedRuntime = {
        installed: true,
        version: '0.12.6',
        binaryPath: managedBinary,
        mcpCommand: managedBinary,
        mcpArgs: ['mcp'],
      };
      mocks.runtime = managedRuntime;
      mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
        await options.activate?.(managedRuntime);
        return managedRuntime;
      });
      await installOrUpdateBuiltinPlugin('cua-driver');
      const statePath = join(mocks.userData, 'builtin-plugins.json');
      const settingsPath = join(mcpData, 'mcp-settings.json');
      const stateBefore = readFileSync(statePath, 'utf8');
      const settingsBefore = readFileSync(settingsPath, 'utf8');

      chmodSync(mocks.userData, 0o500);
      try {
        expect(() => uninstallBuiltinPlugin('cua-driver')).toThrow();
      } finally {
        chmodSync(mocks.userData, 0o700);
      }

      expect(existsSync(managedRoot)).toBe(true);
      expect(readFileSync(statePath, 'utf8')).toBe(stateBefore);
      expect(readFileSync(settingsPath, 'utf8')).toBe(settingsBefore);
    }
  );

  it('surfaces a safe managed cleanup failure after committing state and MCP removal', () => {
    const managedRoot = join(mocks.userData, 'runtimes', 'cua-driver');
    const releaseRoot = join(managedRoot, 'releases', '0.12.6');
    const managedBinary = join(releaseRoot, 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver');
    mkdirSync(releaseRoot, { recursive: true });
    writeFileSync(join(releaseRoot, 'managed-sentinel'), 'managed runtime');

    const externalBundle = join(mocks.home, 'Applications', 'CuaDriver.app');
    const externalBinary = join(externalBundle, 'Contents', 'MacOS', 'cua-driver');
    mkdirSync(join(externalBundle, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(externalBinary, 'external runtime');

    const managedConfig = {
      type: 'stdio' as const,
      command: managedBinary,
      args: ['mcp', '--host-bundle-id', 'app.oria.desktop'],
    };
    const statePath = join(mocks.userData, 'builtin-plugins.json');
    writeFileSync(
      statePath,
      JSON.stringify({
        'cua-driver': {
          enabled: true,
          installed: true,
          binaryPath: managedBinary,
          installationSource: 'verified-release',
          mcpOwnership: {
            active: true,
            managedCuaDriver: managedConfig,
            hadPreviousCuaDriver: false,
            hadPreviousComputerUse: false,
          },
        },
      })
    );
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    writeFileSync(settingsPath, JSON.stringify({ mcpServers: { 'cua-driver': managedConfig } }));
    mocks.managedRemovalCommitError = new Error(
      'Bearer fixture-secret at /private/cua-driver.remove-fixture'
    );

    let failure: unknown;
    try {
      uninstallBuiltinPlugin('cua-driver');
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).constructor.name).toBe('CuaDriverManagedCleanupError');
    expect(failure).toMatchObject({ code: 'cua_driver_managed_cleanup_failed' });
    expect((failure as Error).message).toBe(
      "CUA Driver integration was removed, but Oria could not delete its quarantined managed runtime. Remove any folder named cua-driver.remove-* from Oria's managed runtimes directory before reinstalling."
    );
    expect((failure as Error).message).not.toContain('fixture-secret');
    expect((failure as Error).message).not.toContain('/private/');
    expect(failure).not.toHaveProperty('cause');
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).not.toHaveProperty('cua-driver');
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers).not.toHaveProperty(
      'cua-driver'
    );
    expect(existsSync(managedRoot)).toBe(false);
    expect(
      readdirSync(join(mocks.userData, 'runtimes')).filter((entry) =>
        entry.startsWith('cua-driver.remove-')
      )
    ).toHaveLength(1);
    expect(readFileSync(externalBinary, 'utf8')).toBe('external runtime');
  });

  it('offers updates for each older system CUA release without offering managed repair', async () => {
    mocks.runtime = {
      installed: true,
      version: '0.12.5',
      binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpArgs: ['mcp'],
    };
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      approvedVersion: '0.73.1',
      releaseChannel: 'prerelease',
      updateAvailable: true,
      canUpdate: true,
      canRepair: false,
      canInstallManaged: false,
      canUninstall: false,
    });

    mocks.runtime = {
      ...mocks.runtime,
      version: '0.12.6',
    };
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      approvedVersion: '0.73.1',
      releaseChannel: 'prerelease',
      updateAvailable: true,
      canUpdate: true,
      canRepair: false,
      canInstallManaged: false,
      canUninstall: false,
    });

    mocks.runtime = {
      ...mocks.runtime,
      version: '0.13.1',
    };
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      approvedVersion: '0.73.1',
      releaseChannel: 'prerelease',
      updateAvailable: true,
      canUpdate: true,
      canRepair: false,
      canInstallManaged: false,
    });
  });

  it('does not present an externally discovered runtime as NewCC-managed', () => {
    const systemBinary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    writeFileSync(
      join(mocks.userData, 'builtin-plugins.json'),
      JSON.stringify({
        'cua-driver': {
          enabled: false,
          installed: true,
          binaryPath: systemBinary,
          installationSource: 'bundled',
        },
      }),
      'utf8'
    );
    mocks.runtime = {
      installed: true,
      version: '0.12.6',
      binaryPath: systemBinary,
      mcpCommand: systemBinary,
      mcpArgs: ['mcp'],
    };

    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      installed: true,
      installationSource: 'system',
      canUninstall: false,
      canInstallManaged: false,
      updateAvailable: true,
      canUpdate: true,
    });
  });

  it('uses force reinstall only for an explicit managed CUA repair', async () => {
    const managedBinary = join(
      mocks.userData,
      'runtimes',
      'cua-driver',
      'releases',
      '0.73.1',
      'cua-driver'
    );
    const installedRuntime = {
      installed: true,
      trusted: true,
      provenance: 'verified-release' as const,
      version: '0.73.1',
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
      mcpArgs: ['mcp'],
    };
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      mocks.runtime = installedRuntime;
      await options.activate?.(installedRuntime);
      return installedRuntime;
    });
    await installOrUpdateBuiltinPlugin('cua-driver');
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      updateAvailable: false,
      canUpdate: false,
      canRepair: true,
      canInstallManaged: false,
      canUninstall: true,
    });

    await repairBuiltinPlugin('cua-driver');
    expect(mocks.installCuaDriverRuntime).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceReinstall: true })
    );
  });

  it('logically uninstalls a bundled Skills package without deleting app resources', async () => {
    const builtinModule = await import('../../electron/modules/plugins/builtin-plugins');
    const uninstall = (
      builtinModule as typeof builtinModule & {
        uninstallBuiltinPlugin?: (id: string) => unknown;
      }
    ).uninstallBuiltinPlugin;
    expect(typeof uninstall).toBe('function');
    if (!uninstall) return;

    await installOrUpdateBuiltinPlugin('skills-collection');
    const installedPath = listBuiltinPlugins().find(
      (plugin) => plugin.id === 'skills-collection'
    )?.path;
    expect(installedPath && existsSync(installedPath)).toBe(true);

    uninstall('skills-collection');

    expect(installedPath && existsSync(installedPath)).toBe(true);
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'skills-collection')).toMatchObject({
      status: 'not-installed',
      installed: false,
      enabled: false,
    });
  });

  it('disables and uninstalls CUA integration without deleting an external runtime', async () => {
    const externalBundle = join(mocks.home, 'Applications', 'CuaDriver.app');
    const externalBinary = join(externalBundle, 'Contents', 'MacOS', 'cua-driver');
    mkdirSync(join(externalBundle, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(externalBinary, 'external runtime sentinel');
    const managedRoot = join(mocks.userData, 'runtimes', 'cua-driver');
    mkdirSync(join(managedRoot, 'releases', '0.12.6'), { recursive: true });
    writeFileSync(join(managedRoot, 'releases', '0.12.6', 'managed-sentinel'), 'managed');
    const installedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: externalBinary,
      mcpCommand: externalBinary,
      mcpArgs: ['mcp'],
      provenance: 'verified-system' as const,
    };
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      mocks.runtime = installedRuntime;
      await options.activate?.(installedRuntime);
      return installedRuntime;
    });
    await installOrUpdateBuiltinPlugin('cua-driver');

    setBuiltinPluginEnabled('cua-driver', false);
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers['cua-driver']).toBeUndefined();
    expect(listBuiltinPlugins().find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      installed: true,
      enabled: false,
    });

    const builtinModule = await import('../../electron/modules/plugins/builtin-plugins');
    const uninstall = (
      builtinModule as typeof builtinModule & {
        uninstallBuiltinPlugin?: (id: string) => unknown;
      }
    ).uninstallBuiltinPlugin;
    expect(typeof uninstall).toBe('function');
    if (!uninstall) return;
    uninstall('cua-driver');

    expect(existsSync(externalBinary)).toBe(true);
    expect(existsSync(managedRoot)).toBe(false);
    expect(
      readdirSync(join(mocks.userData, 'runtimes')).filter((entry) =>
        entry.startsWith('cua-driver.remove-')
      )
    ).toEqual([]);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers['cua-driver']).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))
    ).not.toHaveProperty('cua-driver');
  });

  it('snapshots user-owned CUA keys and restores them on uninstall', async () => {
    const previousCua = {
      type: 'stdio' as const,
      command: '/custom/cua-driver',
      args: ['serve'],
    };
    const previousComputerUse = {
      type: 'sse' as const,
      url: 'https://example.invalid/computer-use',
    };
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    writeFileSync(
      settingsPath,
      JSON.stringify({
        mcpServers: { 'cua-driver': previousCua, 'computer-use': previousComputerUse },
      })
    );
    const installedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: join(mocks.userData, 'runtimes', 'cua-driver', 'releases', '0.12.6', 'cua'),
      mcpCommand: join(mocks.userData, 'runtimes', 'cua-driver', 'releases', '0.12.6', 'cua'),
      mcpArgs: ['mcp'],
    };
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      mocks.runtime = installedRuntime;
      await options.activate?.(installedRuntime);
      return installedRuntime;
    });

    await installOrUpdateBuiltinPlugin('cua-driver');

    const activeSettings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(activeSettings.mcpServers['cua-driver']).toMatchObject({
      command: installedRuntime.binaryPath,
    });
    expect(activeSettings.mcpServers['computer-use']).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(mocks.userData, 'builtin-plugins.json'), 'utf8'))['cua-driver']
    ).toMatchObject({
      mcpOwnership: {
        active: true,
        previousCuaDriver: previousCua,
        previousComputerUse,
      },
    });

    const { uninstallBuiltinPlugin } =
      await import('../../electron/modules/plugins/builtin-plugins');
    uninstallBuiltinPlugin('cua-driver');

    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers).toEqual({
      'cua-driver': previousCua,
      'computer-use': previousComputerUse,
    });
  });

  it('does not disable or uninstall MCP keys after the user replaces NewCC-owned values', async () => {
    const installedRuntime = {
      installed: true,
      version: '0.12.6',
      binaryPath: join(mocks.userData, 'runtimes', 'cua-driver', 'releases', '0.12.6', 'cua'),
      mcpCommand: join(mocks.userData, 'runtimes', 'cua-driver', 'releases', '0.12.6', 'cua'),
      mcpArgs: ['mcp'],
    };
    mocks.installCuaDriverRuntime.mockImplementation(async (options) => {
      mocks.runtime = installedRuntime;
      await options.activate?.(installedRuntime);
      return installedRuntime;
    });
    await installOrUpdateBuiltinPlugin('cua-driver');
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    const userCua = { type: 'stdio' as const, command: '/user/replaced-cua' };
    const userComputerUse = { type: 'stdio' as const, command: '/user/new-computer-use' };
    writeFileSync(
      settingsPath,
      JSON.stringify({
        mcpServers: { 'cua-driver': userCua, 'computer-use': userComputerUse },
      })
    );

    setBuiltinPluginEnabled('cua-driver', false);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers).toEqual({
      'cua-driver': userCua,
      'computer-use': userComputerUse,
    });

    const { uninstallBuiltinPlugin } =
      await import('../../electron/modules/plugins/builtin-plugins');
    uninstallBuiltinPlugin('cua-driver');
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers).toEqual({
      'cua-driver': userCua,
      'computer-use': userComputerUse,
    });
  });

  it('refuses to toggle over user-owned CUA keys without a NewCC ownership snapshot', () => {
    mocks.runtime = {
      installed: true,
      version: '0.12.6',
      binaryPath: '/custom/system-cua',
      mcpCommand: '/custom/system-cua',
      mcpArgs: ['mcp'],
    };
    const settingsPath = join(mocks.userData, 'mcp-settings.json');
    const custom = { type: 'stdio' as const, command: '/user/custom-cua' };
    writeFileSync(settingsPath, JSON.stringify({ mcpServers: { 'cua-driver': custom } }));

    expect(() => setBuiltinPluginEnabled('cua-driver', true)).toThrow(/owned|conflict/i);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers['cua-driver']).toEqual(custom);
  });
});
