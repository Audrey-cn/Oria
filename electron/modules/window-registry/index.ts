import { ipcMain } from 'electron';
import { windowRegistryService } from './service';

export { windowRegistryService };
export type {
  WindowDeliveryResult,
  WindowEntry,
  WindowRegistration,
  WindowRegistryState,
  WindowType,
} from './types';

export interface MainWindowIpcEvent {
  sender?: {
    id?: number;
    isDestroyed?: () => boolean;
    mainFrame?: unknown;
  };
  senderFrame?: unknown;
}

/**
 * True when the IPC sender is a live, registered main window and (when frame
 * metadata is present) the call originates from its main frame.
 */
export function isMainWindowSender(event: MainWindowIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  if (
    event &&
    'senderFrame' in event &&
    event.senderFrame !== undefined &&
    sender.mainFrame !== undefined &&
    event.senderFrame !== sender.mainFrame
  ) {
    return false;
  }
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

/** Register an ipcMain.handle channel restricted to the live main window's main frame. */
export function handleMainWindowIpc<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: MainWindowIpcEvent, ...args: TArgs) => TResult | Promise<TResult>,
  onDenied?: () => TResult
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isMainWindowSender(event as MainWindowIpcEvent)) {
      if (onDenied) return onDenied();
      throw new Error('Main window access required.');
    }
    return handler(event as MainWindowIpcEvent, ...(args as TArgs));
  });
}
