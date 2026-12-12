import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import type { AppSettings } from '../../../types';
import Modal from '../../../shared/ui/Modal';
import Toggle from '../../../shared/ui/Toggle';
import {
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';

type OriaCoreApi = NonNullable<typeof window.electronAPI>['oriaCore'];
type OriaCoreToolset = Awaited<ReturnType<OriaCoreApi['listToolsets']>>[number];
type OriaCoreToolsetConfig = Awaited<ReturnType<OriaCoreApi['getToolsetConfig']>>;
type OriaCoreToolsetModels = Awaited<ReturnType<OriaCoreApi['getToolsetModels']>>;

const COPY = {
  zh: {
    title: '工具集',
    description: '管理 Agent 可以调用的工具能力，并为需要的工具选择提供方和模型。',
    unavailable: '工具集管理需要 Oria Core 桌面运行时。',
    enabled: '已启用',
    disabled: '已停用',
    enableAction: '启用',
    disableAction: '停用',
    configured: '已配置',
    notConfigured: '未配置',
    provider: '提供方',
    noProviders: '该工具集没有可配置的提供方。',
    credentialsHint: '需要凭据时，请前往“凭据与环境变量”进行配置。',
    models: '模型',
    noModels: '当前提供方没有可选模型。',
    refresh: '刷新工具集',
    loading: '正在加载工具集…',
    error: '工具集加载失败。',
  },
  en: {
    title: 'Toolsets',
    description: 'Manage the tools Agents can call and select providers or models when required.',
    unavailable: 'Toolset management requires the Oria Core runtime.',
    enabled: 'Enabled',
    disabled: 'Disabled',
    enableAction: 'Enable',
    disableAction: 'Disable',
    configured: 'Configured',
    notConfigured: 'Not configured',
    provider: 'Provider',
    noProviders: 'This toolset has no configurable providers.',
    credentialsHint: 'Configure required credentials under Credentials & environment variables.',
    models: 'Models',
    noModels: 'The current provider has no selectable models.',
    refresh: 'Refresh toolsets',
    loading: 'Loading toolsets…',
    error: 'Toolset load failed.',
  },
} as const;

function hasToolsetApi(api: Partial<OriaCoreApi> | undefined): api is OriaCoreApi {
  return Boolean(
    api?.listToolsets &&
    api.setToolsetEnabled &&
    api.getToolsetConfig &&
    api.getToolsetModels &&
    api.selectToolsetProvider &&
    api.selectToolsetModel
  );
}

export function ToolsetsSettingsSection({ language }: { language: AppSettings['language'] }) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const candidate = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const api = hasToolsetApi(candidate) ? candidate : undefined;
  const [toolsets, setToolsets] = useState<OriaCoreToolset[]>([]);
  const [selectedToolsetName, setSelectedToolsetName] = useState<string | null>(null);
  const [toolsetConfig, setToolsetConfig] = useState<OriaCoreToolsetConfig | null>(null);
  const [toolsetModels, setToolsetModels] = useState<OriaCoreToolsetModels | null>(null);
  const [busyToolset, setBusyToolset] = useState<string | null>(null);
  const [error, setError] = useState('');
  const selectedToolset = useMemo(
    () => toolsets.find((toolset) => toolset.name === selectedToolsetName) ?? null,
    [selectedToolsetName, toolsets]
  );

  const loadToolsetDetail = useCallback(
    async (name: string) => {
      if (!api) return;
      try {
        const [config, models] = await Promise.all([
          api.getToolsetConfig({ profile: null, name }),
          api.getToolsetModels({ profile: null, name }).catch(() => null),
        ]);
        setToolsetConfig(config);
        setToolsetModels(models);
      } catch (cause) {
        setToolsetConfig(null);
        setToolsetModels(null);
        setError(cause instanceof Error ? cause.message : t.error);
      }
    },
    [api, t.error]
  );

  const loadToolsets = useCallback(async () => {
    if (!api) return;
    setError('');
    try {
      const next = await api.listToolsets({ profile: null });
      setToolsets(next);
      setSelectedToolsetName((current) =>
        current && next.some((toolset) => toolset.name === current) ? current : null
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t.error);
    }
  }, [api, t.error]);

  useEffect(() => {
    void loadToolsets();
  }, [loadToolsets]);

  useEffect(() => {
    if (selectedToolsetName) void loadToolsetDetail(selectedToolsetName);
  }, [loadToolsetDetail, selectedToolsetName]);

  const toggleToolset = useCallback(
    async (toolset: OriaCoreToolset) => {
      if (!api) return;
      const name = toolset.name;
      setBusyToolset(name);
      setError('');
      try {
        const receipt = await api.setToolsetEnabled({
          profile: null,
          name,
          enabled: !toolset.enabled,
        });
        setToolsets((current) =>
          current.map((toolset) =>
            toolset.name === receipt.name ? { ...toolset, enabled: receipt.enabled } : toolset
          )
        );
        await Promise.all([
          loadToolsets(),
          selectedToolsetName === name ? loadToolsetDetail(name) : Promise.resolve(),
        ]);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t.error);
      } finally {
        setBusyToolset(null);
      }
    },
    [api, loadToolsetDetail, loadToolsets, selectedToolsetName, t.error]
  );

  const selectProvider = useCallback(
    async (provider: string) => {
      if (!api || !selectedToolset) return;
      setBusyToolset(selectedToolset.name);
      setError('');
      try {
        await api.selectToolsetProvider({
          profile: null,
          name: selectedToolset.name,
          provider,
        });
        await loadToolsetDetail(selectedToolset.name);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t.error);
      } finally {
        setBusyToolset(null);
      }
    },
    [api, loadToolsetDetail, selectedToolset, t.error]
  );

  const selectModel = useCallback(
    async (model: string) => {
      if (!api || !selectedToolset) return;
      setBusyToolset(selectedToolset.name);
      setError('');
      try {
        await api.selectToolsetModel({
          profile: null,
          name: selectedToolset.name,
          model,
          ...(toolsetModels?.provider ? { provider: toolsetModels.provider } : {}),
        });
        await loadToolsetDetail(selectedToolset.name);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t.error);
      } finally {
        setBusyToolset(null);
      }
    },
    [api, loadToolsetDetail, selectedToolset, t.error, toolsetModels]
  );

  if (!api) {
    return (
      <SettingsSection title={t.title} subtitle={t.description}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={t.unavailable} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  return (
    <div data-oria-core-toolsets-settings>
      <SettingsSection
        title={t.title}
        subtitle={t.description}
        actions={
          <button
            type="button"
            onClick={() => void loadToolsets()}
            aria-label={t.refresh}
            title={t.refresh}
            className="rounded-md p-1.5 text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            <RefreshCw size={15} />
          </button>
        }
      >
        <SettingsCard>
          {error ? (
            <SettingsStateRow
              state="error"
              title={t.error}
              description={formatSettingsError(error, language)}
            />
          ) : null}
          <div data-toolset-list className="w-full">
            <SettingsRowStack>
              {toolsets.map((toolset) => {
                const isBusy = busyToolset === toolset.name;
                return (
                  <SettingsRow
                    key={toolset.name}
                    className="group"
                    title={
                      <span className="pointer-events-none relative z-[1] transition-colors group-hover:text-accent">
                        {toolset.label}
                      </span>
                    }
                    description={toolset.configured ? t.configured : t.notConfigured}
                  >
                    {(rowA11y) => (
                      <>
                        <button
                          type="button"
                          data-toolset-row={toolset.name}
                          data-toolset-enabled={toolset.enabled ? 'true' : 'false'}
                          data-toolset-detail-trigger={toolset.name}
                          aria-labelledby={rowA11y['aria-labelledby']}
                          aria-describedby={rowA11y['aria-describedby']}
                          onClick={() => {
                            setToolsetConfig(null);
                            setToolsetModels(null);
                            setSelectedToolsetName(toolset.name);
                          }}
                          className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                        />
                        <SettingsActionGroup className="relative z-10">
                          <div
                            data-toolset-toggle={toolset.name}
                            className="flex shrink-0 items-center gap-2"
                          >
                            {isBusy ? (
                              <LoaderCircle size={13} className="animate-spin text-text-500" />
                            ) : null}
                            <Toggle
                              checked={toolset.enabled}
                              disabled={isBusy}
                              aria-label={toolset.enabled ? t.disableAction : t.enableAction}
                              onChange={() => void toggleToolset(toolset)}
                            />
                          </div>
                        </SettingsActionGroup>
                      </>
                    )}
                  </SettingsRow>
                );
              })}
            </SettingsRowStack>
          </div>
        </SettingsCard>
      </SettingsSection>

      <Modal
        isOpen={Boolean(selectedToolset)}
        onClose={() => setSelectedToolsetName(null)}
        title={selectedToolset?.label}
        size="md"
      >
        {selectedToolset ? (
          <div data-toolset-detail-dialog-content>
            <p className="text-xs leading-5 text-text-400">
              {selectedToolset.description || selectedToolset.name}
            </p>

            <div className="mt-4 border-t border-border-subtle pt-4">
              <div className="text-[11px] font-semibold text-text-500">{t.provider}</div>
              {toolsetConfig?.providers.length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {toolsetConfig.providers.map((provider) => (
                    <button
                      key={provider.name}
                      type="button"
                      data-toolset-provider={provider.name}
                      onClick={() => void selectProvider(provider.name)}
                      disabled={provider.isActive || busyToolset === selectedToolset.name}
                      className={`rounded-md border px-2 py-1 text-[11px] ${
                        provider.isActive
                          ? 'border-accent/30 bg-accent/10 text-accent'
                          : 'border-border bg-control text-text-400 hover:bg-control-hover'
                      }`}
                    >
                      {provider.name}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-[11px] text-text-500">{t.noProviders}</p>
              )}
              <p className="mt-3 text-[11px] leading-4 text-text-500">{t.credentialsHint}</p>
            </div>

            <div className="mt-4 border-t border-border-subtle pt-4">
              <div className="text-[11px] font-semibold text-text-500">{t.models}</div>
              {toolsetModels?.models.length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {toolsetModels.models.map((model) => (
                    <button
                      key={model.id}
                      type="button"
                      data-toolset-model={model.id}
                      onClick={() => void selectModel(model.id)}
                      disabled={busyToolset === selectedToolset.name}
                      className={`rounded-md border px-2 py-1 text-[11px] ${
                        toolsetModels.current === model.id
                          ? 'border-accent/30 bg-accent/10 text-accent'
                          : 'border-border bg-control text-text-400 hover:bg-control-hover'
                      }`}
                    >
                      {model.display}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-[11px] text-text-500">{t.noModels}</p>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
