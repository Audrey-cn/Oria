/**
 * Unified theme contract (Line N): AppSettings.theme is the only user intent.
 *
 * This module is the ONE DOM writer for the global theme. It owns:
 *  - `data-mode` on <html> (the mode verbatim: 'light' | 'dark' | 'auto' — the
 *    stylesheet resolves `auto` through its `prefers-color-scheme` block),
 *  - `color-scheme` on <html> (the EFFECTIVE resolved scheme, always set),
 *  - the titlebar-overlay resync,
 *  - the `setNativeTheme` bridge call ('light' | 'dark' | 'system' — AppSettings
 *    'auto' maps to 'system' and NEVER goes over the wire as 'auto'),
 *  - the `prefers-color-scheme` subscription while the mode is 'auto'.
 *
 * Everything else (useAppStore.applyTheme, quick entry, useTheme) reads or
 * delegates to this contract. Nothing else may write data-mode / color-scheme
 * or push native theme state.
 */

import { syncTitleBarTheme } from './titlebarTheme';
import type { AppSettings } from '../types/app-settings';

export type ThemeMode = 'light' | 'dark' | 'auto';
export type ResolvedTheme = 'light' | 'dark';
export type NativeThemeSource = 'light' | 'dark' | 'system';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'auto';
}

/** Effective system preference; absent matchMedia falls back to light (the :root default). */
export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveThemeMode(mode: ThemeMode, systemDark = systemPrefersDark()): ResolvedTheme {
  if (mode === 'auto') return systemDark ? 'dark' : 'light';
  return mode;
}

/** The nativeTheme.themeSource payload. 'auto' must never reach the bridge. */
export function nativeThemeSourceFor(mode: ThemeMode): NativeThemeSource {
  return mode === 'auto' ? 'system' : mode;
}

interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

let activeMode: ThemeMode = 'auto';
let activeResolved: ResolvedTheme = resolveThemeMode('auto');
let previewing = false;
const changeListeners = new Set<() => void>();
let mediaQuery: MediaQueryListLike | null = null;

function notifyChange(): void {
  for (const listener of [...changeListeners]) listener();
}

function onSystemAppearanceChange(): void {
  if (activeMode !== 'auto') return;
  const nextResolved = resolveThemeMode('auto');
  if (nextResolved === activeResolved) return;
  activeResolved = nextResolved;
  writeResolvedToDom(nextResolved);
  // Keep the Win/Linux titlebar overlay in step with the flipped scheme. The
  // native source deliberately stays 'system' — auto never pins light/dark.
  if (!previewing && typeof window !== 'undefined') syncTitleBarTheme(activeMode);
  notifyChange();
}

function setMediaSubscription(enabled: boolean): void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  if (enabled) {
    if (mediaQuery) return;
    try {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)') as MediaQueryListLike;
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onSystemAppearanceChange);
      } else {
        mediaQuery.addListener?.(onSystemAppearanceChange);
      }
    } catch {
      mediaQuery = null;
    }
  } else if (mediaQuery) {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', onSystemAppearanceChange);
    } else {
      mediaQuery.removeListener?.(onSystemAppearanceChange);
    }
    mediaQuery = null;
  }
}

function writeResolvedToDom(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  try {
    const root = document.documentElement;
    root.setAttribute('data-mode', activeMode);
    root.style.setProperty('color-scheme', resolved);
  } catch {
    // A missing document (SSR / torn-down realm) must never crash the app.
  }
}

export function applySurfaceMaterial(
  surfaceMaterial: AppSettings['surfaceMaterial'] = 'matte'
): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.surfaceMaterial = surfaceMaterial;
}

export interface ApplyAppThemeOptions {
  /**
   * Push the matching nativeTheme source to the main process. Defaults to
   * true; the quick entry window passes false (it follows the authoritative
   * snapshot and must not re-pin native state).
   */
  syncNative?: boolean;
  /** Temporary renderer-only preview. Even the titlebar bridge targets every window. */
  preview?: boolean;
}

/**
 * The single DOM writer. Safe to call repeatedly (store rehydrate, desktop
 * hydrate, setTheme, quick snapshot, media change). Returns the resolved
 * scheme that is now applied.
 */
export function applyAppTheme(mode: ThemeMode, options: ApplyAppThemeOptions = {}): ResolvedTheme {
  activeMode = mode;
  previewing = options.preview === true;
  const resolved = resolveThemeMode(mode);
  activeResolved = resolved;

  writeResolvedToDom(resolved);
  setMediaSubscription(mode === 'auto');

  if (!previewing && typeof window !== 'undefined') {
    try {
      syncTitleBarTheme(mode);
    } catch {
      // Titlebar sync is cosmetic chrome — never fatal.
    }
    if (options.syncNative !== false) {
      const bridge = window.electronAPI?.setNativeTheme;
      if (typeof bridge === 'function') {
        try {
          bridge(nativeThemeSourceFor(mode));
        } catch {
          // Failure must not crash the app; the renderer theme stays applied.
        }
      }
    }
  }
  // Explicit settings changes must also reach subscribers (terminal palette,
  // shiki re-highlight…) — not only media flips while in auto.
  notifyChange();
  return resolved;
}

export function getActiveThemeMode(): ThemeMode {
  return activeMode;
}

/** Current effective scheme; the snapshot useTheme subscribes to. */
export function getActiveResolvedTheme(): ResolvedTheme {
  return activeResolved;
}

/** Fires whenever the effective resolved scheme changes (auto media flips). */
export function subscribeThemeChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}
