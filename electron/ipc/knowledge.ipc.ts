import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { ch } from '../shared/ipc-channels';
import { ExternalKnowledge } from '../modules/memory/external-knowledge';
import { getVaultConfig, setVaultPath } from '../modules/memory/vault';
import { resolveOriaCoreInstance } from '../modules/oria-engine/instance';
import { windowRegistryService } from '../modules/window-registry';

function notifyChanged(profile: string | null) {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (
        win.isDestroyed() ||
        win.webContents.isDestroyed() ||
        windowRegistryService.getByWebContentsId(win.webContents.id)?.type !== 'main'
      )
        continue;
      win.webContents.send(ch('knowledge:changed'), profile);
    } catch {
      // A window can close between enumeration and delivery. The mutation already committed.
    }
  }
}

export function registerKnowledgeIpcHandlers(
  authorize: (event: Electron.IpcMainInvokeEvent) => void
) {
  let service: ExternalKnowledge | undefined;
  function sources() {
    if (!service) {
      const userData = app.getPath('userData');
      const { home } = resolveOriaCoreInstance({ userDataPath: userData });
      service = new ExternalKnowledge(
        userData,
        home,
        async () => (await getVaultConfig()).vaultPath
      );
    }
    return service;
  }

  async function run<T>(
    event: Electron.IpcMainInvokeEvent,
    action: string,
    operation: () => Promise<T>,
    changed?: string | null
  ) {
    authorize(event);
    try {
      const result = await operation();
      if (changed !== undefined) notifyChanged(changed);
      return result;
    } catch (error) {
      // Only fixed, local diagnostic categories. Never serialize exception names or payloads.
      const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      let reason = 'unavailable';
      if (code === 'EACCES' || code === 'EPERM') reason = 'permission';
      else if (code === 'ENOENT') reason = 'missing';
      else if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB') reason = 'index-corrupt';
      else if (error instanceof Error && error.message === 'Folder selection expired.')
        reason = 'selection-expired';
      else if (error instanceof SyntaxError) reason = 'invalid-data';
      console.warn('[knowledge] request failed', { action, reason });
      // Neither file paths nor validation payloads should appear in Electron error logs.
      throw new Error('Knowledge source unavailable or request rejected.');
    }
  }

  ipcMain.handle(ch('knowledge:list'), (event, profile) =>
    run(event, 'list', () => sources().list(profile))
  );
  ipcMain.handle(ch('knowledge:preview'), (event, profile) =>
    run(event, 'preview', () =>
      sources().preview(event.sender.id, profile, async () => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) throw new Error('Window closed.');
        const result = await dialog.showOpenDialog(win, {
          properties: ['openDirectory', 'noResolveAliases', 'dontAddToRecent'],
        });
        authorize(event);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      })
    )
  );
  ipcMain.handle(ch('knowledge:discard'), (event, token) =>
    run(event, 'discard', async () => sources().discard(event.sender.id, token))
  );
  ipcMain.handle(ch('knowledge:attach'), (event, profile, token, canCreate) =>
    run(
      event,
      'attach',
      () => sources().attach(event.sender.id, profile, token, canCreate),
      profile
    )
  );
  ipcMain.handle(ch('knowledge:detach'), (event, profile, id) =>
    run(event, 'detach', () => sources().detach(profile, id), profile)
  );
  ipcMain.handle(ch('knowledge:search'), (event, profile, id, query) =>
    run(event, 'search', () => sources().search(profile, id, query))
  );
  ipcMain.handle(ch('knowledge:read'), (event, profile, id, relative) =>
    run(event, 'read', () => sources().read(profile, id, relative))
  );
  ipcMain.handle(ch('knowledge:create'), (event, profile, id, title, text) =>
    run(event, 'create', () => sources().create(profile, id, title, text), profile)
  );

  // Serialize both kinds of folder changes in one registry so they cannot overlap.
  ipcMain.handle(ch('memory:vault-set-path'), async (event, folder: string | null) => {
    authorize(event);
    return sources().changeVault(folder, () => setVaultPath(folder));
  });
}
