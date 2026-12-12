import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { formatSettingsError } from './formatSettingsError';
import { tLang } from '../../../shared/i18n';
import {
  Button,
  Select,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type ChatValues = Pick<
  Awaited<ReturnType<OriaCoreApi['getChatConfig']>>['values'],
  'personality' | 'timezone' | 'showReasoning'
>;
type ChatPatch = Parameters<OriaCoreApi['saveChatConfig']>[0]['patch'];

/** Personality values that are built-in presets (not free-form text). */
const PERSONALITY_PRESETS = ['friendly', 'pragmatic'] as const;

function normalizeValues(values: ChatValues): ChatValues {
  return {
    personality: values.personality ?? '',
    timezone: values.timezone ?? null,
    showReasoning: values.showReasoning ?? true,
  };
}

const EMPTY_VALUES: ChatValues = {
  personality: '',
  timezone: null,
  showReasoning: true,
};

function buildPatch(base: ChatValues, draft: ChatValues): ChatPatch {
  const patch: ChatPatch = {};
  if (draft.personality !== (base.personality ?? '')) {
    patch.personality = draft.personality ?? '';
  }
  if (draft.showReasoning !== (base.showReasoning ?? true)) {
    patch.showReasoning = draft.showReasoning ?? true;
  }
  return patch;
}

export function ChatSettingsSection({
  language,
  title,
  onDirtyChange,
}: {
  language: AppSettings['language'];
  /** Section heading; defaults to the Oria Core Chat title when the caller does
      not own a semantic section (e.g. General's "Chat behavior"). */
  title?: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const lang = language === 'zh' ? 'zh' : 'en';
  const tk = useCallback((key: string) => tLang(lang, key), [lang]);
  const sectionTitle = title ?? tk('settings.oriaCoreChat.title');
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;

  const [loaded, setLoaded] = useState<ChatValues | null>(null);
  const [draft, setDraft] = useState<ChatValues>(EMPTY_VALUES);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [rawLoadError, setLoadError] = useState('');
  const loadError = formatSettingsError(rawLoadError, lang);
  const [rawSaveError, setSaveError] = useState('');
  const saveError = formatSettingsError(rawSaveError, lang);
  const [isPreset, setIsPreset] = useState<boolean>(() =>
    PERSONALITY_PRESETS.includes(EMPTY_VALUES.personality as (typeof PERSONALITY_PRESETS)[number])
  );

  const load = useCallback(async () => {
    if (!api) return;
    setLoadError('');
    try {
      const result = await api.getChatConfig({ profile: null });
      setLoaded(result.values);
      setDraft(normalizeValues(result.values));
      setReady(true);
      setSaveError('');
      setStatusNote('');
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : tk('settings.oriaCoreChat.error'));
    }
  }, [api, tk]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sync isPreset when loaded config changes
  useEffect(() => {
    if (loaded) {
      setIsPreset(
        PERSONALITY_PRESETS.includes(loaded.personality as (typeof PERSONALITY_PRESETS)[number])
      );
    }
  }, [loaded]);

  const patch = useMemo(
    () => (loaded && ready ? buildPatch(loaded, draft) : {}),
    [loaded, ready, draft]
  );
  const dirty = Object.keys(patch).length > 0;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(
    () => () => {
      onDirtyChange?.(false);
    },
    [onDirtyChange]
  );

  const save = useCallback(async () => {
    if (!api || !ready) return;
    setSaveError('');
    setStatusNote('');
    const nextValues = normalizeValues(draft);
    const nextPatch = loaded ? buildPatch(loaded, nextValues) : {};
    if (!Object.keys(nextPatch).length) return;
    // Optimistic commit: the draft becomes the reference immediately; a
    // backend rejection restores the previous reference and shows the error.
    const previousLoaded = loaded;
    setLoaded(nextValues);
    setDraft(nextValues);
    setSaving(true);
    try {
      const result = await api.saveChatConfig({ profile: null, patch: nextPatch });
      setLoaded(result.values);
      setDraft(normalizeValues(result.values));
      setStatusNote(tk('settings.oriaCoreChat.saved'));
    } catch (cause) {
      setLoaded(previousLoaded);
      setSaveError(cause instanceof Error ? cause.message : tk('settings.oriaCoreChat.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [api, draft, loaded, ready, tk]);

  const saveRef = useRef(save);
  saveRef.current = save;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Auto-save debounced whenever draft changes; flush pending edits on page switch.
  useEffect(() => {
    if (!dirty || !ready || saving) return;
    const timer = window.setTimeout(() => {
      void saveRef.current();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [dirty, ready, saving, draft]);

  useEffect(
    () => () => {
      if (dirtyRef.current) {
        void saveRef.current();
      }
    },
    []
  );

  if (!api) {
    return (
      <SettingsSection title={sectionTitle} subtitle={tk('settings.oriaCoreChat.desc')}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={tk('settings.oriaCoreChat.unavailable')} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  return (
    <div data-oria-core-chat-settings className="flex flex-col gap-[var(--settings-section-gap)]">
      <SettingsSection
        title={sectionTitle}
        subtitle={tk('settings.oriaCoreChat.desc')}
        actions={
          saving ? (
            <span className="text-xs text-text-400">{tk('settings.oriaCoreChat.saving')}</span>
          ) : statusNote ? (
            <span className="text-xs text-success">{statusNote}</span>
          ) : null
        }
      >
        <SettingsCard>
          {!ready && !loadError ? (
            <SettingsStateRow state="loading" title={tk('settings.oriaCoreChat.loading')} />
          ) : !ready ? (
            <SettingsStateRow
              state="error"
              title={loadError}
              action={
                <Button size="sm" onClick={() => void load()}>
                  {tk('settings.oriaCoreChat.refresh')}
                </Button>
              }
            />
          ) : (
            <div data-oria-core-chat-settings>
              <SettingsRowStack>
                {loadError ? (
                  <SettingsRow size="compact" title={<span role="alert">{loadError}</span>}>
                    {null}
                  </SettingsRow>
                ) : null}
                {saveError ? (
                  <SettingsRow size="compact" title={<span role="alert">{saveError}</span>}>
                    {null}
                  </SettingsRow>
                ) : null}
                <SettingsRow
                  layout="stack"
                  title={tk('settings.oriaCoreChat.personality')}
                  description={tk('settings.oriaCoreChat.personalityDesc')}
                >
                  <Select
                    id="oria-core-personality-preset"
                    value={isPreset ? (draft.personality ?? '') : '_custom'}
                    disabled={!ready}
                    onChange={(val) => {
                      if (val === '_custom') {
                        setIsPreset(false);
                        const saved = loaded?.personality ?? '';
                        if (
                          !PERSONALITY_PRESETS.includes(
                            saved as (typeof PERSONALITY_PRESETS)[number]
                          )
                        ) {
                          setDraft((current) => ({ ...current, personality: saved }));
                        } else {
                          setDraft((current) => ({ ...current, personality: '' }));
                        }
                      } else {
                        setIsPreset(true);
                        setDraft((current) => ({ ...current, personality: val }));
                      }
                    }}
                    options={[
                      {
                        value: 'friendly',
                        label: `${tk('settings.oriaCoreChat.personalityFriendly')} — ${tk('settings.oriaCoreChat.personalityFriendlyDesc')}`,
                      },
                      {
                        value: 'pragmatic',
                        label: `${tk('settings.oriaCoreChat.personalityPragmatic')} — ${tk('settings.oriaCoreChat.personalityPragmaticDesc')}`,
                      },
                      { value: '_custom', label: tk('settings.oriaCoreChat.personalityCustom') },
                    ]}
                  />
                  {!isPreset && (
                    <textarea
                      data-chat-field="personality"
                      rows={3}
                      value={draft.personality ?? ''}
                      disabled={!ready}
                      placeholder={tk('settings.oriaCoreChat.personalityPlaceholder')}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, personality: event.target.value }))
                      }
                      className="mt-2 w-full resize-y rounded-md border border-border bg-control px-2.5 py-2 text-xs text-text-200 outline-none transition-colors focus:border-accent/50 disabled:opacity-50"
                    />
                  )}
                </SettingsRow>

                <SettingsRow
                  title={tk('settings.oriaCoreChat.showReasoning')}
                  description={tk('settings.oriaCoreChat.showReasoningDesc')}
                >
                  <span data-chat-field="showReasoning">
                    <Toggle
                      checked={draft.showReasoning ?? true}
                      disabled={!ready}
                      onChange={(checked) =>
                        setDraft((current) => ({ ...current, showReasoning: checked }))
                      }
                    />
                  </span>
                </SettingsRow>
              </SettingsRowStack>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
