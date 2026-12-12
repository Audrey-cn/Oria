import { contextBridge, ipcRenderer } from 'electron';
import { createQuickCompanionApi } from './preload-api/companion';
import { createQuickApi } from './preload-api/quick';

const api = createQuickApi(ipcRenderer);
contextBridge.exposeInMainWorld(
  'electronAPI',
  process.argv.includes('--oria-desktop-companion')
    ? { ...api, companion: createQuickCompanionApi(ipcRenderer) }
    : api
);
