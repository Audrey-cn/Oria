import { useCallback, useEffect, useState } from 'react';

/**
 * Renderer mirror of the main-process window zoom (F10 bridge:
 * `window.electronAPI.zoom`). Main owns the level and persists it; this hook
 * only mirrors the current percent for the Appearance "UI Scale" row so
 * menu/shortcut/wheel changes never let the settings UI drift.
 *
 * Pure helpers are exported separately so the preset list and the exact-match
 * rule are unit-testable without React.
 */

/**
 * Official UI scale presets (appearance-settings.tsx), as percent strings;
 * ids double as the percent values sent to the main process. 100 is
 * Chromium's actual-size baseline and Oria's default.
 */
export const UI_SCALE_PRESETS = ['90', '100', '110', '125', '150', '175'] as const;

export type UiScalePreset = (typeof UI_SCALE_PRESETS)[number];

/** Selector options derived from the presets (labels double as values). */
export const UI_SCALE_OPTIONS = UI_SCALE_PRESETS.map((preset) => ({
  value: preset,
  label: `${preset}%`,
}));

/** Renderer mirror of the main-process default before zoom.get() resolves. */
export const DEFAULT_ZOOM_PERCENT = 100;

/**
 * Official exact-match rule: a preset highlights ONLY when the current
 * percent equals it exactly. A Cmd/Ctrl +/- half-step landing between
 * presets highlights nothing (the description keeps showing the exact
 * percent).
 */
export function matchUiScalePreset(percent: number): UiScalePreset | null {
  return UI_SCALE_PRESETS.find((preset) => Number(preset) === percent) ?? null;
}

export interface ZoomPercentState {
  /** Mirrored zoom percent (initially 100 until the main-process value arrives). */
  percent: number;
  /** True when the F10 zoom bridge is exposed on window.electronAPI. */
  available: boolean;
  /** Fire-and-forget passthrough to main; the mirror updates via onChanged. */
  setPercent: (percent: number) => void;
}

export function useZoomPercent(): ZoomPercentState {
  const [percent, setPercent] = useState(DEFAULT_ZOOM_PERCENT);

  const available = typeof window !== 'undefined' && typeof window.electronAPI?.zoom === 'object';

  useEffect(() => {
    const zoom = window.electronAPI?.zoom;
    if (!zoom) return;

    let cancelled = false;
    // Fail-soft: keep the ship default on reject or a not-ok envelope.
    zoom
      .get()
      .then((response) => {
        if (!cancelled && response?.ok) {
          setPercent(response.percent);
        }
      })
      .catch(() => {
        // Keep DEFAULT_ZOOM_PERCENT.
      });

    const unsubscribe = zoom.onChanged(({ percent: nextPercent }) => {
      setPercent(nextPercent);
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const handleSetPercent = useCallback((nextPercent: number) => {
    window.electronAPI?.zoom?.setPercent(nextPercent);
  }, []);

  return { percent, available, setPercent: handleSetPercent };
}
