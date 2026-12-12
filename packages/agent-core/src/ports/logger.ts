/**
 * Logger port — structured, leveled logging. Optional in the loop (a no-op
 * default is used when absent). The Electron adapter bridges this to New CC's
 * loggerService so native runs are observable in the dev log.
 */

export type LogMeta = Record<string, unknown>;

export interface Logger {
  debug(message: string, meta?: LogMeta): void;
  info(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  error(message: string, meta?: LogMeta): void;
}

/** A Logger that discards everything (default when no logger is injected). */
export const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
