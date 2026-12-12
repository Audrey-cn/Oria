/**
 * Pure helpers for the watch-driven right-rail preview reload bridge (F4).
 *
 * The renderer watches the file behind an open preview over IPC; main runs an
 * `fs.watch` on the parent directory, filters events to the target basename,
 * debounces them (official `PREVIEW_WATCH_DEBOUNCE_MS` semantics), verifies
 * the file still exists, and then emits `{ id, path, url }` back to the
 * requesting window. Everything timing- and decision-critical lives here as
 * pure logic over injected ports so the guard semantics can be unit-tested
 * without touching the real filesystem or booting a BrowserWindow; the
 * node:fs wiring and IPC registration live in `./ipc.ts`.
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` ~L5071-5175):
 * directory-watch filtered to the target basename, 120ms debounce,
 * existence check before emitting, base64url watch ids, a watcher registry
 * with close(), `watchDirectory` for directory churn, and close-all
 * teardown. Multi-window forwarding (change events go back to the sender
 * window's webContents) is layered on top in `./ipc.ts`, mirroring the
 * find-in-page forwarder pattern.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Official debounce window for preview watch events (main.ts L887). */
export const PREVIEW_WATCH_DEBOUNCE_MS = 120;

/** Payload forwarded to the renderer on every debounced watch tick. */
export interface PreviewChangePayload {
  /** Unguessable id of the watch this event belongs to. */
  id: string;
  /** Absolute path of the watched file or directory. */
  path: string;
  /** `file://` URL of the watched file or directory. */
  url: string;
}

/** Handle returned by the fs port's `watch`; `close` stops the OS watcher. */
export interface PreviewWatchOsHandle {
  close(): void;
}

/**
 * Minimal filesystem surface the watcher needs. Injected so tests can drive
 * watch events and existence checks deterministically; `./ipc.ts` binds the
 * real `node:fs` implementations.
 */
export interface PreviewWatchFsPort {
  /**
   * Start watching `dir` for entry churn. Invokes `listener(filename)` on
   * each OS event; `filename` is null when the platform does not report one.
   * Throws when the directory cannot be watched (e.g. does not exist).
   */
  watch(dir: string, listener: (filename: string | null) => void): PreviewWatchOsHandle;
  /** True when `filePath` exists and is a regular file. */
  fileExists(filePath: string): boolean;
  /** True when `dirPath` exists and is a directory. */
  isDirectory(dirPath: string): boolean;
}

export interface PreviewWatchRegistryOptions {
  fs: PreviewWatchFsPort;
  /** Debounce window override; tests shrink it, production uses 120ms. */
  debounceMs?: number;
  /** Watch id factory override; defaults to 12 random base64url bytes. */
  newId?: () => string;
}

export type PreviewWatchResult =
  { ok: true; id: string; path: string } | { ok: false; error: string };

interface ActiveWatch {
  close(): void;
}

/** Official watch ids: 12 random bytes, base64url — unguessable by design. */
export function randomPreviewWatchId(): string {
  return crypto.randomBytes(12).toString('base64url');
}

/**
 * Normalize a renderer-supplied preview watch target into an absolute path.
 * Accepts absolute paths, relative paths (resolved against cwd), and
 * `file://` URLs — the official `watchPreviewFile(url)` takes a preview URL.
 * Fail-closed: non-strings, empty strings, and malformed file URLs are
 * reported as errors rather than thrown across the IPC boundary.
 */
export function normalizePreviewWatchPath(
  raw: unknown
): { ok: true; filePath: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Preview watch path must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Preview watch path is empty.' };
  }
  let filePath: string;
  try {
    filePath = /^file:/i.test(trimmed) ? fileURLToPath(trimmed) : trimmed;
  } catch {
    return { ok: false, error: `Invalid preview watch path: ${trimmed}` };
  }
  const resolved = path.resolve(filePath);
  if (!resolved) {
    return { ok: false, error: 'Preview watch path is empty.' };
  }
  return { ok: true, filePath: resolved };
}

/**
 * Official basename filter. `fs.watch` reports the changed entry name on
 * most platforms but null on some; a missing name is treated as a potential
 * match (the debounce + existence check still gate the emit), while a
 * reported name must equal the watched file's basename.
 */
export function isWatchedFileChange(
  filename: string | null | undefined,
  targetName: string
): boolean {
  if (filename === null || filename === undefined) return true;
  const changedName = filename ? path.basename(filename) : '';
  return !changedName || changedName === targetName;
}

/**
 * Registry of active preview watchers, keyed by unguessable id. Owns the
 * debounce timers: `stop`/`closeAll` clear the pending timer BEFORE closing
 * the OS watcher, so no timer outlives its watch (no leaked timers, no
 * emit-after-stop).
 */
export class PreviewWatchRegistry {
  private readonly watchers = new Map<string, ActiveWatch>();

  constructor(private readonly options: PreviewWatchRegistryOptions) {}

  /** Number of currently active watches. */
  get size(): number {
    return this.watchers.size;
  }

  has(id: string): boolean {
    return this.watchers.has(id);
  }

  /**
   * Watch a FILE for changes: `fs.watch` on the parent directory filtered
   * to the target basename, debounced, with an existence check before each
   * emit (a deleted file must not reload the preview). Ports the official
   * `watchPreviewFile` semantics minus URL resolution, which the IPC layer
   * does via {@link normalizePreviewWatchPath}.
   */
  watchFile(rawPath: unknown, emit: (payload: PreviewChangePayload) => void): PreviewWatchResult {
    const normalized = normalizePreviewWatchPath(rawPath);
    if (!normalized.ok) return { ok: false, error: normalized.error };

    const filePath = normalized.filePath;
    const watchDir = path.dirname(filePath);
    const targetName = path.basename(filePath);

    const id = this.startWatch(
      watchDir,
      filePath,
      emit,
      (filename) => isWatchedFileChange(filename, targetName),
      true
    );
    if (!id) {
      return { ok: false, error: `Cannot watch directory: ${watchDir}` };
    }
    return { ok: true, id, path: filePath };
  }

  /**
   * Watch a DIRECTORY for entry churn (folders appearing/vanishing) — the
   * official companion signal; per-file edits stay on their own file
   * watches. The directory must exist and be a directory, otherwise an
   * error envelope is returned (official throws `Not a directory: ...`;
   * New CC fails closed with `{ ok: false, error }` instead).
   */
  watchDirectory(
    rawDir: unknown,
    emit: (payload: PreviewChangePayload) => void
  ): PreviewWatchResult {
    const normalized = normalizePreviewWatchPath(rawDir);
    if (!normalized.ok) return { ok: false, error: normalized.error };

    const watchDir = normalized.filePath;
    if (!this.options.fs.isDirectory(watchDir)) {
      return { ok: false, error: `Not a directory: ${watchDir}` };
    }

    const id = this.startWatch(watchDir, watchDir, emit, () => true, false);
    if (!id) {
      return { ok: false, error: `Cannot watch directory: ${watchDir}` };
    }
    return { ok: true, id, path: watchDir };
  }

  /**
   * Stop a watch by id. Returns false for unknown or non-string ids
   * (map-owned ids are unguessable; there is nothing to enumerate).
   */
  stop(id: unknown): boolean {
    if (typeof id !== 'string') return false;
    const watcher = this.watchers.get(id);
    if (!watcher) return false;
    watcher.close();
    this.watchers.delete(id);
    return true;
  }

  /** Close every active watch and clear every pending debounce timer. */
  closeAll(): void {
    for (const id of [...this.watchers.keys()]) {
      this.stop(id);
    }
  }

  private startWatch(
    watchDir: string,
    payloadPath: string,
    emit: (payload: PreviewChangePayload) => void,
    shouldEmit: (filename: string | null) => boolean,
    requireFileExists: boolean
  ): string | null {
    const id = (this.options.newId ?? randomPreviewWatchId)();
    const debounceMs = this.options.debounceMs ?? PREVIEW_WATCH_DEBOUNCE_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;

    let osHandle: PreviewWatchOsHandle;
    try {
      osHandle = this.options.fs.watch(watchDir, (filename) => {
        if (!shouldEmit(filename)) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          if (requireFileExists && !this.options.fs.fileExists(payloadPath)) {
            return;
          }
          emit({ id, path: payloadPath, url: pathToFileURL(payloadPath).toString() });
        }, debounceMs);
      });
    } catch {
      return null;
    }

    this.watchers.set(id, {
      close: () => {
        if (timer) clearTimeout(timer);
        timer = null;
        osHandle.close();
      },
    });
    return id;
  }
}
