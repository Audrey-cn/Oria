import { BrowserWindow, ipcMain } from 'electron';
import {
  installFoundInPageForwarder,
  performFind,
  stopFind,
  type FindInPageOptions,
} from './index';

/**
 * Lazily-installed `found-in-page` forwarder per sender webContents. One
 * uninstall fn per webContents id, pruned when the sender goes away —
 * Electron does not auto-detach webContents listeners on close, so the map
 * is the cleanup path.
 */
const foundInPageForwarders = new Map<number, () => void>();

function ensureFoundInPageForwarder(sender: Electron.WebContents): void {
  if (foundInPageForwarders.has(sender.id)) {
    return;
  }

  const uninstall = installFoundInPageForwarder(sender);
  foundInPageForwarders.set(sender.id, uninstall);

  sender.once('destroyed', () => {
    foundInPageForwarders.get(sender.id)?.();
    foundInPageForwarders.delete(sender.id);
  });
}

function normalizeOptions(value: unknown): FindInPageOptions {
  if (!value || typeof value !== 'object') {
    return {};
  }
  const candidate = value as Record<string, unknown>;
  return {
    forward: typeof candidate.forward === 'boolean' ? candidate.forward : undefined,
    findNext: typeof candidate.findNext === 'boolean' ? candidate.findNext : undefined,
  };
}

export function registerFindInPageIpc(): void {
  // Find must run against the requesting window, not a global — otherwise
  // Cmd+F pressed in a secondary window would search the primary and the
  // match counter would report matches the user can't see. Resolve the
  // sender through `BrowserWindow.fromWebContents(event.sender)` and
  // forward `found-in-page` results back to that same sender.
  ipcMain.handle('find-in-page:start', (event, query: unknown, options: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false as const, error: 'No window available for find-in-page.' };
    }

    ensureFoundInPageForwarder(event.sender);
    // The match count arrives asynchronously via `found-in-page` events;
    // the synchronous reply only confirms the request was accepted.
    performFind(event.sender, typeof query === 'string' ? query : '', normalizeOptions(options));
    return { ok: true as const };
  });

  ipcMain.handle('find-in-page:stop', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false as const, error: 'No window available for find-in-page.' };
    }

    stopFind(event.sender);
    return { ok: true as const };
  });
}
