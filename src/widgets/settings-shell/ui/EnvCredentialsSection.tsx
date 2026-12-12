import { channelFieldChoices } from '../../../shared/lib/channelFieldChoices';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound, Pencil, Search, Trash2 } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import { runConfirmedAction } from '../../../features/settings-maintenance';
import type { AppSettings } from '../../../types';
import {
  Button,
  Modal,
  SettingsActionGroup,
  SettingsCard,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  useConfirmStore,
} from '../../../shared/ui';
import { SettingsDisclosureCard } from '../../../shared/ui/SettingsPage';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type EnvVarInfo = Awaited<ReturnType<OriaCoreApi['listEnvVars']>>[string];
type CredentialCategory = 'models' | 'search' | 'channels' | 'custom' | 'advanced' | 'other';
type CredentialFilter = 'all' | 'configured' | 'models' | 'search' | 'channels' | 'custom';
const COPY = {
  zh: {
    unavailable: 'Oria Core 桌面运行时不可用。',
    title: '凭据与环境变量',
    desc: '管理 Oria Core 凭据；不会修改系统全局环境变量。',
    loading: '加载中',
    refresh: '刷新',
    loadFailed: '加载失败',
    search: '搜索凭据或变量',
    save: '保存',
    saving: '保存中…',
    close: '关闭',
    cancel: '取消',
    all: '全部',
    configured: '已配置',
    configuredTitle: '已配置凭据',
    configuredEmpty: '还没有已配置的凭据。展开下方分类即可添加。',
    modelsFilter: '模型服务',
    searchFilter: '搜索浏览',
    channelsFilter: '消息通道',
    customFilter: '自定义',
    filters: '筛选凭据',
    edit: '编辑',
    delete: '删除',
    reveal: '显示',
    hide: '隐藏',
    setValue: '输入新值…',
    setFailed: '保存失败。',
    deleteFailed: '删除失败。',
    revealFailed: '读取失败。',
    notSet: '未设置',
    setState: '已设置',
    empty: '没有匹配的环境变量。',
    deleteConfirm: '删除凭据 {key}？此操作会移除 Oria Core 保存的值。',
    deleteLabel: '删除凭据',
    searchTools: '搜索与浏览工具',
    modelServices: '模型与服务凭据',
    messaging: '消息与通道凭据',
    custom: '自定义凭据',
    advanced: '高级凭据',
    other: '其他凭据',
  },
  en: {
    unavailable: 'Oria Core runtime is unavailable.',
    title: 'Tools & Keys',
    desc: 'Manage Oria Core tool and environment credentials.',
    loading: 'Loading',
    refresh: 'Refresh',
    loadFailed: 'Load failed',
    search: 'Filter variables',
    save: 'Save',
    saving: 'Saving…',
    close: 'Close',
    cancel: 'Cancel',
    all: 'All',
    configured: 'Configured',
    configuredTitle: 'Configured credentials',
    configuredEmpty: 'No credentials configured yet. Open a category below to add one.',
    modelsFilter: 'Models',
    searchFilter: 'Search',
    channelsFilter: 'Channels',
    customFilter: 'Custom',
    filters: 'Filter credentials',
    edit: 'Edit',
    delete: 'Delete',
    reveal: 'Reveal',
    hide: 'Hide',
    setValue: 'Enter a new value…',
    setFailed: 'Save failed.',
    deleteFailed: 'Delete failed.',
    revealFailed: 'Reveal failed.',
    notSet: 'Not set',
    setState: 'Set',
    empty: 'No matching environment variables.',
    deleteConfirm: 'Delete credential {key}? This removes its saved Oria Core value.',
    deleteLabel: 'Delete credential',
    searchTools: 'Search & browser tools',
    modelServices: 'Models & service credentials',
    messaging: 'Messaging & channel credentials',
    custom: 'Custom credentials',
    advanced: 'Advanced credentials',
    other: 'Other credentials',
  },
} as const;

function credentialCategory(info: EnvVarInfo): CredentialCategory {
  const category = info.category?.toLowerCase() ?? '';
  if (info.custom || category.includes('custom')) return 'custom';
  if (info.channelManaged || /channel|messag/.test(category)) return 'channels';
  if (category.includes('model') || category.includes('provider') || category.includes('api'))
    return 'models';
  if (/search|browser|browse|crawl|scrape/.test([category, ...(info.tools ?? [])].join(' ')))
    return 'search';
  return info.advanced ? 'advanced' : 'other';
}

export function EnvCredentialsSection({
  language,
  onDirtyChange,
}: {
  language: AppSettings['language'];
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const [vars, setVars] = useState<Record<string, EnvVarInfo> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CredentialFilter>('all');
  const [editorKey, setEditorKey] = useState<string | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [saving, setSaving] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const editorRef = useRef<HTMLInputElement | HTMLSelectElement>(null);
  const revealedRef = useRef<HTMLInputElement>(null);
  const pendingRevealedValueRef = useRef('');
  const revealGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const setEditorInput = useCallback((input: HTMLInputElement | HTMLSelectElement | null) => {
    if (!input && editorRef.current) editorRef.current.value = '';
    editorRef.current = input;
  }, []);
  const setRevealedInput = useCallback((input: HTMLInputElement | null) => {
    if (!input && revealedRef.current) revealedRef.current.value = '';
    revealedRef.current = input;
  }, []);
  const invalidateReveal = useCallback(() => {
    revealGenerationRef.current += 1;
    if (revealedRef.current) revealedRef.current.value = '';
    pendingRevealedValueRef.current = '';
  }, []);
  const clearImperativeValues = useCallback(() => {
    if (editorRef.current) editorRef.current.value = '';
    invalidateReveal();
  }, [invalidateReveal]);
  const clearReveal = useCallback(() => {
    invalidateReveal();
    if (mountedRef.current) setRevealedKey(null);
  }, [invalidateReveal]);
  const clearTransient = useCallback(() => {
    clearImperativeValues();
    setEditorDirty(false);
    setEditorKey(null);
    setRevealedKey(null);
    setEpoch((n) => n + 1);
  }, [clearImperativeValues]);
  useLayoutEffect(() => {
    const input = revealedRef.current;
    if (!revealedKey || !input) return;
    input.value = pendingRevealedValueRef.current;
    pendingRevealedValueRef.current = '';
    return () => {
      input.value = '';
    };
  }, [revealedKey]);
  useEffect(() => {
    onDirtyChange?.(editorDirty);
  }, [editorDirty, onDirtyChange]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearImperativeValues();
    };
  }, [clearImperativeValues]);
  const load = useCallback(async () => {
    clearReveal();
    setLoading(true);
    setLoadError('');
    setActionError('');
    try {
      const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
      const next = await api?.listEnvVars({ profile: null });
      setVars(next ?? null);
      clearTransient();
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : t.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [clearReveal, clearTransient, t.loadFailed]);
  useEffect(() => {
    void load();
  }, [load]);
  const filtered = useMemo(
    () =>
      !vars
        ? []
        : Object.entries(vars).filter(
            ([key, info]) =>
              (filter === 'all' ||
                (filter === 'configured' ? info.isSet : credentialCategory(info) === filter)) &&
              (!query.trim() ||
                [
                  key,
                  info.description,
                  info.category,
                  info.provider,
                  info.providerLabel,
                  ...(info.tools ?? []),
                ]
                  .join(' ')
                  .toLowerCase()
                  .includes(query.trim().toLowerCase()))
          ),
    [filter, query, vars]
  );
  const configuredCount = Object.values(vars ?? {}).filter((info) => info.isSet).length;
  const configured = filtered.filter(([, info]) => info.isSet);
  const categories: [CredentialCategory, string][] = [
    ['models', t.modelServices],
    ['search', t.searchTools],
    ['channels', t.messaging],
    ['custom', t.custom],
    ['advanced', t.advanced],
    ['other', t.other],
  ];
  const filters: [CredentialFilter, string][] = [
    ['all', t.all],
    ['configured', `${t.configured} (${configuredCount})`],
    ['models', t.modelsFilter],
    ['search', t.searchFilter],
    ['channels', t.channelsFilter],
    ['custom', t.customFilter],
  ];
  const info = editorKey ? vars?.[editorKey] : undefined;
  const choices =
    editorKey && info?.channelManaged && !info.custom && !info.isPassword
      ? channelFieldChoices(editorKey, info.isSet, language)
      : undefined;
  const openEditor = (key: string) => {
    clearTransient();
    setActionError('');
    setEditorKey(key);
  };
  const save = async () => {
    const key = editorKey;
    const value = editorRef.current?.value.trim() ?? '';
    if (!key || !value || saving) return;
    setSaving(true);
    setActionError('');
    try {
      const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
      const result = await api?.setEnvVar({ profile: null, key, value });
      if (!result?.ok) throw new Error('set failed');
      await load();
    } catch {
      setActionError(t.setFailed);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (key: string) => {
    clearTransient();
    setActionError('');
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: t.deleteConfirm.replace('{key}', key),
          confirmLabel: t.deleteLabel,
          danger: true,
        }),
      async () => {
        try {
          const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
          const result = await api?.deleteEnvVar({ profile: null, key });
          if (!result?.ok) throw new Error('delete failed');
          await load();
        } catch {
          setActionError(t.deleteFailed);
        }
      }
    );
  };
  const reveal = async (key: string) => {
    if (revealedKey === key) {
      clearReveal();
      return;
    }
    clearReveal();
    const requestGeneration = ++revealGenerationRef.current;
    setActionError('');
    try {
      const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
      const result = await api?.revealEnvVar({ profile: null, key });
      if (!mountedRef.current || revealGenerationRef.current !== requestGeneration) return;
      const value = result?.value;
      if (!value) throw new Error('reveal failed');
      if (!mountedRef.current || revealGenerationRef.current !== requestGeneration) return;
      pendingRevealedValueRef.current = value;
      setRevealedKey(key);
    } catch {
      if (!mountedRef.current || revealGenerationRef.current !== requestGeneration) return;
      setActionError(t.revealFailed);
    }
  };
  const hasBridge =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.oriaCore?.listEnvVars);
  if (!hasBridge)
    return (
      <SettingsSection title={t.title} subtitle={t.desc}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={t.unavailable} />
        </SettingsCard>
      </SettingsSection>
    );
  const renderCredential = ([key, info]: [string, EnvVarInfo]) => (
    <div
      key={key}
      data-settings-row="compact"
      data-credential-row={key}
      className="flex h-11 min-w-0 items-center justify-between gap-3 px-4"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <code
          className="shrink-0 truncate font-mono text-xs text-text-100 max-sm:max-w-36"
          title={key}
        >
          {key}
        </code>
        {revealedKey === key ? (
          <input
            ref={setRevealedInput}
            data-credential-revealed={key}
            data-sensitive
            type="text"
            aria-hidden={true}
            tabIndex={-1}
            readOnly
            className="h-7 min-w-0 flex-1 rounded border border-border bg-control px-2 font-mono text-xs text-text-100"
          />
        ) : (
          <span className="truncate text-xs text-text-400" title={info.description}>
            {info.description || info.providerLabel}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <span
          className={`mr-1 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] ${
            info.isSet ? 'bg-success/10 text-success' : 'bg-control text-text-400'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${info.isSet ? 'bg-success' : 'bg-text-500'}`}
          />
          {info.isSet ? t.setState : t.notSet}
        </span>
        {info.isSet ? (
          <button
            type="button"
            aria-label={`${revealedKey === key ? t.hide : t.reveal} ${key}`}
            title={revealedKey === key ? t.hide : t.reveal}
            onClick={() => void reveal(key)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 focus-visible:outline-accent"
          >
            {revealedKey === key ? <EyeOff size={14} /> : <Eye size={14} />}
            <span className="sr-only">{revealedKey === key ? t.hide : t.reveal}</span>
          </button>
        ) : null}
        <button
          type="button"
          aria-label={`${t.edit} ${key}`}
          title={t.edit}
          onClick={() => openEditor(key)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 focus-visible:outline-accent"
        >
          <Pencil size={14} />
          <span className="sr-only">{t.edit}</span>
        </button>
        {info.isSet ? (
          <button
            type="button"
            aria-label={`${t.delete} ${key}`}
            title={t.delete}
            onClick={() => void remove(key)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-400 hover:bg-danger/10 hover:text-danger focus-visible:outline-accent"
          >
            <Trash2 size={14} />
            <span className="sr-only">{t.delete}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
  const defaultView = filter === 'all' && !query.trim();
  return (
    <div
      data-oria-core-env-credentials-settings
      className="flex flex-col gap-[var(--settings-section-gap)]"
    >
      <SettingsSection
        title={t.title}
        subtitle={t.desc}
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void load()}
            disabled={loading || saving}
          >
            {t.refresh}
          </Button>
        }
      >
        {!vars && !loadError ? <SettingsStateRow state="loading" title={t.loading} /> : null}
        {loadError ? (
          <SettingsStateRow state="error" title={formatSettingsError(loadError, language)} />
        ) : null}
        {vars ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-40 flex-1 sm:max-w-64">
                <Search
                  size={14}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-2.5 text-text-400"
                />
                <input
                  type="search"
                  aria-label={t.search}
                  value={query}
                  onChange={(event) => {
                    clearReveal();
                    setQuery(event.target.value);
                  }}
                  placeholder={t.search}
                  className="h-9 w-full rounded-lg border border-border bg-control pl-8 pr-2 text-xs outline-none focus:border-accent/50"
                />
              </div>
              <div role="group" aria-label={t.filters} className="flex flex-wrap gap-1">
                {filters.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filter === value}
                    onClick={() => {
                      clearReveal();
                      setFilter(value);
                    }}
                    className={`rounded-full px-3 py-1.5 text-xs transition-colors focus-visible:outline-accent ${
                      filter === value
                        ? 'bg-accent/10 font-medium text-accent'
                        : 'text-text-400 hover:bg-control-hover hover:text-text-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {defaultView || filter === 'configured' || configured.length > 0 ? (
              <SettingsCard>
                <div
                  data-configured-credentials
                  className="flex items-center gap-2 border-b border-border-subtle px-4 py-2.5 text-xs font-medium text-text-100"
                >
                  <KeyRound size={14} className="text-accent" />
                  {t.configuredTitle}
                  <span className="text-text-400">{configured.length}</span>
                </div>
                <SettingsRowStack>
                  {configured.length > 0 ? (
                    configured.map(renderCredential)
                  ) : (
                    <SettingsStateRow
                      state="empty"
                      title={defaultView ? t.configuredEmpty : t.empty}
                    />
                  )}
                </SettingsRowStack>
              </SettingsCard>
            ) : null}
            {filter !== 'configured'
              ? categories.map(([category, label]) => {
                  const entries = filtered.filter(
                    ([, info]) => !info.isSet && credentialCategory(info) === category
                  );
                  if (!entries.length) return null;
                  return (
                    <SettingsDisclosureCard
                      key={`${category}-${filter}-${Boolean(query.trim())}`}
                      heading={label}
                      aside={<span className="text-xs tabular-nums">{entries.length}</span>}
                      detailsProps={{
                        'data-credential-category': category,
                        open: !defaultView,
                        onToggle: (event) => {
                          if (!event.currentTarget.open) clearReveal();
                        },
                      }}
                      contentClassName="p-0!"
                    >
                      <SettingsRowStack>{entries.map(renderCredential)}</SettingsRowStack>
                    </SettingsDisclosureCard>
                  );
                })
              : null}
            {!defaultView && filtered.length === 0 && filter !== 'configured' ? (
              <SettingsStateRow state="empty" title={t.empty} />
            ) : null}
          </>
        ) : null}
        {actionError && !editorKey ? <SettingsStateRow state="error" title={actionError} /> : null}
      </SettingsSection>
      {editorKey ? (
        <Modal
          isOpen
          onClose={() => {
            if (!saving) clearTransient();
          }}
          title={`${t.edit} ${editorKey}`}
          closeLabel={t.close}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            className="flex flex-col gap-4"
          >
            <label className="flex flex-col gap-2 text-xs text-text-400">
              {vars?.[editorKey]?.description || editorKey}
              {choices ? (
                <select
                  key={`${editorKey}-${epoch}`}
                  ref={setEditorInput}
                  data-credential-editor-input={true}
                  defaultValue=""
                  disabled={saving}
                  onChange={(event) => setEditorDirty(!!event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-control px-3 text-sm text-text-100 outline-none focus:border-accent/50"
                >
                  {choices.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  key={`${editorKey}-${epoch}`}
                  ref={setEditorInput}
                  data-credential-editor-input={true}
                  type="password"
                  autoComplete="new-password"
                  disabled={saving}
                  onChange={(event) => setEditorDirty(Boolean(event.target.value.trim()))}
                  placeholder={t.setValue}
                  className="h-10 w-full rounded-lg border border-border bg-control px-3 font-mono text-sm text-text-100 outline-none focus:border-accent/50"
                />
              )}
            </label>
            {actionError ? <SettingsStateRow state="error" title={actionError} /> : null}
            <SettingsActionGroup className="justify-end">
              <Button size="sm" variant="secondary" onClick={clearTransient} disabled={saving}>
                {t.cancel}
              </Button>
              <Button type="submit" size="sm" disabled={!editorDirty || saving}>
                {saving ? t.saving : t.save}
              </Button>
            </SettingsActionGroup>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
