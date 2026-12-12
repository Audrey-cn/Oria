import type { IpcRenderer } from 'electron';
import { onIpcEvent } from './helpers';
import type { ComputerUseState } from '../modules/computer-use/service';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createComputerUseApi(ipcRenderer: IpcRenderer) {
  return {
    start: (action: string) =>
      ipcRenderer.invoke(ch('computer-use:start'), action) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    stop: () =>
      ipcRenderer.invoke(ch('computer-use:stop')) as Promise<{ ok: boolean; error?: string }>,

    getState: () => ipcRenderer.invoke(ch('computer-use:get-state')) as Promise<ComputerUseState>,

    updateScreenshot: (dataUrl: string) =>
      ipcRenderer.invoke(ch('computer-use:update-screenshot'), dataUrl) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    onStateChanged: (callback: (state: ComputerUseState) => void) =>
      onIpcEvent<ComputerUseState>(ipcRenderer, 'computer-use:state-changed', callback),
  };
}
