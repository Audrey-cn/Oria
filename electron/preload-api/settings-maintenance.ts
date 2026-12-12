import type { IpcRenderer } from 'electron';
import type {
  ClearBrowsingDataResult,
  ClearRuntimeCacheResult,
  ExportLocalDataResult,
} from '../modules/settings-maintenance';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export function createSettingsMaintenanceApi(ipcRenderer: IpcRenderer) {
  return {
    exportData: () =>
      ipcRenderer.invoke(ch('settings-maintenance:export-data')) as Promise<ExportLocalDataResult>,
    clearCache: () =>
      ipcRenderer.invoke(
        ch('settings-maintenance:clear-cache')
      ) as Promise<ClearRuntimeCacheResult>,
    clearBrowsingHistory: () =>
      ipcRenderer.invoke(
        ch('settings-maintenance:clear-browsing-history')
      ) as Promise<ClearBrowsingDataResult>,
    clearCookies: () =>
      ipcRenderer.invoke(
        ch('settings-maintenance:clear-cookies')
      ) as Promise<ClearBrowsingDataResult>,
    clearSiteData: () =>
      ipcRenderer.invoke(
        ch('settings-maintenance:clear-site-data')
      ) as Promise<ClearBrowsingDataResult>,
    clearDownloads: () =>
      ipcRenderer.invoke(
        ch('settings-maintenance:clear-downloads')
      ) as Promise<ClearBrowsingDataResult>,
  };
}
