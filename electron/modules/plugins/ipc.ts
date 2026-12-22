import { BrowserWindow, dialog, ipcMain } from 'electron';
import { INVOKE_CHANNELS } from '../../shared/ipc-channels';
import { connectorMutationsReady } from './connector-startup';
import { pluginRegistryService } from './service';
import {
  serializeMarketplacePluginForRenderer,
  serializeMarketplaceSourceForRenderer,
} from './plugin-registry';
import type {
  AddLocalPluginRequest,
  AddMarketplaceSourceRequest,
  InstallLocalPluginPackageRequest,
  PluginIpcFailure,
} from './types';
import { assertValidPluginId } from './plugin-paths';
import {
  CuaDriverManagedInstallError,
  formatCuaDriverManagedInstallError,
  isCuaDriverManagedInstallTelemetry,
} from './builtin-plugins';
import { windowRegistryService } from '../window-registry';

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

type MainWindowIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function mainWindowAuthorized(event: MainWindowIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

function mainWindowAccessError(): PluginIpcFailure {
  return {
    ok: false,
    code: 'plugin_access_denied',
    error: 'Main window access required.',
  };
}

function pluginOperationError(): PluginIpcFailure {
  return {
    ok: false,
    code: 'plugin_operation_failed',
    error: 'Plugin operation failed.',
  };
}

function managedInstallOperationError(
  error: unknown
): Omit<PluginIpcFailure, 'error'> & { error: string } {
  if (
    error instanceof CuaDriverManagedInstallError &&
    isCuaDriverManagedInstallTelemetry(error.phase, error.code)
  ) {
    return {
      ...pluginOperationError(),
      error: formatCuaDriverManagedInstallError(error.phase, error.code),
    };
  }
  return pluginOperationError();
}

function readTogglePayload(
  payload: unknown,
  idKey: 'pluginId' | 'id'
): { id: string; enabled: boolean } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Plugin toggle payload must be an object.');
  }
  const record = payload as Record<string, unknown>;
  const id = assertValidPluginId(record[idKey]);
  if (typeof record.enabled !== 'boolean') {
    throw new TypeError('Plugin enabled must be a boolean.');
  }
  return { id, enabled: record.enabled };
}

export function registerPluginRegistryIpc(): void {
  ipcMain.handle('plugins:list' satisfies InvokeChannelName, async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return await pluginRegistryService.list();
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle(
    'plugins:set-enabled' satisfies InvokeChannelName,
    async (event, payload: unknown) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        if (!(await connectorMutationsReady())) return pluginOperationError();
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        const { id, enabled } = readTogglePayload(payload, 'pluginId');
        return await pluginRegistryService.setEnabled(id, enabled);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:add-local' satisfies InvokeChannelName,
    async (event, request: AddLocalPluginRequest) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        if (!(await connectorMutationsReady())) return pluginOperationError();
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        return await pluginRegistryService.addLocal(request);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle('plugins:select-local-package' satisfies InvokeChannelName, async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const options = {
        title: 'Select plugin package',
        properties: ['openFile', 'openDirectory'],
        filters: [
          { name: 'Plugin packages', extensions: ['json', 'zip'] },
          { name: 'All files', extensions: ['*'] },
        ],
      } satisfies Electron.OpenDialogOptions;
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle(
    'plugins:install-local-package' satisfies InvokeChannelName,
    async (event, request: InstallLocalPluginPackageRequest) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        if (!(await connectorMutationsReady())) return pluginOperationError();
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        return await pluginRegistryService.installLocalPackage(request);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle('plugins:remove' satisfies InvokeChannelName, async (event, pluginId: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      if (!(await connectorMutationsReady())) return pluginOperationError();
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      return await pluginRegistryService.remove(assertValidPluginId(pluginId));
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle(
    'plugins:get-details' satisfies InvokeChannelName,
    async (event, pluginId: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.getPluginDetails(assertValidPluginId(pluginId));
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle('plugins:list-marketplace' satisfies InvokeChannelName, async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return (await pluginRegistryService.listMarketplace()).map(
        serializeMarketplacePluginForRenderer
      );
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle('plugins:list-marketplace-sources' satisfies InvokeChannelName, async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return (await pluginRegistryService.listMarketplaceSources()).map(
        serializeMarketplaceSourceForRenderer
      );
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle(
    'plugins:add-marketplace-source' satisfies InvokeChannelName,
    async (event, request: AddMarketplaceSourceRequest) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return (await pluginRegistryService.addMarketplaceSource(request)).map(
          serializeMarketplaceSourceForRenderer
        );
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:remove-marketplace-source' satisfies InvokeChannelName,
    async (event, sourceId: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return (
          await pluginRegistryService.removeMarketplaceSource(
            assertValidPluginId(sourceId, 'Marketplace source id')
          )
        ).map(serializeMarketplaceSourceForRenderer);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:refresh-marketplace-source' satisfies InvokeChannelName,
    async (event, sourceId: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return (
          await pluginRegistryService.refreshMarketplaceSource(
            assertValidPluginId(sourceId, 'Marketplace source id')
          )
        ).map(serializeMarketplaceSourceForRenderer);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:install-marketplace' satisfies InvokeChannelName,
    async (event, pluginId: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        if (!(await connectorMutationsReady())) return pluginOperationError();
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        return await pluginRegistryService.installFromMarketplace(assertValidPluginId(pluginId));
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:update-marketplace' satisfies InvokeChannelName,
    async (event, pluginId: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        if (!(await connectorMutationsReady())) return pluginOperationError();
        if (!mainWindowAuthorized(event)) return mainWindowAccessError();
        return await pluginRegistryService.updateFromMarketplace(assertValidPluginId(pluginId));
      } catch {
        return pluginOperationError();
      }
    }
  );

  // ── Built-in plugins ────────────────────────────────────────────────────────

  ipcMain.handle('plugins:list-builtin' satisfies InvokeChannelName, async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    try {
      return await pluginRegistryService.listBuiltin();
    } catch {
      return pluginOperationError();
    }
  });

  ipcMain.handle(
    'plugins:set-builtin-enabled' satisfies InvokeChannelName,
    async (event, payload: unknown) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        const { id, enabled } = readTogglePayload(payload, 'id');
        return await pluginRegistryService.setBuiltinEnabled(id, enabled);
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:install-or-update-builtin' satisfies InvokeChannelName,
    async (event, id: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.installOrUpdateBuiltin(assertValidPluginId(id));
      } catch (error) {
        return managedInstallOperationError(error);
      }
    }
  );

  ipcMain.handle(
    'plugins:repair-builtin' satisfies InvokeChannelName,
    async (event, id: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.repairBuiltin(assertValidPluginId(id));
      } catch (error) {
        return managedInstallOperationError(error);
      }
    }
  );

  ipcMain.handle(
    'plugins:repair-builtin-integration' satisfies InvokeChannelName,
    async (event, id: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.repairBuiltinIntegration(assertValidPluginId(id));
      } catch {
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:uninstall-builtin' satisfies InvokeChannelName,
    async (event, id: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.uninstallBuiltin(assertValidPluginId(id));
      } catch (error) {
        const { CUA_DRIVER_MANAGED_CLEANUP_ERROR_MESSAGE, CuaDriverManagedCleanupError } =
          await import('./builtin-plugins');
        if (error instanceof CuaDriverManagedCleanupError) {
          return {
            ...pluginOperationError(),
            error: CUA_DRIVER_MANAGED_CLEANUP_ERROR_MESSAGE,
          };
        }
        return pluginOperationError();
      }
    }
  );

  ipcMain.handle(
    'plugins:request-builtin-permissions' satisfies InvokeChannelName,
    async (event, id: string) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      try {
        return await pluginRegistryService.requestBuiltinPermissions(assertValidPluginId(id));
      } catch {
        return pluginOperationError();
      }
    }
  );
}
