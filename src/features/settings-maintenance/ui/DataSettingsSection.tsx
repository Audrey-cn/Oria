import { Archive, Database, FolderOpen, HardDrive, Lock, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

import {
  Button,
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  useConfirmStore,
} from '../../../shared/ui';
import { runConfirmedAction } from '../model/confirmedAction';
import { StatusPill } from './section-helpers';
import type { AppSettings } from '../../../types';

interface DataSettingsSectionProps {
  settings: AppSettings;
  t: Record<string, string>;
  onOpenDataDirectory?: () => void | Promise<void>;
}

export function DataSettingsSection({
  settings,
  t,
  onOpenDataDirectory,
}: DataSettingsSectionProps) {
  const canOpenDataDirectory =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.openDataDirectory);
  const [dataActioning, setDataActioning] = useState<'export' | 'cache' | null>(null);
  const [dataActionMessage, setDataActionMessage] = useState('');
  const maintenanceApi =
    typeof window !== 'undefined' ? window.electronAPI?.settingsMaintenance : undefined;
  const canUseDataActions = Boolean(maintenanceApi);
  const dataControlsTitle = settings.language === 'zh' ? '数据控制' : 'Data controls';
  const dangerousActionsTitle = settings.language === 'zh' ? '危险操作' : 'Dangerous actions';
  const dataCopy = useMemo(() => {
    const zh = settings.language === 'zh';
    return {
      exportCancelled: zh ? '已取消导出。' : 'Export cancelled.',
      clearCacheMessage: zh
        ? '清理临时运行缓存？不会删除对话、工作区、服务商或自动化配置。'
        : 'Clear temporary runtime caches? Conversations, workspaces, providers, and automations will not be deleted.',
      clearCacheLabel: zh ? '清理缓存' : 'Clear cache',
      clearedCache: (count: number) =>
        zh ? `已清理 ${count} 个缓存位置。` : `Cleared ${count} cache location(s).`,
      localDataControls: zh ? '本地数据控制' : 'Local data controls',
      ready: zh ? '可用' : 'Ready',
    };
  }, [settings.language]);

  const handleExportData = useCallback(async () => {
    if (!maintenanceApi?.exportData) return;
    setDataActioning('export');
    setDataActionMessage('');
    try {
      const result = await maintenanceApi.exportData();
      setDataActionMessage(
        result.cancelled
          ? dataCopy.exportCancelled
          : result.ok
            ? `${t.dataExport || 'Export data'}: ${result.filePath}`
            : result.error || t.dataExportPlanDesc
      );
    } catch (error) {
      setDataActionMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDataActioning(null);
    }
  }, [dataCopy.exportCancelled, maintenanceApi, t.dataExport, t.dataExportPlanDesc]);

  const handleClearCache = useCallback(async () => {
    if (!maintenanceApi?.clearCache) return;
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: dataCopy.clearCacheMessage,
          confirmLabel: dataCopy.clearCacheLabel,
          danger: true,
        }),
      async () => {
        setDataActioning('cache');
        setDataActionMessage('');
        try {
          const result = await maintenanceApi.clearCache();
          setDataActionMessage(
            result.ok
              ? dataCopy.clearedCache(result.removedPaths.length)
              : result.error || t.dataClearCachePlanDesc
          );
        } catch (error) {
          setDataActionMessage(error instanceof Error ? error.message : String(error));
        } finally {
          setDataActioning(null);
        }
      }
    );
  }, [dataCopy, maintenanceApi, t.dataClearCachePlanDesc]);

  return (
    <div data-settings-view="data-privacy" data-settings-anchor="app-data">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection title={t.dataControls ?? dataControlsTitle} subtitle={t.dataActionsDesc}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsRow
                icon={<Database className="icon-sm" aria-hidden="true" />}
                title={t.dataOverview}
                description={t.dataOverviewDesc}
                rowId="data.overview"
              >
                {null}
              </SettingsRow>
              <SettingsRow
                icon={<HardDrive className="icon-sm" aria-hidden="true" />}
                title={t.localDb}
                description={t.localDbDesc}
                rowId="data.local-db"
              >
                <SettingsActionGroup>
                  <StatusPill tone="success">{t.localOnly}</StatusPill>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canOpenDataDirectory}
                    onClick={() => void onOpenDataDirectory?.()}
                    title={canOpenDataDirectory ? undefined : t.desktopOnly}
                  >
                    <FolderOpen size={14} />
                    {t.openDataDirectory}
                  </Button>
                </SettingsActionGroup>
              </SettingsRow>
              <SettingsRow
                icon={<Lock className="icon-sm" aria-hidden="true" />}
                title={t.dataKeysTitle}
                description={t.dataKeysDesc}
                rowId="data.keys"
              >
                {null}
              </SettingsRow>
              <SettingsRow
                icon={<ShieldCheck className="icon-sm" aria-hidden="true" />}
                title={t.dataPrivacyTitle}
                description={t.dataPrivacyDesc}
                rowId="data.privacy"
              >
                {null}
              </SettingsRow>
              <SettingsRow
                title={t.dataExport}
                description={t.dataExportPlanDesc}
                rowId="data.export"
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canUseDataActions || dataActioning !== null}
                  onClick={() => void handleExportData()}
                  title={canUseDataActions ? undefined : t.desktopOnly}
                >
                  <Archive size={14} />
                  {t.dataExport}
                </Button>
              </SettingsRow>
              {dataActionMessage ? (
                <SettingsRow size="compact" title={dataActionMessage}>
                  {null}
                </SettingsRow>
              ) : null}
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title={t.dangerousActions ?? dangerousActionsTitle}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsRow
                icon={<Trash2 className="icon-sm" aria-hidden="true" />}
                title={t.dataClearCache}
                description={t.dataClearCachePlanDesc}
              >
                <Button
                  variant="danger"
                  size="sm"
                  disabled={!canUseDataActions || dataActioning !== null}
                  onClick={() => void handleClearCache()}
                  title={canUseDataActions ? undefined : t.desktopOnly}
                >
                  <Trash2 size={14} />
                  {t.dataClearCache}
                </Button>
              </SettingsRow>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
