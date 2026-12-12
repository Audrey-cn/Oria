import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import { tLang } from '../../../shared/i18n';
import {
  Button,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type SafetyValues = Pick<
  Awaited<ReturnType<OriaCoreApi['getSafetyConfig']>>['values'],
  'commandAllowlist' | 'checkpointsEnabled'
>;
let pendingSafetySave: ReturnType<OriaCoreApi['saveSafetyConfig']> | undefined;

function ListEditor({
  items,
  placeholder,
  addLabel,
  removeLabel,
  disabled,
  onChange,
}: {
  items: string[];
  placeholder: string;
  addLabel: string;
  removeLabel: string;
  disabled: boolean;
  onChange: (next: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState('');

  const add = async () => {
    const trimmed = text.trim();
    if (disabled || !trimmed) return;
    if (items.includes(trimmed) || (await onChange([...items, trimmed]))) setText('');
  };

  return (
    <div>
      <div className="flex gap-2">
        <input
          type="text"
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void add();
            }
          }}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 outline-none transition-colors focus:border-accent/50 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void add()}
          disabled={disabled}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-border bg-control px-2.5 text-xs font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={13} />
          {addLabel}
        </button>
      </div>
      {items.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {items.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-control/40 px-2 py-1 text-[11px] text-text-300"
            >
              <span className="max-w-72 truncate">{item}</span>
              <button
                type="button"
                aria-label={`${removeLabel} ${item}`}
                disabled={disabled}
                onClick={() => void onChange(items.filter((existing) => existing !== item))}
                className="text-text-500 transition-colors hover:text-danger disabled:opacity-50"
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FieldRow({
  label,
  description,
  children,
}: {
  label: string;
  description: ReactNode;
  children: React.ReactNode;
}) {
  return (
    <SettingsRow layout="stack" title={label} description={description}>
      {children}
    </SettingsRow>
  );
}

function ToggleRow({
  label,
  description,
  field,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  field: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <FieldRow label={label} description={description}>
      <span data-safety-field={field}>
        <Toggle aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </span>
    </FieldRow>
  );
}

export function SafetySettingsSection({
  language,
  onSavingChange,
}: {
  language: AppSettings['language'];
  onSavingChange?: (saving: boolean) => void;
}) {
  const lang = language === 'zh' ? 'zh' : 'en';
  const tk = useCallback((key: string) => tLang(lang, key), [lang]);
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;

  const [values, setValues] = useState<SafetyValues | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const loadGeneration = useRef(0);
  const [rawLoadError, setLoadError] = useState('');
  const loadError = formatSettingsError(rawLoadError, lang);
  const [rawSaveError, setSaveError] = useState('');
  const saveError = formatSettingsError(rawSaveError, lang);

  const load = useCallback(async () => {
    if (!api || savingRef.current) return;
    const generation = ++loadGeneration.current;
    setLoadError('');
    try {
      // A reopened panel should read after a save started by its prior mount.
      if (pendingSafetySave) await pendingSafetySave.catch(() => undefined);
      const result = await api.getSafetyConfig({ profile: null });
      if (loadGeneration.current === generation) setValues(result.values);
    } catch (cause) {
      if (loadGeneration.current !== generation) return;
      setLoadError(cause instanceof Error ? cause.message : tk('settings.oriaCoreSafety.error'));
    }
  }, [api, tk]);

  useEffect(() => {
    void load();
    return () => {
      loadGeneration.current += 1;
    };
  }, [load]);

  useEffect(() => () => onSavingChange?.(false), [onSavingChange]);

  const save = async (patch: Partial<SafetyValues>) => {
    if (!api || !values || pendingSafetySave || savingRef.current) return false;
    loadGeneration.current += 1;
    savingRef.current = true;
    setSaving(true);
    onSavingChange?.(true);
    setLoadError('');
    setSaveError('');
    setValues({ ...values, ...patch });
    try {
      pendingSafetySave = api.saveSafetyConfig({ profile: null, patch });
      const result = await pendingSafetySave;
      if (!result.ok) throw new Error(tk('settings.oriaCoreSafety.saveFailed'));
      setValues(result.values);
      return true;
    } catch (cause) {
      setValues(values);
      setSaveError(
        cause instanceof Error ? cause.message : tk('settings.oriaCoreSafety.saveFailed')
      );
      return false;
    } finally {
      pendingSafetySave = undefined;
      savingRef.current = false;
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  if (!api) {
    return (
      <SettingsSection
        title={tk('settings.oriaCoreSafety.title')}
        subtitle={
          lang === 'zh'
            ? '管理命令白名单与文件检查点。'
            : 'Manage the command allowlist and filesystem checkpoints.'
        }
      >
        <SettingsCard>
          <SettingsStateRow state="empty" title={tk('settings.oriaCoreSafety.unavailable')} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  return (
    <div data-oria-core-safety-settings className="flex flex-col gap-[var(--settings-section-gap)]">
      <SettingsSection
        title={tk('settings.oriaCoreSafety.title')}
        subtitle={
          lang === 'zh'
            ? '管理命令白名单与文件检查点。'
            : 'Manage the command allowlist and filesystem checkpoints.'
        }
      >
        <SettingsCard>
          {!values && !loadError ? (
            <SettingsStateRow state="loading" title={tk('settings.oriaCoreSafety.loading')} />
          ) : !values ? (
            <SettingsStateRow
              state="error"
              title={loadError}
              action={
                <Button size="sm" onClick={() => void load()}>
                  {tk('settings.oriaCoreSafety.retry')}
                </Button>
              }
            />
          ) : (
            <div>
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
                <FieldRow
                  label={tk('settings.oriaCoreSafety.commandAllowlist')}
                  description={tk('settings.oriaCoreSafety.commandAllowlistDesc')}
                >
                  <ListEditor
                    items={values.commandAllowlist ?? []}
                    placeholder={tk('settings.oriaCoreSafety.addPatternPlaceholder')}
                    addLabel={tk('settings.oriaCoreSafety.add')}
                    removeLabel={tk('settings.oriaCoreSafety.remove')}
                    disabled={saving}
                    onChange={(next) => save({ commandAllowlist: next })}
                  />
                </FieldRow>
                <ToggleRow
                  label={tk('settings.oriaCoreSafety.checkpointsEnabled')}
                  description={tk('settings.oriaCoreSafety.checkpointsEnabledDesc')}
                  field="checkpointsEnabled"
                  checked={values.checkpointsEnabled ?? false}
                  disabled={saving}
                  onChange={(next) => void save({ checkpointsEnabled: next })}
                />
              </SettingsRowStack>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
