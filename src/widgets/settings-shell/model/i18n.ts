import type { Locale } from '../../../shared/i18n';

// B4 拆分：en/zh 文案各自独立文件，本文件只做 Locale 组装。
import { i18nEn } from './i18n.en';
import { i18nZh } from './i18n.zh';

export const i18n = {
  zh: i18nZh,
  en: i18nEn,
} satisfies Record<Locale, Record<string, string>>;
