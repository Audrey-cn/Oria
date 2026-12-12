import { useSyncExternalStore } from 'react';
import { useAppStore } from '../../stores/useAppStore';
import { resolveAppearanceAccentPreset } from '../settings-schema';
import {
  getActiveResolvedTheme,
  subscribeThemeChange,
  type ResolvedTheme,
  type ThemeMode,
} from '../lib/appTheme';

export type { ResolvedTheme, ThemeMode };

const SERVER_SNAPSHOT: ResolvedTheme = 'light';

/**
 * Read-only view of the unified theme contract (Line N).
 *
 * The mode comes from AppSettings (the only user intent); the resolved scheme
 * comes from the single DOM writer in shared/lib/appTheme. This hook performs
 * NO DOM writes, never touches localStorage, and never re-pins the native
 * theme — mounting a consumer (CodexSessionIcon, MermaidDiagram) cannot change
 * the global theme. The legacy `newcc-theme` localStorage key is not read;
 * AppSettings always wins.
 */
export function useTheme() {
  const mode = useAppStore((state) => state.settings.theme);
  const accentPreset = useAppStore((state) => resolveAppearanceAccentPreset(state.settings));
  const textContrast = useAppStore((state) => state.settings.textContrast ?? 'high');
  const resolved = useSyncExternalStore(
    subscribeThemeChange,
    getActiveResolvedTheme,
    () => SERVER_SNAPSHOT
  );
  return { mode, resolved, accentPreset, textContrast };
}
