import type { IpcRenderer } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { createPluginsApi } from '../../electron/preload-api/plugins';

function createIpcRenderer(result: unknown) {
  return {
    invoke: vi.fn().mockResolvedValue(result),
  } as unknown as IpcRenderer;
}

describe('plugin preload error contract', () => {
  it.each([
    ['list', (api: ReturnType<typeof createPluginsApi>) => api.list()],
    ['setEnabled', (api: ReturnType<typeof createPluginsApi>) => api.setEnabled('plugin-a', true)],
    [
      'addLocal',
      (api: ReturnType<typeof createPluginsApi>) =>
        api.addLocal({ id: 'plugin-a', name: 'Plugin A' }),
    ],
    ['selectLocalPackage', (api: ReturnType<typeof createPluginsApi>) => api.selectLocalPackage()],
    [
      'installLocalPackage',
      (api: ReturnType<typeof createPluginsApi>) =>
        api.installLocalPackage({ path: '/tmp/plugin-a' }),
    ],
    ['remove', (api: ReturnType<typeof createPluginsApi>) => api.remove('plugin-a')],
    [
      'getPluginDetails',
      (api: ReturnType<typeof createPluginsApi>) => api.getPluginDetails('plugin-a'),
    ],
    ['listMarketplace', (api: ReturnType<typeof createPluginsApi>) => api.listMarketplace()],
    [
      'listMarketplaceSources',
      (api: ReturnType<typeof createPluginsApi>) => api.listMarketplaceSources(),
    ],
    [
      'addMarketplaceSource',
      (api: ReturnType<typeof createPluginsApi>) =>
        api.addMarketplaceSource({ source: 'https://example.com/plugins.git' }),
    ],
    [
      'removeMarketplaceSource',
      (api: ReturnType<typeof createPluginsApi>) => api.removeMarketplaceSource('source-a'),
    ],
    [
      'refreshMarketplaceSource',
      (api: ReturnType<typeof createPluginsApi>) => api.refreshMarketplaceSource('source-a'),
    ],
    [
      'installFromMarketplace',
      (api: ReturnType<typeof createPluginsApi>) => api.installFromMarketplace('plugin-a'),
    ],
    [
      'updateFromMarketplace',
      (api: ReturnType<typeof createPluginsApi>) => api.updateFromMarketplace('plugin-a'),
    ],
    ['listBuiltin', (api: ReturnType<typeof createPluginsApi>) => api.listBuiltin()],
    [
      'setBuiltinEnabled',
      (api: ReturnType<typeof createPluginsApi>) => api.setBuiltinEnabled('cua-driver', true),
    ],
    [
      'installOrUpdateBuiltin',
      (api: ReturnType<typeof createPluginsApi>) => api.installOrUpdateBuiltin('cua-driver'),
    ],
    [
      'repairBuiltin',
      (api: ReturnType<typeof createPluginsApi>) => api.repairBuiltin('cua-driver'),
    ],
    [
      'repairBuiltinIntegration',
      (api: ReturnType<typeof createPluginsApi>) => api.repairBuiltinIntegration('cua-driver'),
    ],
    [
      'uninstallBuiltin',
      (api: ReturnType<typeof createPluginsApi>) => api.uninstallBuiltin('cua-driver'),
    ],
    [
      'requestBuiltinPermissions',
      (api: ReturnType<typeof createPluginsApi>) => api.requestBuiltinPermissions('cua-driver'),
    ],
  ])('%s rejects an IPC ok:false envelope as a readable Error', async (_name, invoke) => {
    const api = createPluginsApi(
      createIpcRenderer({ ok: false, error: 'Plugin registry is unavailable.' })
    );

    await expect(invoke(api)).rejects.toThrow('Plugin registry is unavailable.');
  });

  it('uses a stable fallback when IPC omits a readable error message', async () => {
    const api = createPluginsApi(createIpcRenderer({ ok: false, error: { code: 'E_PLUGIN' } }));

    await expect(api.list()).rejects.toThrow('Plugin operation failed.');
  });

  it.each([
    [
      'installOrUpdateBuiltin',
      (api: ReturnType<typeof createPluginsApi>) => api.installOrUpdateBuiltin('cua-driver'),
    ],
    [
      'repairBuiltin',
      (api: ReturnType<typeof createPluginsApi>) => api.repairBuiltin('cua-driver'),
    ],
  ])('%s keeps the safe managed-install diagnostic unchanged', async (_name, invoke) => {
    const api = createPluginsApi(
      createIpcRenderer({
        ok: false,
        code: 'plugin_operation_failed',
        error: 'CUA Driver managed install failed (phase: downloading; code: checksum-mismatch).',
      })
    );

    await expect(invoke(api)).rejects.toThrow(
      'CUA Driver managed install failed (phase: downloading; code: checksum-mismatch).'
    );
  });

  it('preserves successful response values', async () => {
    const registry = { plugins: [] };
    const ipcRenderer = createIpcRenderer(registry);
    const api = createPluginsApi(ipcRenderer);

    await expect(api.list()).resolves.toBe(registry);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('plugins:list');
  });

  it('resolves a dropped File path through the preload webUtils boundary', () => {
    const resolver = vi.fn().mockReturnValue('/tmp/plugin.zip');
    const api = createPluginsApi(createIpcRenderer({ ok: true }), resolver);
    const file = {} as File;

    expect(api.getPathForFile(file)).toBe('/tmp/plugin.zip');
    expect(resolver).toHaveBeenCalledWith(file);
  });
});
