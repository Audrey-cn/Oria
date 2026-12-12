export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: string;
  module?: string;
  data?: unknown;
}

export interface LoggerConfig {
  level: LogLevel;
  maxEntries: number;
}
