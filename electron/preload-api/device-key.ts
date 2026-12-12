import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface DeviceKeyInfo {
  deviceId: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export function createDeviceKeyApi(ipcRenderer: IpcRenderer) {
  return {
    get: (): Promise<DeviceKeyInfo | null> => ipcRenderer.invoke(ch('device-key:get')),
    generate: (): Promise<DeviceKeyInfo> => ipcRenderer.invoke(ch('device-key:generate')),
    rotate: (): Promise<DeviceKeyInfo> => ipcRenderer.invoke(ch('device-key:rotate')),
    sign: (payload: string): Promise<string> => ipcRenderer.invoke(ch('device-key:sign'), payload),
  };
}
