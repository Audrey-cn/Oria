import { readMigratedStorageItem, writeMigratedStorageItem } from './oriaStorage';
import {
  isObjectCompanionId,
  objectCompanions,
  type ObjectCompanionId,
} from '../constants/objectCompanions';
import {
  botAppearanceChangedEvent,
  botAppearanceStorageKey,
  legacyBotAppearanceStorageKey,
} from './botAppearanceStorage';

export { migrateBotAppearanceProfile, removeBotAppearanceProfile } from './botAppearanceStorage';

const palettes = [
  {
    name: 'cyan-blue',
    light: '#A5F3FC',
    mid: '#38BDF8',
    accent: '#2DD4BF',
    aurora: '#A78BFA',
    dark: '#1D4ED8',
    rim: '#D5FAFF',
    glow: '45, 212, 191',
  },
  {
    name: 'indigo-violet',
    light: '#E0E7FF',
    mid: '#818CF8',
    accent: '#818CF8',
    aurora: '#F0ABFC',
    dark: '#4338CA',
    rim: '#EBE4FF',
    glow: '129, 140, 248',
  },
  {
    name: 'amber-coral',
    light: '#FDE68A',
    mid: '#FB923C',
    accent: '#FB923C',
    aurora: '#F472B6',
    dark: '#BE185D',
    rim: '#FFF0DD',
    glow: '251, 146, 60',
  },
  {
    name: 'emerald-teal',
    light: '#99F6E4',
    mid: '#34D399',
    accent: '#34D399',
    aurora: '#38BDF8',
    dark: '#0F766E',
    rim: '#D2FFF3',
    glow: '52, 211, 153',
  },
  {
    name: 'cobalt-sky',
    light: '#DBEAFE',
    mid: '#60A5FA',
    accent: '#38BDF8',
    aurora: '#818CF8',
    dark: '#1E40AF',
    rim: '#EFF6FF',
    glow: '96, 165, 250',
  },
  {
    name: 'rose-berry',
    light: '#FCE7F3',
    mid: '#F472B6',
    accent: '#FB7185',
    aurora: '#C084FC',
    dark: '#9D174D',
    rim: '#FFF1F2',
    glow: '244, 114, 182',
  },
  {
    name: 'amber-gold',
    light: '#FEF3C7',
    mid: '#FBBF24',
    accent: '#FCD34D',
    aurora: '#FB923C',
    dark: '#B45309',
    rim: '#FFFBEB',
    glow: '251, 191, 36',
  },
  {
    name: 'crimson-ruby',
    light: '#FFE4E6',
    mid: '#F43F5E',
    accent: '#FB7185',
    aurora: '#E879F9',
    dark: '#9F1239',
    rim: '#FFF1F2',
    glow: '244, 63, 94',
  },
  {
    name: 'slate-silver',
    light: '#E2E8F0',
    mid: '#94A3B8',
    accent: '#CBD5E1',
    aurora: '#A5B4FC',
    dark: '#334155',
    rim: '#F8FAFC',
    glow: '148, 163, 184',
  },
  {
    name: 'pearl-mist',
    light: '#FAFAF9',
    mid: '#D6D3D1',
    accent: '#E7E5E4',
    aurora: '#BAE6FD',
    dark: '#78716C',
    rim: '#FFFFFF',
    glow: '214, 211, 209',
  },
  {
    name: 'bronze-earth',
    light: '#FED7AA',
    mid: '#C29161',
    accent: '#D6B08C',
    aurora: '#FDE68A',
    dark: '#78350F',
    rim: '#FFF7ED',
    glow: '194, 145, 97',
  },
  {
    name: 'cyber-aqua',
    light: '#CFFAFE',
    mid: '#22D3EE',
    accent: '#2DD4BF',
    aurora: '#A3E635',
    dark: '#0E7490',
    rim: '#ECFEFF',
    glow: '34, 211, 238',
  },
] as const;

export type BotOrbPalette = (typeof palettes)[number];
// Historical builds wrote shape/persona strings. Accept those documents while
// exposing only supported object identities to renderers.
export interface BotCustomAppearance {
  displayName?: string;
  paletteName?: string;
  persona?: string;
  shape?: string;
  photoDataUrl?: string;
}

export interface BotVisualIdentity {
  persona?: ObjectCompanionId;
  photoDataUrl?: string;
}

const storageKey = botAppearanceStorageKey;
const listeners = new Set<() => void>();
const profileKey = (slug: string | null) => (slug === null ? 'default' : `profile:${slug}`);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function readStore(): Record<string, unknown> {
  try {
    const raw =
      typeof window === 'undefined'
        ? null
        : readMigratedStorageItem(storageKey, legacyBotAppearanceStorageKey, window.localStorage);
    const value: unknown = raw ? JSON.parse(raw) : {};
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function sanitizeIdentity(value: unknown): BotVisualIdentity {
  if (!isRecord(value)) return {};
  return {
    ...(isObjectCompanionId(value.persona) ? { persona: value.persona } : {}),
    ...(typeof value.photoDataUrl === 'string' &&
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(value.photoDataUrl)
      ? { photoDataUrl: value.photoDataUrl }
      : {}),
  };
}

function sanitize(value: unknown) {
  const entry = isRecord(value) ? value : {};
  const identity = sanitizeIdentity(entry);
  const previous = sanitizeIdentity(entry.previousIdentity);
  return {
    ...identity,
    ...(typeof entry.displayName === 'string' && entry.displayName.trim()
      ? { displayName: entry.displayName.trim() }
      : {}),
    ...(typeof entry.paletteName === 'string' && palettes.some((p) => p.name === entry.paletteName)
      ? { paletteName: entry.paletteName }
      : {}),
    ...(identity.persona && !identity.photoDataUrl && previous.photoDataUrl
      ? { previousIdentity: previous }
      : {}),
  };
}

/** Stable across catalog ordering, renames and renderer restarts. */
export function botOrbPalette(slug: string | null): BotOrbPalette {
  const saved = sanitize(readStore()[profileKey(slug)]);
  const palette = palettes.find((value) => value.name === saved.paletteName);
  return palette ?? defaultPalette(slug);
}

function profileHash(slug: string): number {
  let hash = 2166136261;
  for (const char of slug) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function defaultPalette(slug: string | null): BotOrbPalette {
  if (slug === null) return palettes.find((p) => p.name === 'amber-gold') ?? palettes[0];
  return palettes[profileHash(slug) % palettes.length];
}

// Reserve the boat for the chief. A named profile keeps its companion across
// locale, display name, sidebar order and renderer changes.
export function defaultObjectCompanion(slug: string | null): ObjectCompanionId {
  if (!slug || slug.toLowerCase() === 'default') return 'paper-boat';
  return objectCompanions[1 + (profileHash(slug) % (objectCompanions.length - 1))].id;
}

// A picker may list many partners. Read the store (including any photos) once.
export function getBotDisplayNames(profiles: readonly string[]) {
  const saved = readStore();
  return new Map(
    profiles.map(
      (profile) =>
        [
          profile,
          sanitize(saved[profileKey(profile === 'default' ? null : profile)]).displayName,
        ] as const
    )
  );
}

export function getBotAppearance(slug: string | null) {
  return resolveBotAppearance(slug, readStore()[profileKey(slug)]);
}

export function resolveBotAppearance(slug: string | null, value: unknown) {
  const saved = sanitize(value);
  return {
    displayName: saved.displayName,
    persona: saved.persona ?? defaultObjectCompanion(slug),
    palette: palettes.find((palette) => palette.name === saved.paletteName) ?? defaultPalette(slug),
    photoDataUrl: saved.photoDataUrl,
    previousIdentity: saved.previousIdentity,
    hasCustomIdentity: Boolean(saved.persona || saved.photoDataUrl),
  };
}

export function saveBotAppearance(slug: string | null, patch: Partial<BotCustomAppearance>): void {
  const store = readStore();
  const key = profileKey(slug);
  const previous = sanitize(store[key]);
  const next = sanitize({ ...previous, ...patch });
  // A photo can be restored after any number of object selections and a restart.
  if (next.persona && !next.photoDataUrl && previous.photoDataUrl) {
    next.previousIdentity = sanitizeIdentity(previous);
  }
  store[key] = next;
  writeMigratedStorageItem(
    storageKey,
    JSON.stringify(store),
    legacyBotAppearanceStorageKey,
    window.localStorage
  );
  listeners.forEach((listener) => listener());
}

export function randomizeBotAppearance(slug: string | null): BotCustomAppearance {
  const patch: BotCustomAppearance = {
    persona: objectCompanions[Math.floor(Math.random() * objectCompanions.length)].id,
    photoDataUrl: undefined,
  };
  saveBotAppearance(slug, patch);
  return patch;
}

export function subscribeBotAppearance(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    window.addEventListener(botAppearanceChangedEvent, listener);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(botAppearanceChangedEvent, listener);
    }
  };
}

export const botOrbPalettes = palettes;
