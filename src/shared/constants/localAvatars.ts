const avatarImages = import.meta.glob('/src/resources/obsidian-avatars/*.webp', {
  eager: true,
  import: 'default',
});
const userAvatarImages = import.meta.glob('/src/resources/user-avatars/*.webp', {
  eager: true,
  import: 'default',
});

export type SystemAvatarCategory = 'portrait' | 'fauna' | 'abstract';

export interface SystemAvatarPreset {
  id: string;
  label: string;
  labelZh: string;
  src: string;
  category: SystemAvatarCategory;
}

/** Includes artwork for saved profile avatars from earlier galleries. */
export const SYSTEM_AVATAR_PRESETS: SystemAvatarPreset[] = (
  [
    ['portrait-classic', 'Warm Classic', '暖陶经典', 'portrait'],
    ['portrait-bob', 'Sage Bob', '鼠尾短发', 'portrait'],
    ['portrait-beard', 'Ochre Beard', '赭石络腮', 'portrait'],
    ['portrait-curls', 'Rose Curls', '玫粉卷发', 'portrait'],
    ['portrait-glasses', 'Slate Glasses', '岩蓝眼镜', 'portrait'],
    ['portrait-bangs', 'Plum Bangs', '梅紫刘海', 'portrait'],
    ['portrait-bun', 'Sand Bun', '暖沙丸子', 'portrait'],
    ['portrait-profile', 'Coral Profile', '珊瑚侧影', 'portrait'],
    ['fauna-cat', 'Cat', '静谧猫', 'fauna'],
    ['fauna-fox', 'Fox', '灵狐', 'fauna'],
    ['fauna-owl', 'Owl', '夜枭', 'fauna'],
    ['fauna-shiba', 'Shiba', '柴犬', 'fauna'],
    ['fauna-redpanda', 'Red Panda', '小熊猫', 'fauna'],
    ['fauna-bear', 'Forest Bear', '暖雾熊', 'fauna'],
    ['fauna-fawn', 'Lunar Fawn', '月鹿', 'fauna'],
    ['fauna-otter', 'Sea Otter', '海獭', 'fauna'],
    ['fauna-crane', 'Origami Crane', '折纸鹤', 'fauna'],
    ['fauna-whale', 'Whale', '深海鲸', 'fauna'],
    ['obsidian-prism', 'Prism', '棱镜', 'abstract'],
    ['obsidian-topo', 'Topography', '地形', 'abstract'],
    ['obsidian-pearl', 'Pearl', '珍珠', 'abstract'],
    ['obsidian-monolith', 'Monolith', '巨石', 'abstract'],
    ['obsidian-wave', 'Wave', '波纹', 'abstract'],
    ['obsidian-eclipse', 'Eclipse', '月蚀', 'abstract'],
    ['obsidian-botanical', 'Botanical', '植语', 'abstract'],
    ['obsidian-rings', 'Rings', '星环', 'abstract'],
  ] as const
).map(([id, label, labelZh, category]) => ({
  id,
  label,
  labelZh,
  category,
  src: (id.startsWith('obsidian-')
    ? avatarImages[`/src/resources/obsidian-avatars/${id}.webp`]
    : userAvatarImages[`/src/resources/user-avatars/${id}.webp`]) as string,
}));

export const ANIMAL_AVATAR_PRESETS = SYSTEM_AVATAR_PRESETS.filter(
  (avatar) => avatar.category === 'fauna'
);

/** Retired hand-drawn presets keep resolving to their curated successors. */
export const LEGACY_AVATAR_ALIAS: Readonly<Record<string, string>> = {
  'editorial-cat': 'fauna-cat',
  'editorial-owl': 'fauna-owl',
  'editorial-crane': 'fauna-crane',
  'editorial-plane': 'fauna-crane',
  'editorial-coffee': 'portrait-beard',
  'editorial-compass': 'obsidian-rings',
  'editorial-leaf': 'obsidian-botanical',
  'editorial-sun': 'portrait-classic',
};

function resolveSystemId(id: unknown): string | null {
  if (typeof id !== 'string') return null;
  const mapped = LEGACY_AVATAR_ALIAS[id] ?? id;
  return SYSTEM_AVATAR_PRESETS.some((avatar) => avatar.id === mapped) ? mapped : null;
}

export const MONOGRAM_PALETTES = [
  {
    id: 'slate-teal',
    label: 'Slate teal',
    labelZh: '岩青',
    gradient: 'linear-gradient(145deg, #647b79 0%, #354c4d 54%, #253638 100%)',
    color: '#eff5f1',
  },
  {
    id: 'obsidian-violet',
    label: 'Obsidian violet',
    labelZh: '曜紫',
    gradient: 'linear-gradient(145deg, #797383 0%, #4b435b 54%, #2f2b3b 100%)',
    color: '#f4eff8',
  },
  {
    id: 'warm-amber',
    label: 'Warm amber',
    labelZh: '暖琥珀',
    gradient: 'linear-gradient(145deg, #b6a18b 0%, #7f6751 54%, #544538 100%)',
    color: '#fff6e9',
  },
  {
    id: 'deep-ocean',
    label: 'Deep ocean',
    labelZh: '深海',
    gradient: 'linear-gradient(145deg, #6b879b 0%, #3c566e 54%, #273b50 100%)',
    color: '#eef5fb',
  },
  {
    id: 'mist-silver',
    label: 'Mist silver',
    labelZh: '雾银',
    gradient: 'linear-gradient(145deg, #d7dedf 0%, #abb8be 54%, #829197 100%)',
    color: '#25363e',
  },
  {
    id: 'moss-sage',
    label: 'Moss sage',
    labelZh: '苔绿',
    gradient: 'linear-gradient(145deg, #9caa97 0%, #6c7c68 54%, #485a49 100%)',
    color: '#f2f6ed',
  },
] as const;

export type MonogramPaletteId = (typeof MONOGRAM_PALETTES)[number]['id'];
export type UserAvatarConfig =
  | { source: 'system'; systemId: string }
  | { source: 'upload'; uploadData: string }
  | { source: 'monogram'; paletteId: string; initials?: string };
export type LocalAvatarSource = UserAvatarConfig['source'];

export const DEFAULT_LOCAL_AVATAR: UserAvatarConfig = {
  source: 'system',
  systemId: 'fauna-cat',
};
export const DEFAULT_MONOGRAM_PALETTE: MonogramPaletteId = 'slate-teal';

export function resolveMonogramPalette(paletteId: string) {
  return MONOGRAM_PALETTES.find((palette) => palette.id === paletteId) ?? MONOGRAM_PALETTES[0];
}

/** Restrict custom text to a small, legible badge, including a single Han character. */
export function normalizeAvatarInitials(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const characters = value.normalize('NFKC').match(/[\p{L}\p{N}]/gu) ?? [];
  const first = characters[0];
  if (!first) return undefined;
  if (/\p{Script=Han}/u.test(first)) return first;
  return characters.slice(0, 2).join('').toLocaleUpperCase('en-US');
}

export function getAvatarInitials(displayName = '', customInitials?: string): string {
  const custom = normalizeAvatarInitials(customInitials);
  if (custom) return custom;
  const words = displayName.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (!firstWord) return 'U';
  const firstLetter = Array.from(firstWord)[0] ?? 'U';
  if (/^\p{Script=Han}/u.test(firstWord)) return firstLetter;
  return (
    normalizeAvatarInitials(
      firstLetter + (words.length > 1 ? (Array.from(words[words.length - 1] ?? '')[0] ?? '') : '')
    ) ?? 'U'
  );
}

function isUploadedImage(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)
  );
}

/** Normalize at read/write boundaries so retired presets never render empty images. */
export function normalizeLocalAvatar(value: unknown): UserAvatarConfig {
  if (typeof value === 'string') {
    if (isUploadedImage(value)) return { source: 'upload', uploadData: value };
    const systemId = resolveSystemId(value);
    if (systemId) return { source: 'system', systemId };
    try {
      value = JSON.parse(value);
    } catch {
      return { ...DEFAULT_LOCAL_AVATAR };
    }
  }
  if (value && typeof value === 'object') {
    const config = value as Record<string, unknown>;
    if (config.source === 'upload' && isUploadedImage(config.uploadData)) {
      return { source: 'upload', uploadData: config.uploadData };
    }
    if (config.source === 'system') {
      const systemId = resolveSystemId(config.systemId);
      if (systemId) return { source: 'system', systemId };
    }
    if (config.source === 'monogram') {
      const paletteId = resolveMonogramPalette(
        typeof config.paletteId === 'string' ? config.paletteId : ''
      ).id;
      const initials = normalizeAvatarInitials(config.initials);
      return { source: 'monogram', paletteId, ...(initials ? { initials } : {}) };
    }
  }
  return { ...DEFAULT_LOCAL_AVATAR };
}

export function resolveSystemAvatar(config: UserAvatarConfig): SystemAvatarPreset | null {
  if (config.source !== 'system') return null;
  return SYSTEM_AVATAR_PRESETS.find((avatar) => avatar.id === config.systemId) ?? null;
}

export function getAvatarDisplaySrc(config: UserAvatarConfig): string | null {
  const normalized = normalizeLocalAvatar(config);
  if (normalized.source === 'upload') return normalized.uploadData;
  if (normalized.source === 'system') return resolveSystemAvatar(normalized)?.src ?? null;
  return null;
}
