import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { expect } from '@playwright/test';
import type { Page } from 'playwright';

export const CUA_PLUGIN_ID = 'cua-driver';
export const CUA_CARD_ID = `builtin:${CUA_PLUGIN_ID}`;
export const APPROVED_VERSION = '0.21.0';
export const EXTERNAL_MACOS_BUNDLE = '/Applications/CuaDriver.app';

type CuaPluginInfo = {
  id: string;
  enabled: boolean;
  installed: boolean;
  installationSource: string;
  version?: string;
  approvedVersion?: string;
  path?: string;
  runtimeHealth?: {
    status: 'missing' | 'available' | 'connecting' | 'ready' | 'degraded' | 'external' | 'error';
    toolCount: number;
  };
  updatePolicy?: 'application';
};

type CuaMcpConnection = {
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  server: {
    name: string;
    status: 'connecting' | 'connected' | 'disconnected' | 'error';
    config: { command?: string; args?: string[] };
    tools?: Array<{ name: string }>;
  };
};

type CuaOwnershipState = {
  enabled?: boolean;
  installed?: boolean;
  binaryPath?: string;
  installationSource?: string;
  mcpOwnership?: {
    active?: boolean;
    managedCuaDriver?: { command?: string; args?: string[] };
  };
};

export type PersistedProfile = {
  settings: { mcpServers?: Record<string, { command?: string; args?: string[] }> };
  builtins: Record<string, CuaOwnershipState>;
};

export type ExternalRuntimeSnapshot = {
  exists: boolean;
  bundleRealPath?: string;
  binaryRealPath?: string;
  binaryBytes?: number;
  binarySha256?: string;
};

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolveStream, rejectStream) => {
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectStream);
    stream.on('end', resolveStream);
  });
  return hash.digest('hex');
}

export async function externalRuntimeSnapshot(): Promise<ExternalRuntimeSnapshot> {
  if (process.platform !== 'darwin' || !(await pathExists(EXTERNAL_MACOS_BUNDLE))) {
    return { exists: false };
  }
  const binary = join(EXTERNAL_MACOS_BUNDLE, 'Contents', 'MacOS', 'cua-driver');
  const binaryPresent = await pathExists(binary);
  const binaryStat = binaryPresent ? await lstat(binary) : undefined;
  return {
    exists: true,
    bundleRealPath: await realpath(EXTERNAL_MACOS_BUNDLE),
    binaryRealPath: binaryPresent ? await realpath(binary) : undefined,
    binaryBytes: binaryStat?.size,
    binarySha256: binaryPresent ? await sha256(binary) : undefined,
  };
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export async function readProfile(userDataDir: string): Promise<PersistedProfile> {
  const [settings, builtins] = await Promise.all([
    readJson<PersistedProfile['settings']>(join(userDataDir, 'mcp-settings.json')),
    readJson<PersistedProfile['builtins']>(join(userDataDir, 'builtin-plugins.json')),
  ]);
  return { settings, builtins };
}

export async function cuaPlugin(page: Page): Promise<CuaPluginInfo | undefined> {
  return page.evaluate(async (pluginId) => {
    const plugins = await window.electronAPI?.plugins?.listBuiltin?.();
    return plugins?.find((plugin) => plugin.id === pluginId);
  }, CUA_PLUGIN_ID);
}

export async function cuaConnection(page: Page): Promise<CuaMcpConnection | undefined> {
  return page.evaluate(async (pluginId) => {
    const snapshot = await window.electronAPI?.mcp?.getConnections();
    return snapshot?.connections.find((connection) => connection.server.name === pluginId);
  }, CUA_PLUGIN_ID) as Promise<CuaMcpConnection | undefined>;
}

export async function openSkillsAndPlugins(page: Page): Promise<void> {
  const pluginsLink = page.locator('[data-sidebar-capability-link="capabilities"]');
  if (!(await pluginsLink.isVisible())) {
    await page.locator('[data-shell-toggle-sidebar]').click();
    await expect(pluginsLink).toBeVisible();
  }
  await pluginsLink.click();
  await expect(page.locator('[data-codex-plugins-page]')).toBeVisible();
  await expect(page.locator(`[data-codex-plugin-card="${CUA_CARD_ID}"]`)).toBeVisible();
}

async function expectPathWithin(path: string, parent: string): Promise<void> {
  const [canonicalPath, canonicalParent] = await Promise.all([realpath(path), realpath(parent)]);
  const child = relative(resolve(canonicalParent), resolve(canonicalPath));
  expect(child).not.toBe('');
  expect(isAbsolute(child)).toBe(false);
  expect(child).not.toBe('..');
  expect(child.startsWith(`..${sep}`)).toBe(false);
}

export async function expectManagedAndOwned(page: Page, userDataDir: string): Promise<string> {
  const managedRoot = join(userDataDir, 'runtimes', CUA_PLUGIN_ID);
  await expect
    .poll(async () => cuaPlugin(page), { timeout: 10 * 60_000 })
    .toMatchObject({
      id: CUA_PLUGIN_ID,
      enabled: true,
      installed: true,
      installationSource: 'verified-release',
      version: APPROVED_VERSION,
      approvedVersion: APPROVED_VERSION,
      path: expect.any(String),
    });

  const plugin = await cuaPlugin(page);
  if (!plugin?.path) throw new Error('Managed CUA Driver did not expose its installed path.');
  await expectPathWithin(plugin.path, managedRoot);
  expect((await lstat(plugin.path)).isFile()).toBe(true);

  await expect
    .poll(async () => readProfile(userDataDir))
    .toMatchObject({
      settings: {
        mcpServers: {
          [CUA_PLUGIN_ID]: {
            command: plugin.path,
            args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
          },
        },
      },
      builtins: {
        [CUA_PLUGIN_ID]: {
          enabled: true,
          installed: true,
          binaryPath: plugin.path,
          installationSource: 'verified-release',
          mcpOwnership: {
            active: true,
            managedCuaDriver: {
              command: plugin.path,
              args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
            },
          },
        },
      },
    });
  await expect
    .poll(
      async () => {
        const [currentPlugin, connection] = await Promise.all([
          cuaPlugin(page),
          cuaConnection(page),
        ]);
        return {
          healthStatus: currentPlugin?.runtimeHealth?.status,
          healthHasTools: (currentPlugin?.runtimeHealth?.toolCount ?? 0) > 0,
          connectionStatus: connection?.status,
          serverStatus: connection?.server.status,
          catalogHasTools: (connection?.server.tools?.length ?? 0) > 0,
          command: connection?.server.config.command,
          args: connection?.server.config.args,
        };
      },
      { timeout: 10 * 60_000 }
    )
    .toMatchObject({
      healthStatus: expect.stringMatching(/^(?:ready|degraded)$/),
      healthHasTools: true,
      connectionStatus: 'connected',
      serverStatus: 'connected',
      catalogHasTools: true,
      command: plugin.path,
      args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
    });
  return plugin.path;
}
