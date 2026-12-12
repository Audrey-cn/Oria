import type { Locale, Translations } from './types';
import { en } from './locales/en';
import { zh } from './locales/zh';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { fr } from './locales/fr';
import { de } from './locales/de';
import { es } from './locales/es';
import { pt } from './locales/pt';
import { ru } from './locales/ru';

const translations: Translations = { en, zh };

const LANGUAGE_PACKS = new Map<string, Record<string, string>>();

LANGUAGE_PACKS.set('en', en);
LANGUAGE_PACKS.set('zh', zh);

registerLanguagePack('ja', ja);
registerLanguagePack('ko', ko);
registerLanguagePack('fr', fr);
registerLanguagePack('de', de);
registerLanguagePack('es', es);
registerLanguagePack('pt', pt);
registerLanguagePack('ru', ru);

let currentLocale: Locale = 'en';

function setLocale(locale: Locale): void {
  currentLocale = locale;
}

function getLocale(): Locale {
  return currentLocale;
}

function t(key: string, params?: Record<string, string>): string {
  const value = translations[currentLocale]?.[key] ?? translations.en[key] ?? key;
  if (!params) return value;
  return Object.entries(params).reduce(
    (result, [paramKey, paramValue]) =>
      result.replace(new RegExp(`\\{${paramKey}\\}`, 'g'), paramValue),
    value
  );
}

function registerLanguagePack(lang: string, pack: Record<string, string>) {
  const existing = LANGUAGE_PACKS.get(lang) ?? {};
  LANGUAGE_PACKS.set(lang, { ...existing, ...pack });
}

function translateWithLang(
  lang: string,
  key: string,
  paramsOrFallback?: Record<string, string> | string
): string {
  const pack = LANGUAGE_PACKS.get(lang);
  let value = pack?.[key] ?? LANGUAGE_PACKS.get('en')?.[key];
  if (!value) {
    return typeof paramsOrFallback === 'string' ? paramsOrFallback : key;
  }
  if (paramsOrFallback && typeof paramsOrFallback === 'object') {
    value = Object.entries(paramsOrFallback).reduce(
      (result, [paramKey, paramValue]) =>
        result.replace(new RegExp(`\\{${paramKey}\\}`, 'g'), paramValue),
      value
    );
  }
  return value;
}

function hasLanguage(lang: string): boolean {
  return LANGUAGE_PACKS.has(lang);
}

export const i18n = {
  get currentLocale() {
    return currentLocale;
  },
  setLocale,
  t,
  getLocale,
};

export { registerLanguagePack, translateWithLang as tLang, hasLanguage };

export type {
  Locale,
  TranslationKey,
  Translations,
  SupportedLocale,
  SupportedLanguage,
} from './types';
export {
  LOCALE_NAMES,
  isLocaleSupported,
  getLocaleDisplayName,
  getBrowserLocale,
  formatNumber,
  formatDate,
  formatRelativeTime,
  resolveLocale,
  SUPPORTED_LANGUAGES,
} from './types';
