import { sanitizeBrandDisplayText } from '../../../shared/brand';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import type { AppSettings } from '../../../types';

export function formatSettingsError(message: string, language: AppSettings['language']): string {
  if (!message) return '';
  const locale = language === 'zh' ? 'zh' : 'en';
  // Classify the original gateway sentinel before replacing legacy product names.
  return sanitizeBrandDisplayText(formatOriaCoreComposerError(message, locale), locale);
}
