import fsSync from 'node:fs';
import path from 'node:path';
import { app, dialog, ipcMain } from 'electron';

import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  DEV_INIT_CWD_ENV,
  DEFAULT_PROJECT_DIR_ENV,
  normalizeProjectDirInput,
  parsePersistedProjectDir,
  PICK_DIALOG_PROPERTIES,
  PICK_DIALOG_TITLE,
  PROJECT_DIR_CONFIG_FILE,
  resolveEffectiveCwd,
  serializeProjectDir,
  type EffectiveCwdEnvPort,
} from './index';

/**
 * Real userData persistence for `project-dir.json` (official file name
 * under `app.getPath('userData')`). Writes are atomic: temp file in the
 * same directory → fsync → rename over the target → fsync the directory
 * entry (same durable pattern as the zoom and window-chrome stores).
 */
function createUserDataStore(configPath: string): ProjectDirStorePort {
  return {
    readText() {
      try {
        return fsSync.readFileSync(configPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw new Error('Could not read project directory preference');
      }
    },
    writeAtomic(json) {
      const directory = path.dirname(configPath);
      fsSync.mkdirSync(directory, { recursive: true });
      const temporary = path.join(directory, `.${path.basename(configPath)}.${process.pid}.tmp`);
      try {
        fsSync.writeFileSync(temporary, json, 'utf8');
        fsyncFileSync(temporary);
        fsSync.renameSync(temporary, configPath);
        fsyncDirectorySync(directory);
      } finally {
        if (fsSync.existsSync(temporary)) fsSync.unlinkSync(temporary);
      }
    },
  };
}

/**
 * One JSON config file under userData (same shape as the zoom and
 * window-chrome store ports): `readText` returns null when the file is
 * absent and reports read failures; `writeAtomic` performs the durable write.
 */
export interface ProjectDirStorePort {
  readText(): string | null;
  writeAtomic(json: string): void;
}

/** The fs surface the handlers need (injected for testing). */
export interface ProjectDirFsPort {
  directoryExists(dir: string): boolean;
  mkdirRecursive(dir: string): void;
}

/** Official `directoryExists` (main.ts ~L1740). */
function realDirectoryExists(dir: string): boolean {
  try {
    return fsSync.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Real binding of the fs port (official mkdirSync recursive). */
const realFs: ProjectDirFsPort = {
  directoryExists: realDirectoryExists,
  mkdirRecursive: (dir) => {
    fsSync.mkdirSync(dir, { recursive: true });
  },
};

/** Dialog options mirror the official `dialog.showOpenDialog` call. */
export interface ProjectDirPickOptions {
  title: string;
  properties: Array<'openDirectory' | 'createDirectory'>;
  defaultPath: string;
}

/** The dialog surface the pick handler needs (injected for testing). */
export interface ProjectDirDialogPort {
  showOpenDialog(options: ProjectDirPickOptions): Promise<{
    canceled: boolean;
    filePaths: string[];
  }>;
}

/**
 * Real binding of the dialog port. Access to the Electron export is
 * deferred to call time so importing this module never requires a complete
 * `electron` surface (partial mocks in unrelated suites stay loadable).
 */
const realDialog: ProjectDirDialogPort = {
  showOpenDialog: (options) => dialog.showOpenDialog(options),
};

/**
 * Real binding of the environment port used by the effective-cwd chain
 * (official `app.getPath('home')` / `process.env` / `process.cwd()` /
 * `app.isPackaged`).
 */
const realEnv: EffectiveCwdEnvPort = {
  homeDir: () => app.getPath('home'),
  env: (name) => process.env[name],
  processCwd: () => process.cwd(),
  isPackaged: () => app.isPackaged,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let initialized = false;
let activeStore: ProjectDirStorePort | null = null;
let activeFs: ProjectDirFsPort = realFs;
let activeDialog: ProjectDirDialogPort = realDialog;
let activeEnv: EffectiveCwdEnvPort = realEnv;

/**
 * Lazy userData initialization. Registration runs in `registerIpcHandlers`
 * before `app.whenReady()`, so `app.getPath('userData')` is only probed on
 * the first handler call, never at module load or registration time.
 */
function ensureInitialized(): void {
  if (initialized) return;
  try {
    activeStore = createUserDataStore(path.join(app.getPath('userData'), PROJECT_DIR_CONFIG_FILE));
    initialized = true;
  } catch {
    // Writes must report an unavailable preference store to the caller.
    activeStore = null;
  }
}

/** Official `readDefaultProjectDir` over the active store + fs port. */
function readDefaultProjectDir(): string | null {
  if (!activeStore) return null;
  return parsePersistedProjectDir(activeStore.readText(), (dir) => activeFs.directoryExists(dir));
}

/** GET result — the official `{ dir, defaultLabel, resolvedCwd }` shape. */
export interface DefaultProjectDirGetResult {
  dir: string | null;
  unavailableDir?: string;
  defaultLabel: string;
  resolvedCwd: string;
}

/**
 * SET result — the official `{ dir }` outcome wrapped in the New CC
 * envelope so the mkdir failure cannot reject the invoke (the official
 * throws; the wording is preserved verbatim in `error`).
 */
export type DefaultProjectDirSetResult =
  { ok: true; dir: string | null } | { ok: false; error: string };

/** PICK result — the official `{ canceled, dir }` shape. */
export interface DefaultProjectDirPickResult {
  canceled: boolean;
  dir: string | null;
}

export function registerDefaultProjectDirIpc(): void {
  ensureInitialized();

  // Official oriaCore:setting:defaultProjectDir:get semantics
  // (main.ts ~L11476): persisted dir + home label + the effective cwd the
  // next session spawn would resolve given the current preference.
  ipcMain.handle('settings:defaultProjectDir:get', (): DefaultProjectDirGetResult => {
    ensureInitialized();
    if (!activeStore) throw new Error('Project directory storage unavailable');
    const configured = parsePersistedProjectDir(activeStore.readText(), () => true);
    const dir = configured && activeFs.directoryExists(configured) ? configured : null;
    return {
      dir,
      ...(configured && !dir ? { unavailableDir: configured } : {}),
      defaultLabel: activeEnv.homeDir(),
      resolvedCwd: resolveEffectiveCwd(dir, activeEnv, (candidate) =>
        activeFs.directoryExists(candidate)
      ),
    };
  });

  // Official oriaCore:setting:defaultProjectDir:set semantics
  // (main.ts ~L11484): trim-or-clear normalization; a set dir is created
  // (recursive) BEFORE persisting — the official throws on mkdir failure,
  // Oria also reports failed persistence so the renderer can keep the draft.
  ipcMain.handle(
    'settings:defaultProjectDir:set',
    (_event, dir: unknown): DefaultProjectDirSetResult => {
      ensureInitialized();
      if (!activeStore) return { ok: false, error: 'Project directory storage unavailable' };
      const next = normalizeProjectDirInput(dir);
      if (next) {
        try {
          activeFs.mkdirRecursive(next);
        } catch (error) {
          return { ok: false, error: `Could not create directory: ${errorMessage(error)}` };
        }
      }
      try {
        activeStore.writeAtomic(serializeProjectDir(next));
      } catch {
        return { ok: false, error: 'Could not save project directory preference' };
      }
      return { ok: true, dir: next };
    }
  );

  // Official oriaCore:setting:defaultProjectDir:pick semantics
  // (main.ts ~L11500): the native directory chooser seeded at the
  // persisted dir (else home); cancel/empty → { canceled: true, dir: null }.
  ipcMain.handle(
    'settings:defaultProjectDir:pick',
    async (): Promise<DefaultProjectDirPickResult> => {
      ensureInitialized();
      const result = await activeDialog.showOpenDialog({
        title: PICK_DIALOG_TITLE,
        properties: [...PICK_DIALOG_PROPERTIES],
        defaultPath: readDefaultProjectDir() ?? activeEnv.homeDir(),
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, dir: null };
      }
      return { canceled: false, dir: result.filePaths[0] };
    }
  );
}

/** Test-only overrides; each provided key replaces, null restores the real binding. */
export interface DefaultProjectDirTestPorts {
  store?: ProjectDirStorePort | null;
  fs?: ProjectDirFsPort | null;
  dialog?: ProjectDirDialogPort | null;
  env?: EffectiveCwdEnvPort | null;
}

/**
 * Test-only seam: swap any of the ports; pass `null` for a key to restore
 * its real binding. Marks the module initialized so tests never probe the
 * real userData directory. Production callers never use this.
 */
export function setDefaultProjectDirPortsForTesting(ports: DefaultProjectDirTestPorts): void {
  initialized = true;
  if ('store' in ports) activeStore = ports.store ?? null;
  if ('fs' in ports) activeFs = ports.fs ?? realFs;
  if ('dialog' in ports) activeDialog = ports.dialog ?? realDialog;
  if ('env' in ports) activeEnv = ports.env ?? realEnv;
}

/**
 * Test-only seam: forget the lazy userData initialization and every port
 * override so the next registration re-reads `app.getPath('userData')`
 * (mocked in tests).
 */
export function resetDefaultProjectDirIpcForTesting(): void {
  initialized = false;
  activeStore = null;
  activeFs = realFs;
  activeDialog = realDialog;
  activeEnv = realEnv;
}

// Re-exported so tests and future consumers reach the env-hint names
// without importing the pure module separately.
export { DEFAULT_PROJECT_DIR_ENV, DEV_INIT_CWD_ENV };
