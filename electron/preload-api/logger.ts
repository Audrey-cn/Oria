import type { IpcRenderer } from 'electron';
import { invokeWithTimeout } from './helpers';

const DEFAULT_TIMEOUT = 8_000;
const WRITE_TIMEOUT = 5_000;

export function createLoggerApi(ipcRenderer: IpcRenderer) {
  return {
    getRecentLogs: (lines?: number, module?: string) =>
      invokeWithTimeout(ipcRenderer, 'logger:get-recent-logs', DEFAULT_TIMEOUT, lines, module),
    getLogFilePath: () =>
      invokeWithTimeout(ipcRenderer, 'logger:get-log-file-path', DEFAULT_TIMEOUT),
    getLogDir: () => invokeWithTimeout(ipcRenderer, 'logger:get-log-dir', DEFAULT_TIMEOUT),
    openLogFile: () => invokeWithTimeout(ipcRenderer, 'logger:open-log-file', DEFAULT_TIMEOUT),
    writeLog: (level: string, module: string, message: string, data?: unknown) =>
      invokeWithTimeout(
        ipcRenderer,
        'logger:write-renderer-log',
        WRITE_TIMEOUT,
        level,
        module,
        message,
        data
      ),
    readLogFile: () => invokeWithTimeout(ipcRenderer, 'logger:read-log-file', DEFAULT_TIMEOUT),
    getEntriesAfter: (since: string, limit?: number) =>
      invokeWithTimeout(ipcRenderer, 'logger:get-entries-after', DEFAULT_TIMEOUT, since, limit),
    clearEntries: () => invokeWithTimeout(ipcRenderer, 'logger:clear-entries', DEFAULT_TIMEOUT),
  };
}
