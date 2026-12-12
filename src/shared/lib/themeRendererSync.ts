import { applyAppTheme, getActiveThemeMode, isThemeMode, type ThemeMode } from './appTheme';

export type ThemeChangedPayload = { mode: 'light' | 'dark' | 'auto' };

type ThemeChangeSubscribe = (
  callback: (payload: ThemeChangedPayload) => void
) => (() => void) | void;

/**
 * Subscribe a renderer to the main-process theme broadcast so every
 * BrowserWindow (main, thread, and Quick Entry) stays in lockstep.
 * The caller is responsible for applying the mode without re-pinning
 * nativeTheme or re-persisting desktop settings.
 */
export function listenForExternalThemeChanges(
  adopt: (mode: ThemeMode) => void,
  subscribe?: ThemeChangeSubscribe | undefined
): () => void {
  const resolved =
    subscribe ??
    (typeof window !== 'undefined'
      ? (window.electronAPI?.onThemeChanged ?? window.electronAPI?.theme?.onChanged)
      : undefined);
  if (typeof resolved !== 'function') return () => {};
  const unsubscribe = resolved((payload) => {
    if (isThemeMode(payload?.mode)) adopt(payload.mode);
  });
  return typeof unsubscribe === 'function' ? unsubscribe : () => {};
}

/**
 * Quick Entry bootstrap: subscribe first, then read the snapshot. A change
 * that arrives while get() is in flight wins over the stale snapshot.
 * Never re-pins nativeTheme. Returns the mode that is now applied.
 */
export async function bootstrapQuickTheme(
  themeApi:
    | {
        get?: () => Promise<{ mode?: unknown } | undefined>;
        onChanged?: ThemeChangeSubscribe;
      }
    | undefined
): Promise<ThemeMode> {
  let themeGeneration = 0;
  listenForExternalThemeChanges((mode) => {
    themeGeneration += 1;
    applyAppTheme(mode, { syncNative: false });
  }, themeApi?.onChanged);

  const bootGeneration = themeGeneration;
  let mode: ThemeMode = 'auto';
  try {
    const snapshot = await themeApi?.get?.();
    if (isThemeMode(snapshot?.mode)) mode = snapshot.mode;
  } catch {
    // Snapshot unavailable — stay on auto (follows the already-pinned system).
  }
  if (themeGeneration === bootGeneration) {
    applyAppTheme(mode, { syncNative: false });
  }
  return getActiveThemeMode();
}

let themeIntentGeneration = 0;

/** Bump when this renderer has an authoritative theme intent (user set or live broadcast). */
export function bumpThemeIntent(): number {
  themeIntentGeneration += 1;
  return themeIntentGeneration;
}

export function getThemeIntentGeneration(): number {
  return themeIntentGeneration;
}

/**
 * Apply the main-process theme snapshot to this renderer. Subscribe must
 * already be installed. A broadcast that arrives while get() is in flight
 * wins; the stale snapshot is ignored and nativeTheme is not re-pinned.
 */
export async function syncRendererThemeFromMainSnapshot(
  adopt: (mode: ThemeMode) => void,
  getSnapshot?: () => Promise<{ mode?: unknown } | undefined>
): Promise<ThemeMode | null> {
  const get =
    getSnapshot ??
    (() => window.electronAPI?.getNativeThemeMode?.() ?? window.electronAPI?.theme?.get?.());
  const generation = getThemeIntentGeneration();
  try {
    const snapshot = await get?.();
    if (!isThemeMode(snapshot?.mode)) return null;
    if (getThemeIntentGeneration() !== generation) return getActiveThemeMode();
    adopt(snapshot.mode);
    return snapshot.mode;
  } catch {
    return null;
  }
}
