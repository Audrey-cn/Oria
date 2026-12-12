import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/**
 * Link title bridge (F20, official Hermes Desktop parity — flat top-level
 * shape matching the official preload's `fetchLinkTitle`). Main resolves a
 * URL's page title in two tiers — curl first, a hidden BrowserWindow
 * fallback for bot-walled / JS-rendered pages — and returns `''` when the
 * title is unresolvable or looks like an error/captcha page.
 */
export function createLinkTitleApi(ipcRenderer: IpcRenderer) {
  return {
    /** Resolve a URL's page title for link chips ('' when unresolvable). */
    fetchLinkTitle: (url: string): Promise<string> =>
      ipcRenderer.invoke(ch('link-title:fetch'), url),
  };
}
