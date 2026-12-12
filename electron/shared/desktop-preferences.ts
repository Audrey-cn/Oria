import { z } from 'zod';

export type DreamConsolidationMode = 'off' | 'light-model' | 'research-brief';

export function normalizeDreamConsolidationMode(value: unknown): DreamConsolidationMode {
  return value === 'light-model' || value === 'research-brief' ? value : 'off';
}

export function getActiveDreamMode(settings: {
  autoDreamEnabled?: boolean;
  dreamConsolidationMode?: unknown;
}): DreamConsolidationMode {
  return settings.autoDreamEnabled === false
    ? 'off'
    : normalizeDreamConsolidationMode(settings.dreamConsolidationMode);
}

export const dreamModeSchema = z
  .enum(['off', 'local-rules', 'light-model', 'research-brief'])
  .transform(normalizeDreamConsolidationMode);

const companionDockSchema = z
  .object({
    edge: z.enum(['left', 'right']),
    yRatio: z.number().finite().min(0).max(1),
    halfHidden: z.boolean().optional(),
  })
  .strict();

// Only bounded, non-sensitive preferences can cross the agent boundary.
export const desktopPreferenceFields = {
  theme: z.enum(['light', 'dark', 'auto']),
  brandTheme: z.enum(['obsidian', 'lunar', 'atelier']),
  appearanceAccentPreset: z.enum(['graphite', 'ocean', 'teal', 'amber', 'violet']),
  accentColor: z.enum(['monochrome', 'blue', 'amber', 'emerald', 'violet']),
  textContrast: z.enum(['soft', 'high']),
  language: z.enum(['en', 'zh']),
  inAppNotifications: z.boolean(),
  systemNotifications: z.boolean(),
  showLineNumbers: z.boolean(),
  fontSmoothing: z.boolean(),
  fontSize: z.number().int().min(10).max(20),
  reduceMotion: z.boolean(),
  showProjectsInSidebar: z.boolean(),
  showChatGroupTitleInSidebar: z.boolean(),
  threadDetailLevel: z.enum(['compact', 'normal', 'full']),
  windowCloseBehavior: z.enum(['keep_daemon', 'quit_with_window']),
  closeToCompanion: z.boolean(),
  companionDock: companionDockSchema,
  autoDreamEnabled: z.boolean(),
  dreamConsolidationMode: dreamModeSchema,
};

export const desktopPreferencePatch = z.object(desktopPreferenceFields).partial().strict();
export type DesktopPreferences = z.infer<typeof desktopPreferencePatch>;

// Validate individual values on reads too. A corrupt enum must never expose
// arbitrary stored text, and an unknown field must never enter a snapshot.
export function pickDesktopPreferences(source: object): DesktopPreferences {
  const fields = Object.entries(desktopPreferenceFields).flatMap(([key, schema]) => {
    const value = schema.safeParse(
      Object.hasOwn(source, key) ? Reflect.get(source, key) : undefined
    );
    return value.success ? [[key, value.data]] : [];
  });
  return Object.fromEntries(fields);
}

export const legacyAccentPresets = {
  monochrome: 'graphite',
  blue: 'ocean',
  emerald: 'teal',
  amber: 'amber',
  violet: 'violet',
} as const;

export const desktopPreferenceDefaults = {
  theme: 'auto',
  brandTheme: 'obsidian',
  windowCloseBehavior: 'keep_daemon',
  closeToCompanion: true,
  companionDock: { edge: 'right', yRatio: 0.78, halfHidden: false },
  textContrast: 'high',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  fontSmoothing: true,
  fontSize: 12,
  accentColor: 'monochrome',
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  autoDreamEnabled: false,
  dreamConsolidationMode: 'off',
} as const satisfies DesktopPreferences;
