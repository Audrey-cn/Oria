import { app, BrowserWindow } from 'electron';
import {
  desktopPreferenceDefaults,
  desktopPreferencePatch,
  legacyAccentPresets,
  pickDesktopPreferences,
  type DesktopPreferences,
} from '../../shared/desktop-preferences';
import { isEnabled } from '../../shared/featureFlags';
import { getDesktopTheme, setDesktopThemeSource } from '../window-chrome/ipc';
import { sessionStore } from './service';

let runModeReader: (() => string | null) | null = null;
const languageListeners = new Set<(language: 'zh' | 'en') => void>();
const closePreferenceListeners = new Set<(enabled: boolean) => void>();
const dreamPreferenceListeners = new Set<(enabled: boolean) => void>();

export function onDesktopLanguageChanged(listener: (language: 'zh' | 'en') => void): () => void {
  languageListeners.add(listener);
  return () => {
    languageListeners.delete(listener);
  };
}

export function onAutoDreamEnabledChanged(listener: (enabled: boolean) => void): () => void {
  dreamPreferenceListeners.add(listener);
  return () => {
    dreamPreferenceListeners.delete(listener);
  };
}

export function onCloseToCompanionChanged(listener: (enabled: boolean) => void): () => void {
  closePreferenceListeners.add(listener);
  return () => {
    closePreferenceListeners.delete(listener);
  };
}

export function registerRunModeReader(reader: () => string | null): void {
  runModeReader = reader;
}

function currentPreferences(settings = sessionStore.getSettings()) {
  const stored = pickDesktopPreferences(settings ?? {});
  const prefs = {
    ...desktopPreferenceDefaults,
    language: app.getLocale().toLowerCase().startsWith('zh') ? ('zh' as const) : ('en' as const),
    ...stored,
    theme: getDesktopTheme(),
  };
  if (prefs.closeToCompanion) prefs.windowCloseBehavior = 'keep_daemon';
  return {
    ...prefs,
    appearanceAccentPreset: prefs.appearanceAccentPreset ?? legacyAccentPresets[prefs.accentColor],
  };
}

export function getAgentSettings() {
  const stored = sessionStore.getSettings();
  const prefs = currentPreferences(stored);
  return {
    ok: true,
    scope: 'desktop',
    settings: {
      ...prefs,
      runMode: currentRunMode(),
      enableSSH: isEnabled('enableSSH'),
      enableComputerUse: isEnabled('enableComputerUse'),
      enableBrowser: isEnabled('enableBrowser'),
      allowPlaywrightAutoDownload: stored?.allowPlaywrightAutoDownload === true,
    },
  };
}

function currentRunMode() {
  try {
    return runModeReader ? runModeReader() : null;
  } catch {
    return null;
  }
}

export const restrictedPreferenceResponse = {
  ok: false,
  requires_confirmation: true,
  error:
    'This field is outside agent-writable preferences. Ask the user via an oria-proposal card.',
} as const;

export function setDesktopPreferences(input: unknown, initialize = false) {
  const parsed = desktopPreferencePatch.safeParse(input);
  if (!parsed.success) {
    if (
      parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys') ||
      (input &&
        typeof input === 'object' &&
        Object.values(input).some((value) => value !== null && typeof value === 'object'))
    ) {
      return restrictedPreferenceResponse;
    }
    return {
      ok: false as const,
      requires_confirmation: false,
      error: 'Invalid preference value. Use the documented type and allowed values.',
    };
  }
  let patch = parsed.data;
  if (initialize) {
    const stored = pickDesktopPreferences(sessionStore.getSettings() ?? {});
    // Theme already has a native authority. Never seed it from a renderer cache.
    patch = Object.fromEntries(
      Object.entries(patch).filter(
        ([key]) =>
          key !== 'theme' &&
          !Object.hasOwn(stored, key) &&
          !(key === 'appearanceAccentPreset' && stored.accentColor !== undefined) &&
          !(key === 'accentColor' && stored.appearanceAccentPreset !== undefined)
      )
    );
  }
  const stored = Object.keys(patch).length ? persistPreferences(patch) : sessionStore.getSettings();
  return { ok: true as const, settings: currentPreferences(stored) };
}

// The existing main-window-only IPC also stores private feature settings.
// Only its validated preference projection is ever eligible for broadcast.
export function saveMainWindowSettings(updates: Record<string, unknown>) {
  const {
    closeToCompanion: _close,
    companionDock: _dock,
    autoDreamEnabled: _dream,
    ...trustedUpdates
  } = updates;
  return persistPreferences(pickDesktopPreferences(updates), trustedUpdates);
}

function persistPreferences(patch: DesktopPreferences, trustedUpdates?: Record<string, unknown>) {
  if (patch.closeToCompanion === true) {
    patch.windowCloseBehavior = 'keep_daemon';
  } else if (
    patch.windowCloseBehavior === 'quit_with_window' &&
    sessionStore.getSettings()?.closeToCompanion === true
  ) {
    patch.closeToCompanion = false;
  }
  if (patch.accentColor && !patch.appearanceAccentPreset) {
    patch.appearanceAccentPreset = legacyAccentPresets[patch.accentColor];
  }
  const stored = sessionStore.saveSettings({
    ...trustedUpdates,
    ...patch,
    ...(patch.theme && { desktopThemeManaged: true }),
  });
  if (
    patch.autoDreamEnabled !== undefined ||
    patch.dreamConsolidationMode !== undefined ||
    trustedUpdates?.dreamLightModelId !== undefined
  ) {
    for (const listener of dreamPreferenceListeners) listener(stored?.autoDreamEnabled === true);
  }
  if (!Object.keys(patch).length) return stored;
  if (patch.theme) setDesktopThemeSource(patch.theme === 'auto' ? 'system' : patch.theme);
  if (patch.language !== undefined) {
    for (const listener of languageListeners) listener(patch.language);
  }
  if (patch.closeToCompanion !== undefined) {
    for (const listener of closePreferenceListeners) listener(patch.closeToCompanion);
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try {
      win.webContents.send('store:settings:changed', patch);
    } catch {
      console.warn('[AppSettings] Could not notify a closing window.');
    }
  }
  return stored;
}
