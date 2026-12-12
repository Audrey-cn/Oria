import { useEffect, useReducer, useState } from 'react';
import { usePreviewFileWatch } from './usePreviewFileWatch';

export function useLivePreviewFile(
  path: string | null,
  sessionId: string | undefined,
  read: (
    path: string,
    sessionId?: string,
    onResolvedPath?: (path: string) => void
  ) => Promise<string | null>,
  liveReloadToken?: number
): string | null | undefined {
  const [revision, reload] = useReducer((value: number) => value + 1, 0);
  const [loaded, setLoaded] = useState<{
    path: string;
    sessionId?: string;
    watchPath: string;
    content: string | null;
  }>();
  const current =
    loaded && loaded.path === path && loaded.sessionId === sessionId ? loaded : undefined;
  usePreviewFileWatch(current?.content != null ? current.watchPath : null, reload);

  useEffect(() => {
    if (!path) return;
    let active = true;
    let watchPath = path;
    void read(path, sessionId, (resolvedPath) => {
      watchPath = resolvedPath;
    })
      .catch(() => null)
      .then((content) => {
        if (!active) return;
        setLoaded((previous) =>
          content === null && previous?.path === path && previous.sessionId === sessionId
            ? previous
            : { path, sessionId, watchPath, content }
        );
      });
    return () => {
      active = false;
    };
  }, [path, sessionId, read, revision, liveReloadToken]);

  return current?.content;
}
