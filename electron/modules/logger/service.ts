import type { LogEntry, LoggerConfig, LogLevel } from './types';
import { app } from 'electron';
import {
  existsSync,
  mkdirSync,
  appendFileSync,
  statSync,
  renameSync,
  unlinkSync,
  readdirSync,
} from 'fs';
import { join } from 'path';
import { dailyLogPath } from './paths';
import { redactString, redactValue } from '../../shared/sentry-pii-scrubber';

const LOG_LEVEL_PRIORITY: Record<string, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

interface ModuleLogger {
  debug: (message: string, data?: unknown) => void;
  info: (message: string, data?: unknown) => void;
  warn: (message: string, data?: unknown) => void;
  error: (message: string, data?: unknown) => void;
}

/** Max size of a single log file before rotation (5 MB). */
const MAX_LOG_FILE_SIZE = 5 * 1024 * 1024;
/** Max rotated files per day (current + 5 rotated = 6 total). */
const MAX_ROTATED_FILES = 5;
/** Total daily budget across all files for one day (30 MB). */
const DAILY_BUDGET = 30 * 1024 * 1024;
/** Number of days to keep old log files. */
const LOG_RETENTION_DAYS = 14;

class LoggerService {
  private config: LoggerConfig = {
    level: 'info',
    maxEntries: 1000,
  };

  private entries: LogEntry[] = [];

  constructor() {
    this.cleanupOldLogs();
  }

  private getLogDir(): string {
    try {
      return app.getPath('logs');
    } catch {
      return '';
    }
  }

  private getLogFilePath(date: string): string {
    try {
      const logDir = this.getLogDir();
      if (!logDir) return '';
      if (!existsSync(logDir)) {
        mkdirSync(logDir, { recursive: true });
      }
      return dailyLogPath(logDir, date);
    } catch {
      return '';
    }
  }

  /**
   * Rotate the current log file if it exceeds MAX_LOG_FILE_SIZE.
   * Chain: current -> .1 -> .2 -> ... -> .5 (delete .5 first).
   * Skips writing if the total daily budget is already exceeded.
   */
  private rotateLogFileIfNeeded(filePath: string, date: string): boolean {
    try {
      if (!existsSync(filePath)) return true;

      const size = statSync(filePath).size;
      if (size < MAX_LOG_FILE_SIZE) return true;

      const logDir = this.getLogDir();

      // Check total daily budget before allowing further writes
      let totalSize = size;
      for (let i = 1; i <= MAX_ROTATED_FILES; i++) {
        const rotatedPath = dailyLogPath(logDir, date, i);
        if (existsSync(rotatedPath)) {
          totalSize += statSync(rotatedPath).size;
        }
      }
      if (totalSize >= DAILY_BUDGET) return false;

      // Rotate: delete .5, then shift .4→.5, .3→.4, ..., current→.1
      const last = dailyLogPath(logDir, date, MAX_ROTATED_FILES);
      if (existsSync(last)) {
        unlinkSync(last);
      }
      for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
        const from = dailyLogPath(logDir, date, i);
        const to = dailyLogPath(logDir, date, i + 1);
        if (existsSync(from)) {
          renameSync(from, to);
        }
      }
      renameSync(filePath, dailyLogPath(logDir, date, 1));
      return true;
    } catch {
      // Rotation failure should never prevent logging
      return true;
    }
  }

  /**
   * Delete log files older than LOG_RETENTION_DAYS.
   * Compares the embedded date in current and legacy daily logs.
   */
  private cleanupOldLogs(): void {
    try {
      const logDir = this.getLogDir();
      if (!logDir || !existsSync(logDir)) return;

      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - LOG_RETENTION_DAYS);
      const cutoffStr = cutoff.toISOString().slice(0, 10);

      const files = readdirSync(logDir);
      for (const file of files) {
        const match = file.match(/^(?:oria|newcc)-(\d{4}-\d{2}-\d{2})(?:\.\d+)?\.log$/);
        if (!match) continue;
        if (match[1] < cutoffStr) {
          try {
            unlinkSync(join(logDir, file));
          } catch {
            // ignore individual file deletion errors
          }
        }
      }
    } catch {
      // cleanup failure is non-fatal
    }
  }

  configure(config: Partial<LoggerConfig>): LoggerConfig {
    this.config = { ...this.config, ...config };
    return { ...this.config };
  }

  getConfig(): LoggerConfig {
    return { ...this.config };
  }

  log(level: LogEntry['level'], message: string, module?: string, data?: unknown): void {
    if (LOG_LEVEL_PRIORITY[level] < LOG_LEVEL_PRIORITY[this.config.level]) {
      return;
    }

    const entry: LogEntry = {
      level,
      message: redactString(message),
      timestamp: new Date().toISOString(),
      ...(module ? { module } : {}),
      ...(data !== undefined ? { data: redactValue(data) } : {}),
    };

    this.entries.push(entry);

    try {
      const date = entry.timestamp.slice(0, 10);
      const filePath = this.getLogFilePath(date);
      if (filePath) {
        if (!this.rotateLogFileIfNeeded(filePath, date)) return; // budget exceeded
        const line = `[${entry.timestamp}] [${entry.level.toUpperCase()}]${entry.module ? ` [${entry.module}]` : ''} ${entry.message}${entry.data !== undefined ? ` ${typeof entry.data === 'string' ? entry.data : JSON.stringify(entry.data)}` : ''}\n`;
        appendFileSync(filePath, line, 'utf-8');
      }
    } catch {
      // ignore file write errors
    }

    if (this.entries.length > this.config.maxEntries) {
      this.entries = this.entries.slice(-this.config.maxEntries);
    }
  }

  createModuleLogger(moduleName: string): ModuleLogger {
    const logLevel = (level: LogLevel, message: string, data?: unknown) => {
      this.log(level, message, moduleName, data);
    };
    return {
      debug: (message, data) => logLevel('debug', message, data),
      info: (message, data) => logLevel('info', message, data),
      warn: (message, data) => logLevel('warn', message, data),
      error: (message, data) => logLevel('error', message, data),
    };
  }

  getEntries(level?: LogEntry['level'], limit?: number, module?: string): LogEntry[] {
    let filtered = level ? this.entries.filter((e) => e.level === level) : this.entries;
    if (module) {
      filtered = filtered.filter(
        (e) =>
          e.module === module ||
          e.module?.startsWith(`${module}/`) ||
          e.module?.startsWith(`${module}.`)
      );
    }
    if (limit) {
      filtered = filtered.slice(-limit);
    }
    return filtered;
  }

  /**
   * Return entries whose timestamp is strictly after `since`.
   * Only checks in-memory buffer.
   */
  getEntriesAfter(since: string, limit?: number): LogEntry[] {
    const filtered = this.entries.filter((e) => e.timestamp > since);
    if (limit) {
      return filtered.slice(0, limit);
    }
    return filtered;
  }

  clear(): void {
    this.entries = [];
  }

  /**
   * Clear all in-memory log entries. Alias for clear() for IPC compatibility.
   */
  clearEntries(): void {
    this.entries = [];
  }
}

export const loggerService = new LoggerService();

/**
 * Factory function for the DI container.
 * Creates a fresh LoggerService instance — no dependencies required.
 */
export function createLoggerService(): LoggerService {
  return new LoggerService();
}
