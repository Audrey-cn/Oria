import type { BotLanguage } from './types';

export function botDisplayTime(value: string | null | undefined, language: BotLanguage): string {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString(language === 'zh' ? 'zh-CN' : 'en', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}
