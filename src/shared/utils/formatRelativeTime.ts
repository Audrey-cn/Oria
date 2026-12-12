import { tLang } from '../i18n';

export function formatRelativeTime(value: Date | string | number, locale?: string): string {
  const date = value instanceof Date ? value : new Date(value);
  const timestamp = date.getTime();

  if (!Number.isFinite(timestamp)) {
    return '';
  }

  const diffMs = timestamp - Date.now();
  const absMs = Math.abs(diffMs);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const lang = (locale ?? 'en').split('-')[0];

  if (absMs < minute) return tLang(lang, 'shared.inbox.justNow', 'just now');
  if (absMs < hour) return formatUnit(diffMs, minute, 'minute', locale);
  if (absMs < day) return formatUnit(diffMs, hour, 'hour', locale);
  return formatUnit(diffMs, day, 'day', locale);
}

function formatUnit(
  diffMs: number,
  unitMs: number,
  unit: Intl.RelativeTimeFormatUnit,
  locale?: string
): string {
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  return formatter.format(Math.round(diffMs / unitMs), unit);
}
