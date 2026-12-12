type LogLevel = 'debug' | 'info' | 'warn' | 'error';

function writeLog(level: LogLevel, module: string, message: string, data?: unknown): void {
  const api = window.electronAPI?.logger;
  if (api?.writeLog) {
    api.writeLog(level, module, message, data).catch(() => {
      // Silently ignore write failures in production logging
    });
  }
}

export interface ModuleLogger {
  debug: (message: string, data?: unknown) => void;
  info: (message: string, data?: unknown) => void;
  warn: (message: string, data?: unknown) => void;
  error: (message: string, data?: unknown) => void;
}

export function createModuleLogger(module: string): ModuleLogger {
  return {
    debug: (message, data) => writeLog('debug', module, message, data),
    info: (message, data) => writeLog('info', module, message, data),
    warn: (message, data) => writeLog('warn', module, message, data),
    error: (message, data) => writeLog('error', module, message, data),
  };
}
