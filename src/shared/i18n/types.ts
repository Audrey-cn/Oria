export type SupportedLocale =
  | 'en'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'pt'
  | 'ru'
  | 'ar'
  | 'hi'
  | 'it'
  | 'nl'
  | 'pl'
  | 'tr'
  | 'sv'
  | 'da'
  | 'no'
  | 'fi'
  | 'cs'
  | 'th'
  | 'vi'
  | 'id'
  | 'uk'
  | 'ro'
  | 'hu'
  | 'el'
  | 'he'
  | 'bg';

export const LOCALE_NAMES: Record<SupportedLocale, string> = {
  en: 'English',
  zh: '中文',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  pt: 'Português',
  ru: 'Русский',
  ar: 'العربية',
  hi: 'हिन्दी',
  it: 'Italiano',
  nl: 'Nederlands',
  pl: 'Polski',
  tr: 'Türkçe',
  sv: 'Svenska',
  da: 'Dansk',
  no: 'Norsk',
  fi: 'Suomi',
  cs: 'Čeština',
  th: 'ไทย',
  vi: 'Tiếng Việt',
  id: 'Bahasa Indonesia',
  uk: 'Українська',
  ro: 'Română',
  hu: 'Magyar',
  el: 'Ελληνικά',
  he: 'עברית',
  bg: 'Български',
};

export function isLocaleSupported(locale: string): locale is SupportedLocale {
  return locale in LOCALE_NAMES;
}

export function getLocaleDisplayName(locale: SupportedLocale): string {
  return LOCALE_NAMES[locale] ?? locale;
}

/**
 * First-run UI language from the browser: the product UI is zh/en only
 * (2026-11-15 decision). The preferred browser language maps zh-* → zh and
 * everything else → en; incomplete locale packs are never returned here.
 */
export function getBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const preferred = (navigator.languages ?? [navigator.language])[0] ?? 'en';
  return preferred.split('-')[0].toLowerCase() === 'zh' ? 'zh' : 'en';
}

export function formatNumber(value: number, locale: SupportedLocale): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatDate(
  value: Date | number,
  locale: SupportedLocale,
  options?: Intl.DateTimeFormatOptions
): string {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function formatRelativeTime(value: Date | number, locale: SupportedLocale): string {
  const date = value instanceof Date ? value : new Date(value);
  const now = Date.now();
  const diff = now - date.getTime();
  const seconds = Math.floor(Math.abs(diff) / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  if (days > 0) return rtf.format(-days, 'day');
  if (hours > 0) return rtf.format(-hours, 'hour');
  if (minutes > 0) return rtf.format(-minutes, 'minute');
  return rtf.format(-seconds, 'second');
}

export type Locale = 'en' | 'zh';

export type SupportedLanguage = 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'pt' | 'ru' | 'ar';

export const SUPPORTED_LANGUAGES: Array<{ code: string; nativeName: string; englishName: string }> =
  [
    { code: 'en', nativeName: 'English', englishName: 'English' },
    { code: 'zh', nativeName: '中文', englishName: 'Chinese' },
    { code: 'ja', nativeName: '日本語', englishName: 'Japanese' },
    { code: 'ko', nativeName: '한국어', englishName: 'Korean' },
    { code: 'fr', nativeName: 'Français', englishName: 'French' },
    { code: 'de', nativeName: 'Deutsch', englishName: 'German' },
    { code: 'es', nativeName: 'Español', englishName: 'Spanish' },
    { code: 'pt', nativeName: 'Português', englishName: 'Portuguese' },
    { code: 'ru', nativeName: 'Русский', englishName: 'Russian' },
    { code: 'ar', nativeName: 'العربية', englishName: 'Arabic' },
  ];

export function resolveLocale(locale: SupportedLocale): Locale {
  if (locale === 'zh') return 'zh';
  return 'en';
}

export type TranslationKey = string;

export type Translations = Record<Locale, Record<string, string>>;
