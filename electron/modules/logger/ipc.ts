import { ipcMain } from 'electron';
import { app } from 'electron';
import { readFileSync } from 'fs';
import { resolveDailyLogPath } from './paths';
import { loggerService } from './service';
import { windowRegistryService } from '../window-registry';

type LoggerIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function assertMainWindowAuthorized(event: LoggerIpcEvent | null | undefined): void {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

function currentLogFilePath(): string {
  return resolveDailyLogPath(app.getPath('logs'), new Date().toISOString().slice(0, 10));
}

export function registerLoggerIpc(): void {
  // The main-process log is a whole-app diagnostic surface: it carries other
  // sessions' paths, prompts and provider errors. Thread and quick windows get
  // the same full preload, so every read and every mutation of that surface is
  // main-window-only. `write-renderer-log` below is the one exception.
  ipcMain.handle(
    'logger:get-entries',
    async (event, level?: string, limit?: number, module?: string) => {
      assertMainWindowAuthorized(event);
      return loggerService.getEntries(level as 'debug' | 'info' | 'warn' | 'error', limit, module);
    }
  );

  ipcMain.handle('logger:clear', async (event) => {
    assertMainWindowAuthorized(event);
    loggerService.clear();
  });

  ipcMain.handle('logger:get-config', async (event) => {
    assertMainWindowAuthorized(event);
    return loggerService.getConfig();
  });

  ipcMain.handle(
    'logger:set-config',
    async (event, config: Parameters<typeof loggerService.configure>[0]) => {
      assertMainWindowAuthorized(event);
      return loggerService.configure(config);
    }
  );

  ipcMain.handle('logger:get-recent-logs', async (event, lines?: number, module?: string) => {
    assertMainWindowAuthorized(event);
    const entries = loggerService.getEntries(undefined, lines, module);
    return entries
      .map((e) => `[${e.timestamp}] [${e.level}]${e.module ? ` [${e.module}]` : ''} ${e.message}`)
      .join('\n');
  });

  ipcMain.handle('logger:get-entries-after', async (event, since: string, limit?: number) => {
    assertMainWindowAuthorized(event);
    // First check in-memory entries
    const memEntries = loggerService.getEntriesAfter(since, limit);
    if (memEntries.length > 0) {
      return memEntries;
    }
    // Fallback: read from today's log file and parse
    try {
      const content = readFileSync(currentLogFilePath(), 'utf-8');
      const lines = content.split('\n').filter((line: string) => line.trim());
      const parsed: { level: string; message: string; timestamp: string; module?: string }[] = [];
      for (const line of lines) {
        const match = line.match(/^\[([^\]]+)\]\s*\[([A-Za-z]+)\]\s*(?:\[([^\]]*)\])?\s*(.+)$/);
        if (!match) continue;
        const [, timestamp, level, module, message] = match;
        if (timestamp > since) {
          parsed.push({ timestamp, level: level.toLowerCase(), module: module || 'app', message });
        }
      }
      if (limit) {
        return parsed.slice(0, limit);
      }
      return parsed;
    } catch {
      return [];
    }
  });

  ipcMain.handle('logger:get-log-dir', async (event) => {
    assertMainWindowAuthorized(event);
    return app.getPath('logs');
  });

  ipcMain.handle('logger:get-log-file-path', async (event) => {
    assertMainWindowAuthorized(event);
    return currentLogFilePath();
  });

  ipcMain.handle('logger:open-log-file', async (event) => {
    assertMainWindowAuthorized(event);
    const { shell } = await import('electron');
    const error = await shell.openPath(app.getPath('logs'));
    if (error) throw new Error(error);
  });

  // Stays open to every window: this is the shared renderer log sink
  // (src/shared/services/logger.ts), it is append-only, and it returns no log
  // content. Restricting it would silently drop thread/quick-window diagnostics.
  ipcMain.handle(
    'logger:write-renderer-log',
    async (_event, level: string, module: string, message: string, data?: unknown) => {
      loggerService.log(level as 'debug' | 'info' | 'warn' | 'error', message, module, data);
    }
  );

  ipcMain.handle('logger:read-log-file', async (event) => {
    assertMainWindowAuthorized(event);
    try {
      return readFileSync(currentLogFilePath(), 'utf-8');
    } catch {
      return '';
    }
  });

  ipcMain.handle('logger:clear-entries', async (event) => {
    assertMainWindowAuthorized(event);
    loggerService.clearEntries();
  });
}
