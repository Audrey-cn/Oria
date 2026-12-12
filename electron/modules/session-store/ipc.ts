import { ipcMain } from 'electron';
import { saveMainWindowSettings, setDesktopPreferences } from './desktop-preferences';
import { sessionStore } from './service';
import { wrapIpcHandler } from '../../ipc/ipc-logger';
import { windowRegistryService, type WindowEntry } from '../window-registry';

type SessionStoreIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function getSenderWindow(event: SessionStoreIpcEvent | null | undefined): WindowEntry | undefined {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() !== false || typeof sender.id !== 'number') return undefined;
  return windowRegistryService.getByWebContentsId(sender.id);
}

function requireRegisteredWindow(event: SessionStoreIpcEvent): WindowEntry {
  const entry = getSenderWindow(event);
  if (!entry) throw new Error('Registered window access required.');
  return entry;
}

export function registerSessionStoreIpc(): void {
  ipcMain.handle(
    'store:sessions:get',
    wrapIpcHandler('store:sessions:get', async () => {
      return sessionStore.getSessions();
    })
  );

  ipcMain.handle(
    'store:sessions:save',
    wrapIpcHandler('store:sessions:save', async (event, session) => {
      const caller = requireRegisteredWindow(event);
      sessionStore.saveSession(caller, session);
      return { saved: true };
    })
  );

  ipcMain.handle(
    'store:sessions:delete',
    wrapIpcHandler('store:sessions:delete', async (event, id: string) => {
      const caller = requireRegisteredWindow(event);
      sessionStore.deleteSession(caller, id);
      return { deleted: true };
    })
  );

  ipcMain.handle(
    'store:settings:get',
    wrapIpcHandler('store:settings:get', async () => {
      // Reads stay open to every window: this holds no secrets (provider keys live
      // in the model-settings store) and enableSSH is already readable via
      // feature-flags:get, so gating it would only break non-main settings UIs.
      return sessionStore.getSettings();
    })
  );

  ipcMain.handle(
    'store:settings:sync',
    wrapIpcHandler('store:settings:sync', async (event, patch: unknown, initialize: boolean) => {
      requireRegisteredWindow(event);
      return setDesktopPreferences(patch, initialize === true);
    })
  );

  ipcMain.handle(
    'store:settings:save',
    wrapIpcHandler('store:settings:save', async (event, settings: unknown) => {
      // Main window only: saveSettings shallow-merges arbitrary keys into
      // store.json's settings, and applyPersistedFeatureFlags re-reads enableSSH
      // on the next launch — so this is the durable path around feature-flags:set.
      if (getSenderWindow(event)?.type !== 'main') throw new Error('Main window access required.');
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('Settings must be a non-null object.');
      }
      return saveMainWindowSettings(settings as Record<string, unknown>);
    })
  );

  ipcMain.handle(
    'session-store:update-message',
    wrapIpcHandler(
      'session-store:update-message',
      async (event, sessionId: string, messageIndex: number, newContent: string) => {
        const caller = requireRegisteredWindow(event);
        sessionStore.updateMessage(caller, sessionId, messageIndex, newContent);
        return { ok: true as const };
      }
    )
  );

  ipcMain.handle(
    'session-store:resume',
    wrapIpcHandler('session-store:resume', async (_event, id: string) => {
      return { ok: true as const, data: sessionStore.resumeSession(id) };
    })
  );

  ipcMain.handle(
    'session-store:fork',
    wrapIpcHandler('session-store:fork', async (event, id: string, fromMessageIndex?: number) => {
      const caller = requireRegisteredWindow(event);
      return { ok: true as const, data: sessionStore.forkSession(caller, id, fromMessageIndex) };
    })
  );

  ipcMain.handle(
    'session-store:export',
    wrapIpcHandler(
      'session-store:export',
      async (_event, id: string, format?: 'json' | 'markdown') => {
        return { ok: true as const, data: sessionStore.exportSession(id, format) };
      }
    )
  );
}
