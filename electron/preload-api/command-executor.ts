import type { IpcRenderer } from 'electron';
import { onIpcEvent } from './helpers';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createCommandExecutorApi(ipcRenderer: IpcRenderer) {
  return {
    execute: (command: string, cwd: string, env?: Record<string, string>) =>
      ipcRenderer.invoke(ch('command-executor:execute'), command, cwd, env),
    cancel: (id: string) => ipcRenderer.invoke(ch('command-executor:cancel'), id),
    getStatus: (id: string) => ipcRenderer.invoke(ch('command-executor:get-status'), id),
    listActive: () => ipcRenderer.invoke(ch('command-executor:list-active')),
    updateConfig: (updates: Record<string, unknown>) =>
      ipcRenderer.invoke(ch('command-executor:update-config'), updates),
    getConfig: () => ipcRenderer.invoke(ch('command-executor:get-config')),
    onOutput: (callback: (data: { id: string; stream: string; data: string }) => void) =>
      onIpcEvent(ipcRenderer, 'command-executor:on-output', callback),
    onComplete: (callback: (data: { execution: Record<string, unknown> }) => void) =>
      onIpcEvent(ipcRenderer, 'command-executor:on-complete', callback),
  };
}
