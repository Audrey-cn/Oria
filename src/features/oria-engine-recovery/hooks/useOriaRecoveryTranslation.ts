import { useCallback } from 'react';
import { tLang } from '../../../shared/i18n';
import { useAppStore } from '../../../stores/useAppStore';

/** Gates can mount before settings hydrate; use English until a language is available. */
export function useOriaRecoveryTranslation(language?: string) {
  const storedLanguage = useAppStore((s) => s.settings.language);
  const resolvedLanguage = language ?? storedLanguage ?? 'en';
  return useCallback(
    (key: string, params?: Record<string, string>) => tLang(resolvedLanguage, key, params),
    [resolvedLanguage]
  );
}
