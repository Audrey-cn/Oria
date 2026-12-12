import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type FlagValue = boolean | string | number;
type RuntimeMutableFlag = 'enableComputerUse' | 'enableSSH';

export function createFeatureFlagsApi(ipcRenderer: IpcRenderer) {
  return {
    getAll: (): Promise<Record<string, FlagValue>> =>
      ipcRenderer.invoke(ch('feature-flags:get-all')),

    get: (name: string): Promise<FlagValue | undefined> =>
      ipcRenderer.invoke(ch('feature-flags:get'), name),

    isEnabled: (name: string): Promise<boolean> =>
      ipcRenderer.invoke(ch('feature-flags:is-enabled'), name),

    set: (name: RuntimeMutableFlag, value: boolean): Promise<boolean> =>
      ipcRenderer.invoke(ch('feature-flags:set'), name, value),
  };
}
