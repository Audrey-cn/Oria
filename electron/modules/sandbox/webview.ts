import type { WebContents } from 'electron';

export function installWebviewGuard(webContents: Pick<WebContents, 'on'>): void {
  webContents.on('will-attach-webview', (event, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    // Compat enables the tag, but no application feature needs a guest origin.
    event.preventDefault();
  });
}
