import type { IpcMainInvokeEvent } from 'electron';
import { loggerService } from '../modules/logger';

const moduleLog = loggerService.createModuleLogger('ipc');

/**
 * Wraps an IPC invoke handler so that any uncaught error is logged before it
 * propagates to the renderer.  The original error is always re-thrown so the
 * renderer's `invoke()` rejects as expected.
 *
 * Usage: wrap the handler and pass the channel name for log attribution.
 */
export function wrapIpcHandler<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>
): (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> {
  return async (event: IpcMainInvokeEvent, ...args: TArgs): Promise<TResult> => {
    try {
      return await handler(event, ...args);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      moduleLog.error(
        `[${channel}] ${message}`,
        error instanceof Error ? { stack: error.stack } : undefined
      );
      throw error;
    }
  };
}
