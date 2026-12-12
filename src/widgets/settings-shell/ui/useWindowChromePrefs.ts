import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import { useCallback, useState } from 'react';

/**
 * Renderer consumers of the F14 window-chrome bridge
 * (`window.electronAPI.setTranslucency` / `setKeepAwake`). Mirrors the
 * official Hermes Desktop stores (`store/translucency.ts`,
 * `store/keep-awake.ts`): the renderer owns the device-local value in
 * localStorage with fallback to the original Hermes keys, and every change
 * is persisted then mirrored to the main
 * process fire-and-forget. Main is the final authority: it clamps/persists
 * translucency itself and owns the single power-save blocker.
 *
 * Adaptations vs the official: React hooks replace nanostores, and
 * persist+send happen in the change handler instead of a module-level
 * subscription — so there is no initial re-send of the persisted value on
 * load (main restores its own persisted state at startup via the F14
 * lifecycle wiring, making the official's redundant initial echo droppable).
 *
 * Pure helpers are exported separately so the clamp math and storage reads
 * are unit-testable without React.
 */

export const TRANSLUCENCY_STORAGE_KEY = 'oria:desktop-translucency:v1';
const LEGACY_TRANSLUCENCY_STORAGE_KEY = 'hermes.desktop.translucency.v1';

export const KEEP_AWAKE_STORAGE_KEY = 'oria:desktop-keep-awake:v1';
const LEGACY_KEEP_AWAKE_STORAGE_KEY = 'hermes.desktop.keepAwake.v1';

/** Verbatim official renderer clamp (main clamps again as final authority). */
export function clampTranslucency(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Official init read: stored string → Number → clamp when finite, else 0.
 * Absent key → Number(null) === 0 → 0, matching the official. Restricted
 * storage falls back to the default.
 */
export function readStoredTranslucency(): number {
  try {
    const raw = readMigratedStorageItem(
      TRANSLUCENCY_STORAGE_KEY,
      LEGACY_TRANSLUCENCY_STORAGE_KEY,
      window.localStorage
    );
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampTranslucency(parsed) : 0;
  } catch {
    return 0;
  }
}

/** Official init read: absent → false, otherwise exactly `raw === 'true'`. */
export function readStoredKeepAwake(): boolean {
  try {
    const raw = readMigratedStorageItem(
      KEEP_AWAKE_STORAGE_KEY,
      LEGACY_KEEP_AWAKE_STORAGE_KEY,
      window.localStorage
    );
    return raw === 'true';
  } catch {
    return false;
  }
}

export interface TranslucencyPrefState {
  /** Current intensity 0–100 (0 = fully opaque, the default). */
  value: number;
  /** True when the F14 bridge exposes setTranslucency (fail-closed gate). */
  available: boolean;
  /** Clamp → persist → fire-and-forget mirror to main. */
  setTranslucency: (next: number) => void;
}

export function useTranslucency(): TranslucencyPrefState {
  const [value, setValue] = useState<number>(() =>
    typeof window === 'undefined' ? 0 : readStoredTranslucency()
  );

  const available =
    typeof window !== 'undefined' && typeof window.electronAPI?.setTranslucency === 'function';

  const setTranslucency = useCallback((next: number) => {
    const clamped = clampTranslucency(next);
    setValue(clamped);
    try {
      writeMigratedStorageItem(
        TRANSLUCENCY_STORAGE_KEY,
        String(clamped),
        LEGACY_TRANSLUCENCY_STORAGE_KEY,
        window.localStorage
      );
    } catch {
      // Restricted storage — the in-memory value and the bridge call still apply.
    }
    window.electronAPI?.setTranslucency?.({ intensity: clamped });
  }, []);

  return { value, available, setTranslucency };
}

export interface KeepAwakePrefState {
  /** Whether the machine is kept awake. */
  value: boolean;
  /** True when the F14 bridge exposes setKeepAwake (fail-closed gate). */
  available: boolean;
  /** Persist → fire-and-forget mirror to main (owns the blocker). */
  setKeepAwake: (on: boolean) => void;
}

export function useKeepAwake(): KeepAwakePrefState {
  const [value, setValue] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : readStoredKeepAwake()
  );

  const available =
    typeof window !== 'undefined' && typeof window.electronAPI?.setKeepAwake === 'function';

  const setKeepAwake = useCallback((on: boolean) => {
    setValue(on);
    try {
      writeMigratedStorageItem(
        KEEP_AWAKE_STORAGE_KEY,
        String(on),
        LEGACY_KEEP_AWAKE_STORAGE_KEY,
        window.localStorage
      );
    } catch {
      // Restricted storage — the in-memory value and the bridge call still apply.
    }
    window.electronAPI?.setKeepAwake?.(on);
  }, []);

  return { value, available, setKeepAwake };
}
