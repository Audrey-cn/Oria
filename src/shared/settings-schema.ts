import {
  desktopPreferenceDefaults,
  desktopPreferenceFields,
  legacyAccentPresets,
} from '../../electron/shared/desktop-preferences';
import { z } from 'zod';
import type { AppSettings } from '../types';

// --- Sub-schemas for nested types ---

const UserAvatarConfigSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('system'), systemId: z.string() }),
  z.object({ source: z.literal('upload'), uploadData: z.string() }),
  z.object({
    source: z.literal('monogram'),
    paletteId: z.string(),
    initials: z.string().optional(),
  }),
]);

const CommandExecutorConfigSchema = z.object({
  maxConcurrent: z.number(),
  defaultTimeout: z.number(),
  sandboxMode: z.boolean(),
});

const ContextHygieneTimestampSchema = z.number().finite().nonnegative().nullable().default(null);

// --- Main AppSettings schema ---

export const AppSettingsSchema = z.object({
  runMode: z.enum(['standard', 'free', 'strict', 'full-auto']),
  allowFullAutoMode: z.boolean().default(false),
  windowCloseBehavior: desktopPreferenceFields.windowCloseBehavior.default('keep_daemon'),
  closeToCompanion: desktopPreferenceFields.closeToCompanion.default(
    desktopPreferenceDefaults.closeToCompanion
  ),
  companionDock: desktopPreferenceFields.companionDock.default(
    desktopPreferenceDefaults.companionDock
  ),
  theme: desktopPreferenceFields.theme,
  brandTheme: desktopPreferenceFields.brandTheme.default(desktopPreferenceDefaults.brandTheme),
  surfaceMaterial: z.enum(['matte', 'crystalline']).default('matte'),
  appearanceAccentPreset: desktopPreferenceFields.appearanceAccentPreset.optional(),
  textContrast: desktopPreferenceFields.textContrast.optional(),
  language: z.enum([
    'en',
    'zh',
    'ja',
    'ko',
    'fr',
    'de',
    'es',
    'pt',
    'ru',
    'ar',
    'hi',
    'it',
    'nl',
    'pl',
    'tr',
    'sv',
    'da',
    'no',
    'fi',
    'cs',
    'th',
    'vi',
    'id',
    'uk',
    'ro',
    'hu',
    'el',
    'he',
    'bg',
  ]),
  modelProvider: z.string(),
  modelName: z.string(),
  evaluatorModelId: z.string(),
  temperature: z.number(),
  maxTokens: z.number(),
  modelIntelligence: z.enum(['standard', 'high']),
  modelSpeed: z.enum(['standard', 'fast']),
  modelThinkingMode: z.enum(['auto', 'on']),
  userName: z.string(),
  userAvatar: z.union([UserAvatarConfigSchema, z.string()]),
  reduceMotion: desktopPreferenceFields.reduceMotion,
  showProjectsInSidebar: desktopPreferenceFields.showProjectsInSidebar,
  showChatGroupTitleInSidebar: desktopPreferenceFields.showChatGroupTitleInSidebar,
  inAppNotifications: desktopPreferenceFields.inAppNotifications,
  systemNotifications: desktopPreferenceFields.systemNotifications,
  urlApprovalMode: z.enum(['always-ask', 'ask-for-new', 'auto-allow']),
  allowedOrigins: z.array(z.string()),
  downloadApprovalMode: z.enum(['always-ask', 'ask-for-new-host', 'auto-allow']),
  telemetryEnabled: z.boolean(),
  memoryEnabled: z.boolean(),
  contextSyncEnabled: z.boolean(),
  skillCreationMode: z.enum(['auto', 'curated']).default('auto'),
  contextHygieneReminderEnabled: z.boolean().default(true),
  contextHygieneSnoozedUntil: ContextHygieneTimestampSchema,
  contextHygieneLastReviewedAt: ContextHygieneTimestampSchema,
  worktreeIsolation: z.boolean(),
  worktreeRoot: z.string().max(1024),
  worktreeAutoCleanup: z.boolean(),
  worktreeKeepCount: z.number().min(1).max(100),
  worktreeUpstreamRefresh: z.boolean(),
  gitBranchPrefix: z
    .string()
    .trim()
    .max(64)
    .refine((value) => !/\s/.test(value))
    .refine((value) => value === '' || value.endsWith('/')),
  gitCreateDraftPrDefault: z.boolean(),
  gitCommitInstructions: z.string().max(2048),
  gitForcePush: z.boolean(),
  gitPrInstructions: z.string().max(2048),
  gitPrMergeMethod: z.enum(['merge', 'squash']),
  gitReviewModeDisabled: z.boolean(),
  voiceDictationEnabled: z.boolean(),
  composerTabRewriteEnabled: z.boolean(),
  voiceDictationDeviceId: z.string().max(256),
  voiceTranscriptionEndpoint: z.string().max(512),
  voiceTranscriptionModel: z.string().max(128),
  voiceTranscriptionApiKey: z.string().max(512),
  fontSmoothing: desktopPreferenceFields.fontSmoothing,
  fontSize: desktopPreferenceFields.fontSize.default(12),
  accentColor: desktopPreferenceFields.accentColor.optional(),
  accentPreset: z.enum(['default', 'violet', 'emerald', 'orange', 'rose', 'custom']),
  accentCustomHsl: z
    .string()
    .refine((value) => /^\d{1,3} \d{1,3}% \d{1,3}%$/.test(value) || value === ''),
  showLineNumbers: desktopPreferenceFields.showLineNumbers,
  threadDetailLevel: desktopPreferenceFields.threadDetailLevel,
  projectInstructions: z.string(),
  providerHealthCheckIntervalMinutes: z.number().optional(),
  commandExecutorConfig: CommandExecutorConfigSchema,
  appServerEnabled: z.boolean(),
  appServerPort: z.number(),
  wslPathAutoConvert: z.boolean(),
  defaultLandingMode: z.enum(['workbench', 'bots']).default('workbench'),
  onboardingCoachmarkDismissed: z.boolean().default(true),
}) satisfies z.ZodType<AppSettings>;

export function resolveAppearanceAccentPreset(
  settings: Pick<AppSettings, 'appearanceAccentPreset' | 'accentColor'>
): NonNullable<AppSettings['appearanceAccentPreset']> {
  return (
    settings.appearanceAccentPreset ?? legacyAccentPresets[settings.accentColor ?? 'monochrome']
  );
}

/** One-release read compatibility. Legacy authority is inspected only by the migration function. */
export const PersistedAppSettingsReadSchema = AppSettingsSchema.partial()
  .omit({ runMode: true })
  .extend({
    // Normalize malformed or retired avatar values independently of all other preferences.
    userAvatar: z.unknown().optional(),
    // Normalize retired appearance values independently of the other preferences.
    brandTheme: z.unknown().optional(),
    surfaceMaterial: z.unknown().optional(),
    accentColor: z.unknown().optional(),
    appearanceAccentPreset: z.unknown().optional(),
    textContrast: z.unknown().optional(),
    skillCreationMode: z.unknown().optional(),
    // Normalize each hygiene preference independently without discarding valid settings.
    contextHygieneReminderEnabled: z.unknown().optional(),
    contextHygieneSnoozedUntil: z.unknown().optional(),
    contextHygieneLastReviewedAt: z.unknown().optional(),
    runMode: z.unknown().optional(),
    permissionMode: z.unknown().optional(),
    guardianMode: z.unknown().optional(),
    workspaceMode: z.unknown().optional(),
    shellConfirmation: z.unknown().optional(),
    fileWriteConfirmation: z.unknown().optional(),
    autoApproveReadOnly: z.unknown().optional(),
    workerDangerousToolPolicy: z.unknown().optional(),
    workerDangerousToolAllowlist: z.unknown().optional(),
  })
  .passthrough();

export type ValidatedAppSettings = z.infer<typeof AppSettingsSchema>;
