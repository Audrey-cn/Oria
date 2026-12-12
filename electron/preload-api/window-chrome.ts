import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/**
 * Translucency payload for `setTranslucency` — one 0–100 see-through
 * lever; clamped in main (round, [0,100], non-finite → 0).
 */
export interface TranslucencyPayload {
  intensity?: number;
}

/** Turns in flight reported to main for OS-level surfaces. */
export interface ActiveWorkPayload {
  count: number;
  titles: string[];
}

/** Theme colors for the native titlebar overlay. */
export interface TitleBarThemePayload {
  background: string;
  foreground: string;
}

export interface OriaCoreWindowStatePayload {
  isFullscreen: boolean;
  isMinimized: boolean;
  isVisible: boolean;
  isMaximized: boolean;
}

/**
 * Window-chrome (F14 + batch 14, official Hermes Desktop parity — flat top-level
 * shape matching the official preload's `setNativeTheme` /
 * `setTranslucency` / `setKeepAwake` / `setActiveWork` /
 * `setTitleBarTheme`). Main owns the OS-level
 * levers: `nativeTheme.themeSource` (validated against the THEME_SOURCES
 * set, persisted for cold launches), the window opacity (re-applied to
 * every open window, no recreation), the one power-save blocker
 * (restored once the app is ready), the active-work registry, and the
 * titlebar overlay colors. All are fire-and-forget sends;
 * invalid input is a silent no-op in main, exactly like the official.
 */
export function createWindowChromeApi(ipcRenderer: IpcRenderer) {
  return {
    /** Focus/restore the primary app window (official `openWindow`). */
    openWindow: () => ipcRenderer.invoke(ch('chrome:open-window')) as Promise<{ ok: boolean }>,
    /** Subscribe to maximize/fullscreen/restore transitions; returns an unsubscribe. */
    onWindowStateChanged: (callback: (state: OriaCoreWindowStatePayload) => void) => {
      const listener = (_event: unknown, state: OriaCoreWindowStatePayload) => callback(state);
      ipcRenderer.on('chrome:window-state-changed', listener);
      return () => ipcRenderer.removeListener('chrome:window-state-changed', listener);
    },
    /** Pin the native window appearance to 'dark' | 'light' | 'system'. */
    setNativeTheme: (mode: string) => ipcRenderer.send(ch('chrome:set-native-theme'), mode),
    /** Authoritative AppSettings theme snapshot ('light' | 'dark' | 'auto'). */
    getNativeThemeMode: () =>
      ipcRenderer.invoke(ch('chrome:get-theme')) as Promise<{ mode: 'light' | 'dark' | 'auto' }>,
    /** Theme snapshot pushed to every window when any window changes the theme. */
    onThemeChanged: (callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void) => {
      const listener = (_event: unknown, payload: { mode: 'light' | 'dark' | 'auto' }) =>
        callback(payload);
      ipcRenderer.on('chrome:theme-changed', listener);
      return () => ipcRenderer.removeListener('chrome:theme-changed', listener);
    },
    /** Set the see-through lever ({ intensity: 0–100 }; 0 = off). */
    setTranslucency: (payload: TranslucencyPayload) =>
      ipcRenderer.send(ch('chrome:set-translucency'), payload),
    /** Hold/release the machine-global keep-awake blocker. */
    setKeepAwake: (on: boolean) => ipcRenderer.send(ch('chrome:set-keep-awake'), on),
    /** Report the turns this renderer has in flight. */
    setActiveWork: (payload: ActiveWorkPayload) =>
      ipcRenderer.send(ch('chrome:set-active-work'), payload),
    /** Sync the native titlebar overlay colors with the app theme. */
    setTitleBarTheme: (payload: TitleBarThemePayload) =>
      ipcRenderer.send(ch('chrome:set-titlebar-theme'), payload),
  };
}
