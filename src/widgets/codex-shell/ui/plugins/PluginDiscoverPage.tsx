/**
 * PluginDiscoverPage — Codex-aligned Plugins discover/browse page.
 * Extracted from SkillsAndPluginsHub.tsx (CodexPluginsPage).
 */

import { useState, type DragEvent } from 'react';
import { Package } from 'lucide-react';
import type { CodexPluginCardView, PluginCatalogState } from './plugin-page-types';
import type { PluginSourceErrors } from '../../../../features/plugin-management';
import {
  buildCodexBrowseCategoryOptions,
  filterCodexBrowseCards,
  resolvePluginToggleAction,
} from './plugin-page-presenters';
import {
  BrowseCategoryDropdown,
  CODEX_TOP_BUTTON_CLASSES,
  CreateDropdown,
  EmptyPanel,
  PAGE_CONTAINER_CLASSES,
  PAGE_MAIN_CLASSES,
  SearchBox,
} from './shared';
import { CapabilityCenterTabs, type CapabilityCenterTab } from './CapabilityCenterTabs';

export type PluginMenuAction =
  | 'Try it now'
  | 'Share'
  | 'Copy link'
  | 'Edit'
  | 'Disable'
  | 'Enable'
  | 'Uninstall'
  | 'GitHub'
  | 'Install'
  | 'Update'
  | 'Repair'
  | 'Repair integration'
  | 'Install managed'
  | 'Grant permissions'
  | 'Diagnose permissions';

export interface PluginDiscoverPageProps {
  query: string;
  cards: CodexPluginCardView[];
  error?: string;
  errors?: PluginSourceErrors;
  installingPluginId: string | null;
  onQueryChange: (value: string) => void;
  onOpenSkills: () => void;
  onOpenMcp: () => void;
  onOpenAutomations: () => void;
  onManage: () => void;
  onCreatePlugin: () => void;
  onAddLocalPlugin: () => void;
  onInstallLocalPluginPath: (path: string) => void;
  onPluginAction: (
    action: PluginMenuAction,
    plugin: { id: string; title: string; description?: string; enabled?: boolean }
  ) => void;
  onSelectCard: (card: CodexPluginCardView) => void;
  onInstall: (pluginId: string) => void;
  onClose: () => void;
  browseCategoryId: string;
  onBrowseCategoryChange: (id: string) => void;
  language?: string;
  /** R2 of Codex `hasUnreadActivity` dot (contract §2.2), forwarded to the tabs. */
  automationsUnreadActivity?: boolean;
}

export function PluginDiscoverPage({
  query,
  cards,
  error,
  errors,
  installingPluginId,
  onQueryChange,
  onOpenSkills,
  onOpenMcp,
  onOpenAutomations,
  onManage,
  onCreatePlugin,
  onAddLocalPlugin,
  onInstallLocalPluginPath,
  onPluginAction,
  onSelectCard,
  onInstall,
  browseCategoryId,
  onBrowseCategoryChange,
  language = 'en',
  automationsUnreadActivity = false,
}: PluginDiscoverPageProps) {
  const [isDraggingLocalPlugin, setIsDraggingLocalPlugin] = useState(false);
  const copy = pluginDiscoverCopy(language);
  const categoryOptions = buildCodexBrowseCategoryOptions(cards);
  const visibleCards = filterCodexBrowseCards(cards, { categoryId: browseCategoryId });
  const localizedCategoryOptions = categoryOptions.map((option) =>
    option.id === 'all' ? { ...option, label: copy.all } : option
  );
  const selectedCategory = localizedCategoryOptions.find(
    (option) => option.id === browseCategoryId
  );
  const hasEmptyFilters = query.trim().length > 0 || browseCategoryId !== 'all';
  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDraggingLocalPlugin(false);
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const filePath = window.electronAPI?.plugins?.getPathForFile?.(file);
    if (filePath) onInstallLocalPluginPath(filePath);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header
        data-codex-plugin-page-header
        className="draggable flex h-12 shrink-0 items-center justify-between px-5"
      >
        <CapabilityCenterTabs
          activeTab="plugins"
          language={language}
          automationsUnreadActivity={automationsUnreadActivity}
          onOpen={(tab: CapabilityCenterTab) => {
            if (tab === 'skills') onOpenSkills();
            if (tab === 'mcp') onOpenMcp();
            if (tab === 'automations') onOpenAutomations();
          }}
        />
        <div className="no-drag flex items-center gap-2">
          <button
            type="button"
            data-codex-manage-plugins
            onClick={onManage}
            className={CODEX_TOP_BUTTON_CLASSES}
          >
            {copy.manage}
          </button>
          <CreateDropdown
            tone="secondary"
            onCreatePlugin={onCreatePlugin}
            onAddLocalPlugin={onAddLocalPlugin}
            labels={{
              create: copy.addPlugin,
              createPlugin: copy.createPlugin,
              createSkill: copy.createSkill,
              addLocalPlugin: copy.addLocalPlugin,
            }}
          />
        </div>
      </header>

      <main
        data-codex-plugin-dropzone
        onDragEnter={(event) => {
          event.preventDefault();
          setIsDraggingLocalPlugin(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setIsDraggingLocalPlugin(true);
        }}
        onDragLeave={(event) => {
          const relatedTarget = event.relatedTarget;
          if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
          setIsDraggingLocalPlugin(false);
        }}
        onDrop={handleDrop}
        className={`relative ${PAGE_MAIN_CLASSES}`}
      >
        {isDraggingLocalPlugin && (
          <div className="pointer-events-none absolute left-1/2 top-28 z-20 w-[min(620px,calc(100%-48px))] -translate-x-1/2 rounded-2xl border border-dashed border-accent bg-bg-100/95 px-5 py-4 text-center text-sm font-medium text-text-100 shadow-modal backdrop-blur">
            {copy.dropLocalPlugin}
          </div>
        )}

        <div className={`plugins-container ${PAGE_CONTAINER_CLASSES}`}>
          <div className="flex justify-center text-center">
            <h2
              data-codex-browse-title
              className="text-[32px] font-normal leading-[1.15] text-text-100"
            >
              {copy.title}
            </h2>
          </div>

          <div
            data-codex-browse-controls
            className="flex w-full flex-col gap-3 md:flex-row md:items-center"
          >
            <SearchBox
              value={query}
              onChange={onQueryChange}
              placeholder={copy.search}
              variant="codex"
              className="min-w-0 flex-1"
            />
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <BrowseCategoryDropdown
                options={localizedCategoryOptions}
                selectedOption={selectedCategory ?? localizedCategoryOptions[0]}
                onSelect={onBrowseCategoryChange}
                variant="codex"
                labels={{ category: copy.category, chooseCategory: copy.chooseCategory }}
              />
            </div>
          </div>

          {Object.entries(errors ?? (error ? { runtime: error } : {})).map(([source, message]) => (
            <div
              key={source}
              data-plugin-error-source={source}
              className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              <span className="font-medium">{pluginErrorSourceLabel(source, language)}:</span>{' '}
              {message}
            </div>
          ))}

          {visibleCards.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {visibleCards.map((card) => {
                const health = card.runtimeHealth;
                const toggleAction = resolvePluginToggleAction(card);
                const approvedReleaseLabel = card.approvedVersion
                  ? card.releaseChannel === 'prerelease'
                    ? copy.approvedPrerelease(card.approvedVersion)
                    : copy.approvedRelease(card.approvedVersion)
                  : null;
                const needsPermissionGrant =
                  card.id === 'builtin:cua-driver' &&
                  card.installed &&
                  (health?.permissionStatus === 'required' ||
                    health?.accessibility === false ||
                    health?.screenRecording === false);
                const needsPermissionDiagnosis =
                  card.id === 'builtin:cua-driver' &&
                  card.installed &&
                  health?.permissionStatus === 'unknown';
                return (
                  <div
                    key={card.id}
                    data-codex-plugin-card={card.id}
                    className="flex items-start gap-3 rounded-lg border border-border bg-panel p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {card.id.startsWith('builtin:') ? (
                          <div className="text-sm font-medium text-text-100">{card.title}</div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            className="text-left text-sm font-medium text-text-100 hover:underline"
                          >
                            {card.title}
                          </button>
                        )}
                        <span
                          data-codex-catalog-state={card.catalogState}
                          data-codex-runtime-health={health?.status}
                          className={`rounded-full border px-1.5 py-0.5 text-[10px] ${catalogStateClasses(
                            card.catalogState
                          )}`}
                        >
                          {catalogStateLabel(card, copy)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-text-400">{card.description}</p>
                      <p className="mt-1 text-[11px] text-text-500">
                        {card.developer} · {card.category}
                      </p>
                      {card.updatePolicy === 'application' && (
                        <p
                          data-codex-update-policy="application"
                          className="mt-1 text-[11px] text-text-500"
                        >
                          {copy.updatedWithNewCc}
                        </p>
                      )}
                      {approvedReleaseLabel && (
                        <p
                          data-codex-approved-release={card.releaseChannel ?? 'approved'}
                          className="mt-1 text-[11px] font-medium text-warning"
                        >
                          {approvedReleaseLabel}
                        </p>
                      )}
                      {health &&
                        (health.accessibility !== undefined ||
                          health.screenRecording !== undefined) && (
                          <div
                            data-codex-runtime-permissions
                            className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-text-500"
                          >
                            {health.accessibility !== undefined && (
                              <span>
                                {copy.accessibility}{' '}
                                {health.accessibility
                                  ? copy.permissionReady
                                  : copy.permissionRequired}
                              </span>
                            )}
                            {health.screenRecording !== undefined && (
                              <span>
                                {copy.screenRecording}{' '}
                                {health.screenRecording
                                  ? copy.permissionReady
                                  : copy.permissionRequired}
                              </span>
                            )}
                          </div>
                        )}
                      {health?.message &&
                        (health.status === 'degraded' ||
                          health.status === 'error' ||
                          health.status === 'missing') && (
                          <p
                            data-codex-runtime-message
                            className={`mt-1 text-[11px] leading-4 ${
                              health.status === 'degraded' ? 'text-warning' : 'text-danger'
                            }`}
                          >
                            {health.message}
                          </p>
                        )}
                    </div>
                    {card.installed && (
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        {card.updateAvailable && (
                          <button
                            type="button"
                            data-codex-plugin-update={card.id}
                            onClick={() => onPluginAction('Update', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                          >
                            {installingPluginId === card.id
                              ? copy.installing
                              : card.approvedVersion
                                ? copy.updateToApprovedVersion
                                : copy.update}
                          </button>
                        )}
                        {card.managedInstallAvailable && (
                          <button
                            type="button"
                            data-codex-plugin-install-managed={card.id}
                            onClick={() => onPluginAction('Install managed', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                          >
                            {installingPluginId === card.id ? copy.installing : copy.installManaged}
                          </button>
                        )}
                        {card.repairAvailable && (
                          <button
                            type="button"
                            data-codex-plugin-repair={card.id}
                            onClick={() => onPluginAction('Repair', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md border border-border bg-control px-2.5 text-[11px] font-medium text-text-300 hover:bg-control-hover disabled:opacity-50"
                          >
                            {installingPluginId === card.id ? copy.installing : copy.repair}
                          </button>
                        )}
                        {card.repairIntegrationAvailable && (
                          <button
                            type="button"
                            data-codex-plugin-repair-integration={card.id}
                            onClick={() => onPluginAction('Repair integration', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md border border-border bg-control px-2.5 text-[11px] font-medium text-text-300 hover:bg-control-hover disabled:opacity-50"
                          >
                            {installingPluginId === card.id
                              ? copy.installing
                              : copy.repairIntegration}
                          </button>
                        )}
                        {needsPermissionGrant && (
                          <button
                            type="button"
                            data-codex-plugin-grant-permissions={card.id}
                            onClick={() => onPluginAction('Grant permissions', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md bg-accent px-2.5 text-[11px] font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                          >
                            {copy.grantPermissions}
                          </button>
                        )}
                        {needsPermissionDiagnosis && (
                          <button
                            type="button"
                            data-codex-plugin-diagnose-permissions={card.id}
                            onClick={() => onPluginAction('Diagnose permissions', card)}
                            disabled={installingPluginId === card.id}
                            className="h-7 rounded-md border border-warning/30 bg-warning/10 px-2.5 text-[11px] font-medium text-warning hover:bg-warning/20 disabled:opacity-50"
                          >
                            {copy.diagnosePermissions}
                          </button>
                        )}
                        <button
                          type="button"
                          data-codex-plugin-toggle-action={toggleAction}
                          onClick={() => onPluginAction(toggleAction, card)}
                          className={`h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                            card.enabled
                              ? 'border border-success/30 bg-success/10 text-success hover:bg-success/20'
                              : 'border border-border bg-control text-text-400 hover:bg-control-hover'
                          }`}
                        >
                          {card.enabled ? copy.enabled : copy.disabled}
                        </button>
                        {card.id.startsWith('builtin:') &&
                          card.menuActions.includes('Uninstall') && (
                            <button
                              type="button"
                              data-codex-plugin-uninstall={card.id}
                              onClick={() => onPluginAction('Uninstall', card)}
                              disabled={installingPluginId === card.id}
                              className="h-7 rounded-md border border-danger/25 bg-danger/10 px-2.5 text-[11px] font-medium text-danger hover:bg-danger/20 disabled:opacity-50"
                            >
                              {copy.uninstall}
                            </button>
                          )}
                      </div>
                    )}
                    {!card.installed && card.primaryAction === 'Install' && (
                      <button
                        type="button"
                        data-codex-plugin-install={card.id}
                        onClick={() => onInstall(card.id)}
                        disabled={installingPluginId === card.id}
                        className="h-7 shrink-0 rounded-md bg-accent px-2.5 text-[11px] text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                      >
                        {installingPluginId === card.id ? copy.installing : copy.install}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyPanel
              icon={<Package size={28} />}
              title={hasEmptyFilters ? copy.noFilterMatch : copy.noPlugins}
              description={
                hasEmptyFilters ? copy.noFilterMatchDescription : copy.noPluginsDescription
              }
              action={
                hasEmptyFilters
                  ? {
                      label: copy.clearFilters,
                      onClick: () => {
                        onQueryChange('');
                        onBrowseCategoryChange('all');
                      },
                    }
                  : { label: copy.addLocalPlugin, onClick: onAddLocalPlugin }
              }
            />
          )}
        </div>
      </main>
    </div>
  );
}

type PluginDiscoverCopy = ReturnType<typeof pluginDiscoverCopy>;

function catalogStateClasses(state: PluginCatalogState): string {
  if (state === 'ready' || state === 'connected' || state === 'external') {
    return 'border-success/30 bg-success/10 text-success';
  }
  if (state === 'disabled' || state === 'needs-setup') {
    return 'border-warning/30 bg-warning/10 text-warning';
  }
  if (state === 'offline') {
    return 'border-danger/30 bg-danger/10 text-danger';
  }
  return 'border-border bg-control text-text-500';
}

function catalogStateLabel(card: CodexPluginCardView, copy: PluginDiscoverCopy): string {
  const label = copy.catalog[card.catalogState];
  return card.runtimeHealth &&
    (card.catalogState === 'connected' ||
      card.catalogState === 'ready' ||
      card.catalogState === 'external')
    ? `${label} · ${card.runtimeHealth.toolCount} ${copy.tools}`
    : label;
}

function pluginErrorSourceLabel(source: string, language: string): string {
  const isZh = language.toLowerCase().startsWith('zh');
  const labels: Record<string, [string, string]> = {
    registry: ['已安装插件', 'Installed plugins'],
    builtin: ['内置插件', 'Built-in plugins'],
    marketplace: ['插件市场', 'Marketplace'],
    runtime: ['插件操作', 'Plugin action'],
  };
  const label = labels[source] ?? ['插件', 'Plugins'];
  return isZh ? label[0] : label[1];
}

function pluginDiscoverCopy(language: string) {
  const isZh = language.toLowerCase().startsWith('zh');
  if (isZh) {
    return {
      plugins: '插件',
      skills: '技能',
      manage: '管理',
      create: '新增插件',
      addPlugin: '新增插件',
      createPlugin: '创建插件',
      createSkill: '创建技能',
      addLocalPlugin: '添加本地插件',
      dropLocalPlugin: '松开即可安装本地插件包',
      title: '让 Oria 按你的方式工作',
      search: '搜索插件',
      all: '全部',
      category: '分类',
      chooseCategory: '选择分类',
      featured: '精选',
      tryInChat: '在对话中试用',
      install: '安装',
      installing: '安装中',
      update: '更新',
      updateToApprovedVersion: '更新至审核版本',
      approvedPrerelease: (version: string) => `Oria 已审核预发布版 v${version}`,
      approvedRelease: (version: string) => `Oria 已审核版本 v${version}`,
      repair: '修复',
      repairIntegration: '修复集成',
      updatedWithNewCc: '随 Oria 更新',
      installManaged: '安装托管副本',
      uninstall: '卸载',
      enable: '启用',
      workflowPrompt: '有想固化的工作流吗？',
      noFilterMatch: '没有符合筛选条件的插件',
      noFilterMatchDescription: '尝试清空搜索或选择更宽泛的分类。',
      noPlugins: '暂无插件',
      noPluginsDescription: '已安装插件和插件市场内容会显示在这里。',
      clearFilters: '清除筛选',
      catalog: {
        listing: '可安装',
        installed: '已安装',
        connecting: '连接中',
        connected: '已连接',
        ready: '已就绪',
        external: '已连接（外部配置）',
        disabled: '已停用',
        offline: '离线',
        'needs-setup': '需要设置',
      } satisfies Record<PluginCatalogState, string>,
      enabled: '已启用',
      disabled: '已停用',
      tools: '个工具',
      accessibility: '辅助功能',
      screenRecording: '屏幕录制',
      permissionReady: '已授权',
      permissionRequired: '需要授权',
      grantPermissions: '授予权限',
      diagnosePermissions: '诊断权限',
    };
  }

  return {
    plugins: 'Plugins',
    skills: 'Skills',
    manage: 'Manage',
    create: 'Add plugin',
    addPlugin: 'Add plugin',
    createPlugin: 'Create plugin',
    createSkill: 'Create skill',
    addLocalPlugin: 'Add local plugin',
    dropLocalPlugin: 'Drop to install a local plugin package',
    title: 'Make Oria work your way',
    search: 'Search plugins',
    all: 'All',
    category: 'Category',
    chooseCategory: 'Choose a category',
    featured: 'Featured',
    tryInChat: 'Try in chat',
    install: 'Install',
    installing: 'Installing',
    update: 'Update',
    updateToApprovedVersion: 'Update to approved version',
    approvedPrerelease: (version: string) => `Oria approved pre-release v${version}`,
    approvedRelease: (version: string) => `Oria approved release v${version}`,
    repair: 'Repair',
    repairIntegration: 'Repair integration',
    updatedWithNewCc: 'Updated with Oria',
    installManaged: 'Install managed copy',
    uninstall: 'Uninstall',
    enable: 'Enable',
    workflowPrompt: 'Have a workflow in mind?',
    noFilterMatch: 'No plugins match your filters',
    noFilterMatchDescription: 'Try clearing search or choosing a broader category.',
    noPlugins: 'No plugins found',
    noPluginsDescription: 'Installed and marketplace plugins will appear here.',
    clearFilters: 'Clear filters',
    catalog: {
      listing: 'Available',
      installed: 'Installed',
      connecting: 'Connecting',
      connected: 'Connected',
      ready: 'Ready',
      external: 'Connected (external configuration)',
      disabled: 'Disabled',
      offline: 'Offline',
      'needs-setup': 'Needs setup',
    } satisfies Record<PluginCatalogState, string>,
    enabled: 'Enabled',
    disabled: 'Disabled',
    tools: 'tools',
    accessibility: 'Accessibility',
    screenRecording: 'Screen Recording',
    permissionReady: 'ready',
    permissionRequired: 'required',
    grantPermissions: 'Grant permissions',
    diagnosePermissions: 'Diagnose permissions',
  };
}
