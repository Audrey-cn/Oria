import { contextBridge, ipcRenderer } from 'electron';
import { createElectronApi } from './preload-api';
import { withSshDiscoveryAvailability } from './preload-api/ssh';
import { createComputerWindowApi } from './preload-api/sandbox';
import { COMPUTER_WINDOW_ARGUMENT } from './shared/computer-window';

const api = process.argv.includes(COMPUTER_WINDOW_ARGUMENT)
  ? { sandbox: createComputerWindowApi(ipcRenderer) }
  : withSshDiscoveryAvailability(createElectronApi(ipcRenderer));
contextBridge.exposeInMainWorld('electronAPI', api);
