import { useEffect, useState } from 'react';

export interface WindowStateSnapshot {
  isFullscreen: boolean;
  isMinimized: boolean;
  isVisible: boolean;
  isMaximized: boolean;
}

/**
 * Live maximize/fullscreen/restore posture pushed by the main process
 * (official `onWindowStateChanged`). The renderer uses this for chrome that
 * depends on the window's current geometry; the bridge is optional in web
 * builds, so a missing preload leaves the snapshot at its defaults.
 */
export function useWindowState(): WindowStateSnapshot {
  const [state, setState] = useState<WindowStateSnapshot>({
    isFullscreen: false,
    isMinimized: false,
    isVisible: true,
    isMaximized: false,
  });

  useEffect(() => {
    const subscribe = window.electronAPI?.onWindowStateChanged;
    if (!subscribe) return undefined;
    return subscribe(setState);
  }, []);

  return state;
}
