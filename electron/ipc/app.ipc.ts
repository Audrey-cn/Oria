import { app, ipcMain, shell } from 'electron';
import { stat } from 'fs/promises';
import { homedir } from 'node:os';
import path from 'path';
import { agentBridgeService } from '../modules/agent-bridge';
import { toggleQuickWindow } from '../modules/quick-window';
import { createThreadWindow, restorePrimaryWindow } from '../app/main-window';
import { validateExternalNavigationUrl } from '../shared/url-safety';
import {
  resolveSessionWorkspaceRoot,
  validateSessionAccessiblePathDetailed,
} from '../modules/workspace-fs/root-registry';
import { ensureSessionToolWrittenHydrated } from '../modules/oria-engine/session-tool-written-paths';
import { resolveOriaCoreSessionCwd } from '../modules/oria-engine/session-cwd-resolver';
import { windowRegistryService } from '../modules/window-registry';
import {
  createDreamGeneration,
  dismissDreamSpark,
  getDreamSnapshot,
  listDreamSparks,
  runDreamConsolidation,
} from '../modules/memory/dream';
import { sessionStore } from '../modules/session-store/service';
import { getActiveDreamMode } from '../shared/desktop-preferences';
import {
  deleteVaultNote,
  getVaultConfig,
  listVaultNotes,
  openVaultInFinder,
  saveVaultNote,
  setVaultPath,
  type VaultSaveInput,
} from '../modules/memory/vault';
import { importAgentMemories, scanAgentMemories } from '../modules/memory/migration';
import {
  importWorkspaceMigration,
  scanWorkspaceMigrationSources,
} from '../modules/memory/workspace-migration';
import type { WorkspaceMigrationImportOptions } from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels';

type MainWindowIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function mainWindowAuthorized(event: MainWindowIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

function requireMemoryVaultAccess(event: Electron.IpcMainInvokeEvent): void {
  if (
    !mainWindowAuthorized(event) ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new Error('Main window access required.');
  }
}

async function authorizeSessionPath(
  sender: Electron.WebContents,
  sessionId: string,
  filePath: string
): Promise<
  { ok: true; path: string } | { ok: false; code: 'outside-workspace' | 'missing'; error: string }
> {
  // Auth first — never load another owner's history just to deny later.
  if (!sender.isDestroyed() && windowRegistryService.isSessionAuthorized(sender.id, sessionId)) {
    const cwd =
      resolveSessionWorkspaceRoot(sender, sessionId) ??
      (await resolveOriaCoreSessionCwd(sender, sessionId));
    await ensureSessionToolWrittenHydrated(sender.id, sessionId, cwd);
  }
  const access = await validateSessionAccessiblePathDetailed(sender, sessionId, filePath);
  if (access.status === 'allowed') return { ok: true, path: access.path };
  if (access.status === 'missing') {
    return {
      ok: false,
      code: 'missing',
      error: 'File is missing or was moved.',
    };
  }
  return {
    ok: false,
    code: 'outside-workspace',
    error: 'Path is outside the session workspace or products.',
  };
}

export function registerAppIpcHandlers() {
  ipcMain.handle('ping', () => 'pong');
  ipcMain.handle(ch('memory:vault-scan-agents'), async (event) => {
    requireMemoryVaultAccess(event);
    const { vaultPath } = await getVaultConfig();
    const sources = await scanAgentMemories({
      homeDir: homedir(),
      userDataDir: app.getPath('userData'),
    });
    return { vaultPath, sources };
  });
  ipcMain.handle(ch('memory:vault-import-agents'), async (event) => {
    requireMemoryVaultAccess(event);
    const { vaultPath } = await getVaultConfig();
    return importAgentMemories(vaultPath, {
      homeDir: homedir(),
      userDataDir: app.getPath('userData'),
    });
  });
  ipcMain.handle(ch('memory:vault-list'), async (event) => {
    requireMemoryVaultAccess(event);
    return listVaultNotes((await getVaultConfig()).vaultPath);
  });
  ipcMain.handle(ch('memory:vault-dream-run'), async (event, language?: unknown) => {
    requireMemoryVaultAccess(event);
    if (language !== undefined && language !== 'zh' && language !== 'en') {
      throw new Error('Invalid Dream language.');
    }
    const settings = sessionStore.getSettings();
    const mode = getActiveDreamMode(settings ?? {});
    const lightModelId: unknown = settings?.dreamLightModelId;
    const generation =
      mode === 'off'
        ? undefined
        : await createDreamGeneration({
            mode,
            lightModelId: typeof lightModelId === 'string' ? lightModelId : undefined,
          });
    return runDreamConsolidation(
      (await getVaultConfig()).vaultPath,
      language,
      undefined,
      generation
    );
  });
  ipcMain.handle(ch('memory:vault-dream-snapshot'), async (event) => {
    requireMemoryVaultAccess(event);
    return getDreamSnapshot((await getVaultConfig()).vaultPath);
  });
  ipcMain.handle(ch('memory:vault-sparks-list'), async (event) => {
    requireMemoryVaultAccess(event);
    return listDreamSparks((await getVaultConfig()).vaultPath, { reportUnreadable: true });
  });
  ipcMain.handle(ch('memory:vault-spark-dismiss'), async (event, sparkId: unknown) => {
    requireMemoryVaultAccess(event);
    if (typeof sparkId !== 'string' || !sparkId) throw new Error('Invalid Dream spark id.');
    return dismissDreamSpark((await getVaultConfig()).vaultPath, sparkId);
  });
  ipcMain.handle(ch('memory:vault-save'), async (event, input: VaultSaveInput) => {
    requireMemoryVaultAccess(event);
    return saveVaultNote((await getVaultConfig()).vaultPath, input);
  });
  ipcMain.handle(ch('memory:vault-delete'), async (event, id: string) => {
    requireMemoryVaultAccess(event);
    return deleteVaultNote((await getVaultConfig()).vaultPath, id);
  });
  ipcMain.handle(ch('memory:vault-open-folder'), async (event) => {
    requireMemoryVaultAccess(event);
    return openVaultInFinder((await getVaultConfig()).vaultPath);
  });
  ipcMain.handle(ch('memory:vault-set-path'), (event, customPath: string | null) => {
    requireMemoryVaultAccess(event);
    return setVaultPath(customPath);
  });
  ipcMain.handle(ch('workspace-migration:scan'), async (event) => {
    requireMemoryVaultAccess(event);
    return scanWorkspaceMigrationSources({
      homeDir: homedir(),
      userDataDir: app.getPath('userData'),
    });
  });
  ipcMain.handle(
    ch('workspace-migration:import'),
    async (event, input: WorkspaceMigrationImportOptions | undefined) => {
      requireMemoryVaultAccess(event);
      const { vaultPath } = await getVaultConfig();
      return importWorkspaceMigration({
        homeDir: homedir(),
        userDataDir: app.getPath('userData'),
        vaultPath,
        sourceIds: input?.sourceIds,
        categories: input?.categories,
      });
    }
  );
  ipcMain.handle('chrome:open-window', () => {
    restorePrimaryWindow();
    return { ok: true };
  });
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:open-data-directory', async () => {
    const dataDirectory = app.getPath('userData');
    const error = await shell.openPath(dataDirectory);
    return {
      ok: error.length === 0,
      path: dataDirectory,
      error: error || undefined,
    };
  });
  ipcMain.handle('app:open-external-url', async (_event, url: string) => {
    const validation = validateExternalNavigationUrl(url, { allowMailto: true });
    if (!validation.ok) return { ok: false, error: validation.error };
    await shell.openExternal(validation.url);
    return { ok: true };
  });
  ipcMain.handle('app:open-file-path', async (event, filePath: string, sessionId?: string) => {
    try {
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
        return { ok: false, error: 'Expected an absolute file path.' };
      }
      // UX-4: when a session id is provided, only open paths inside that
      // session's bound workspace root (fail closed if unbound / outside).
      let openTarget = filePath;
      if (typeof sessionId === 'string' && sessionId.trim()) {
        const access = await authorizeSessionPath(event.sender, sessionId.trim(), filePath);
        if (!access.ok) return { ok: false, code: access.code, error: access.error };
        openTarget = access.path;
      }
      try {
        if (!(await stat(openTarget)).isFile()) {
          return { ok: false, code: 'missing', error: 'File is missing or was moved.' };
        }
      } catch {
        return { ok: false, code: 'missing', error: 'File is missing or was moved.' };
      }
      const error = await shell.openPath(openTarget);
      return {
        ok: error.length === 0,
        code: error.length === 0 ? undefined : 'open-failed',
        error: error || undefined,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'File not found.' };
    }
  });
  ipcMain.handle('app:show-item-in-folder', async (event, filePath: string, sessionId?: string) => {
    try {
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
        return { ok: false, error: 'Expected an absolute file path.' };
      }
      let revealTarget = filePath;
      if (typeof sessionId === 'string' && sessionId.trim()) {
        const access = await authorizeSessionPath(event.sender, sessionId.trim(), filePath);
        if (!access.ok) return { ok: false, code: access.code, error: access.error };
        revealTarget = access.path;
      }
      try {
        const revealStat = await stat(revealTarget);
        // Worktree rows reveal their owning folder, which is a directory.
        if (!revealStat.isFile() && !revealStat.isDirectory()) {
          return { ok: false, code: 'missing', error: 'File is missing or was moved.' };
        }
      } catch {
        return { ok: false, code: 'missing', error: 'File is missing or was moved.' };
      }
      shell.showItemInFolder(revealTarget);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'File not found.' };
    }
  });
  ipcMain.handle('app:open-thread-window', async (event, sessionId: string) => {
    if (!mainWindowAuthorized(event)) {
      return { ok: false, error: 'Main window access required.' };
    }
    try {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Missing session id.' };
      }
      createThreadWindow(sessionId.trim());
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to open thread window.',
      };
    }
  });
  ipcMain.handle('quick:send-message', async (event, message: string) => {
    const { routeClassicQuickMessage } = await import('../modules/companion-window/ipc');
    if (await routeClassicQuickMessage(event, message)) return;
    const response = await agentBridgeService.sendMessage({ sessionId: 'quick', message });
    return response;
  });
  ipcMain.on('toggle:quick-window', () => toggleQuickWindow());
}
