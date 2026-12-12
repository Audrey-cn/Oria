import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import { watch } from 'chokidar';
import { gitPanelService } from '../modules/git-panel/service';
import { pathsReferToSameLocation } from '../shared/path-identity';

export interface WorkspaceFsChange {
  watchId: string;
  rootPath: string;
  paths: string[];
}

const IGNORED = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.next',
  'build',
  '.cache',
  '.DS_Store',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.gradle',
  'vendor',
  'Pods',
]);
const DEBOUNCE_MS = 250;
const MAX_BATCH_PATHS = 50;
const MAX_WATCHES_PER_WINDOW = 16;

const watches = new WeakMap<WebContents, Map<string, () => void>>();

function isIgnored(relativePath: string): boolean {
  return relativePath.split(path.sep).some((name) => IGNORED.has(name) || name.endsWith('.swp'));
}

function hasCanonicalAncestor(root: string, target: string): boolean {
  // Unlink events have no leaf entry. Check the nearest surviving ancestor
  // so an event under a replaced symlink cannot escape the watched tree.
  for (
    let current = target;
    !pathsReferToSameLocation(current, root);
    current = path.dirname(current)
  ) {
    try {
      if (lstatSync(current, { throwIfNoEntry: false })) {
        return pathsReferToSameLocation(realpathSync(current), current);
      }
    } catch {
      return false;
    }
  }
  return true;
}

export function unwatchWorkspace(sender: WebContents, watchId: unknown): { ok: boolean } {
  const close = typeof watchId === 'string' ? watches.get(sender)?.get(watchId) : undefined;
  if (!close) return { ok: false };
  close();
  return { ok: true };
}

export function watchWorkspace(
  sender: WebContents,
  rootPath: string,
  isAuthorized: () => boolean
): { ok: boolean; watchId?: string; error?: string } {
  const owned = watches.get(sender) ?? new Map<string, () => void>();
  if (owned.size >= MAX_WATCHES_PER_WINDOW)
    return { ok: false, error: 'Too many workspace watches.' };
  try {
    if (
      sender.isDestroyed() ||
      !isAuthorized() ||
      !pathsReferToSameLocation(realpathSync(rootPath), rootPath) ||
      !statSync(rootPath).isDirectory()
    ) {
      return { ok: false, error: 'Workspace root is unavailable.' };
    }
    const watchId = randomUUID();
    const paths = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = watch(rootPath, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (target, stats) =>
        !!stats?.isSymbolicLink() || isIgnored(path.relative(rootPath, target)),
    });
    const close = () => {
      if (!owned.delete(watchId)) return;
      sender.removeListener('destroyed', close);
      clearTimeout(timer);
      paths.clear();
      void watcher.close().catch(() => {});
    };
    const flush = () => {
      timer = undefined;
      try {
        if (
          sender.isDestroyed() ||
          !isAuthorized() ||
          !pathsReferToSameLocation(realpathSync(rootPath), rootPath)
        ) {
          close();
          return;
        }
        const changedPaths = [...paths].filter((target) => hasCanonicalAncestor(rootPath, target));
        if (!changedPaths.length) return;
        // TypeScript's private access is soft. Keep the existing Git service
        // declaration intact while reusing its root invalidation implementation.
        gitPanelService['invalidateRootCaches'](rootPath);
        sender.send('filesystem:workspace-changed', { watchId, rootPath, paths: changedPaths });
      } catch {
        close();
      } finally {
        paths.clear();
      }
    };
    watches.set(sender, owned);
    owned.set(watchId, close);
    sender.once('destroyed', close);
    watcher.on('error', (err) => {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOSPC') {
        console.warn(
          '[workspace-watch] Linux inotify watch limit reached. Increase fs.inotify.max_user_watches with sysctl, then reopen the workspace.'
        );
      }
      close();
    });
    watcher.on('all', (event, changedPath) => {
      if (!owned.has(watchId)) return;
      const relative = path.relative(rootPath, changedPath);
      if (event === 'unlinkDir' && pathsReferToSameLocation(rootPath, changedPath)) {
        close();
        return;
      }
      if (
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative) ||
        isIgnored(relative)
      )
        return;
      if (paths.size < MAX_BATCH_PATHS) paths.add(path.resolve(changedPath));
      clearTimeout(timer);
      timer = setTimeout(flush, DEBOUNCE_MS);
    });
    return { ok: true, watchId };
  } catch {
    return { ok: false, error: 'Could not watch this workspace.' };
  }
}
