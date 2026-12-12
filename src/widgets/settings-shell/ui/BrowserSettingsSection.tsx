import { useCallback, useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';

import {
  Button,
  SettingsCard,
  SettingsField,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  Toggle,
  useConfirmStore,
} from '../../../shared/ui';
import { runConfirmedAction } from '../../../features/settings-maintenance';
import type { AppSettings } from '../../../types';

interface ClearableDataItem {
  key: string;
  labelKey: string;
  clearLabelKey: string;
  errorKey: string;
  clearedKey: string;
  apiMethod: string;
}

const CLEARABLE_DATA_ITEMS: ClearableDataItem[] = [
  {
    key: 'history',
    labelKey: 'browserBrowsingHistory',
    clearLabelKey: 'browserClearBrowsingHistory',
    errorKey: 'browserClearBrowsingHistoryError',
    clearedKey: 'browserBrowsingHistoryCleared',
    apiMethod: 'clearBrowsingHistory',
  },
  {
    key: 'cache',
    labelKey: 'browserCachedFiles',
    clearLabelKey: 'browserClearCacheButton',
    errorKey: 'browserClearCacheError',
    clearedKey: 'browserCacheCleared',
    apiMethod: 'clearCache',
  },
  {
    key: 'cookies',
    labelKey: 'browserCookies',
    clearLabelKey: 'browserClearCookies',
    errorKey: 'browserClearCookiesError',
    clearedKey: 'browserCookiesCleared',
    apiMethod: 'clearCookies',
  },
  {
    key: 'siteData',
    labelKey: 'browserSiteData',
    clearLabelKey: 'browserClearSiteData',
    errorKey: 'browserClearSiteDataError',
    clearedKey: 'browserSiteDataCleared',
    apiMethod: 'clearSiteData',
  },
  {
    key: 'downloads',
    labelKey: 'browserDownloadHistory',
    clearLabelKey: 'browserClearDownloads',
    errorKey: 'browserClearDownloadsError',
    clearedKey: 'browserDownloadsCleared',
    apiMethod: 'clearDownloads',
  },
];

export interface BrowserSettingsSectionProps {
  settings: AppSettings;
  t: Record<string, string>;
  onActionError: (message: string) => void;
}

export function BrowserSettingsSection({
  settings,
  t,
  onActionError,
}: BrowserSettingsSectionProps) {
  const maintenanceApi =
    typeof window !== 'undefined' ? window.electronAPI?.settingsMaintenance : undefined;
  const [showIndividualOptions, setShowIndividualOptions] = useState(false);
  const [clearingItem, setClearingItem] = useState<string | null>(null);
  const [clearedItem, setClearedItem] = useState<string | null>(null);

  const browserApi = typeof window !== 'undefined' ? window.electronAPI?.browser : undefined;
  const [allowAutoDownload, setAllowAutoDownload] = useState<boolean | null>(null);
  const [savingAutoDownload, setSavingAutoDownload] = useState(false);
  const isZh = settings.language === 'zh';
  const autoDownloadTitle = isZh
    ? '允许自动下载独立 Chromium 兜底'
    : 'Allow auto-download of standalone Chromium fallback';
  const policyError = isZh
    ? '无法读取或保存浏览器下载设置。'
    : 'Could not read or save the browser download setting.';

  useEffect(() => {
    if (!browserApi?.getPlaywrightAutoDownload) return;
    let active = true;
    void browserApi.getPlaywrightAutoDownload().then(
      (enabled) => {
        if (active) setAllowAutoDownload(enabled);
      },
      () => {
        if (active) onActionError(policyError);
      }
    );
    return () => {
      active = false;
    };
  }, [browserApi, onActionError, policyError]);

  const handleAutoDownloadChange = async (next: boolean) => {
    if (!browserApi?.setPlaywrightAutoDownload) return;
    setSavingAutoDownload(true);
    try {
      setAllowAutoDownload(await browserApi.setPlaywrightAutoDownload(next));
    } catch {
      onActionError(policyError);
    } finally {
      setSavingAutoDownload(false);
    }
  };

  const handleClearAll = useCallback(() => {
    if (!maintenanceApi?.clearCache) return;
    void runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          title: t.browserClearData ?? 'Clear all browsing data',
          message: t.browserClearDataDesc ?? '',
          confirmLabel: t.browserClearCacheButton ?? 'Delete cached images and files',
          danger: true,
        }),
      async () => {
        setClearingItem('all');
        try {
          const results = await Promise.allSettled([
            maintenanceApi.clearBrowsingHistory?.(),
            maintenanceApi.clearCache?.(),
            maintenanceApi.clearCookies?.(),
            maintenanceApi.clearSiteData?.(),
            maintenanceApi.clearDownloads?.(),
          ]);
          const firstError = results.find(
            (r) => r.status === 'fulfilled' && r.value && !r.value.ok
          );
          if (firstError && firstError.status === 'fulfilled') {
            onActionError(
              (firstError.value as { error?: string }).error ?? t.browserClearCacheError ?? ''
            );
            return;
          }
          onActionError('');
          setClearedItem('all');
          setTimeout(() => setClearedItem(null), 2000);
        } catch (error) {
          onActionError(error instanceof Error ? error.message : (t.browserClearCacheError ?? ''));
        } finally {
          setClearingItem(null);
        }
      }
    );
  }, [maintenanceApi, onActionError, t]);

  const handleClearSingle = useCallback(
    (item: ClearableDataItem) => {
      const apiFn = maintenanceApi?.[item.apiMethod as keyof typeof maintenanceApi] as
        (() => Promise<{ ok: boolean; error?: string }>) | undefined;
      if (!apiFn) return;
      const label = t[item.labelKey] ?? item.key;
      void runConfirmedAction(
        () =>
          useConfirmStore.getState().showConfirm({
            title: t[item.clearLabelKey] ?? item.key,
            message: isZh ? `确定要清除${label}吗？` : `Clear ${label.toLowerCase()}?`,
            confirmLabel: t[item.clearLabelKey] ?? 'Delete',
            danger: true,
          }),
        async () => {
          setClearingItem(item.key);
          try {
            const result = await apiFn();
            if (!result.ok) {
              onActionError(result.error ?? t[item.errorKey] ?? '');
              return;
            }
            onActionError('');
            setClearedItem(item.key);
            setTimeout(() => setClearedItem(null), 2000);
          } catch (error) {
            onActionError(error instanceof Error ? error.message : (t[item.errorKey] ?? ''));
          } finally {
            setClearingItem(null);
          }
        }
      );
    },
    [isZh, maintenanceApi, onActionError, t]
  );

  return (
    <div data-settings-view="browser">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsRow
                layout="split"
                title={autoDownloadTitle}
                description={
                  isZh
                    ? '需要使用兜底浏览器且本机没有可用的 Chromium 时，允许下载安装。'
                    : 'Allow a download when the fallback browser is needed and Chromium is missing.'
                }
                rowId="browser.auto-download"
              >
                <Toggle
                  aria-label={autoDownloadTitle}
                  checked={allowAutoDownload ?? false}
                  onChange={handleAutoDownloadChange}
                  disabled={
                    allowAutoDownload === null ||
                    savingAutoDownload ||
                    !browserApi?.setPlaywrightAutoDownload
                  }
                />
              </SettingsRow>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        {maintenanceApi?.clearCache ? (
          <SettingsSection title={t.browserClearData ?? 'Clear all browsing data'}>
            <SettingsCard>
              <SettingsRowStack>
                <SettingsField
                  title={t.browserClearData}
                  description={t.browserClearDataDesc}
                  rowId="browser.clear-data"
                >
                  <Button
                    variant="danger"
                    size="sm"
                    data-browser-clear-data
                    disabled={clearingItem === 'all'}
                    onClick={handleClearAll}
                  >
                    {clearingItem === 'all'
                      ? '...'
                      : (t.browserClearCacheButton ?? 'Delete cached images and files')}
                  </Button>
                </SettingsField>

                <div className="px-4 pb-2">
                  <button
                    type="button"
                    data-browser-toggle-individual
                    className="flex items-center gap-1.5 text-sm text-text-400 transition-colors hover:text-text-200"
                    onClick={() => setShowIndividualOptions((v) => !v)}
                  >
                    <ChevronDown
                      aria-hidden="true"
                      className={`icon-xs transition-transform ${showIndividualOptions ? 'rotate-180' : ''}`}
                    />
                    {showIndividualOptions
                      ? (t.browserHideClearOptions ?? 'Hide individual browsing data options')
                      : (t.browserShowClearOptions ?? 'Show individual browsing data options')}
                  </button>
                </div>

                {showIndividualOptions ? (
                  <div className="flex flex-col" data-browser-individual-options>
                    {CLEARABLE_DATA_ITEMS.map((item) => {
                      const apiAvailable = Boolean(
                        maintenanceApi?.[item.apiMethod as keyof typeof maintenanceApi]
                      );
                      if (!apiAvailable) return null;
                      return (
                        <SettingsField
                          key={item.key}
                          title={t[item.labelKey] ?? item.key}
                          rowId={`browser.clear-${item.key}`}
                        >
                          <div className="flex items-center gap-2">
                            {clearedItem === item.key ? (
                              <span className="text-xs text-text-400">
                                {t[item.clearedKey] ?? 'Cleared'}
                              </span>
                            ) : null}
                            <Button
                              variant="danger"
                              size="sm"
                              data-browser-clear-item={item.key}
                              disabled={clearingItem === item.key}
                              onClick={() => handleClearSingle(item)}
                            >
                              {clearingItem === item.key
                                ? '...'
                                : (t[item.clearLabelKey] ?? 'Delete')}
                            </Button>
                          </div>
                        </SettingsField>
                      );
                    })}
                  </div>
                ) : null}
              </SettingsRowStack>
            </SettingsCard>
          </SettingsSection>
        ) : null}
      </div>
    </div>
  );
}
