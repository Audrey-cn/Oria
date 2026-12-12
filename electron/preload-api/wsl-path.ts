import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createWslPathApi(ipcRenderer: IpcRenderer) {
  return {
    convert: (path: string, target: 'wsl' | 'windows'): Promise<string> =>
      ipcRenderer.invoke(ch('wsl-path:convert'), path, target),
    detectDistro: (): Promise<string | null> => ipcRenderer.invoke(ch('wsl-path:detect-distro')),
    isWslPath: (path: string): Promise<boolean> =>
      ipcRenderer.invoke(ch('wsl-path:is-wsl-path'), path),
  };
}
