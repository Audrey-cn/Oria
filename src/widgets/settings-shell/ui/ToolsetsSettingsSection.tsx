import { useContext, useEffect, useReducer, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import { SearchKeySetup } from './SearchKeySetup';
import { keylessTavily, searchKeyService, sharedTierName } from '../model/searchCredentials';
import type { AppSettings } from '../../../types';
import { openConnectorInSettings } from '../../../shared/lib/connectorNavigation';
import { McpProfileContext } from '../../../shared/lib/mcpProfile';
import Modal from '../../../shared/ui/Modal';
import Toggle from '../../../shared/ui/Toggle';
import {
  Button,
  Select,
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
type Capability = 'search' | 'extract';
type SectionProps = {
  language: AppSettings['language'];
  searchOnly?: { title: string; description: string; empty: string };
};

const COPY = {
  zh: {
    title: '工具集',
    description: '管理 Agent 可以调用的工具能力，并为需要的工具选择提供方和模型。',
    empty: '当前配置没有可管理的工具集。',
    unavailable: '工具集管理需要 Oria Core 桌面运行时。',
    configured: '已配置',
    notConfigured: '未配置',
    provider: '提供方',
    noProviders: '该工具集没有可配置的提供方。',
    credentialsHint: '需要密钥时，请在“凭据与环境变量”中配置，然后刷新。',
    models: '模型',
    noModels: '当前提供方没有可选模型。',
    refresh: '刷新工具集',
    close: '关闭',
    loading: '正在加载工具集…',
    error: '工具集加载失败。',
    saveFailed: '工具集设置保存失败。',
    web: '网页搜索与内容提取',
    search: '网页搜索',
    extract: '内容提取',
    x_search: 'X 搜索',
    webHint: '可分别指定网页搜索和内容提取的提供方。',
    xHint: '只读搜索 X 公开帖子和讨论串。可使用已有的 xAI 授权或添加 API 密钥。',
    xConfigured: '检测到 xAI 凭据，尚未验证连接。',
    xMissing: '未检测到 xAI 凭据。',
    unknown: '运行时未报告当前状态。',
    current: '当前使用',
    inherited: '跟随默认',
    fixed: '已固定',
    reset: '恢复默认',
    choose: '指定提供方',
    noReady: '暂无可选提供方',
    webChoice: '跟随默认时优先使用共用服务，否则自动选择。两项可分别固定。',
    needs_keys: '需配置密钥',
    needs_auth: '需授权',
    needs_setup: '需完成设置',
    needsUrl: '需配置服务地址',
    keyless: '免密试用',
    keylessHint: '选择 Tavily 即可免密试用，调用次数有限。需要更高额度时可添加密钥。',
    mcpLink: '查看 Tavily MCP',
    mcpHint: '使用 Tavily 独立工具可直接网页登录。授权后内置搜索设置保持不变。',
    moreSetup: '其他服务的设置要求',
  },
  en: {
    title: 'Toolsets',
    description: 'Manage the tools Agents can call and select providers or models when required.',
    empty: 'No toolsets are available for this profile.',
    unavailable: 'Toolset management requires the Oria Core runtime.',
    configured: 'Configured',
    notConfigured: 'Not configured',
    provider: 'Provider',
    noProviders: 'This toolset has no configurable providers.',
    credentialsHint: 'Add any required keys in Tools & Keys, then refresh.',
    models: 'Models',
    noModels: 'The current provider has no selectable models.',
    refresh: 'Refresh toolsets',
    close: 'Close',
    loading: 'Loading toolsets…',
    error: 'Toolset load failed.',
    saveFailed: 'Could not save toolset settings.',
    web: 'Web search and extraction',
    search: 'Web search',
    extract: 'Content extraction',
    x_search: 'X search',
    webHint: 'Choose separate providers for web search and content extraction.',
    xHint: 'Search public X posts and threads with your existing xAI sign-in or an API key.',
    xConfigured: 'xAI credentials detected. Connection untested.',
    xMissing: 'No xAI credentials detected.',
    unknown: 'The runtime did not report the current status.',
    current: 'Currently using',
    inherited: 'Following default',
    fixed: 'Pinned',
    reset: 'Use default',
    choose: 'Set provider',
    noReady: 'No providers available',
    webChoice:
      'The default uses the shared provider or automatic selection. Pin each function separately.',
    needs_keys: 'Key required',
    needs_auth: 'Authorization required',
    needs_setup: 'Setup required',
    needsUrl: 'Server URL required',
    keyless: 'Try without a key',
    keylessHint:
      'Select Tavily to try it without a key. Usage is limited. Add a key for higher limits.',
    mcpLink: 'View Tavily MCP',
    mcpHint:
      'Browser sign-in grants access to Tavily MCP tools only. It does not add a key for built-in search.',
    moreSetup: 'Setup for other services',
  },
} as const;

type Copy = (typeof COPY)[keyof typeof COPY];
function isSearchTool(name: string): name is 'search' | 'web' | 'x_search' {
  return name === 'web' || name === 'search' || name === 'x_search';
}

function WebProviders({
  config,
  t,
  disabled,
  canAddKey,
  select,
}: {
  config: OriaCoreToolsetConfig;
  t: Copy;
  disabled: boolean;
  canAddKey: boolean;
  select: (provider: string, capability: Capability) => void;
}) {
  const providers = config.providers.filter((p) => p.webBackend && p.capabilities.length);
  const pending = providers.filter(
    (p) => p.status !== 'ready' && !(canAddKey && searchKeyService(config.name, p))
  );
  const needsUrl = (p: (typeof providers)[number]) =>
    p.status === 'needs_keys' &&
    p.envVars?.length === 1 &&
    ['FIRECRAWL_API_URL', 'SEARXNG_URL'].includes(p.envVars[0].key);
  const label = (provider: (typeof providers)[number]) =>
    keylessTavily(provider)
      ? `${provider.name} · ${t.keyless}`
      : (sharedTierName(provider.webBackend) ?? provider.name);
  return (
    <div className="mt-3 space-y-3 text-sm text-text-400">
      {(['search', 'extract'] as const).map((capability) => {
        const backend =
          capability === 'search' ? config.activeSearchBackend : config.activeExtractBackend;
        const candidates = providers.filter((p) => p.capabilities.includes(capability));
        const pinned = capability === 'search' ? config.searchPinned : config.extractPinned;
        // Several credential routes can share the resolved backend.
        const matching = candidates.filter((p) => p.webBackend === backend);
        const current =
          matching.length === 1 ? label(matching[0]) : (sharedTierName(backend) ?? backend);
        const options = candidates
          .filter((p) => p.status === 'ready')
          .filter(
            (p, i, ready) =>
              !sharedTierName(p.webBackend) ||
              ready.findIndex((row) => row.webBackend === p.webBackend) === i
          )
          .map((p) => ({ value: p.name, label: label(p) }));
        return (
          <div key={capability} className="space-y-1.5" data-web-capability={capability}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium text-text-100">{t[capability]}</p>
              {pinned !== undefined && (
                <span className="text-xs">{pinned ? t.fixed : t.inherited}</span>
              )}
              {pinned && (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => select('__inherit__', capability)}
                >
                  {t.reset}
                </Button>
              )}
            </div>
            <Select
              aria-label={t[capability]}
              options={options}
              value=""
              placeholder={
                current ? `${t.current} · ${current}` : options.length ? t.choose : t.noReady
              }
              disabled={disabled || !options.length}
              onChange={(value) => {
                if (options.some((option) => option.value === value)) select(value, capability);
              }}
            />
          </div>
        );
      })}
      {providers.some(keylessTavily) && <p>{t.keylessHint}</p>}
      {pending.length > 0 && (
        <details className="space-y-1.5 text-xs">
          <summary className="cursor-pointer hover:text-text-100">{t.moreSetup}</summary>
          {(['needs_auth', 'needs_keys', 'needsUrl', 'needs_setup'] as const).map((status) => {
            const names = pending
              .filter((p) => (needsUrl(p) ? 'needsUrl' : p.status) === status)
              .map((p) => (needsUrl(p) ? `${p.name} (${p.envVars[0].key})` : p.name));
            return names.length ? (
              <p key={status} className="break-words">
                {t[status]} · {names.join(', ')}
              </p>
            ) : null;
          })}
          {pending.some((p) => p.status === 'needs_keys' && !needsUrl(p)) && (
            <p>{t.credentialsHint}</p>
          )}
        </details>
      )}
    </div>
  );
}

export function ToolsetsSettingsSection(props: SectionProps) {
  const profile = useContext(McpProfileContext);
  return (
    <ToolsetsPanel
      key={JSON.stringify([profile, Boolean(props.searchOnly)])}
      {...props}
      profile={profile}
    />
  );
}

function ToolsetsPanel({
  language,
  profile,
  searchOnly,
}: SectionProps & { profile: string | null }) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const header = searchOnly ?? t;
  const filterSearch = Boolean(searchOnly);
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const [toolsets, setToolsets] = useState<OriaCoreToolset[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [config, setConfig] = useState<OriaCoreToolsetConfig | null>(null);
  const [models, setModels] = useState<OriaCoreToolsetModels | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const saving = useRef(false);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  const selected = toolsets.find((toolset) => toolset.name === selectedName);
  const label = (item: OriaCoreToolset) => (isSearchTool(item.name) ? t[item.name] : item.label);

  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const domains: unknown = (event as CustomEvent).detail;
      if (Array.isArray(domains) && domains.includes('config')) refresh();
    };
    window.addEventListener?.('oria-core:invalidated', onInvalidated);
    return () => window.removeEventListener?.('oria-core:invalidated', onInvalidated);
  }, []);

  useEffect(() => {
    if (!api?.listToolsets) return;
    let stale = false;
    setLoading(true);
    setError('');
    void api
      .listToolsets({ profile })
      .then((list) => {
        if (stale) return;
        const next = filterSearch ? list.filter((item) => isSearchTool(item.name)) : list;
        setToolsets(next);
        setSelectedName((name) => (next.some((item) => item.name === name) ? name : null));
      })
      .catch((cause) => {
        if (!stale) setError(cause instanceof Error ? cause.message : t.error);
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [api, profile, filterSearch, t.error, version]);

  useEffect(() => {
    if (!selectedName || !api?.getToolsetConfig) return;
    let stale = false;
    setDetailError('');
    setDetailLoading(true);
    const input = { profile, name: selectedName };
    void Promise.all([
      api.getToolsetConfig(input),
      isSearchTool(selectedName) ? null : (api.getToolsetModels?.(input) ?? null),
    ])
      .then(([nextConfig, nextModels]) => {
        if (stale) return;
        setConfig(nextConfig);
        setModels(nextModels);
      })
      .catch((cause) => {
        if (!stale) setDetailError(cause instanceof Error ? cause.message : t.error);
      })
      .finally(() => {
        if (!stale) setDetailLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [api, profile, selectedName, t.error, version]);

  const save = async (
    name: string,
    write: () => Promise<{ ok: boolean; enabled?: boolean } | null>
  ) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(name);
    setSaveError('');
    try {
      const result = await write();
      if (!result) return;
      const { ok, enabled } = result;
      if (!ok) throw new Error(t.saveFailed);
      if (typeof enabled === 'boolean') {
        setToolsets((list) =>
          list.map((item) => (item.name === name ? { ...item, enabled } : item))
        );
      }
      refresh();
      window.dispatchEvent?.(new CustomEvent('oria-core:invalidate', { detail: ['config'] }));
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : t.saveFailed);
    } finally {
      saving.current = false;
      setBusy(null);
    }
  };

  if (!api?.listToolsets) {
    return (
      <SettingsSection title={header.title} subtitle={header.description}>
        <SettingsCard>
          <SettingsStateRow state="empty" title={t.unavailable} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  const disabled = Boolean(busy || loading || error);
  const detailDisabled = disabled || detailLoading || Boolean(detailError);
  const selectProvider = (provider: string, capability?: Capability) => {
    if (!selected || detailDisabled || !api.selectToolsetProvider) return;
    const name = selected.name;
    void save(name, () =>
      api.selectToolsetProvider({ profile, name, provider, ...(capability ? { capability } : {}) })
    );
  };
  const issue = error || (selected && detailError) || saveError;
  const failure = issue ? (
    <SettingsStateRow
      state="error"
      title={error || (selected && detailError) ? t.error : t.saveFailed}
      description={formatSettingsError(issue, language)}
    />
  ) : null;
  const reload = (
    <button
      type="button"
      disabled={Boolean(busy) || loading || Boolean(selected && detailLoading)}
      onClick={() => {
        setSaveError('');
        refresh();
      }}
      aria-label={t.refresh}
      title={t.refresh}
      className="rounded-md p-1.5 text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
    >
      <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
    </button>
  );
  return (
    <div data-oria-core-toolsets-settings>
      <SettingsSection title={header.title} subtitle={header.description} actions={reload}>
        <SettingsCard>
          {!selected && failure}
          {!toolsets.length && !error && (
            <SettingsStateRow
              state={loading ? 'loading' : 'empty'}
              title={loading ? t.loading : header.empty}
            />
          )}
          <div data-toolset-list className="w-full">
            <SettingsRowStack>
              {toolsets.map((toolset) => {
                const { name, enabled } = toolset;
                const description =
                  name === 'web'
                    ? t.webHint
                    : name === 'x_search'
                      ? t.xHint
                      : toolset.configured
                        ? t.configured
                        : t.notConfigured;
                return (
                  <SettingsRow
                    key={name}
                    className="group"
                    title={
                      <span className="pointer-events-none relative z-[1] transition-colors group-hover:text-accent">
                        {label(toolset)}
                      </span>
                    }
                    description={description}
                  >
                    {(rowA11y) => (
                      <>
                        <button
                          type="button"
                          data-toolset-row={name}
                          data-toolset-enabled={enabled ? 'true' : 'false'}
                          data-toolset-detail-trigger={name}
                          aria-labelledby={rowA11y['aria-labelledby']}
                          aria-describedby={rowA11y['aria-describedby']}
                          disabled={!api.getToolsetConfig || disabled}
                          onClick={() => {
                            setConfig(null);
                            setModels(null);
                            setDetailError('');
                            setSaveError('');
                            setSelectedName(name);
                          }}
                          className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                        />
                        <SettingsActionGroup className="relative z-10">
                          <div
                            data-toolset-toggle={name}
                            className="flex shrink-0 items-center gap-2"
                          >
                            {busy === name ? (
                              <LoaderCircle size={13} className="animate-spin text-text-500" />
                            ) : null}
                            <Toggle
                              checked={enabled}
                              disabled={disabled || !api.setToolsetEnabled}
                              aria-label={label(toolset)}
                              aria-describedby={rowA11y['aria-describedby']}
                              onChange={(next) =>
                                void save(name, () =>
                                  api.setToolsetEnabled({ profile, name, enabled: next })
                                )
                              }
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
        isOpen={Boolean(selected)}
        onClose={() => setSelectedName(null)}
        title={selected ? label(selected) : undefined}
        size="md"
        closeLabel={t.close}
        className="max-h-[85vh] overflow-y-auto"
      >
        {selected ? (
          <div data-toolset-detail-dialog-content>
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm leading-5 text-text-400">
                {selected.name === 'web'
                  ? t.webChoice
                  : selected.name === 'x_search'
                    ? t.xHint
                    : selected.description || selected.name}
              </p>
              {reload}
            </div>
            {failure}
            {detailLoading && !config && <SettingsStateRow state="loading" title={t.loading} />}
            {config &&
              (selected.name === 'web' ? (
                <WebProviders
                  config={config}
                  t={t}
                  canAddKey={Boolean(api.setEnvVar)}
                  disabled={detailDisabled || !api.selectToolsetProvider}
                  select={selectProvider}
                />
              ) : selected.name === 'x_search' ? (
                <div className="mt-3 space-y-2 text-sm text-text-400">
                  <p>
                    {config.providers.some((p) => p.status === 'ready')
                      ? t.xConfigured
                      : config.providers.some((p) => p.status === 'needs_auth')
                        ? t.xMissing
                        : t.unknown}
                  </p>
                  {!api.setEnvVar && <p>{t.credentialsHint}</p>}
                </div>
              ) : (
                <>
                  <div className="mt-4 border-t border-border-subtle pt-4">
                    <div className="text-[11px] font-semibold text-text-500">{t.provider}</div>
                    {config.providers.length ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {config.providers.map((provider) => (
                          <button
                            key={provider.name}
                            type="button"
                            data-toolset-provider={provider.name}
                            onClick={() => selectProvider(provider.name)}
                            disabled={
                              provider.isActive || detailDisabled || !api.selectToolsetProvider
                            }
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
                  {!isSearchTool(selected.name) && (
                    <div className="mt-4 border-t border-border-subtle pt-4">
                      <div className="text-[11px] font-semibold text-text-500">{t.models}</div>
                      {models?.models.length ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {models.models.map((model) => (
                            <button
                              key={model.id}
                              type="button"
                              data-toolset-model={model.id}
                              onClick={() =>
                                void save(selected.name, () =>
                                  api.selectToolsetModel({
                                    profile,
                                    name: selected.name,
                                    model: model.id,
                                    ...(models.provider ? { provider: models.provider } : {}),
                                  })
                                )
                              }
                              disabled={
                                detailDisabled ||
                                !api.selectToolsetModel ||
                                models.current === model.id
                              }
                              className={`rounded-md border px-2 py-1 text-[11px] ${
                                models.current === model.id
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
                  )}
                </>
              ))}
            {config && (selected.name === 'web' || selected.name === 'x_search') && (
              <div className="mt-3 space-y-3 text-sm text-text-400">
                {selected.name === 'web' &&
                  config.providers.some((p) => p.webBackend === 'tavily') && (
                    <div className="flex items-center gap-3 border-t border-border-subtle pt-3">
                      <p className="text-xs">{t.mcpHint}</p>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        disabled={detailDisabled}
                        onClick={() => {
                          setSelectedName(null);
                          openConnectorInSettings('tavily', profile);
                        }}
                      >
                        {t.mcpLink}
                      </Button>
                    </div>
                  )}
                <SearchKeySetup
                  config={config}
                  profile={profile}
                  disabled={detailDisabled}
                  zh={language === 'zh'}
                  onSave={(write) => void save(selected.name, write)}
                />
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
