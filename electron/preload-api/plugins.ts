import { webUtils, type IpcRenderer } from 'electron';
import type {
  AddLocalPluginRequest,
  AddMarketplaceSourceRequest,
  InstallLocalPluginPackageRequest,
} from '../modules/plugins/types';
import { INVOKE_CHANNELS } from '../shared/ipc-channels';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

const PLUGIN_OPERATION_FAILED = 'Plugin operation failed.';

async function unwrapPluginInvocation<T>(invocation: Promise<T>): Promise<T> {
  const result: unknown = await invocation;
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const error = 'error' in result ? result.error : undefined;
    throw new Error(
      typeof error === 'string' && error.trim().length > 0 ? error : PLUGIN_OPERATION_FAILED
    );
  }
  return result as T;
}

export function createPluginsApi(
  ipcRenderer: IpcRenderer,
  getPathForFile: (file: File) => string = (file) => webUtils.getPathForFile(file)
) {
  return {
    getPathForFile,
    list: () =>
      unwrapPluginInvocation(ipcRenderer.invoke(ch('plugins:list') satisfies InvokeChannelName)),
    setEnabled: (pluginId: string, enabled: boolean) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:set-enabled') satisfies InvokeChannelName, {
          pluginId,
          enabled,
        })
      ),
    addLocal: (request: AddLocalPluginRequest) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:add-local') satisfies InvokeChannelName, request)
      ),
    selectLocalPackage: () =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:select-local-package') satisfies InvokeChannelName)
      ),
    installLocalPackage: (request: InstallLocalPluginPackageRequest) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:install-local-package') satisfies InvokeChannelName, request)
      ),
    remove: (pluginId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:remove') satisfies InvokeChannelName, pluginId)
      ),
    getPluginDetails: (pluginId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:get-details') satisfies InvokeChannelName, pluginId)
      ),
    listMarketplace: () =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:list-marketplace') satisfies InvokeChannelName)
      ),
    listMarketplaceSources: () =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:list-marketplace-sources') satisfies InvokeChannelName)
      ),
    addMarketplaceSource: (request: AddMarketplaceSourceRequest) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(
          ch('plugins:add-marketplace-source') satisfies InvokeChannelName,
          request
        )
      ),
    removeMarketplaceSource: (sourceId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(
          ch('plugins:remove-marketplace-source') satisfies InvokeChannelName,
          sourceId
        )
      ),
    refreshMarketplaceSource: (sourceId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(
          ch('plugins:refresh-marketplace-source') satisfies InvokeChannelName,
          sourceId
        )
      ),
    installFromMarketplace: (pluginId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:install-marketplace') satisfies InvokeChannelName, pluginId)
      ),
    updateFromMarketplace: (pluginId: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:update-marketplace') satisfies InvokeChannelName, pluginId)
      ),
    listBuiltin: () =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:list-builtin') satisfies InvokeChannelName)
      ),
    setBuiltinEnabled: (id: string, enabled: boolean) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:set-builtin-enabled') satisfies InvokeChannelName, {
          id,
          enabled,
        })
      ),
    installOrUpdateBuiltin: (id: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:install-or-update-builtin') satisfies InvokeChannelName, id)
      ),
    repairBuiltin: (id: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:repair-builtin') satisfies InvokeChannelName, id)
      ),
    repairBuiltinIntegration: (id: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:repair-builtin-integration') satisfies InvokeChannelName, id)
      ),
    uninstallBuiltin: (id: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(ch('plugins:uninstall-builtin') satisfies InvokeChannelName, id)
      ),
    requestBuiltinPermissions: (id: string) =>
      unwrapPluginInvocation(
        ipcRenderer.invoke(
          ch('plugins:request-builtin-permissions') satisfies InvokeChannelName,
          id
        )
      ),
  };
}
