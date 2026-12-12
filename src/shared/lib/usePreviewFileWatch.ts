import { useEffect, useRef } from 'react';

/** Payload shape of the `preview-watch:changed` bridge event. */
export interface PreviewFileWatchEvent {
  id: string;
  path: string;
  url: string;
}

/** Narrow bridge surface this hook needs from `window.electronAPI`. */
export interface PreviewFileWatchBridge {
  watchPreviewFile?: (url: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  stopPreviewFileWatch?: (id: string) => Promise<{ ok: boolean; stopped?: boolean }>;
  onPreviewFileChanged?: (callback: (payload: PreviewFileWatchEvent) => void) => () => void;
}

/**
 * Pure id-match guard: a change event belongs to the active watch only when
 * both ids are present and equal. Extracted so the decision is unit-testable
 * without mounting the hook.
 */
export function isPreviewWatchEventFor(
  payload: Partial<PreviewFileWatchEvent> | null | undefined,
  watchId: string | null
): boolean {
  return Boolean(payload?.id && watchId && payload.id === watchId);
}

/**
 * Watch the file behind an open right-rail preview and reload it in place
 * when the file changes on disk (F4 live-reload parity with the official
 * desktop). Lifecycle mirrors the official watchPreviewFile contract:
 * start the watch when a preview path is present, react only to events with
 * the matching watch id, and stop the watch on close/unmount (including the
 * in-flight race where the component unmounts before `watchPreviewFile`
 * resolves). Missing bridge surfaces fail closed: no live reload, no crash.
 */
export function usePreviewFileWatch(
  watchPath: string | null,
  onReload: () => void,
  bridge?: PreviewFileWatchBridge
): void {
  const onReloadRef = useRef(onReload);
  useEffect(() => {
    onReloadRef.current = onReload;
  }, [onReload]);

  useEffect(() => {
    if (!watchPath) return;
    const api = bridge ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
    // Bind the narrowed members once so the narrowed types survive the
    // subscription / promise closures below.
    const watchPreviewFile = api?.watchPreviewFile;
    const stopPreviewFileWatch = api?.stopPreviewFileWatch;
    const onPreviewFileChanged = api?.onPreviewFileChanged;
    if (!watchPreviewFile || !stopPreviewFileWatch || !onPreviewFileChanged) {
      return;
    }

    let disposed = false;
    let watchId: string | null = null;

    const unsubscribe = onPreviewFileChanged((payload) => {
      if (isPreviewWatchEventFor(payload, watchId)) {
        onReloadRef.current();
      }
    });

    watchPreviewFile(watchPath)
      .then((result) => {
        if (disposed) {
          // Unmounted while the request was in flight — stop the watch we
          // were just granted so nothing leaks.
          if (result?.ok && result.id) void stopPreviewFileWatch(result.id);
          return;
        }
        if (result?.ok && result.id) watchId = result.id;
      })
      .catch(() => {
        // Fail closed: a watch failure only means no live reload.
      });

    return () => {
      disposed = true;
      unsubscribe();
      if (watchId) {
        const id = watchId;
        watchId = null;
        void stopPreviewFileWatch(id);
      }
    };
  }, [watchPath, bridge]);
}
