import {
  desktopPreferenceDefaults,
  dreamModeSchema,
  pickDesktopPreferences,
  type DesktopPreferences,
} from '../../electron/shared/desktop-preferences';
import { create } from 'zustand';
import { z } from 'zod';
import { persist } from 'zustand/middleware';
import type { AppSettings, RunMode } from '../types';
import { DEFAULT_LOCAL_AVATAR, normalizeLocalAvatar } from '../shared/constants/localAvatars';
import { getBrowserLocale, isLocaleSupported, resolveLocale } from '../shared/i18n';
import { notificationService } from '../entities/notification';
import {
  AppSettingsSchema as BaseAppSettingsSchema,
  PersistedAppSettingsReadSchema,
  resolveAppearanceAccentPreset,
} from '../shared/settings-schema';
import { applyAppTheme } from '../shared/lib/appTheme';
import { bumpThemeIntent } from '../shared/lib/themeRendererSync';

const AppSettingsSchema = BaseAppSettingsSchema.extend({
  autoDreamEnabled: z.boolean().optional(),
  dreamConsolidationMode: dreamModeSchema.optional(),
  dreamLightModelId: z.string().optional(),
  companionDreamEnabled: z.boolean().optional(),
  companionDreamDailyCap: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  companionDoNotDisturb: z.boolean().optional(),
});

export const EXPECTED_PERMISSION_POLICY_VERSION = 'newcc-permission-v1';

// Recover the wizard if Oria Core initialized but the final settings write failed.
export const onboardingCompletionPendingKey = 'oria:onboarding-completion-pending';

export interface PendingLaunchTask {
  prompt: string;
  space: 'workbench' | 'bots';
  routineId?: string;
}

interface AppState {
  pendingLaunchTask: PendingLaunchTask | null;
  setPendingLaunchTask: (task: PendingLaunchTask | null) => void;
  consumePendingLaunchTask: (space: PendingLaunchTask['space']) => PendingLaunchTask | null;
  settings: AppSettings;
  runModeError: string | null;
  hydrateSettings: (options?: { syncRunMode?: boolean }) => Promise<void>;
  updateSettings: (settings: Partial<Omit<AppSettings, 'runMode'>>) => void;
  setTheme: (theme: AppSettings['theme']) => void;
  /** Apply a theme coming from another window / main broadcast. No native re-pin, no desktop persist. */
  adoptExternalTheme: (theme: AppSettings['theme']) => void;
  setRunMode: (mode: RunMode) => Promise<SettingsWriteResult>;
}

type SettingsWriteResult = { ok: true } | { ok: false; error: string };
type LegacySettingsRecord = Record<string, unknown>;

const LEGACY_POLICY_KEYS = [
  'permissionMode',
  'guardianMode',
  'workspaceMode',
  'shellConfirmation',
  'fileWriteConfirmation',
  'autoApproveReadOnly',
  'workerDangerousToolPolicy',
  'workerDangerousToolAllowlist',
] as const;

const LEGACY_PROFILES: ReadonlyArray<{
  runMode: RunMode;
  permissionMode: string;
  guardianMode: string;
  workspaceMode: string;
  shellConfirmation: boolean;
  fileWriteConfirmation: boolean;
  autoApproveReadOnly: boolean;
}> = [
  {
    runMode: 'strict',
    permissionMode: 'safe',
    guardianMode: 'strict',
    workspaceMode: 'strict',
    shellConfirmation: true,
    fileWriteConfirmation: true,
    autoApproveReadOnly: false,
  },
  {
    runMode: 'standard',
    permissionMode: 'cautious',
    guardianMode: 'standard',
    workspaceMode: 'guided',
    shellConfirmation: true,
    fileWriteConfirmation: true,
    autoApproveReadOnly: true,
  },
  {
    runMode: 'free',
    permissionMode: 'dangerous',
    guardianMode: 'off',
    workspaceMode: 'autonomous-sandbox',
    shellConfirmation: false,
    fileWriteConfirmation: false,
    autoApproveReadOnly: true,
  },
];

function isRunMode(value: unknown): value is RunMode {
  return value === 'strict' || value === 'standard' || value === 'free' || value === 'full-auto';
}

/** Canonical wins; only complete exact legacy profiles migrate, all ambiguity fails closed. */
export function migrateStoredRunMode(settings: LegacySettingsRecord): RunMode {
  if (isRunMode(settings.runMode)) return settings.runMode;
  if (Object.prototype.hasOwnProperty.call(settings, 'runMode')) return 'strict';

  const match = LEGACY_PROFILES.find(
    (profile) =>
      settings.permissionMode === profile.permissionMode &&
      settings.guardianMode === profile.guardianMode &&
      settings.shellConfirmation === profile.shellConfirmation &&
      settings.fileWriteConfirmation === profile.fileWriteConfirmation &&
      settings.autoApproveReadOnly === profile.autoApproveReadOnly &&
      (settings.workspaceMode === undefined || settings.workspaceMode === profile.workspaceMode)
  );
  return match?.runMode ?? 'strict';
}

/** Drop every deprecated policy key from memory and persistence. */
export function canonicalSettingsRecord<T extends object>(
  settings: T
): Omit<T, (typeof LEGACY_POLICY_KEYS)[number]> {
  const canonical = { ...settings } as Record<string, unknown>;
  for (const key of LEGACY_POLICY_KEYS) delete canonical[key];
  return canonical as Omit<T, (typeof LEGACY_POLICY_KEYS)[number]>;
}

let runModeTransition: Promise<void> = Promise.resolve();

function enqueueRunModeTransition<T>(work: () => Promise<T>): Promise<T> {
  const previous = runModeTransition;
  let release!: () => void;
  runModeTransition = new Promise((resolve) => {
    release = resolve;
  });
  return previous.then(work, work).finally(release);
}

const defaultSettings: AppSettings = {
  ...desktopPreferenceDefaults,
  surfaceMaterial: 'matte',
  runMode: 'standard',
  allowFullAutoMode: false,
  language: getDefaultLanguage(),
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  evaluatorModelId: '',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: DEFAULT_LOCAL_AVATAR,
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  telemetryEnabled: false,
  memoryEnabled: true,
  dreamLightModelId: '',
  companionDreamEnabled: false,
  companionDreamDailyCap: 2,
  companionDoNotDisturb: false,
  contextSyncEnabled: true,
  skillCreationMode: 'auto',
  contextHygieneReminderEnabled: true,
  contextHygieneSnoozedUntil: null,
  contextHygieneLastReviewedAt: null,
  worktreeIsolation: false,
  gitBranchPrefix: 'oria/',
  gitCreateDraftPrDefault: false,
  gitCommitInstructions: '',
  gitForcePush: false,
  gitPrInstructions: '',
  gitPrMergeMethod: 'merge' as const,
  gitReviewModeDisabled: false,
  worktreeRoot: '',
  worktreeAutoCleanup: true,
  worktreeKeepCount: 10,
  worktreeUpstreamRefresh: false,
  voiceDictationEnabled: false,
  composerTabRewriteEnabled: false,
  voiceDictationDeviceId: '',
  voiceTranscriptionEndpoint: '',
  voiceTranscriptionModel: '',
  voiceTranscriptionApiKey: '',
  accentPreset: 'default',
  accentCustomHsl: '',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
  defaultLandingMode: 'workbench',
  // Existing users and test environments never see the coachmark unless a
  // first-run onboarding completion explicitly flips this to false.
  onboardingCoachmarkDismissed: true,
};

export const SETTINGS_STORAGE_KEY = 'oria-settings';
export const LEGACY_SETTINGS_STORAGE_KEY = 'new-cc-settings';

/** Copy a pre-existing legacy settings blob onto the canonical key once. */
function migrateLegacySettings() {
  try {
    if (localStorage.getItem(SETTINGS_STORAGE_KEY) !== null) return;
    const legacy = localStorage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (legacy === null) return;
    // Keep the raw blob: loadSettings validates it below.
    JSON.parse(legacy);
    localStorage.setItem(SETTINGS_STORAGE_KEY, legacy);
    localStorage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
  } catch {
    // Invalid or inaccessible legacy data stays untouched.
  }
}

function getDefaultLanguage(): AppSettings['language'] {
  return getBrowserLocale();
}

/**
 * Product UI language is zh/en only (2026-11-15 decision). A stored or
 * incoming minor locale (ja/ko/fr/…) must never drive tLang or the picker:
 * supported non-zh codes are folded through resolveLocale (→ en), so the
 * incomplete packs stay in the repo but unexposed. Explicit en/zh always win.
 */
function normalizeLanguage(
  value: unknown,
  fallback = getDefaultLanguage()
): AppSettings['language'] {
  return typeof value === 'string' && isLocaleSupported(value) ? resolveLocale(value) : fallback;
}

/**
 * A stored language is an explicit user choice and always wins over the
 * browser/system locale. The old one-shot `new-cc-language-default-migrated-v1`
 * en→zh overwrite is retired: it could not tell a legacy implicit default from
 * a deliberate English choice and clobbered the latter exactly once on the
 * first restart. New installs without stored settings still default through
 * getBrowserLocale(); the legacy migration flag is left unread (fixtures that
 * pre-set it keep working).
 */
function resolveStoredLanguage(parsed: LegacySettingsRecord): AppSettings['language'] {
  return normalizeLanguage(parsed.language);
}

// Remove retired inline accent values so theme tokens control the palette.
function applyAppearance(settings: AppSettings) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--oria-editor-font-size', settings.fontSize + 'px');
  root.style.removeProperty('--accent');
  root.style.removeProperty('--accent-hover');
  root.style.removeProperty('--accent-brand');
  root.setAttribute('data-brand-theme', settings.brandTheme);
  root.setAttribute('data-accent-preset', resolveAppearanceAccentPreset(settings));
  root.setAttribute('data-text-contrast', settings.textContrast ?? 'high');
}

function applyFontSmoothing(smoothing: AppSettings['fontSmoothing']) {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute(
    'data-font-smoothing',
    smoothing ? 'antialiased' : 'subpixel-antialiased'
  );
}

function applyTheme(
  theme: AppSettings['theme'],
  fontSmoothing?: AppSettings['fontSmoothing'],
  options?: { syncNative?: boolean }
) {
  // Single DOM writer: data-mode + color-scheme + titlebar resync + the
  // setNativeTheme bridge ('auto' → 'system', never 'auto'). Failures inside
  // the writer never propagate — loading theme must not crash the app.
  // Local rehydrate passes syncNative:false so it cannot overwrite the
  // main-process cold-start pin from model-settings.json.
  applyAppTheme(theme, { syncNative: options?.syncNative });
  if (fontSmoothing !== undefined) applyFontSmoothing(fontSmoothing);
}

const ACCENT_COLOR_OPTIONS: ReadonlyArray<NonNullable<AppSettings['accentColor']>> = [
  'monochrome',
  'blue',
  'amber',
  'emerald',
  'violet',
];

function normalizeAccentColor(value: unknown): NonNullable<AppSettings['accentColor']> {
  return ACCENT_COLOR_OPTIONS.includes(value as NonNullable<AppSettings['accentColor']>)
    ? (value as NonNullable<AppSettings['accentColor']>)
    : 'monochrome';
}

function normalizeSettings(settings: AppSettings): AppSettings {
  const reminderEnabled = AppSettingsSchema.shape.contextHygieneReminderEnabled.safeParse(
    settings.contextHygieneReminderEnabled
  );
  const snoozedUntil = AppSettingsSchema.shape.contextHygieneSnoozedUntil.safeParse(
    settings.contextHygieneSnoozedUntil
  );
  const lastReviewedAt = AppSettingsSchema.shape.contextHygieneLastReviewedAt.safeParse(
    settings.contextHygieneLastReviewedAt
  );
  const closeToCompanion = settings.closeToCompanion ?? desktopPreferenceDefaults.closeToCompanion;
  const base: AppSettings = {
    ...settings,
    closeToCompanion,
    windowCloseBehavior: closeToCompanion ? 'keep_daemon' : settings.windowCloseBehavior,
    companionDock:
      AppSettingsSchema.shape.companionDock.safeParse(settings.companionDock).data ??
      desktopPreferenceDefaults.companionDock,
    allowFullAutoMode: settings.allowFullAutoMode === true,
    skillCreationMode: settings.skillCreationMode === 'curated' ? 'curated' : 'auto',
    contextHygieneReminderEnabled: reminderEnabled.success ? reminderEnabled.data : true,
    contextHygieneSnoozedUntil: snoozedUntil.success ? snoozedUntil.data : null,
    contextHygieneLastReviewedAt: lastReviewedAt.success ? lastReviewedAt.data : null,
    brandTheme:
      AppSettingsSchema.shape.brandTheme.safeParse(settings.brandTheme).data ??
      defaultSettings.brandTheme,
    surfaceMaterial:
      AppSettingsSchema.shape.surfaceMaterial.safeParse(settings.surfaceMaterial).data ??
      defaultSettings.surfaceMaterial,
    accentColor: normalizeAccentColor(settings.accentColor),
    appearanceAccentPreset: AppSettingsSchema.shape.appearanceAccentPreset.safeParse(
      settings.appearanceAccentPreset
    ).data,
    textContrast: settings.textContrast === 'soft' ? 'soft' : 'high',
    // Single clamp for every write path (load, update, rehydrate): the UI
    // language is en|zh only, never a stored minor locale.
    language: normalizeLanguage(settings.language),
    modelIntelligence: settings.modelIntelligence === 'high' ? 'high' : 'standard',
    modelSpeed: settings.modelSpeed === 'fast' ? 'fast' : 'standard',
    modelThinkingMode: settings.modelThinkingMode === 'on' ? 'on' : 'auto',
    userAvatar: normalizeLocalAvatar(settings.userAvatar),
    defaultLandingMode: settings.defaultLandingMode === 'bots' ? 'bots' : 'workbench',
    onboardingCoachmarkDismissed: settings.onboardingCoachmarkDismissed !== false,
  };
  if (base.modelProvider !== 'deepseek') return base;
  const modelName =
    (
      {
        'deepseek-chat': 'deepseek-v4-flash',
        'deepseek-reasoner': 'deepseek-v4-pro',
      } as Record<string, string>
    )[base.modelName] ?? base.modelName;
  return modelName === base.modelName ? base : { ...base, modelName };
}

function loadSettings(): AppSettings {
  if (typeof window === 'undefined') return defaultSettings;
  try {
    const stored = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!stored) return defaultSettings;
    const raw = JSON.parse(stored) as LegacySettingsRecord;
    // Corrupt settings fail closed to strict defaults, but a stored language is
    // an explicit user choice: keep it (validated) instead of falling back to
    // the browser locale.
    const read = PersistedAppSettingsReadSchema.safeParse(raw);
    if (!read.success)
      return { ...defaultSettings, runMode: 'strict', language: normalizeLanguage(raw?.language) };
    const parsed = read.data as LegacySettingsRecord;
    delete parsed.planName;
    const runMode = migrateStoredRunMode(parsed);
    const canonical = canonicalSettingsRecord(parsed);
    const theme =
      canonical.theme && ['light', 'dark', 'auto'].includes(String(canonical.theme))
        ? canonical.theme
        : defaultSettings.theme;
    const merged = normalizeSettings({
      ...defaultSettings,
      ...canonical,
      runMode,
      theme,
      language: resolveStoredLanguage(parsed),
    } as AppSettings);
    const result = AppSettingsSchema.safeParse(merged);
    if (!result.success) {
      console.warn(
        '[AppSettings] Validation failed, falling back to strict settings:',
        result.error.format()
      );
      // Same as the read failure above: strict defaults, but never clobber a
      // user-chosen language with the browser locale.
      return { ...defaultSettings, runMode: 'strict', language: merged.language };
    }
    return result.data;
  } catch {
    return { ...defaultSettings, runMode: 'strict' };
  }
}

function persistPreferences(updates: Partial<AppSettings>) {
  const store = typeof window === 'undefined' ? undefined : window.electronAPI?.store;
  const patch = pickDesktopPreferences(updates);
  if (store?.syncPreferences && Object.keys(patch).length) {
    void store
      .syncPreferences(patch, false)
      .then((result) => {
        if (!result.ok) throw new Error(result.error);
      })
      .catch(() => console.warn('[AppSettings] Could not persist desktop preferences.'));
  }
}

function persistDesktopModelSettings(settings: AppSettings) {
  if (typeof window === 'undefined') return;
  const modelSettings = window.electronAPI?.modelSettings;
  if (!modelSettings?.set) return;
  void modelSettings.set({
    ...(!window.electronAPI?.store?.syncPreferences && { theme: settings.theme }),
    modelProvider: settings.modelProvider,
    modelName: settings.modelName,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    modelIntelligence: settings.modelIntelligence,
    modelSpeed: settings.modelSpeed,
    modelThinkingMode: settings.modelThinkingMode,
  });
}

function syncRuntimeSettings(settings: AppSettings) {
  notificationService.setInAppNotificationsEnabled(settings.inAppNotifications);
  notificationService.setSystemNotificationsEnabled(settings.systemNotifications);
}

function mergeDefinedModelSettings(
  base: AppSettings,
  modelSettings: Partial<AppSettings>
): AppSettings {
  const next = { ...base };
  const keys = [
    'theme',
    'modelProvider',
    'modelName',
    'temperature',
    'maxTokens',
    'modelIntelligence',
    'modelSpeed',
    'modelThinkingMode',
  ] as const;
  for (const key of keys) {
    if (modelSettings[key] !== undefined) Object.assign(next, { [key]: modelSettings[key] });
  }
  return next;
}

function acknowledgementError(actual: unknown, expected: RunMode): string | null {
  if (!actual || typeof actual !== 'object') return 'Run mode acknowledgement did not match.';
  if ('ok' in actual && actual.ok === false) {
    const failure = actual as { ok: false; error?: unknown };
    return typeof failure.error === 'string' ? failure.error : 'Unable to apply run mode.';
  }
  const ack = actual as { runMode?: unknown; policyVersion?: unknown };
  return ack.runMode === expected && ack.policyVersion === EXPECTED_PERMISSION_POLICY_VERSION
    ? null
    : 'Run mode acknowledgement did not match.';
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => {
      const applyRunMode = (mode: RunMode, commit: boolean): Promise<SettingsWriteResult> =>
        enqueueRunModeTransition(async () => {
          set({ runModeError: null });
          const api =
            typeof window === 'undefined' ? undefined : window.electronAPI?.tool?.setRunMode;
          if (!api) {
            const error = 'Run Mode controller is unavailable.';
            set({ runModeError: error });
            return { ok: false, error };
          }
          try {
            const error = acknowledgementError(await api(mode), mode);
            if (error) {
              set({ runModeError: error });
              return { ok: false, error };
            }
            if (commit) set((state) => ({ settings: { ...state.settings, runMode: mode } }));
            return { ok: true };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            set({ runModeError: message });
            return { ok: false, error: message };
          }
        });

      return {
        settings: defaultSettings,
        pendingLaunchTask: null,
        setPendingLaunchTask: (pendingLaunchTask) => set({ pendingLaunchTask }),
        consumePendingLaunchTask: (space) => {
          const task = get().pendingLaunchTask;
          if (task?.space !== space) return null;
          set({ pendingLaunchTask: null });
          return task;
        },
        runModeError: null,
        hydrateSettings: async (options) => {
          const modelSettings = window.electronAPI?.modelSettings;
          if (modelSettings?.get) {
            try {
              const desktopSettings = (await modelSettings.get()) as Partial<AppSettings>;
              set((state) => {
                const merged = normalizeSettings(
                  mergeDefinedModelSettings(state.settings, desktopSettings)
                );
                // Theme authority is the chrome snapshot/broadcast (and
                // setTheme), not this async model-settings read. A late get()
                // must never overwrite a newer intent or re-pin nativeTheme.
                const settings = { ...merged, theme: state.settings.theme };
                applyFontSmoothing(settings.fontSmoothing);
                applyAppearance(settings);
                syncRuntimeSettings(settings);
                return { settings };
              });
            } catch (error) {
              console.warn('[AppSettings] Desktop model settings hydration failed.', error);
            }
          }
          if (options?.syncRunMode !== false) {
            await applyRunMode(get().settings.runMode, false);
          }
        },
        updateSettings: (updates) =>
          set((state) => {
            const { runMode: _ignoredRunMode, ...safeUpdates } = updates as Partial<AppSettings>;
            if (safeUpdates.closeToCompanion === true) {
              safeUpdates.windowCloseBehavior = 'keep_daemon';
            } else if (
              safeUpdates.windowCloseBehavior === 'quit_with_window' &&
              state.settings.closeToCompanion
            ) {
              safeUpdates.closeToCompanion = false;
            }
            const settings = normalizeSettings({
              ...state.settings,
              ...(safeUpdates.accentColor !== undefined && { appearanceAccentPreset: undefined }),
              ...safeUpdates,
            });
            if (
              safeUpdates.fontSize !== undefined ||
              safeUpdates.fontSmoothing !== undefined ||
              safeUpdates.brandTheme !== undefined ||
              safeUpdates.theme !== undefined ||
              safeUpdates.accentColor !== undefined ||
              safeUpdates.appearanceAccentPreset !== undefined ||
              safeUpdates.textContrast !== undefined ||
              safeUpdates.accentPreset !== undefined ||
              safeUpdates.accentCustomHsl !== undefined
            ) {
              applyFontSmoothing(settings.fontSmoothing);
              applyAppearance(settings);
            }
            if (safeUpdates.theme) {
              bumpThemeIntent();
              applyTheme(settings.theme);
            }
            persistPreferences({
              ...safeUpdates,
              ...(safeUpdates.brandTheme !== undefined && { brandTheme: settings.brandTheme }),
              ...(safeUpdates.language !== undefined && { language: settings.language }),
            });
            const mainSettingsPatch = {
              ...(safeUpdates.dreamLightModelId !== undefined && {
                dreamLightModelId: safeUpdates.dreamLightModelId,
              }),
              ...(safeUpdates.companionDreamEnabled !== undefined && {
                companionDreamEnabled: safeUpdates.companionDreamEnabled,
              }),
              ...(safeUpdates.companionDreamDailyCap !== undefined && {
                companionDreamDailyCap: safeUpdates.companionDreamDailyCap,
              }),
              ...(safeUpdates.companionDoNotDisturb !== undefined && {
                companionDoNotDisturb: safeUpdates.companionDoNotDisturb,
              }),
              ...(safeUpdates.gitBranchPrefix !== undefined && {
                gitBranchPrefix: safeUpdates.gitBranchPrefix,
              }),
            };
            if (Object.keys(mainSettingsPatch).length > 0) {
              void window.electronAPI?.store
                ?.saveSettings?.(mainSettingsPatch)
                ?.catch(() =>
                  console.warn('[AppSettings] Could not persist main-window settings.')
                );
            }
            persistDesktopModelSettings(settings);
            syncRuntimeSettings(settings);
            return { settings };
          }),
        setTheme: (theme) =>
          set((state) => {
            bumpThemeIntent();
            const settings = { ...state.settings, theme };
            applyTheme(theme);
            applyAppearance(settings);
            persistPreferences({ theme });
            persistDesktopModelSettings(settings);
            return { settings };
          }),
        adoptExternalTheme: (theme) =>
          set((state) => {
            bumpThemeIntent();
            applyTheme(theme, undefined, { syncNative: false });
            if (state.settings.theme === theme) return state;
            const settings = { ...state.settings, theme };
            applyAppearance(settings);
            return { settings };
          }),
        setRunMode: (mode) => applyRunMode(mode, true),
      };
    },
    {
      name: SETTINGS_STORAGE_KEY,
      partialize: (state) => ({ settings: canonicalSettingsRecord(state.settings) }),
      storage: {
        getItem: (name) => {
          migrateLegacySettings();
          const raw = localStorage.getItem(name);
          if (!raw) return null;
          return { state: { settings: loadSettings(), runModeError: null }, version: 0 };
        },
        setItem: (_name, value) => {
          localStorage.setItem(
            SETTINGS_STORAGE_KEY,
            JSON.stringify(canonicalSettingsRecord(value.state.settings))
          );
          localStorage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
        },
        removeItem: () => {
          localStorage.removeItem(SETTINGS_STORAGE_KEY);
          localStorage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
        },
      },
      onRehydrateStorage: () => (state) => {
        if (state?.settings) {
          // Local cache may disagree with the desktop-authoritative theme.
          // Never re-pin nativeTheme here — pinNativeThemeSource already ran
          // in main, and hydrateSettings will apply the desktop value next.
          applyTheme(state.settings.theme, undefined, { syncNative: false });
          applyAppearance(state.settings);
          syncRuntimeSettings(state.settings);
        }
      },
    }
  )
);

// Install once per renderer before rendering. Fold broadcasts received while
// migrating the legacy local cache over the (possibly older) bootstrap reply.
export async function connectDesktopPreferences(): Promise<() => void> {
  const api = window.electronAPI?.store;
  if (!api?.onSettingsChanged || !api.syncPreferences) return () => {};
  let duringBootstrap: DesktopPreferences | null = {};
  const adopt = (patch: DesktopPreferences) => {
    useAppStore.setState((state) => {
      const settings = normalizeSettings({ ...state.settings, ...patch });
      if (patch.theme && patch.theme !== state.settings.theme) {
        bumpThemeIntent();
        applyTheme(settings.theme, undefined, { syncNative: false });
      }
      applyAppearance(settings);
      applyFontSmoothing(settings.fontSmoothing);
      syncRuntimeSettings(settings);
      return { settings };
    });
  };
  const unsubscribe = api.onSettingsChanged((patch) => {
    if (duringBootstrap) Object.assign(duringBootstrap, patch);
    adopt(patch);
  });
  try {
    const result = await api.syncPreferences(
      pickDesktopPreferences(useAppStore.getState().settings),
      true
    );
    if (result.ok) {
      // The native theme bootstrap already read the authoritative mode. A
      // delayed preference snapshot must not replace a newer chrome event.
      const { theme: _theme, ...preferences } = result.settings;
      adopt({ ...preferences, ...duringBootstrap });
    }
  } catch {
    console.warn('[AppSettings] Desktop preferences unavailable.');
  } finally {
    duringBootstrap = null;
  }
  return unsubscribe;
}
