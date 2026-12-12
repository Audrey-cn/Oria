import { useEffect, useMemo, useState } from 'react';
import {
  curateDesktopSlashCommands,
  DESKTOP_FEATURED_SLASH_COMMANDS,
} from '../../../shared/lib/desktopSlashCommands';
import type { ComposerSlashCommandItem } from '../model/composerReferences';

export function useDesktopSlashCommandCatalog(language: 'zh' | 'en', enabled = true) {
  const [catalog, setCatalog] = useState<ComposerSlashCommandItem[] | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const api = window.electronAPI?.oriaCore;
    if (!api?.listSlashCommands) return;

    let request = 0;
    const refresh = async () => {
      const current = ++request;
      try {
        const result = await api.listSlashCommands({ profile: null });
        if (current === request) setCatalog(result.commands);
      } catch {
        // Keep the last successful catalog or featured fallback.
      }
    };
    const onInvalidated = (event: WindowEventMap['oria-core:invalidated']) => {
      if (
        Array.isArray(event.detail) &&
        event.detail.some(
          (domain) => domain === 'skills' || domain === 'config' || domain === 'profiles'
        )
      ) {
        void refresh();
      }
    };
    // The shell's invalidation bus publishes its coalesced changes on this event.
    window.addEventListener('oria-core:invalidated', onInvalidated);
    const stopSkillEvents = api.onEvent?.((event) => {
      if (event.type === 'skills.changed') void refresh();
    });
    void refresh();
    return () => {
      request++;
      window.removeEventListener('oria-core:invalidated', onInvalidated);
      stopSkillEvents?.();
    };
  }, [enabled]);

  return useMemo(
    () => curateDesktopSlashCommands(catalog ?? DESKTOP_FEATURED_SLASH_COMMANDS, language),
    [catalog, language]
  );
}
