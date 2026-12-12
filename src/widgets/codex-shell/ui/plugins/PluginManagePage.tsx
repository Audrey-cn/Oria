/**
 * PluginManagePage — Codex-aligned Plugins manage page with tab navigation.
 * Extracted from SkillsAndPluginsHub.tsx (CodexPluginsManagePage).
 */

import { ExternalLink, Package, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { MarketplaceSource } from '../../../../features/plugin-management';
import {
  isCodexConnectorManageRow,
  type CodexConnectorManageRow,
  type CodexManageRow,
} from './plugin-page-types';
import {
  CreateDropdown,
  EmptyPanel,
  ICON_BUTTON_CLASSES,
  IconTile,
  PAGE_BUTTON_CLASSES,
  PageHeader,
  PluginLogo,
  SearchBox,
  getPluginPanelCopy,
  pluginActionLabel,
  pluginCommonLabel,
} from './shared';

export type ManageTab = 'plugins' | 'apps' | 'mcps' | 'marketplace';

interface ManageTabItem {
  id: ManageTab;
  label: string;
  count: number;
}

export interface PluginManagePageProps {
  rows: CodexManageRow[];
  manageTabs: ManageTabItem[];
  activeManageTab: ManageTab;
  onManageTabChange: (tab: ManageTab) => void;
  manageQuery: string;
  onManageQueryChange: (value: string) => void;
  marketplaceSources?: MarketplaceSource[];
  onMarketplaceCategoryChange?: (id: string) => void;
  onSelectRow: (row: PluginManagePageProps['rows'][number]) => void;
  onBack: () => void;
  onCreatePlugin: () => void;
  onCreateSkill?: () => void;
  onClose: () => void;
  onAddMarketplace?: () => void;
  onRefreshMarketplace?: (marketplace: MarketplaceSource) => void;
  onRemoveMarketplace?: (marketplace: MarketplaceSource) => void;
  onRowAction: (row: PluginManagePageProps['rows'][number]) => void;
  language?: string;
  /** Live MCP server manager rendered at the top of the MCP tab (primary entry). */
  mcpManagerSlot?: ReactNode;
}

export function PluginManagePage({
  rows,
  manageTabs,
  activeManageTab,
  onManageTabChange,
  manageQuery,
  onManageQueryChange,
  marketplaceSources = [],
  onMarketplaceCategoryChange,
  onSelectRow,
  onBack,
  onCreatePlugin,
  onCreateSkill,
  onClose,
  onAddMarketplace,
  onRefreshMarketplace,
  onRemoveMarketplace,
  onRowAction,
  language = 'en',
  mcpManagerSlot,
}: PluginManagePageProps) {
  const copy = getPluginPanelCopy(language);
  const isZh = language.toLowerCase().startsWith('zh');
  const tabLabel = (tabId: ManageTab) => {
    if (tabId === 'plugins') return copy.plugins;
    if (tabId === 'apps') return copy.apps;
    if (tabId === 'mcps') return copy.mcps;
    return copy.marketplace;
  };
  const activeTabLabel = tabLabel(activeManageTab);
  const activeSearchLabel = isZh ? activeTabLabel : activeTabLabel.toLowerCase();
  const hasActiveFilters = manageQuery.trim().length > 0;
  const normalizedMarketplaceQuery = manageQuery.trim().toLowerCase();
  const visibleMarketplaceSources = marketplaceSources.filter((marketplace) => {
    if (!normalizedMarketplaceQuery) return true;
    return [marketplace.name, marketplace.kind, marketplace.error?.message].some((part) =>
      part?.toLowerCase().includes(normalizedMarketplaceQuery)
    );
  });
  const isMarketplaceTab = activeManageTab === 'marketplace';
  const connectorStatusLabel = (row: CodexConnectorManageRow) => {
    if (!isZh) return row.statusLabel;
    const labels = {
      disabled: '已停用',
      'needs-setup': '需要设置',
      connecting: '正在连接',
      discovering: '正在发现工具',
      ready: '已就绪',
      degraded: '功能降级',
      error: '暂不可用',
    } as const;
    return labels[row.status];
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PageHeader
        title={copy.plugins}
        onBack={onBack}
        onClose={onClose}
        labels={{ back: copy.back, backToChat: copy.backToChat }}
        actions={
          <CreateDropdown
            onCreatePlugin={onCreatePlugin}
            onCreateSkill={onCreateSkill}
            labels={{
              create: copy.addPlugin,
              createPlugin: copy.createPlugin,
              createSkill: copy.createSkill,
            }}
          />
        }
      />
      <main className="min-h-0 flex-1 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable]">
        <div className="mx-auto flex w-full max-w-[920px] flex-col gap-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <h2 data-codex-manage-title className="text-[24px] font-light leading-8 text-text-100">
              {copy.managePlugins}
            </h2>
            <p className="max-w-xl text-[14px] leading-5 text-text-500">
              {copy.managePluginsDescription}
            </p>
          </div>

          <div className="flex justify-center">
            <div
              data-codex-manage-tabs
              className="inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border-subtle bg-bg-100 p-0.5 shadow-control scrollbar-hide"
            >
              {manageTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-codex-manage-tab={tab.id}
                  aria-current={tab.id === activeManageTab ? 'page' : undefined}
                  onClick={() => onManageTabChange(tab.id)}
                  className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-[14px] font-medium transition-colors ${
                    tab.id === activeManageTab
                      ? 'bg-control-active text-text-100 shadow-control'
                      : 'text-text-400 hover:bg-control-hover hover:text-text-100'
                  }`}
                >
                  <span>{tabLabel(tab.id)}</span>
                  <span className="text-text-500">{tab.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div
            data-codex-manage-controls
            className="flex w-full flex-col gap-2 rounded-lg border border-border-subtle bg-bg-100 p-2 shadow-control md:flex-row md:items-center md:justify-between"
          >
            <SearchBox
              value={manageQuery}
              onChange={onManageQueryChange}
              placeholder={copy.search(activeSearchLabel)}
            />
            <div className="flex flex-wrap items-center gap-2">
              {isMarketplaceTab && (
                <button
                  type="button"
                  data-codex-add-marketplace
                  onClick={onAddMarketplace}
                  className={PAGE_BUTTON_CLASSES}
                >
                  <Plus size={16} />
                  <span>{copy.addMore}</span>
                </button>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  data-codex-manage-clear-filters
                  onClick={() => {
                    onManageQueryChange('');
                    onMarketplaceCategoryChange?.('all');
                  }}
                  className={PAGE_BUTTON_CLASSES}
                >
                  <span>{copy.clear}</span>
                </button>
              )}
            </div>
          </div>

          {isMarketplaceTab && visibleMarketplaceSources.length > 0 && (
            <section data-codex-marketplace-controls className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-text-100">{copy.marketplaces}</h3>
              <div className="overflow-hidden rounded-lg border border-border-subtle bg-bg-100">
                {visibleMarketplaceSources.map((marketplace) => {
                  const canRefresh =
                    marketplace.canRemove ||
                    marketplace.kind === 'git' ||
                    marketplace.kind === 'local';
                  return (
                    <div
                      key={marketplace.id}
                      data-codex-marketplace-source-row
                      data-codex-marketplace-source-kind={marketplace.kind ?? 'unknown'}
                      className="flex w-full min-w-0 items-center gap-3 border-b border-border-subtle px-4 py-3 last:border-b-0"
                    >
                      <IconTile tone="accent">
                        <Package size={16} />
                      </IconTile>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="truncate text-sm font-medium text-text-100">
                            {marketplace.name}
                          </div>
                          <span className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
                            {marketplace.pluginCount} {copy.plugins}
                          </span>
                          {marketplace.canUpgrade && (
                            <span className="shrink-0 rounded border border-warning/25 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                              {copy.updateAvailable}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-text-500">
                          {marketplace.kind ?? 'marketplace'}
                        </p>
                        {marketplace.error && (
                          <p className="mt-0.5 truncate text-xs text-danger">
                            {marketplace.error.message}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        data-codex-refresh-marketplace
                        disabled={!canRefresh}
                        onClick={() => onRefreshMarketplace?.(marketplace)}
                        className={PAGE_BUTTON_CLASSES}
                      >
                        <RefreshCw size={16} />
                        <span>{marketplace.canUpgrade ? copy.update : copy.refresh}</span>
                      </button>
                      <button
                        type="button"
                        data-codex-remove-marketplace
                        disabled={!marketplace.canRemove}
                        onClick={() => onRemoveMarketplace?.(marketplace)}
                        className={ICON_BUTTON_CLASSES}
                        aria-label={`${copy.remove} ${marketplace.name}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {activeManageTab === 'mcps' && mcpManagerSlot && (
            <section
              data-codex-mcp-manager
              className="rounded-lg border border-border-subtle bg-bg-100 p-4"
            >
              {mcpManagerSlot}
            </section>
          )}

          {!isMarketplaceTab && (activeManageTab !== 'mcps' || rows.length > 0) && (
            <div className="rounded-lg border border-border-subtle bg-bg-100">
              {activeManageTab === 'mcps' && rows.length > 0 && (
                <div className="border-b border-border-subtle px-4 py-2 text-xs font-medium text-text-400">
                  {copy.fromPlugins}
                </div>
              )}
              {rows.length > 0 ? (
                rows.map((row) => {
                  if (isCodexConnectorManageRow(row)) {
                    return (
                      <div
                        key={row.id}
                        data-codex-manage-row-kind={row.kind}
                        data-connector-snapshot-status={row.status}
                        className="flex w-full min-w-0 items-center gap-3 border-b border-border-subtle px-4 py-3 text-left last:border-b-0"
                      >
                        <IconTile tone="accent">
                          <PluginLogo icon={row.icon} small />
                        </IconTile>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <div className="truncate text-sm font-medium text-text-100">
                              {row.title}
                            </div>
                            <span className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
                              {pluginCommonLabel(row.category, copy)}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs text-text-500">
                            {connectorStatusLabel(row)}
                            {row.kind === 'mcp' &&
                            row.status === 'ready' &&
                            row.toolCount !== undefined
                              ? ` · ${row.toolCount} ${
                                  isZh ? '个工具' : row.toolCount === 1 ? 'tool' : 'tools'
                                }`
                              : ''}
                          </p>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={row.id}
                      data-codex-manage-row-kind={row.kind}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectRow(row)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') onSelectRow(row);
                      }}
                      className="flex w-full min-w-0 items-center gap-3 border-b border-border-subtle px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-control-hover"
                    >
                      <IconTile tone={row.installed ? 'neutral' : 'accent'}>
                        <PluginLogo icon={row.icon} small />
                      </IconTile>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="truncate text-sm font-medium text-text-100">
                            {row.title}
                          </div>
                          <span className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
                            {pluginCommonLabel(row.category, copy)}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-text-500">{row.description}</p>
                      </div>
                      <button
                        type="button"
                        data-codex-manage-row-action={row.actionLabel}
                        onClick={(event) => {
                          event.stopPropagation();
                          onRowAction(row);
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                        className={PAGE_BUTTON_CLASSES}
                      >
                        {row.actionLabel === 'Remove' ? (
                          <Trash2 size={16} />
                        ) : row.actionLabel === 'Open' ? (
                          <ExternalLink size={16} />
                        ) : (
                          <Plus size={16} />
                        )}
                        <span>{pluginActionLabel(row.actionLabel, copy)}</span>
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="p-4">
                  <EmptyPanel
                    icon={<Package size={28} />}
                    title={
                      hasActiveFilters
                        ? copy.noItemsMatch(activeSearchLabel)
                        : copy.noItemsFound(activeSearchLabel)
                    }
                    description={
                      hasActiveFilters ? copy.tryClearingSearch : copy.connectedPluginsAppear
                    }
                    action={
                      hasActiveFilters
                        ? {
                            label: copy.clearFilters,
                            onClick: () => {
                              onManageQueryChange('');
                              onMarketplaceCategoryChange?.('all');
                            },
                          }
                        : undefined
                    }
                  />
                </div>
              )}
            </div>
          )}

          {isMarketplaceTab && visibleMarketplaceSources.length === 0 && (
            <div className="rounded-lg border border-border-subtle bg-bg-100 p-4">
              <EmptyPanel
                icon={<Package size={28} />}
                title={
                  hasActiveFilters
                    ? copy.noItemsMatch(activeSearchLabel)
                    : copy.noItemsFound(activeSearchLabel)
                }
                description={
                  hasActiveFilters ? copy.tryClearingSearch : copy.connectedPluginsAppear
                }
                action={
                  hasActiveFilters
                    ? {
                        label: copy.clearFilters,
                        onClick: () => {
                          onManageQueryChange('');
                          onMarketplaceCategoryChange?.('all');
                        },
                      }
                    : onAddMarketplace
                      ? { label: copy.addMarketplace, onClick: onAddMarketplace }
                      : undefined
                }
              />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
