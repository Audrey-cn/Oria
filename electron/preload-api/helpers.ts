import type { IpcRenderer, IpcRendererEvent } from 'electron';

export type Unsubscribe = () => void;

export function onIpcEvent<T>(
  ipcRenderer: IpcRenderer,
  channel: string,
  callback: (data: T) => void
): Unsubscribe {
  const handler = (_event: IpcRendererEvent, data: T) => callback(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

export class IpcTimeoutError extends Error {
  constructor(channel: string, ms: number) {
    super(`IPC call to "${channel}" timed out after ${ms}ms`);
    this.name = 'IpcTimeoutError';
  }
}

export function invokeWithTimeout(
  ipcRenderer: IpcRenderer,
  channel: string,
  timeoutMs: number,
  ...args: unknown[]
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new IpcTimeoutError(channel, timeoutMs));
      }
    }, timeoutMs);

    ipcRenderer.invoke(channel, ...args).then(
      (result) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(result);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      }
    );
  });
}
