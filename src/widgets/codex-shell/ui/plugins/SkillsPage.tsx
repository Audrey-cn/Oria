/**
 * SkillsPage — 1:1 Codex-aligned Skills page.
 * Layout matches Codex desktop: title → search → tab switch → grouped skill cards → dropzone.
 * Top bar: plugins/skills tabs + manage + create dropdown + more menu (with refresh).
 *
 * Data logic: useSkillsData.ts
 * Sub-components: skills/SkillsMoreMenu, skills/SkillsInstalledTab, skills/SkillsMarketplaceTab
 * Card components: SkillCard.tsx; shared primitives: skill-card-utils.tsx.
 */

import { Upload } from 'lucide-react';
import { CreateDropdown, PAGE_CONTAINER_CLASSES, PAGE_MAIN_CLASSES, SearchBox } from './shared';
import { formatCount } from './skill-card-utils';
import { useSkillsData } from './useSkillsData';
import { SkillsMoreMenu } from './skills/SkillsMoreMenu';
import { SkillsInstalledTab } from './skills/SkillsInstalledTab';
import { SkillsMarketplaceTab } from './skills/SkillsMarketplaceTab';
import { CapabilityCenterTabs, type CapabilityCenterTab } from './CapabilityCenterTabs';

interface PluginSkillItem {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  pluginName: string;
  pluginEnabled: boolean;
  pluginSource: string;
}

export interface SkillsPageProps {
  onBack: () => void;
  onOpenMcp: () => void;
  onOpenAutomations: () => void;
  onCreatePlugin: () => void;
  onCreateSkill: () => void;
  pluginSkillItems?: PluginSkillItem[];
  language?: string;
  /** R2 of Codex `hasUnreadActivity` dot (contract §2.2), forwarded to the tabs. */
  automationsUnreadActivity?: boolean;
}

export function SkillsPage({
  onBack,
  onOpenMcp,
  onOpenAutomations,
  onCreatePlugin,
  onCreateSkill,
  pluginSkillItems = [],
  language = 'zh',
  automationsUnreadActivity = false,
}: SkillsPageProps) {
  const {
    installedRecords,
    marketplaceSkills,
    marketplaceTotal,
    error,
    marketplaceError,
    query,
    setQuery,
    activeSkillTab,
    setActiveSkillTab,
    isRefreshing,
    installingSlug,
    updatingSlug,
    copy,
    handleRefresh,
    handleInstallMarketplaceSkill,
    handleSelectLocalPackage,
    handleUninstallSkill,
    handleSetSkillEnabled,
    handleUpdateInstalledSkill,
    handleUpdateMarketplaceSkill,
    filteredSkills,
    filteredPluginSkills,
    allInstalledCount,
  } = useSkillsData({ pluginSkillItems, language });

  const hasQuery = query.trim().length > 0;

  return (
    <div data-codex-skills-page className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* ── Top bar ─── */}
      <header
        data-codex-skill-page-header
        className="draggable flex h-12 shrink-0 items-center justify-between px-5"
      >
        <CapabilityCenterTabs
          activeTab="skills"
          language={language}
          automationsUnreadActivity={automationsUnreadActivity}
          onOpen={(tab: CapabilityCenterTab) => {
            if (tab === 'plugins') onBack();
            if (tab === 'mcp') onOpenMcp();
            if (tab === 'automations') onOpenAutomations();
          }}
        />
        <div className="no-drag flex items-center gap-2">
          <CreateDropdown
            tone="secondary"
            onCreatePlugin={onCreatePlugin}
            onCreateSkill={onCreateSkill}
            labels={{
              create: copy.create,
              createPlugin: copy.createPlugin,
              createSkill: copy.createSkill,
            }}
          />
          <SkillsMoreMenu onRefresh={handleRefresh} isRefreshing={isRefreshing} />
        </div>
      </header>

      {/* ── Main content ─── */}
      <main className={PAGE_MAIN_CLASSES}>
        <div className={PAGE_CONTAINER_CLASSES}>
          {/* Title */}
          <div className="flex justify-center text-center">
            <h2
              data-codex-browse-title
              className="text-[32px] font-normal leading-[1.15] text-text-100"
            >
              {copy.browseTitle}
            </h2>
          </div>

          {/* Search + Controls row */}
          <div className="flex w-full flex-col gap-3 md:flex-row md:items-center">
            <SearchBox
              value={query}
              onChange={setQuery}
              placeholder={
                activeSkillTab === 'marketplace' ? copy.searchSkillHub : copy.searchSkills
              }
              variant="codex"
              className="min-w-0 flex-1"
            />
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <div
                data-codex-skill-marketplace-tabs
                className="flex h-9 w-fit items-center rounded-lg border border-border-subtle bg-bg-200 px-1"
              >
                {[
                  { id: 'installed' as const, label: `${copy.installed} (${allInstalledCount})` },
                  {
                    id: 'marketplace' as const,
                    label:
                      marketplaceTotal > 0
                        ? `SkillHub (${formatCount(marketplaceTotal)})`
                        : 'SkillHub',
                  },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    data-codex-skill-tab={tab.id}
                    onClick={() => setActiveSkillTab(tab.id)}
                    className={`flex h-7 items-center rounded-md px-3 text-sm transition ${
                      activeSkillTab === tab.id
                        ? 'bg-bg-100 text-text-100 shadow-control'
                        : 'text-text-500 hover:text-text-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handleSelectLocalPackage()}
                className="no-drag inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-bg-100 px-2.5 text-[14px] font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
              >
                <Upload size={16} />
                <span>{copy.installFromLocal}</span>
              </button>
            </div>
          </div>

          {/* Errors */}
          {error && (
            <div className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </div>
          )}
          {marketplaceError && (
            <div className="rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-sm text-danger">
              {marketplaceError}
            </div>
          )}

          {/* ─── Installed tab ─── */}
          {activeSkillTab === 'installed' && (
            <SkillsInstalledTab
              copy={copy}
              language={language}
              filteredSkills={filteredSkills}
              filteredPluginSkills={filteredPluginSkills}
              installedRecords={installedRecords}
              hasQuery={hasQuery}
              updatingSlug={updatingSlug}
              onSetEnabled={(slug, enabled) => void handleSetSkillEnabled(slug, enabled)}
              onUpdate={(slug) => void handleUpdateInstalledSkill(slug)}
              onUninstall={(slug: string) => {
                const record = installedRecords.find((item) => item.slug === slug);
                void handleUninstallSkill(slug, record?.name ?? slug);
              }}
            />
          )}

          {/* ─── SkillHub tab ─── */}
          {activeSkillTab === 'marketplace' && (
            <section data-codex-skillhub-marketplace>
              <SkillsMarketplaceTab
                copy={copy}
                marketplaceSkills={marketplaceSkills}
                installingSlug={installingSlug ?? updatingSlug}
                hasQuery={hasQuery}
                onInstall={(skill) => void handleInstallMarketplaceSkill(skill)}
                onUpdate={(skill) => void handleUpdateMarketplaceSkill(skill)}
              />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
