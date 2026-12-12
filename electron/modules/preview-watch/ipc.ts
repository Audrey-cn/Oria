import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';

import {
  normalizePreviewWatchPath,
  PreviewWatchRegistry,
  type PreviewChangePayload,
  type PreviewWatchFsPort,
} from './index';
import {
  resolveSessionWorkspaceRoot,
  validateActiveWorkspacePath,
  validateSessionAccessiblePath,
} from '../workspace-fs/root-registry';
import { windowRegistryService } from '../window-registry';
import {
  getDefaultManagedWorktreeRoot,
  getDefaultManagedWorktreeService,
} from '../worktree/default';

/**
 * Real node:fs binding of the watch ports. `watch` normalizes Electron's
 * `(eventType, filename)` callback to the port's `(filename)` shape; the
 * Buffer-or-null filename Electron reports is coerced to string-or-null.
 */
const nodePreviewWatchFs: PreviewWatchFsPort = {
  watch(dir, listener) {
    const watcher = fs.watch(dir, (_eventType, filename) => {
      listener(filename === null || filename === undefined ? null : String(filename));
    });
    return {
      close: () => watcher.close(),
    };
  },
  fileExists(filePath) {
    try {
      return fs.statSync(filePath).isFile();
    } catch {
      return false;
    }
  },
  isDirectory(dirPath) {
    try {
      return fs.statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  },
};

let activeFsPort: PreviewWatchFsPort = nodePreviewWatchFs;

/**
 * Test-only seam: swap the fs port bound to sender registries created after
 * the call; pass `null` to restore the real node:fs binding. IPC tests drive
 * watch events deterministically through the port instead of relying on OS
 * file-watch delivery, whose latency on macOS is load-dependent. Production
 * callers never use this.
 */
export function setPreviewWatchFsForTesting(port: PreviewWatchFsPort | null): void {
  activeFsPort = port ?? nodePreviewWatchFs;
}

/**
 * One registry per sender webContents. A watch always reports back to the
 * window that created it (multi-window: a preview reloaded in a secondary
 * window must not ping the primary), and tearing the registry down when the
 * sender is destroyed prunes its OS watchers + debounce timers — Electron
 * does not auto-detach on close. Mirrors the find-in-page forwarder
 * lifecycle.
 */
const registries = new Map<number, PreviewWatchRegistry>();

function senderEmitter(sender: Electron.WebContents) {
  return (payload: PreviewChangePayload): void => {
    // Destroyed webContents → no-op forward, never throw.
    if (sender.isDestroyed()) return;
    sender.send('preview-watch:changed', payload);
  };
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    root !== path.parse(root).root &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function canonicalPreviewTarget(target: string, allowMissing: boolean): string | null {
  try {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat) return fs.realpathSync(target);
    if (allowMissing)
      return path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
  } catch {
    // Broken symlinks and inaccessible parents confer no watch access.
  }
  return null;
}

async function authorizePreviewTarget(
  sender: Electron.WebContents,
  canonical: string,
  sessionId?: unknown
): Promise<boolean> {
  const ssh = path.join(homedir(), '.ssh');
  const canonicalSsh = canonicalPreviewTarget(ssh, true) ?? ssh;
  if (canonical === path.parse(canonical).root || isWithin(canonicalSsh, canonical)) return false;

  const active = validateActiveWorkspacePath(sender, '.');
  if (
    active &&
    validateActiveWorkspacePath(sender, canonical) === canonical &&
    isWithin(active, canonical)
  )
    return true;

  try {
    const userData = fs.realpathSync(app.getPath('userData'));
    if (isWithin(userData, canonical)) return true;
  } catch {
    // Unavailable app-data roots do not confer preview access.
  }

  try {
    const id = sessionId ?? windowRegistryService.getByWebContentsId(sender.id)?.sessionId;
    if (typeof id === 'string' && windowRegistryService.isSessionAuthorized(sender.id, id)) {
      const bound = resolveSessionWorkspaceRoot(sender, id);
      if (!bound || fs.realpathSync(bound) === bound) {
        const allowed = await validateSessionAccessiblePath(sender, id, canonical);
        if (
          allowed === canonical &&
          windowRegistryService.isSessionAuthorized(sender.id, id) &&
          resolveSessionWorkspaceRoot(sender, id) === bound
        )
          return true;
      }
    }
    const managedRoot = fs.realpathSync(getDefaultManagedWorktreeRoot());
    if (isWithin(managedRoot, canonical)) {
      const bindings = await getDefaultManagedWorktreeService().list();
      return bindings.some(
        ({ worktreeRoot }) =>
          isWithin(worktreeRoot, canonical) &&
          canonicalPreviewTarget(worktreeRoot, false) === worktreeRoot
      );
    }
  } catch {
    // Unavailable session or worktree paths cannot be watched.
  }
  return false;
}

function registryForSender(sender: Electron.WebContents): PreviewWatchRegistry {
  const existing = registries.get(sender.id);
  if (existing) return existing;

  const registry = new PreviewWatchRegistry({ fs: activeFsPort });
  registries.set(sender.id, registry);

  sender.once('destroyed', () => {
    const current = registries.get(sender.id);
    if (current === registry) {
      registry.closeAll();
      registries.delete(sender.id);
    }
  });

  return registry;
}

/**
 * App-quit teardown: close every active preview watcher and clear its
 * debounce timer (official `closePreviewWatchers()`). Exposed for the
 * lifecycle shutdown path and tests.
 */
export function closePreviewWatchers(): void {
  for (const registry of registries.values()) {
    registry.closeAll();
  }
  registries.clear();
}

let quitHookInstalled = false;

export function registerPreviewWatchIpc(): void {
  if (!quitHookInstalled) {
    quitHookInstalled = true;
    app.on('will-quit', () => {
      closePreviewWatchers();
    });
  }

  const watch =
    (directory: boolean) =>
    async (event: Electron.IpcMainInvokeEvent, rawPath: unknown, sessionId?: unknown) => {
      const sender = event.sender;
      const win = BrowserWindow.fromWebContents(sender);
      if (!win || win.isDestroyed()) {
        return { ok: false as const, error: 'No window available for preview watch.' };
      }
      const normalized = normalizePreviewWatchPath(rawPath);
      if (!normalized.ok) return normalized;
      const target = canonicalPreviewTarget(normalized.filePath, !directory);
      if (
        !target ||
        !(await authorizePreviewTarget(sender, target, sessionId)) ||
        sender.isDestroyed() ||
        win.isDestroyed()
      ) {
        return {
          ok: false as const,
          error: 'Preview watch path is outside the workspace or app data.',
        };
      }
      try {
        const stat = fs.lstatSync(target, { throwIfNoEntry: false });
        if (
          canonicalPreviewTarget(target, !directory) !== target ||
          (directory ? !stat?.isDirectory() : stat && !stat.isFile())
        ) {
          return { ok: false as const, error: 'Invalid preview watch target.' };
        }
      } catch {
        return { ok: false as const, error: 'Preview watch target is unavailable.' };
      }

      const registry = registryForSender(sender);
      const emit = senderEmitter(sender);
      const onChange = (payload: PreviewChangePayload) => {
        try {
          if (fs.realpathSync(payload.path) === target) emit(payload);
        } catch {
          // The file or directory may have disappeared before the debounce fired.
        }
      };
      return directory
        ? registry.watchDirectory(target, onChange)
        : registry.watchFile(target, onChange);
    };
  ipcMain.handle('preview-watch:file', watch(false));
  ipcMain.handle('preview-watch:directory', watch(true));

  // Stop a watch by id. Unknown ids return stopped:false (map-owned ids are
  // unguessable; there is nothing to enumerate or leak).
  ipcMain.handle('preview-watch:stop', (event, rawId: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { ok: false as const, error: 'No window available for preview watch.' };
    }

    const registry = registries.get(event.sender.id);
    const stopped = registry ? registry.stop(rawId) : false;
    return { ok: true as const, stopped };
  });
}
