import { DreamModelSelect } from './DreamModelSelect';
import { getActiveDreamMode } from '../../../../electron/shared/desktop-preferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, FolderOpen, Trash2 } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import {
  Button,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
  Toggle,
  useConfirmStore,
} from '../../../shared/ui';
import { runConfirmedAction } from '../../../features/settings-maintenance';
import type { AppSettings } from '../../../types';
import { useAppStore } from '../../../stores/useAppStore';
import { getSwrSnapshot, setSwrSnapshot } from '../../../shared/lib/swrCache';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type MemoryValues = Awaited<ReturnType<OriaCoreApi['getMemoryConfig']>>['values'];
const MEMORY_CACHE_KEY = 'memory:config';
let pendingMemorySave: ReturnType<OriaCoreApi['saveMemoryConfig']> | undefined;

const COPY = {
  zh: {
    unavailable: 'Oria Core 桌面运行时不可用。',
    title: '记忆与上下文',
    loading: '加载中',
    retry: '重试',
    saveFailed: '保存失败。',
    openFolderFailed: '无法打开记忆文件夹。',
    error: '加载失败',
    memoryEnabled: '持久记忆',
    memoryEnabledDesc: 'Oria 在所有会话中使用统一的全局记忆。此开关适用于所有项目。',
    dreamGuide: '选择夜间灵感模式与模型，配置后会自动生效。',
    dreamGuideDone: '完成并返回对话',
  },
  en: {
    unavailable: 'Oria Core runtime is unavailable.',
    title: 'Memory & Context',
    loading: 'Loading',
    retry: 'Retry',
    saveFailed: 'Save failed.',
    openFolderFailed: 'Could not open the memory folder.',
    error: 'Load failed',
    memoryEnabled: 'Persistent memory',
    memoryEnabledDesc:
      'Oria uses one global memory across sessions. This setting applies to every project.',
    dreamGuide: 'Choose a Nightly Dream mode and model — changes take effect immediately.',
    dreamGuideDone: 'Done, return to chat',
  },
} as const;

function FieldRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <SettingsRow layout="horizontal" title={label} description={description}>
      {children}
    </SettingsRow>
  );
}

export function MemorySettingsSection({
  language,
  onOpenModels,
  onOpenDataDirectory,
}: {
  language: AppSettings['language'];
  onOpenModels?: () => void;
  onOpenDataDirectory?: () => void;
}) {
  const dreamConsolidationMode = useAppStore((state) => getActiveDreamMode(state.settings));
  const dreamLightModelId = useAppStore((state) => state.settings.dreamLightModelId ?? '');
  const companionDreamEnabled = useAppStore(
    (state) => state.settings.companionDreamEnabled ?? false
  );
  const companionDreamDailyCap = useAppStore((state) => state.settings.companionDreamDailyCap ?? 2);
  const companionDoNotDisturb = useAppStore(
    (state) => state.settings.companionDoNotDisturb ?? false
  );
  const updateSettings = useAppStore((state) => state.updateSettings);
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;

  const locale = language === 'zh' ? 'zh' : 'en';
  const vault = typeof window === 'undefined' ? undefined : window.electronAPI?.memoryVault;
  const [values, setValues] = useState<MemoryValues | null>(
    () => getSwrSnapshot<MemoryValues>(MEMORY_CACHE_KEY) ?? null
  );
  const [vaultPath, setVaultPath] = useState('~/.oria/memory-vault/');
  const [dreamGuide, setDreamGuide] = useState(false);
  const dreamGuideBannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    try {
      if (window.sessionStorage.getItem('oria:settings-guide') === 'dream') {
        window.sessionStorage.removeItem('oria:settings-guide');
        setDreamGuide(true);
      }
    } catch {
      // Settings still work without session storage.
    }
  }, []);
  useEffect(() => {
    if (!dreamGuide) return;
    const frame = window.requestAnimationFrame(() => {
      dreamGuideBannerRef.current?.parentElement?.scrollIntoView?.({
        behavior: 'smooth',
        block: 'center',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [dreamGuide]);

  useEffect(() => {
    let active = true;
    void vault?.list?.().then(
      (result) => {
        if (active && typeof result?.vaultPath === 'string') setVaultPath(result.vaultPath);
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, [vault]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rawLoadError, setLoadError] = useState('');
  const loadError = formatSettingsError(rawLoadError, locale);
  const [rawSaveError, setSaveError] = useState('');
  const saveError = formatSettingsError(rawSaveError, locale);
  const [openFolderError, setOpenFolderError] = useState('');
  const savingRef = useRef(false);
  const loadGeneration = useRef(0);

  const load = useCallback(async () => {
    if (!api || savingRef.current) return;
    const generation = ++loadGeneration.current;
    setLoadError('');
    try {
      // A reopened panel should read after a save started by its prior mount.
      if (pendingMemorySave) await pendingMemorySave.catch(() => undefined);
      const result = await api.getMemoryConfig({ profile: null });
      if (loadGeneration.current !== generation) return;
      setValues(result.values);
      setLoaded(true);
      setSwrSnapshot(MEMORY_CACHE_KEY, result.values);
    } catch (cause) {
      if (loadGeneration.current !== generation) return;
      setLoadError(cause instanceof Error ? cause.message : t.error);
    }
  }, [api, t.error]);

  useEffect(() => {
    void load();
    const onInvalidated = (event: Event) => {
      const domains: unknown = (event as CustomEvent).detail;
      if (
        Array.isArray(domains) &&
        domains.some((domain) => ['skills', 'mcp', 'memory'].includes(domain))
      ) {
        void load();
      }
    };
    window.addEventListener('oria-core:invalidated', onInvalidated);
    return () => {
      loadGeneration.current += 1;
      window.removeEventListener('oria-core:invalidated', onInvalidated);
    };
  }, [load]);

  const save = async (next: boolean) => {
    if (!api || !loaded || !values || pendingMemorySave || savingRef.current) return;
    loadGeneration.current += 1;
    savingRef.current = true;
    setSaving(true);
    setLoadError('');
    setSaveError('');
    const desktopPatch = { memoryEnabled: next };
    const patch = { ...desktopPatch, userProfileEnabled: next };
    setValues({ ...values, ...patch });
    try {
      const store = window.electronAPI?.store;
      pendingMemorySave = (async () => {
        // Stop vault injection before disabling Core memory. Enable it only after Core succeeds.
        if (!next && store?.saveSettings) await store.saveSettings(desktopPatch);
        const result = await api.saveMemoryConfig({ profile: null, patch });
        if (!result.ok) throw new Error(t.saveFailed);
        if (next) await store?.saveSettings?.(desktopPatch);
        return result;
      })();
      const result = await pendingMemorySave;
      setValues(result.values);
      setSwrSnapshot(MEMORY_CACHE_KEY, result.values);
      window.dispatchEvent(
        new CustomEvent('oria-core:invalidate', { detail: ['memory', 'config'] })
      );
    } catch (cause) {
      setValues(values);
      setSaveError(cause instanceof Error ? cause.message : t.saveFailed);
    } finally {
      pendingMemorySave = undefined;
      savingRef.current = false;
      setSaving(false);
    }
  };

  const openFolder = async () => {
    if (!vault?.openFolder) return;
    setOpenFolderError('');
    try {
      const result = await vault.openFolder();
      if (result?.ok === false) throw new Error(result.error || t.openFolderFailed);
    } catch (cause) {
      setOpenFolderError(
        cause instanceof Error && cause.message ? cause.message : t.openFolderFailed
      );
    }
  };

  return (
    <div data-oria-core-memory-settings className="flex flex-col gap-[var(--settings-section-gap)]">
      <SettingsSection title={t.title}>
        <SettingsCard>
          {!api ? (
            <SettingsStateRow state="empty" title={t.unavailable} />
          ) : !values && !loadError ? (
            <SettingsStateRow state="loading" title={t.loading} />
          ) : !values ? (
            <SettingsStateRow
              state="error"
              title={loadError}
              action={
                <Button size="sm" onClick={() => void load()}>
                  {t.retry}
                </Button>
              }
            />
          ) : (
            <div>
              <SettingsRowStack>
                {loadError ? (
                  <SettingsStateRow
                    state="error"
                    title={loadError}
                    action={
                      <Button size="sm" onClick={() => void load()}>
                        {t.retry}
                      </Button>
                    }
                  />
                ) : null}
                {saveError ? (
                  <SettingsRow size="compact" title={<span role="alert">{saveError}</span>}>
                    {null}
                  </SettingsRow>
                ) : null}
                <FieldRow label={t.memoryEnabled} description={t.memoryEnabledDesc}>
                  <span data-memory-field="memoryEnabled">
                    <Toggle
                      aria-label={t.memoryEnabled}
                      checked={Boolean(
                        (values.memoryEnabled ?? true) || (values.userProfileEnabled ?? true)
                      )}
                      disabled={!loaded || saving}
                      onChange={(next) => void save(next)}
                    />
                  </span>
                </FieldRow>
              </SettingsRowStack>
            </div>
          )}
        </SettingsCard>
        <SettingsCard className={dreamGuide ? 'ring-1 ring-accent-ring' : undefined}>
          {dreamGuide && (
            <div
              ref={dreamGuideBannerRef}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-accent/10 px-4 py-2 text-xs text-text-100"
            >
              <span>{t.dreamGuide}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setDreamGuide(false);
                  window.dispatchEvent(new CustomEvent('oria:close-settings'));
                }}
              >
                {t.dreamGuideDone}
              </Button>
            </div>
          )}
          <FieldRow
            label={locale === 'zh' ? '夜间灵感' : 'Nightly Dream'}
            description={
              (locale === 'zh'
                ? '开启后，Oria 会在空闲时将相关笔记的标题、类别和摘要分组发送给所选模型。每轮最多两组，每组最多补答或纠错一次，每轮最多调用 4 次，可能产生费用。'
                : 'While idle, Oria sends note titles, categories and summaries to the selected model in up to two separate pairs. Each pair can have one retry for a missing answer or an evidence correction, up to 4 calls per run. Charges may apply. ') +
              (dreamConsolidationMode === 'off'
                ? ''
                : locale === 'zh'
                  ? '新增至少 5 条记忆后，每天最多自动运行一次。'
                  : 'Runs automatically at most once a day after five new memories. ') +
              (dreamConsolidationMode !== 'research-brief'
                ? ''
                : locale === 'zh'
                  ? '深度研报会进一步梳理待验证的问题和调研方向。'
                  : 'Deep Research Brief also identifies open questions and research directions.')
            }
          >
            <div
              role="group"
              aria-label={locale === 'zh' ? '夜间灵感' : 'Nightly Dream'}
              className="inline-flex rounded-[var(--oria-radius-md)] border border-border-subtle bg-control/40 p-0.5"
            >
              {(
                [
                  {
                    id: 'off',
                    zh: '关闭',
                    en: 'Off',
                  },
                  {
                    id: 'light-model',
                    zh: '轻量模型',
                    en: 'Light Model',
                  },
                  {
                    id: 'research-brief',
                    zh: '深度研报',
                    en: 'Deep Research Brief',
                  },
                ] as const
              ).map((option) => {
                const active = dreamConsolidationMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      updateSettings({
                        autoDreamEnabled: option.id !== 'off',
                        dreamConsolidationMode: option.id,
                      })
                    }
                    className={`rounded-[var(--oria-radius-sm)] px-2.5 py-1 text-xs transition-colors ${
                      active
                        ? 'bg-[var(--oria-surface-card)] font-medium text-text-100 shadow-xs'
                        : 'text-text-400 hover:text-text-100'
                    }`}
                  >
                    {locale === 'zh' ? option.zh : option.en}
                  </button>
                );
              })}
            </div>
          </FieldRow>
          {dreamConsolidationMode !== 'off' && (
            <>
              <DreamModelSelect
                language={locale}
                value={dreamLightModelId}
                onChange={(id) => updateSettings({ dreamLightModelId: id })}
                onOpenModels={onOpenModels}
              />
              <FieldRow
                label={locale === 'zh' ? '陪伴模式灵感轻提醒' : 'Companion Dream reminders'}
                description={
                  locale === 'zh'
                    ? '仅在空闲窗口轻声冒泡（8-10 秒自动收回），开启免打扰模式时自动静默。'
                    : 'Gently pops up during idle windows (auto-hides in 8-10s); silenced when Do Not Disturb is active.'
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={companionDreamEnabled}
                    onClick={() =>
                      updateSettings({ companionDreamEnabled: !companionDreamEnabled })
                    }
                    className={`rounded-[var(--oria-radius-sm)] border px-2.5 py-1 text-xs transition-colors ${
                      companionDreamEnabled
                        ? 'border-border bg-[var(--oria-surface-card)] font-medium text-text-100'
                        : 'border-border-subtle text-text-400 hover:text-text-100'
                    }`}
                  >
                    {companionDreamEnabled
                      ? locale === 'zh'
                        ? '已开启'
                        : 'Enabled'
                      : locale === 'zh'
                        ? '未开启'
                        : 'Disabled'}
                  </button>
                  {companionDreamEnabled ? (
                    <div
                      className="inline-flex rounded-[var(--oria-radius-md)] border border-border-subtle bg-surface-subtle p-0.5"
                      role="group"
                      aria-label={locale === 'zh' ? '每日提醒上限' : 'Daily reminder cap'}
                    >
                      {([1, 2, 3] as const).map((cap) => (
                        <button
                          key={cap}
                          type="button"
                          aria-pressed={companionDreamDailyCap === cap}
                          onClick={() => updateSettings({ companionDreamDailyCap: cap })}
                          className={`rounded-[var(--oria-radius-sm)] px-2 py-0.5 text-xs ${
                            companionDreamDailyCap === cap
                              ? 'bg-[var(--oria-surface-card)] font-medium text-text-100'
                              : 'text-text-400 hover:text-text-100'
                          }`}
                        >
                          {locale === 'zh' ? `${cap} 条/天` : `${cap}/day`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-pressed={companionDoNotDisturb}
                    onClick={() =>
                      updateSettings({ companionDoNotDisturb: !companionDoNotDisturb })
                    }
                    className={`rounded-[var(--oria-radius-sm)] border px-2.5 py-1 text-xs transition-colors ${
                      companionDoNotDisturb
                        ? 'border-border bg-[var(--oria-surface-card)] font-medium text-text-100'
                        : 'border-border-subtle text-text-400 hover:text-text-100'
                    }`}
                  >
                    {companionDoNotDisturb
                      ? locale === 'zh'
                        ? '免打扰中'
                        : 'DND On'
                      : locale === 'zh'
                        ? '免打扰关'
                        : 'DND Off'}
                  </button>
                </div>
              </FieldRow>
            </>
          )}
        </SettingsCard>
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="space-y-1">
              <h3 className="text-sm font-medium">
                {locale === 'zh' ? '记忆星图工作区' : 'Memory Starmap workspace'}
              </h3>
              <p className="text-sm text-text-400">{vaultPath}</p>
              <p className="text-sm text-text-400">
                {locale === 'zh'
                  ? '分类器筛选的知识，以便于云同步的 Markdown 保存。'
                  : 'Classifier-filtered knowledge saved as cloud-sync-ready Markdown.'}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={!vault?.openFolder}
                onClick={() => void openFolder()}
              >
                {locale === 'zh' ? '在 Finder 中打开' : 'Open in Finder'}
              </Button>
              <Button
                size="sm"
                onClick={() => window.dispatchEvent(new Event('oria:open-memory-starmap'))}
              >
                {locale === 'zh' ? '进入记忆星图 →' : 'Open Memory Starmap →'}
              </Button>
            </div>
          </div>
          {openFolderError && (
            <SettingsRow
              size="compact"
              title={<span role="alert">{formatSettingsError(openFolderError, locale)}</span>}
            >
              {null}
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>

      <LocalDataSettingsSection language={language} onOpenDataDirectory={onOpenDataDirectory} />
    </div>
  );
}

export function LocalDataSettingsSection({
  language,
  onOpenDataDirectory,
}: {
  language: AppSettings['language'];
  onOpenDataDirectory?: () => void;
}) {
  const desktopApi = typeof window === 'undefined' ? undefined : window.electronAPI;
  const maintenanceApi = desktopApi?.settingsMaintenance;
  const zh = language === 'zh';
  const [busy, setBusy] = useState<'exporting' | 'clearing' | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);

  const exportData = async () => {
    if (busy || !maintenanceApi?.exportData) return;
    const fallback = zh ? '导出数据失败。' : 'Could not export data.';
    setBusy('exporting');
    setFeedback(null);
    try {
      const result = await maintenanceApi.exportData();
      if (!result?.ok) {
        setFeedback({ error: true, message: result?.error || fallback });
      } else if (result.cancelled) {
        setFeedback({ message: zh ? '已取消导出。' : 'Export cancelled.' });
      } else {
        const message = zh ? '数据已导出。' : 'Data exported.';
        setFeedback({ message: result.filePath ? `${message} ${result.filePath}` : message });
      }
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : fallback });
    } finally {
      setBusy(null);
    }
  };

  const clearCache = async () => {
    if (busy || !maintenanceApi?.clearCache) return;
    const fallback = zh ? '清理缓存失败。' : 'Could not clear cache.';
    setBusy('clearing');
    setFeedback(null);
    try {
      await runConfirmedAction(
        () =>
          useConfirmStore.getState().showConfirm({
            message: zh
              ? '清理临时运行缓存？不会删除对话、工作区、服务商或自动化配置。'
              : 'Clear temporary runtime caches? Conversations, workspaces, providers, and automations will not be deleted.',
            confirmLabel: zh ? '清理缓存' : 'Clear cache',
            danger: true,
          }),
        async () => {
          const result = await maintenanceApi.clearCache();
          if (!result?.ok) {
            setFeedback({ error: true, message: result?.error || fallback });
            return;
          }
          const count = result.removedPaths?.length ?? 0;
          setFeedback({
            message: zh ? `已清理 ${count} 个缓存位置。` : `Cleared ${count} cache locations.`,
          });
        }
      );
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : fallback });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-settings-anchor="app-data"
      data-settings-row-id="memory.local-data"
      className="flex flex-col gap-[var(--settings-section-gap)]"
    >
      <SettingsSection>
        <SettingsCard variant="secondary">
          <SettingsRowStack>
            <SettingsRow
              layout="split"
              size="compact"
              title={language === 'zh' ? '打开数据目录' : 'Open data directory'}
              description={
                language === 'zh'
                  ? '在系统文件管理器中打开应用数据目录'
                  : 'Open app data directory in system file manager'
              }
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={onOpenDataDirectory ?? (() => void desktopApi?.openDataDirectory?.())}
                disabled={!desktopApi?.openDataDirectory}
              >
                <FolderOpen size={14} />
                {language === 'zh' ? '打开' : 'Open'}
              </Button>
            </SettingsRow>
            <SettingsRow
              layout="split"
              size="compact"
              title={language === 'zh' ? '导出数据' : 'Export data'}
              description={
                language === 'zh' ? '将应用数据导出为 JSON 存档' : 'Export app data as JSON archive'
              }
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void exportData()}
                disabled={busy !== null || !maintenanceApi?.exportData}
              >
                <Archive size={14} />
                {busy === 'exporting' ? (zh ? '导出中…' : 'Exporting…') : zh ? '导出' : 'Export'}
              </Button>
            </SettingsRow>
            <SettingsRow
              layout="split"
              size="compact"
              title={language === 'zh' ? '清理缓存' : 'Clear cache'}
              description={
                language === 'zh'
                  ? '清理临时运行缓存，不会删除对话和配置'
                  : 'Clear temporary runtime caches without deleting conversations or settings'
              }
            >
              <Button
                size="sm"
                variant="danger"
                onClick={() => void clearCache()}
                disabled={busy !== null || !maintenanceApi?.clearCache}
              >
                <Trash2 size={14} />
                {busy === 'clearing' ? (zh ? '清理中…' : 'Clearing…') : zh ? '清理' : 'Clear'}
              </Button>
            </SettingsRow>
            {feedback && (
              <SettingsRow
                size="compact"
                title={
                  <span
                    role={feedback.error ? 'alert' : 'status'}
                    className={feedback.error ? 'break-words text-danger' : 'break-words'}
                  >
                    {feedback.error
                      ? formatSettingsError(feedback.message, language)
                      : feedback.message}
                  </span>
                }
              >
                {null}
              </SettingsRow>
            )}
          </SettingsRowStack>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
