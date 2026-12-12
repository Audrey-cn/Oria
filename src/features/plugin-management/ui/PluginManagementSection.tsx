import type { Dispatch, SetStateAction } from 'react';
import { Download, ExternalLink, FolderOpen, RefreshCw, Search, Star, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  DesktopOnlyNotice,
  SettingsCard,
  SettingsSection,
  Toggle,
  useConfirmStore,
} from '../../../shared/ui';
import { McpBrandIcon } from '../../../shared/ui/McpBrandIcons';
import { SettingsPathPicker } from '../../../shared/ui/SettingsPathPicker';
import type {
  BuiltinPluginInfo,
  MarketplacePlugin,
  MarketplaceSource,
  PluginCapability,
  PluginDetailsInfo,
  PluginFormState,
  PluginItem,
  SkillMarketplaceItem,
} from '../model';

interface PluginManagementSectionProps {
  t: Record<string, string>;
  plugins: PluginItem[];
  pluginCapabilities: PluginCapability[];
  pluginError: string;
  isDesktopBridgeMissing?: boolean;
  dismissPluginError?: () => void;
  retryPluginError?: () => Promise<unknown>;
  isPluginFormOpen: boolean;
  setIsPluginFormOpen: Dispatch<SetStateAction<boolean>>;
  pluginForm: PluginFormState;
  setPluginForm: Dispatch<SetStateAction<PluginFormState>>;
  addLocalPlugin: () => Promise<void>;
  selectAndInstallLocalPackage?: () => Promise<void>;
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  removePlugin: (pluginId: string) => Promise<void>;
  marketplacePlugins: MarketplacePlugin[];
  marketplaceSkills: SkillMarketplaceItem[];
  marketplaceSkillTotal: number;
  skillMarketplaceError: string;
  installingMarketplaceSkill: string | null;
  marketplaceSearch: string;
  setMarketplaceSearch: Dispatch<SetStateAction<string>>;
  marketplaceCategory: string | null;
  setMarketplaceCategory: Dispatch<SetStateAction<string | null>>;
  refreshMarketplace: (force?: boolean) => Promise<void>;
  marketplaceSources: MarketplaceSource[];
  addMarketplaceSource: (request: {
    source: string;
    refName?: string;
    sparsePaths?: string;
  }) => Promise<void>;
  removeMarketplaceSource: (sourceId: string) => Promise<void>;
  refreshMarketplaceSource: (sourceId: string) => Promise<void>;
  pluginDetails: PluginDetailsInfo | null;
  pluginDetailsLoading: boolean;
  pluginDetailsError: string;
  openPluginDetails: (pluginId: string) => Promise<void>;
  closePluginDetails: () => void;
  installFromMarketplace: (pluginId: string) => Promise<boolean>;
  installSkillFromMarketplace: (skill: SkillMarketplaceItem) => Promise<boolean>;
  builtinPlugins: BuiltinPluginInfo[];
  builtinInstalling: string | null;
  refreshBuiltin: () => Promise<void>;
  setBuiltinEnabled: (id: string, enabled: boolean) => Promise<void>;
  installOrUpdateBuiltin: (id: string) => Promise<void>;
  uninstallBuiltin: (id: string) => Promise<void>;
}

function SummaryPills({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-text-500">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.slice(0, 8).map((item) => (
          <span
            key={item}
            className="rounded-full border border-border bg-control px-2 py-0.5 text-[11px] text-text-400"
          >
            {item}
          </span>
        ))}
        {items.length > 8 && (
          <span className="rounded-full border border-border bg-control px-2 py-0.5 text-[11px] text-text-500">
            +{items.length - 8}
          </span>
        )}
      </div>
    </div>
  );
}

function BuiltinRuntimeBadge({
  plugin,
  t,
}: {
  plugin: BuiltinPluginInfo;
  t: Record<string, string>;
}) {
  const health = plugin.runtimeHealth;
  if (!health) return null;
  const styles =
    health.status === 'ready'
      ? 'border-success/30 bg-success/10 text-success'
      : health.status === 'error' || health.status === 'missing'
        ? 'border-danger/30 bg-danger/10 text-danger'
        : health.status === 'degraded'
          ? 'border-warning/30 bg-warning/10 text-warning'
          : 'border-border bg-control text-text-500';
  const label =
    health.status === 'ready'
      ? (t.builtinRuntimeReady ?? 'Ready · {count} tools').replace(
          '{count}',
          String(health.toolCount)
        )
      : health.status === 'connecting'
        ? (t.builtinRuntimeConnecting ?? 'Connecting')
        : health.status === 'degraded'
          ? (t.builtinRuntimeDegraded ?? 'Needs attention')
          : health.status === 'available'
            ? (t.builtinRuntimeAvailable ?? 'Detected')
            : (t.builtinRuntimeError ?? 'Connection error');

  return (
    <span
      className={`rounded-full border px-1.5 py-0.5 text-[10px] ${styles}`}
      title={health.message}
    >
      {label}
    </span>
  );
}

const MARKETPLACE_CATEGORIES = [
  'browser',
  'editor',
  'terminal',
  'code-quality',
  'data',
  'automation',
  'communication',
  'productivity',
] as const;

function formatDownloads(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function PolicyBadge({ policy, t }: { policy: string; t: Record<string, string> }) {
  const cls =
    policy === 'AVAILABLE'
      ? 'border-success/30 bg-success/10 text-success'
      : policy === 'ON_REQUEST'
        ? 'border-warning/30 bg-warning/10 text-warning'
        : 'border-border bg-control text-text-500';
  const label =
    policy === 'AVAILABLE'
      ? t.pluginPolicyAvailable
      : policy === 'ON_REQUEST'
        ? t.pluginPolicyOnRequest
        : t.pluginPolicyNotAvailable;
  return <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${cls}`}>{label}</span>;
}

// 详情分区视图（登记册 R6-1 候选批落地）。分区结构镜像 Codex plugins.detail.*
// （信息 R1 + 面包屑 R1 + 打开 MCP 设置 R1）；路径/更新于/调用统计为 NC 特有
// 数据（getPluginDetails.executionStats），Hooks/已安排/分享/法务无域未做（登记）。
function PluginDetailsView({
  t,
  details,
  loading,
  error,
  registeredLabels,
  isExternalMcp,
  onClose,
}: {
  t: Record<string, string>;
  details: PluginDetailsInfo | null;
  loading: boolean;
  error: string;
  registeredLabels: string[];
  isExternalMcp: boolean;
  onClose: () => void;
}) {
  return (
    <div data-plugin-details-view className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-text-400">
        <button
          type="button"
          data-plugin-details-back
          onClick={onClose}
          className="rounded-md px-1.5 py-0.5 transition-colors hover:bg-control-hover hover:text-text-200"
        >
          ← {t.pluginDetailBreadcrumbManage}
        </button>
        {details ? <span className="text-text-500">/ {details.name}</span> : null}
      </div>

      {loading ? (
        <p className="text-xs text-text-400">{t.pluginDetailLoading}</p>
      ) : error || !details ? (
        <div className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          <div className="font-medium">{error || t.pluginDetailErrorTitle}</div>
        </div>
      ) : (
        <>
          <SettingsCard className="p-4">
            <SettingsSection title={t.pluginDetailInformation} subtitle={details.description}>
              <div className="grid gap-2 text-[11px] text-text-500 sm:grid-cols-2">
                <div>
                  {t.pluginDetailInformationVersion}：
                  {details.version || details.manifest?.version || '—'}
                </div>
                <div>
                  {t.pluginDetailUpdated}：{details.updatedAt}
                </div>
                <div>
                  {t.pluginDetailSource}：
                  {details.source === 'local' ? t.pluginLocal : t.pluginMarketplaceKindBuiltin}
                </div>
                <div>
                  {t.pluginDetailCalls}：{details.executionStats.totalCalls}
                </div>
                <div>
                  {t.pluginDetailLastCalled}：
                  {details.executionStats.lastCalledAt ?? t.pluginDetailNever}
                </div>
                {details.path ? (
                  <div className="truncate font-mono">
                    {t.pluginDetailPath}：{details.path}
                  </div>
                ) : null}
              </div>
              {isExternalMcp ? (
                <p className="rounded-md border border-border-subtle bg-control/40 px-2 py-1.5 text-[11px] text-text-400">
                  {t.pluginDetailMcpHint}
                </p>
              ) : null}
            </SettingsSection>
          </SettingsCard>

          <SettingsCard className="p-4">
            <SettingsSection title={t.pluginDetailSetup}>
              {details.manifest ? (
                <div className="grid gap-3">
                  <SummaryPills label={t.pluginPermissions} items={details.manifest.permissions} />
                  <SummaryPills label={t.pluginTools} items={details.manifest.tools} />
                  <SummaryPills
                    label={t.pluginSkills}
                    items={details.manifest.skills.map((skill) => skill.name)}
                  />
                  {details.enabled ? (
                    registeredLabels.length > 0 ? (
                      <SummaryPills label={t.pluginRegistryCapabilities} items={registeredLabels} />
                    ) : (
                      <div className="rounded-md border border-border-subtle bg-panel/70 px-2 py-1.5 text-xs leading-5 text-text-500">
                        {t.pluginRegistryEmpty}
                      </div>
                    )
                  ) : null}
                </div>
              ) : (
                <div className="text-xs leading-5 text-text-500">
                  {details.error?.message || t.pluginManifestMissing}
                </div>
              )}
            </SettingsSection>
          </SettingsCard>
        </>
      )}
    </div>
  );
}

// 镜像自 Codex v26.818.41509 · skills.appsPage.marketplace / addMarketplace.*（R1 文案）。
// 市场来源管理卡：添加（GitHub 仓库 / Git URL / 本地文件夹 + Git 引用 + 稀疏路径）、
// 升级（仅 Git 市场）、移除（内置禁删）；数据走真实 plugins:* IPC（hook 已有方法）。
function MarketplaceSourcesCard({
  t,
  sources,
  onAdd,
  onRemove,
  onUpgrade,
}: {
  t: Record<string, string>;
  sources: MarketplaceSource[];
  onAdd: (request: { source: string; refName?: string; sparsePaths?: string }) => Promise<void>;
  onRemove: (sourceId: string) => Promise<void>;
  onUpgrade: (sourceId: string) => Promise<void>;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [source, setSource] = useState('');
  const [refName, setRefName] = useState('');
  const [sparsePaths, setSparsePaths] = useState('');
  const [upgradingAll, setUpgradingAll] = useState(false);
  const [duplicateName, setDuplicateName] = useState('');

  const updateSource = (value: string) => {
    setSource(value);
    setDuplicateName('');
  };

  const format = (template: string, vars: Record<string, string | number>) =>
    Object.entries(vars).reduce(
      (text, [key, value]) => text.replaceAll(`{${key}}`, String(value)),
      template
    );

  // 已添加预判：输入与现有来源按「去 .git、取路径/名称尾段、小写」归一后比较。
  const normalizeSource = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/\.git$/, '')
      .split(/[/:\s]/)
      .pop() ?? '';

  const hasUpgradable = sources.some((item) => item.canUpgrade);

  const upgradeAll = async () => {
    if (upgradingAll) return;
    setUpgradingAll(true);
    try {
      for (const item of sources) {
        if (!item.canUpgrade) continue;
        await onUpgrade(item.id);
      }
    } finally {
      setUpgradingAll(false);
    }
  };

  const kindBadge = (kind: MarketplaceSource['kind']) => {
    if (kind === 'builtin' || kind === 'codex-bundled') return t.pluginMarketplaceKindBuiltin;
    if (kind === 'local') return t.pluginLocal;
    if (kind === 'git') return 'Git';
    return '';
  };

  const upgradeTooltip = (item: MarketplaceSource) => {
    if (item.canUpgrade) return t.pluginMarketplaceUpgrade;
    if (item.kind === 'builtin' || item.kind === 'codex-bundled') {
      return t.pluginMarketplaceUpgradeTooltipBuiltIn;
    }
    return t.pluginMarketplaceUpgradeTooltipLocal;
  };

  const removeTooltip = (item: MarketplaceSource) => {
    if (item.canRemove) return t.pluginRemove;
    if (item.kind === 'builtin' || item.kind === 'codex-bundled') {
      return t.pluginMarketplaceRemoveTooltipBuiltIn;
    }
    return t.pluginMarketplaceRemoveTooltipConfigured;
  };

  const submit = async () => {
    if (!source.trim()) return;
    const normalized = normalizeSource(source);
    const duplicate = sources.find(
      (item) =>
        normalizeSource(item.name) === normalized ||
        normalizeSource(item.id) === normalized ||
        item.name.trim().toLowerCase() === source.trim().toLowerCase()
    );
    if (duplicate) {
      setDuplicateName(duplicate.name);
      return;
    }
    setDuplicateName('');
    await onAdd({
      source: source.trim(),
      refName: refName.trim() || undefined,
      sparsePaths: sparsePaths.trim() || undefined,
    });
    setSource('');
    setRefName('');
    setSparsePaths('');
    setFormOpen(false);
  };

  const requestRemove = async (target: MarketplaceSource) => {
    const confirmed = await useConfirmStore.getState().showConfirm({
      title: format(t.pluginMarketplaceRemoveTitle, { name: target.name }),
      message: t.pluginMarketplaceRemoveDescription,
      cancelLabel: t.pluginCancel,
      confirmLabel: t.pluginRemove,
      danger: true,
    });
    if (!confirmed) return;
    await onRemove(target.id);
  };

  return (
    <SettingsCard data-plugin-marketplace-sources className="p-3">
      <SettingsSection
        title={t.pluginMarketplaceSourcesTitle}
        actions={
          !formOpen ? (
            <div className="flex shrink-0 items-center gap-2">
              {hasUpgradable && (
                <button
                  type="button"
                  data-plugin-marketplace-upgrade-all
                  title={t.pluginMarketplaceUpgradeAllTooltip}
                  disabled={upgradingAll}
                  onClick={() => void upgradeAll()}
                  className="h-7 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t.pluginMarketplaceUpgradeAll}
                </button>
              )}
              <button
                type="button"
                data-plugin-marketplace-add
                onClick={() => {
                  setDuplicateName('');
                  setFormOpen(true);
                }}
                className="h-7 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                {t.pluginMarketplaceAdd}
              </button>
            </div>
          ) : undefined
        }
      >
        {formOpen && (
          <form
            data-plugin-marketplace-add-form
            className="mt-3 space-y-2.5 rounded-md border border-border-subtle bg-control/40 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <p className="text-[11px] leading-4 text-text-500">{t.pluginMarketplaceAddSubtitle}</p>
            <div className="space-y-1">
              <label className="text-[11px] text-text-500" htmlFor="plugin-marketplace-source">
                {t.pluginMarketplaceSourceLabel}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="plugin-marketplace-source"
                  value={source}
                  onChange={(event) => updateSource(event.target.value)}
                  placeholder={t.pluginMarketplaceSourcePlaceholder}
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 outline-none transition-colors focus:border-accent/50"
                />
                <SettingsPathPicker
                  purpose="plugin-source"
                  value={source}
                  onPick={(path) => {
                    updateSource(path);
                    setRefName('');
                    setSparsePaths('');
                  }}
                />
              </div>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11px] text-text-500" htmlFor="plugin-marketplace-ref">
                  {t.pluginMarketplaceRefLabel}
                </label>
                <input
                  id="plugin-marketplace-ref"
                  value={refName}
                  onChange={(event) => setRefName(event.target.value)}
                  placeholder={t.pluginMarketplaceRefPlaceholder}
                  className="h-8 w-full rounded-md border border-border bg-control px-2.5 text-xs text-text-200 outline-none transition-colors focus:border-accent/50"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-text-500" htmlFor="plugin-marketplace-sparse">
                  {t.pluginMarketplaceSparsePathsLabel}
                </label>
                <input
                  id="plugin-marketplace-sparse"
                  value={sparsePaths}
                  onChange={(event) => setSparsePaths(event.target.value)}
                  placeholder={t.pluginMarketplaceSparsePathsPlaceholder}
                  className="h-8 w-full rounded-md border border-border bg-control px-2.5 text-xs text-text-200 outline-none transition-colors focus:border-accent/50"
                />
              </div>
            </div>
            {duplicateName && (
              <p role="alert" data-plugin-marketplace-duplicate className="text-[11px] text-danger">
                {format(t.pluginMarketplaceAlreadyAdded, { name: duplicateName })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="h-7 rounded-md bg-control px-2.5 text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
              >
                {t.pluginCancel}
              </button>
              <button
                type="submit"
                data-plugin-marketplace-submit
                className="h-7 rounded-md bg-accent px-2.5 text-xs text-accent-fg transition-colors hover:bg-accent-hover"
              >
                {t.pluginMarketplaceSubmit}
              </button>
            </div>
          </form>
        )}

        <div className="mt-3 space-y-2">
          {sources.length === 0 ? (
            <p className="text-[11px] text-text-500">{t.pluginMarketplaceSourcesEmpty}</p>
          ) : (
            sources.map((item) => (
              <div
                key={item.id}
                data-plugin-marketplace-source={item.id}
                className="flex items-center gap-3 rounded-md border border-border-subtle bg-control/30 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-medium text-text-200">{item.name}</span>
                    {kindBadge(item.kind) && (
                      <span className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-500">
                        {kindBadge(item.kind)}
                      </span>
                    )}
                    {item.error && (
                      <span className="text-[10px] text-danger">{item.error.message}</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-text-500">
                    {format(t.pluginMarketplaceSourceCount, { count: item.pluginCount })}
                  </div>
                </div>
                <button
                  type="button"
                  data-plugin-marketplace-upgrade
                  title={upgradeTooltip(item)}
                  disabled={!item.canUpgrade}
                  onClick={() => void onUpgrade(item.id)}
                  className="h-7 shrink-0 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t.pluginMarketplaceUpgrade}
                </button>
                <button
                  type="button"
                  data-plugin-marketplace-remove
                  title={removeTooltip(item)}
                  disabled={!item.canRemove}
                  onClick={() => void requestRemove(item)}
                  className="h-7 shrink-0 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t.pluginRemove}
                </button>
              </div>
            ))
          )}
        </div>
      </SettingsSection>
    </SettingsCard>
  );
}

function MarketplaceTab({
  t,
  marketplaceSources,
  addMarketplaceSource,
  removeMarketplaceSource,
  refreshMarketplaceSource,
  marketplacePlugins,
  marketplaceSkills,
  marketplaceSkillTotal,
  skillMarketplaceError,
  installingMarketplaceSkill,
  marketplaceSearch,
  setMarketplaceSearch,
  marketplaceCategory,
  setMarketplaceCategory,
  installFromMarketplace,
  installSkillFromMarketplace,
}: {
  t: Record<string, string>;
  marketplaceSources: MarketplaceSource[];
  addMarketplaceSource: (request: {
    source: string;
    refName?: string;
    sparsePaths?: string;
  }) => Promise<void>;
  removeMarketplaceSource: (sourceId: string) => Promise<void>;
  refreshMarketplaceSource: (sourceId: string) => Promise<void>;
  marketplacePlugins: MarketplacePlugin[];
  marketplaceSkills: SkillMarketplaceItem[];
  marketplaceSkillTotal: number;
  skillMarketplaceError: string;
  installingMarketplaceSkill: string | null;
  marketplaceSearch: string;
  setMarketplaceSearch: Dispatch<SetStateAction<string>>;
  marketplaceCategory: string | null;
  setMarketplaceCategory: Dispatch<SetStateAction<string | null>>;
  installFromMarketplace: (pluginId: string) => Promise<boolean>;
  installSkillFromMarketplace: (skill: SkillMarketplaceItem) => Promise<boolean>;
}) {
  const filtered = marketplacePlugins.filter((plugin) => {
    const matchesSearch =
      !marketplaceSearch ||
      plugin.name.toLowerCase().includes(marketplaceSearch.toLowerCase()) ||
      plugin.description.toLowerCase().includes(marketplaceSearch.toLowerCase()) ||
      plugin.tags.some((tag) => tag.toLowerCase().includes(marketplaceSearch.toLowerCase()));
    const matchesCategory = !marketplaceCategory || plugin.category === marketplaceCategory;
    return matchesSearch && matchesCategory;
  });
  const filteredSkills = marketplaceSkills.filter((skill) => {
    const matchesSearch =
      !marketplaceSearch ||
      skill.name.toLowerCase().includes(marketplaceSearch.toLowerCase()) ||
      skill.description.toLowerCase().includes(marketplaceSearch.toLowerCase()) ||
      skill.author.toLowerCase().includes(marketplaceSearch.toLowerCase());
    const matchesCategory = !marketplaceCategory || skill.category === marketplaceCategory;
    return matchesSearch && matchesCategory;
  });
  const categories = Array.from(
    new Set([
      ...MARKETPLACE_CATEGORIES,
      ...marketplaceSkills.map((skill) => skill.category).filter(Boolean),
    ])
  );

  return (
    <SettingsSection subtitle={t.pluginMarketplaceDesc}>
      <MarketplaceSourcesCard
        t={t}
        sources={marketplaceSources}
        onAdd={addMarketplaceSource}
        onRemove={removeMarketplaceSource}
        onUpgrade={refreshMarketplaceSource}
      />
      {marketplaceSkillTotal > 0 && (
        <div className="text-[11px] text-text-500">
          SkillHub · {formatDownloads(marketplaceSkillTotal)} {t.skillMarketplaceCountLabel}
        </div>
      )}

      {skillMarketplaceError && (
        <div className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          {skillMarketplaceError}
        </div>
      )}

      <div className="relative">
        <Search
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-500"
        />
        <input
          value={marketplaceSearch}
          onChange={(e) => setMarketplaceSearch(e.target.value)}
          placeholder={t.pluginSearchPlaceholder}
          className="h-9 w-full rounded-md border border-border bg-panel pl-9 pr-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
        />
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setMarketplaceCategory(null)}
          className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
            marketplaceCategory === null
              ? 'border-accent bg-accent/10 text-accent'
              : 'border-border bg-control text-text-400 hover:bg-control-hover'
          }`}
        >
          {t.pluginAllCategories}
        </button>
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setMarketplaceCategory(marketplaceCategory === cat ? null : cat)}
            className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
              marketplaceCategory === cat
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-border bg-control text-text-400 hover:bg-control-hover'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {filteredSkills.map((skill) => (
          <SettingsCard
            key={`skill:${skill.slug}`}
            data-settings-marketplace-skill={skill.slug}
            className="p-4"
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-control text-accent">
                <Zap size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="truncate text-sm font-medium text-text-100">{skill.name}</div>
                  <span className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-500">
                    {skill.category}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-5 text-text-400">
                  {skill.description}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-text-500">
                  <span>{skill.author || 'SkillHub'}</span>
                  <span className="flex items-center gap-0.5">
                    <Download size={10} />
                    {formatDownloads(skill.downloads)}
                  </span>
                  <span className="flex items-center gap-0.5">
                    <Star size={10} className="text-warning" />
                    {skill.stars}
                  </span>
                  <span>v{skill.version}</span>
                </div>
              </div>
            </div>
            <div className="mt-3 flex justify-end">
              {skill.installed ? (
                <span className="rounded-md border border-success/30 bg-success/10 px-3 py-1.5 text-xs text-success">
                  {t.pluginInstalled}
                </span>
              ) : (
                <button
                  type="button"
                  data-settings-install-marketplace-skill={skill.slug}
                  onClick={() => void installSkillFromMarketplace(skill)}
                  disabled={installingMarketplaceSkill === skill.slug}
                  className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:cursor-wait disabled:opacity-60"
                >
                  {installingMarketplaceSkill === skill.slug
                    ? (t.skillMarketplaceInstalling ?? t.pluginInstall)
                    : t.pluginInstall}
                </button>
              )}
            </div>
          </SettingsCard>
        ))}
        {filtered.map((plugin) => (
          <SettingsCard key={`plugin:${plugin.id}`} className="p-4">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-control text-text-400">
                <McpBrandIcon {...plugin} size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="truncate text-sm font-medium text-text-100">{plugin.name}</div>
                  <span className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-500">
                    {plugin.category}
                  </span>
                  <PolicyBadge policy={plugin.installation} t={t} />
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-5 text-text-400">
                  {plugin.description}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-text-500">
                  <span>{plugin.sourceName || plugin.author}</span>
                  {plugin.downloads > 0 && (
                    <span className="flex items-center gap-0.5">
                      <Download size={10} />
                      {formatDownloads(plugin.downloads)}
                    </span>
                  )}
                  {plugin.rating > 0 && (
                    <span className="flex items-center gap-0.5">
                      <Star size={10} className="text-warning" />
                      {plugin.rating.toFixed(1)}
                    </span>
                  )}
                  <span>v{plugin.version}</span>
                </div>
              </div>
            </div>
            <div className="mt-3 flex justify-end">
              {plugin.installed ? (
                <span className="rounded-md border border-success/30 bg-success/10 px-3 py-1.5 text-xs text-success">
                  {t.pluginInstalled}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void installFromMarketplace(plugin.id)}
                  disabled={plugin.installation === 'NOT_AVAILABLE'}
                  className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
                >
                  {t.pluginInstall}
                </button>
              )}
            </div>
          </SettingsCard>
        ))}
      </div>

      {filtered.length === 0 && filteredSkills.length === 0 && (
        <div className="rounded-md border border-border-subtle bg-control/70 px-3 py-6 text-center text-xs text-text-500">
          {t.pluginMarketplaceEmpty ?? t.pluginSearchPlaceholder}
        </div>
      )}
    </SettingsSection>
  );
}

function pluginErrorGuidance(error: string, zh: boolean) {
  if (/timeout|timed out|ECONN|ENOTFOUND|network|fetch|offline|\b50[234]\b/i.test(error)) {
    return zh
      ? '暂时无法连接插件服务，请检查网络后重试。'
      : 'Could not reach the plugin service. Check your connection and try again.';
  }
  if (/manifest|invalid (?:package|plugin)|json/i.test(error)) {
    return zh
      ? '插件配置文件有误或缺失，请检查插件包后重试。'
      : 'The plugin configuration is missing or invalid. Check the package and try again.';
  }
  if (/permission|forbidden|unauthorized|EACCES/i.test(error)) {
    return zh
      ? '权限不足，请检查插件来源或文件权限。'
      : 'Access was denied. Check the plugin source or file permissions.';
  }
  if (/install|package|archive/i.test(error)) {
    return zh
      ? '插件安装未完成，请检查插件包或来源。'
      : 'Installation could not finish. Check the plugin package or source.';
  }
  return zh
    ? '插件暂时无法完成请求，请重试。'
    : 'The plugin could not complete the request. Please try again.';
}

export function PluginManagementSection({
  t,
  plugins,
  pluginCapabilities,
  pluginError,
  isDesktopBridgeMissing = false,
  dismissPluginError,
  retryPluginError,
  isPluginFormOpen,
  setIsPluginFormOpen,
  pluginForm,
  setPluginForm,
  addLocalPlugin,
  selectAndInstallLocalPackage,
  setPluginEnabled,
  removePlugin,
  marketplacePlugins,
  marketplaceSkills,
  marketplaceSkillTotal,
  skillMarketplaceError,
  installingMarketplaceSkill,
  marketplaceSearch,
  setMarketplaceSearch,
  marketplaceCategory,
  setMarketplaceCategory,
  refreshMarketplace,
  marketplaceSources,
  addMarketplaceSource,
  removeMarketplaceSource,
  refreshMarketplaceSource,
  pluginDetails,
  pluginDetailsLoading,
  pluginDetailsError,
  openPluginDetails,
  closePluginDetails,
  installFromMarketplace,
  installSkillFromMarketplace,
  builtinPlugins,
  builtinInstalling,
  setBuiltinEnabled,
  installOrUpdateBuiltin,
  uninstallBuiltin,
}: PluginManagementSectionProps) {
  const zh = /[\u3400-\u9fff]/u.test(t.pluginNoDesktop ?? '');
  const [activeTab, setActiveTab] = useState<'installed' | 'marketplace'>('installed');
  const visibleBuiltins = builtinPlugins.filter((plugin) =>
    activeTab === 'installed' ? plugin.installed : !plugin.installed
  );
  // Local packages remain installed while disabled. Bundled references enter the
  // registry automatically, so only enabled references belong to the active list.
  const visiblePlugins = plugins.filter((plugin) => {
    const installed = plugin.source === 'local' || plugin.enabled;
    return activeTab === 'installed' ? installed : !installed;
  });

  const isPluginInventoryVisible =
    activeTab === 'installed' || visibleBuiltins.length > 0 || visiblePlugins.length > 0;

  useEffect(() => {
    if (activeTab === 'marketplace') {
      void refreshMarketplace(false);
    }
  }, [activeTab, refreshMarketplace]);

  return (
    <SettingsSection
      title={t.plugins}
      subtitle={t.pluginsDesc}
      actions={
        activeTab === 'installed' ? (
          <button
            type="button"
            onClick={() => setIsPluginFormOpen((value) => !value)}
            className="h-8 shrink-0 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover"
          >
            {t.pluginAdd}
          </button>
        ) : undefined
      }
    >
      <div className="flex gap-1 rounded-lg border border-border bg-control p-1">
        <button
          type="button"
          onClick={() => setActiveTab('installed')}
          className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            activeTab === 'installed'
              ? 'bg-panel text-text-100 shadow-sm'
              : 'text-text-400 hover:text-text-200'
          }`}
        >
          {t.pluginTabInstalled}
        </button>
        <button
          type="button"
          onClick={() => {
            closePluginDetails();
            setActiveTab('marketplace');
          }}
          className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            activeTab === 'marketplace'
              ? 'bg-panel text-text-100 shadow-sm'
              : 'text-text-400 hover:text-text-200'
          }`}
        >
          {t.pluginTabMarketplace}
        </button>
      </div>

      {isDesktopBridgeMissing ? (
        <DesktopOnlyNotice
          title={t.desktopOnly ?? 'Desktop only'}
          description={t.pluginNoDesktop}
        />
      ) : pluginError ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-control px-3 py-2 text-xs text-text-300">
          <p role="alert" className="flex-1">
            {pluginErrorGuidance(pluginError, zh)}
          </p>
          <button
            type="button"
            className="rounded px-2 py-1 text-accent hover:bg-control-hover"
            onClick={() => void retryPluginError?.()}
          >
            {zh ? '重试' : 'Retry'}
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-control-hover"
            onClick={dismissPluginError}
          >
            {zh ? '关闭' : 'Dismiss'}
          </button>
        </div>
      ) : null}

      {pluginDetails || pluginDetailsLoading || pluginDetailsError ? (
        <PluginDetailsView
          t={t}
          details={pluginDetails}
          loading={pluginDetailsLoading}
          error={pluginDetailsError}
          registeredLabels={pluginCapabilities
            .filter((capability) => capability.pluginId === pluginDetails?.id)
            .map((capability) => `${capability.kind}:${capability.name}`)}
          isExternalMcp={
            builtinPlugins.find((bp) => bp.id === pluginDetails?.id)?.kind === 'external-mcp'
          }
          onClose={closePluginDetails}
        />
      ) : null}

      {isPluginInventoryVisible &&
        !pluginDetails &&
        !pluginDetailsLoading &&
        !pluginDetailsError && (
          <>
            {/* Built-in plugins */}
            {visibleBuiltins.length > 0 &&
              (() => {
                const descKey: Record<string, string> = {
                  'cua-driver': 'builtinDescCuaDriver',
                  'playwright-browser': 'builtinDescPlaywright',
                  superpowers: 'builtinDescSuperpowers',
                  visualize: 'builtinDescVisualize',
                  chrome: 'builtinDescChrome',
                  browser: 'builtinDescBrowser',
                  excalidraw: 'builtinDescExcalidraw',
                  'github-code-review': 'builtinDescGithubCodeReview',
                };
                return (
                  <SettingsSection title={t.builtinSection}>
                    <div className="grid gap-2">
                      {visibleBuiltins.map((bp) => (
                        <SettingsCard key={bp.id} className="flex items-center gap-3 p-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-control">
                            <McpBrandIcon {...bp} size={18} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-text-100">
                                {bp.name}
                              </span>
                              <span className="rounded-full border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                                {bp.kind === 'skills-package'
                                  ? t.builtinTypeSkills
                                  : t.builtinTypeTool}
                              </span>
                              <BuiltinRuntimeBadge plugin={bp} t={t} />
                              {bp.version && (
                                <span className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-500">
                                  v{bp.version}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-xs text-text-400">
                              {(descKey[bp.id] && t[descKey[bp.id]]) || bp.description}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {bp.repository && (
                              <a
                                href={bp.repository}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex h-7 w-7 items-center justify-center rounded-md border border-border text-text-400 hover:bg-control-hover hover:text-text-200"
                                title={t.builtinGitHub}
                              >
                                <ExternalLink size={12} />
                              </a>
                            )}
                            {bp.installable && !bp.installed && (
                              <button
                                type="button"
                                onClick={() => void installOrUpdateBuiltin(bp.id)}
                                disabled={builtinInstalling === bp.id}
                                className="h-7 rounded-md bg-accent px-2.5 text-[11px] text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                              >
                                {builtinInstalling === bp.id
                                  ? t.builtinInstalling
                                  : t.builtinInstall}
                              </button>
                            )}
                            {bp.installable && bp.installed && bp.updateAvailable === true && (
                              <button
                                type="button"
                                onClick={() => void installOrUpdateBuiltin(bp.id)}
                                disabled={builtinInstalling === bp.id}
                                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-text-300 hover:bg-control-hover disabled:opacity-40"
                                title={t.builtinUpdate}
                              >
                                <RefreshCw size={10} />
                                {t.builtinUpdate}
                              </button>
                            )}
                            {bp.canUninstall && bp.installed && (
                              <button
                                type="button"
                                disabled={builtinInstalling === bp.id}
                                onClick={() => void uninstallBuiltin(bp.id)}
                                className="h-7 rounded-md border border-border px-2 text-[11px] text-text-300 hover:bg-control-hover disabled:opacity-40"
                              >
                                {t.pluginRemove}
                              </button>
                            )}
                            {bp.installed && (
                              <Toggle
                                checked={bp.enabled}
                                disabled={builtinInstalling === bp.id}
                                onChange={(checked) => void setBuiltinEnabled(bp.id, checked)}
                              />
                            )}
                          </div>
                        </SettingsCard>
                      ))}
                    </div>
                  </SettingsSection>
                );
              })()}

            {activeTab === 'installed' && isPluginFormOpen && (
              <SettingsCard className="bg-control p-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="space-y-1.5 text-xs text-text-400 md:col-span-2">
                    <span>{t.pluginPath}</span>
                    <input
                      value={pluginForm.path}
                      onChange={(event) =>
                        setPluginForm((current) => ({ ...current, path: event.target.value }))
                      }
                      placeholder={t.pluginPathPlaceholder}
                      className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                    />
                  </label>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  {selectAndInstallLocalPackage ? (
                    <button
                      type="button"
                      onClick={() => void selectAndInstallLocalPackage()}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
                    >
                      <FolderOpen size={14} aria-hidden="true" />
                      {t.pluginBrowse ?? (t.pluginCancel === '取消' ? '浏览…' : 'Browse…')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setIsPluginFormOpen(false)}
                    className="h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
                  >
                    {t.pluginCancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => void addLocalPlugin()}
                    disabled={!pluginForm.path.trim()}
                    className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
                  >
                    {t.pluginSave}
                  </button>
                </div>
              </SettingsCard>
            )}

            <div className="grid gap-3">
              {visiblePlugins.map((plugin) => {
                const registeredCapabilities = pluginCapabilities.filter(
                  (capability) => capability.pluginId === plugin.id
                );
                const registeredLabels = registeredCapabilities.map(
                  (capability) => `${capability.kind}:${capability.name}`
                );

                return (
                  <SettingsCard key={plugin.id} className="p-4">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-control text-text-400">
                        <McpBrandIcon {...plugin} size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="truncate text-sm font-medium text-text-100">
                            {plugin.name}
                          </div>
                          <button
                            type="button"
                            data-plugin-details-trigger={plugin.id}
                            onClick={() => void openPluginDetails(plugin.id)}
                            className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
                          >
                            {t.pluginDetailsAction}
                          </button>
                          <span className="rounded-full border border-border bg-control px-1.5 py-0.5 text-[10px] text-text-500">
                            {plugin.source === 'local' ? t.pluginLocal : t.pluginReference}
                          </span>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] ${
                              plugin.status === 'available'
                                ? 'border-success/30 bg-success/10 text-success'
                                : 'border-warning/30 bg-warning/10 text-warning'
                            }`}
                          >
                            {plugin.status === 'available' ? t.pluginAvailable : t.pluginMissing}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-5 text-text-400">{plugin.description}</p>
                        {plugin.path && (
                          <div className="mt-2 truncate rounded-md bg-control px-2 py-1.5 font-mono text-[11px] text-text-400">
                            {plugin.path}
                          </div>
                        )}
                        <details className="mt-3 rounded-md border border-border-subtle bg-control/70 px-3 py-2">
                          <summary className="cursor-pointer text-xs font-medium text-text-300">
                            {t.pluginManifest}
                          </summary>
                          {plugin.manifest ? (
                            <div className="mt-3 grid gap-3">
                              <div className="grid gap-2 text-[11px] text-text-500 sm:grid-cols-2">
                                <div>
                                  {plugin.manifest.name || plugin.name}
                                  {plugin.manifest.version ? ` · ${plugin.manifest.version}` : ''}
                                </div>
                                <div>{plugin.version || plugin.source}</div>
                              </div>
                              <SummaryPills
                                label={t.pluginPermissions}
                                items={plugin.manifest.permissions}
                              />
                              <SummaryPills label={t.pluginTools} items={plugin.manifest.tools} />
                              <SummaryPills
                                label={t.pluginSkills}
                                items={plugin.manifest.skills.map((s) => s.name)}
                              />
                              {plugin.enabled ? (
                                registeredLabels.length > 0 ? (
                                  <SummaryPills
                                    label={t.pluginRegistryCapabilities}
                                    items={registeredLabels}
                                  />
                                ) : (
                                  <div className="rounded-md border border-border-subtle bg-panel/70 px-2 py-1.5 text-xs leading-5 text-text-500">
                                    {t.pluginRegistryEmpty}
                                  </div>
                                )
                              ) : null}
                            </div>
                          ) : (
                            <div className="mt-2 text-xs leading-5 text-text-500">
                              {plugin.error?.message || t.pluginManifestMissing}
                            </div>
                          )}
                        </details>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="text-right text-[11px] text-text-500">
                          {plugin.enabled ? t.pluginEnabled : t.pluginDisabled}
                        </div>
                        <Toggle
                          checked={plugin.enabled}
                          onChange={(checked) => void setPluginEnabled(plugin.id, checked)}
                        />
                        {plugin.source === 'local' && (
                          <button
                            type="button"
                            onClick={() => void removePlugin(plugin.id)}
                            className="h-8 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                          >
                            {t.pluginRemove}
                          </button>
                        )}
                      </div>
                    </div>
                  </SettingsCard>
                );
              })}
            </div>
            {activeTab === 'installed' && !visibleBuiltins.length && !visiblePlugins.length ? (
              <p className="py-6 text-center text-xs text-text-500">{t.pluginsEmpty}</p>
            ) : null}
          </>
        )}

      {activeTab === 'marketplace' &&
        !pluginDetails &&
        !pluginDetailsLoading &&
        !pluginDetailsError && (
          <MarketplaceTab
            t={t}
            marketplaceSources={marketplaceSources}
            addMarketplaceSource={addMarketplaceSource}
            removeMarketplaceSource={removeMarketplaceSource}
            refreshMarketplaceSource={refreshMarketplaceSource}
            marketplacePlugins={marketplacePlugins}
            marketplaceSkills={marketplaceSkills}
            marketplaceSkillTotal={marketplaceSkillTotal}
            skillMarketplaceError={skillMarketplaceError}
            installingMarketplaceSkill={installingMarketplaceSkill}
            marketplaceSearch={marketplaceSearch}
            setMarketplaceSearch={setMarketplaceSearch}
            marketplaceCategory={marketplaceCategory}
            setMarketplaceCategory={setMarketplaceCategory}
            installFromMarketplace={installFromMarketplace}
            installSkillFromMarketplace={installSkillFromMarketplace}
          />
        )}
    </SettingsSection>
  );
}
