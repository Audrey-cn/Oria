import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SkillsAndPluginsHub } from '../../src/widgets/codex-shell/ui/SkillsAndPluginsHub';
import { PluginDiscoverPage } from '../../src/widgets/codex-shell/ui/plugins/PluginDiscoverPage';
import { PluginManagePage } from '../../src/widgets/codex-shell/ui/plugins/PluginManagePage';
import { AddMarketplaceDialog } from '../../src/widgets/codex-shell/ui/plugins/AddMarketplaceDialog';
import { buildCodexPluginDiscoverCards } from '../../src/widgets/codex-shell/ui/plugins/plugin-page-presenters';
import {
  findInstalledSkillRecord,
  shouldShowStandaloneSkill,
  skillEntrySlug,
  type SkillEntry,
} from '../../src/widgets/codex-shell/ui/plugins/skill-page-utils';
import type { AppSettings } from '../../src/types';

vi.mock('../../src/features/plugin-management', () => ({
  useConnectorSnapshots: () => undefined,
  projectConnectorSnapshotRows: () => [],
  usePluginManagement: () => ({
    plugins: [
      {
        id: 'browser',
        name: 'Browser',
        description: 'Open and inspect local web targets.',
        source: 'bundled-reference',
        enabled: true,
        status: 'ready',
        path: '/plugins/browser',
        version: '1.0.0',
        updatedAt: null,
        manifest: {
          name: 'Browser',
          version: '1.0.0',
          permissions: ['browser', 'mcp:browser'],
          tools: ['browser.open', 'mcp.browser'],
          skills: [
            {
              name: 'browser',
              description: 'Control browser targets.',
              directory: 'skills/browser',
            },
          ],
          commands: [],
        },
        manifestError: null,
      },
    ],
    pluginError: '',
    pluginForm: {},
    showPluginForm: false,
    setShowPluginForm: vi.fn(),
    setPluginForm: vi.fn(),
    savePlugin: vi.fn(),
    togglePlugin: vi.fn(),
    setPluginEnabled: vi.fn(),
    removePlugin: vi.fn(),
    marketplacePlugins: [
      {
        id: 'computer-use',
        name: 'Computer Use',
        description: 'Control local desktop apps.',
        category: 'automation',
        version: '1.0.0',
        author: 'OpenAI',
        installation: 'bundled',
        authentication: 'NONE',
        installed: false,
        downloads: 0,
        rating: 0,
        tags: ['desktop'],
      },
    ],
    marketplaceSources: [
      {
        id: 'openai-bundled',
        name: 'OpenAI bundled marketplace',
        source: 'Built in',
        pluginCount: 1,
        canUpgrade: false,
        canRemove: false,
      },
    ],
    marketplaceSearch: '',
    marketplaceCategory: null,
    setMarketplaceSearch: vi.fn(),
    setMarketplaceCategory: vi.fn(),
    refreshPlugins: vi.fn(),
    refreshMarketplace: vi.fn(),
    addMarketplaceSource: vi.fn(),
    removeMarketplaceSource: vi.fn(),
    installFromMarketplace: vi.fn(),
  }),
}));

const settings: AppSettings = {
  theme: 'auto',
  language: 'zh',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

describe('SkillsAndPluginsHub', () => {
  it('renders Automations inside the same four-tab capability center', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="automations"
        sessionId="session-1"
        automationProject={{
          projectId: 'project-1',
          projectName: 'New CC',
          workspaceRoot: '/workspace/new-cc',
        }}
      />
    );

    expect(html).toContain('data-capability-hub-page="automations"');
    expect(html).toContain('data-codex-browse-tab="plugins"');
    expect(html).toContain('data-codex-browse-tab="skills"');
    expect(html).toContain('data-codex-browse-tab="mcp"');
    expect(html).toContain('data-codex-browse-tab="automations"');
    expect(html).toContain('data-automation-management-layout="settings"');
    expect(html).toContain('New CC');
    expect(html).toContain('/workspace/new-cc');
  });

  it('renders the sidebar plugins entry as the Codex plugins page contract', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub settings={settings} onClose={vi.fn()} />
    );

    expect(html).toContain('data-codex-plugins-page');
    expect(html).toContain('data-codex-plugin-page-header');
    expect(html).toContain('draggable');
    expect(html).toContain('no-drag');
    expect(html).not.toContain('pt-[46px]');
    expect(html).toContain('data-codex-browse-title');
    expect(html).toContain('让 Oria 按你的方式工作');
    expect(html).toContain('data-codex-browse-tabs');
    expect(html).toContain('data-codex-browse-tab="plugins"');
    expect(html).toContain('data-codex-browse-tab="skills"');
    expect(html).not.toContain('data-codex-skills-page');
    expect(html).not.toContain('data-codex-marketplace-filter');
    expect(html).not.toContain('data-codex-marketplace-filter-menu');
    expect(html).not.toContain('Marketplace');
    expect(html).toContain('data-codex-category-filter');
    expect(html).toContain('data-codex-category-filter-menu');
    expect(html).toContain('分类');
    expect(html).toContain('插件');
    expect(html).toContain('技能');
    expect(html).toContain('data-codex-install-local-plugin');
    expect(html).toContain('data-codex-plugin-dropzone');
    expect(html).toContain('添加本地插件');
    expect(html).not.toContain('Install from local plugin package');
    expect(html).toContain('创建');
    expect(html).toContain('创建插件');
    expect(html).not.toContain('创建技能');
    expect(html).toContain('data-codex-create-menu');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('role="menu"');
    expect(html).toContain('role="menuitem"');
    expect(html).toContain('搜索插件');
    expect(html).toContain('Browser');
    expect(html).toContain('Computer Use');
    expect(html).toContain('data-codex-catalog-state="installed"');
    expect(html).toContain('data-codex-catalog-state="listing"');
    expect(html).toContain('data-codex-plugin-install="computer-use"');
    expect(html).toContain('data-codex-manage-plugins');
    expect(html).not.toContain('data-codex-plugin-detail-dialog');
    expect(html).not.toContain('data-codex-install-dialog');

    expect(html).not.toContain('data-capability-hub');
    expect(html).not.toContain('能力中心');
    expect(html).not.toContain('Capability center');
    expect(html).not.toContain('分享插件');
    expect(html).not.toContain('报告问题');
  });

  it('searches remote marketplace plugins by source metadata without duplicating installed plugins', () => {
    const cards = buildCodexPluginDiscoverCards({
      builtin: [],
      installed: [
        {
          id: 'already-installed',
          name: 'Already installed',
          description: 'Installed copy',
          source: 'bundled-reference',
          enabled: true,
          status: 'available',
          updatedAt: '2026-07-29T00:00:00.000Z',
        },
      ],
      marketplace: [
        {
          id: 'already-installed',
          name: 'Already installed',
          description: 'Remote copy',
          category: 'automation',
          version: '1.0.0',
          author: 'Acme',
          installation: 'AVAILABLE',
          authentication: 'NONE',
          installed: true,
          downloads: 0,
          rating: 0,
          tags: ['workflow'],
          sourceName: 'Acme remote catalog',
        },
        {
          id: 'remote-workflow',
          name: 'Workflow Runner',
          description: 'Runs remote workflows',
          category: 'automation',
          version: '2.0.0',
          author: 'Acme',
          installation: 'AVAILABLE',
          authentication: 'NONE',
          installed: false,
          downloads: 0,
          rating: 0,
          tags: ['workflow'],
          sourceName: 'Acme remote catalog',
        },
      ],
      query: 'remote catalog',
    });

    expect(cards.map((card) => card.id)).toEqual(['remote-workflow']);
    expect(cards[0]).toMatchObject({
      primaryAction: 'Install',
      installed: false,
      catalogState: 'listing',
    });
  });

  it('renders manage row actions as executable Codex controls', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub settings={settings} onClose={vi.fn()} initialPage="manage" />
    );

    expect(html).toContain('插件');
    expect(html).toContain('管理');
    expect(html).toContain('data-codex-manage-title');
    expect(html).toContain('管理插件');
    expect(html).toContain('data-codex-manage-tabs');
    expect(html).toContain('data-codex-manage-controls');
    expect(html).toContain('搜索插件');
    expect(html).toContain('data-codex-manage-tab="plugins"');
    expect(html).toContain('data-codex-manage-tab="apps"');
    expect(html).toContain('data-codex-manage-tab="mcps"');
    // Skills live on their dedicated Skills page, not as a manage tab here.
    expect(html).not.toContain('data-codex-manage-tab="skills"');
    expect(html).toContain('data-codex-manage-tab="marketplace"');
    expect(html).toContain('data-codex-manage-row-action="Remove"');
    expect(html).toContain('Browser');
  });

  it('renders discover empty state with filter context and clear action', () => {
    const html = renderToStaticMarkup(
      <PluginDiscoverPage
        query="zzz"
        cards={[]}
        error=""
        installingPluginId={null}
        onQueryChange={vi.fn()}
        onOpenSkills={vi.fn()}
        onOpenMcp={vi.fn()}
        onOpenAutomations={vi.fn()}
        onManage={vi.fn()}
        onCreatePlugin={vi.fn()}
        onCreateSkill={vi.fn()}
        onAddLocalPlugin={vi.fn()}
        onInstallLocalPluginPath={vi.fn()}
        onPluginAction={vi.fn()}
        onSelectCard={vi.fn()}
        onInstall={vi.fn()}
        onClose={vi.fn()}
        browseCategoryId="automation"
        onBrowseCategoryChange={vi.fn()}
        onAddMarketplace={vi.fn()}
      />
    );

    expect(html).toContain('data-codex-empty-state');
    expect(html).toContain('No plugins match your filters');
    expect(html).toContain('Try clearing search or choosing a broader category.');
    expect(html).toContain('data-codex-empty-state-action');
    expect(html).toContain('Clear filters');
  });

  it('renders manage marketplace empty state with filter context and clear action', () => {
    const html = renderToStaticMarkup(
      <PluginManagePage
        rows={[]}
        manageTabs={[
          { id: 'plugins', label: 'Plugins', count: 0 },
          { id: 'apps', label: 'Apps', count: 0 },
          { id: 'mcps', label: 'MCPs', count: 0 },
          { id: 'marketplace', label: 'Marketplace', count: 0 },
        ]}
        activeManageTab="marketplace"
        onManageTabChange={vi.fn()}
        manageQuery="zzz"
        onManageQueryChange={vi.fn()}
        marketplaceFilterOptions={[{ id: 'all', label: 'All', count: 0 }]}
        marketplaceSources={[]}
        marketplaceCategoryId="automation"
        onMarketplaceCategoryChange={vi.fn()}
        onSelectRow={vi.fn()}
        onBack={vi.fn()}
        onCreatePlugin={vi.fn()}
        onCreateSkill={vi.fn()}
        onClose={vi.fn()}
        onAddMarketplace={vi.fn()}
        onRefreshMarketplace={vi.fn()}
        onRemoveMarketplace={vi.fn()}
        onRowAction={vi.fn()}
      />
    );

    expect(html).toContain('data-codex-empty-state');
    expect(html).toContain('Try clearing search or choosing a broader filter.');
    expect(html).toContain('data-codex-empty-state-action');
    expect(html).toContain('Clear filters');
    expect(html).toContain('data-codex-manage-controls');
    expect(html).toContain('data-codex-manage-clear-filters');
  });

  it('does not invent Apps or MCP rows from plugin tags and tool names', () => {
    const appsHtml = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage"
        initialManageTab="apps"
      />
    );
    const mcpsHtml = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage"
        initialManageTab="mcps"
      />
    );

    expect(appsHtml).not.toContain('data-codex-manage-row-kind="app"');
    expect(appsHtml).not.toContain('Oria Chrome Extension');
    expect(appsHtml).toContain('应用');
    expect(appsHtml).toContain('data-codex-empty-state');

    expect(mcpsHtml).not.toContain('data-codex-manage-row-kind="mcp"');
    expect(mcpsHtml).not.toContain('mcp.browser');
    expect(mcpsHtml).toContain('MCP');
    expect(mcpsHtml).toContain('data-codex-mcp-manager');
  });

  it('renders plugin detail includes as actionable Codex capability rows', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="detail"
        initialPluginSource={{
          kind: 'installed',
          plugin: {
            id: 'browser',
            name: 'Browser',
            description: 'Open and inspect local web targets.',
            source: 'bundled-reference',
            enabled: true,
            status: 'available',
            path: '/plugins/browser',
            version: '1.0.0',
            updatedAt: null,
            manifest: {
              name: 'Browser',
              version: '1.0.0',
              permissions: ['browser', 'mcp:browser'],
              tools: ['open', 'mcp.browser'],
              skills: [
                {
                  name: 'browser',
                  description: 'Control browser targets.',
                  directory: 'skills/browser',
                },
              ],
              commands: ['browser.open'],
            },
            manifestError: null,
          },
        }}
      />
    );

    expect(html).toContain('data-codex-plugin-detail-shell');
    expect(html).toContain('data-codex-plugin-detail-header');
    expect(html).toContain('data-codex-detail-includes');
    expect(html).not.toContain('data-codex-detail-include-section="apps"');
    expect(html).toContain('data-codex-detail-include-section="skills"');
    expect(html).not.toContain('data-codex-detail-include-section="mcps"');
    expect(html).toContain('data-codex-detail-include-section="tools"');
    expect(html).not.toContain('data-codex-detail-include-section="commands"');
    expect(html).not.toContain('data-codex-detail-include-item="app"');
    expect(html).toContain('data-codex-detail-include-item="skill"');
    expect(html).not.toContain('data-codex-detail-include-item="mcp"');
    expect(html).toContain('data-codex-detail-include-action="Open"');
    expect(html).toContain('data-codex-detail-action="Share"');
    expect(html).toContain('data-codex-detail-action="Copy link"');
    expect(html).toContain('data-codex-detail-action="Edit"');
    expect(html).toContain('data-codex-detail-action="Disable"');
    expect(html).toContain('aria-label="Browser 管理"');
    expect(html).toContain('role="menu"');
    expect(html).toContain('role="menuitem"');
    expect(html).not.toContain('Oria Chrome Extension');
    expect(html).toContain('mcp.browser');
    expect(html).not.toContain('browser.open');
  });

  it('renders disabled plugin detail with Enable as the primary action', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="detail"
        initialPluginSource={{
          kind: 'installed',
          plugin: {
            id: 'browser',
            name: 'Browser',
            description: 'Open and inspect local web targets.',
            source: 'bundled-reference',
            enabled: false,
            status: 'available',
            path: '/plugins/browser',
            version: '1.0.0',
            updatedAt: null,
            manifest: {
              name: 'Browser',
              version: '1.0.0',
              permissions: ['browser'],
              tools: ['open'],
              skills: [],
              commands: [],
            },
            manifestError: null,
          },
        }}
      />
    );

    expect(html).toContain('data-codex-plugin-detail-status="disabled"');
    expect(html).toContain('data-codex-detail-primary="Enable"');
    expect(html).toContain('data-codex-detail-action="Enable"');
    expect(html).not.toContain('data-codex-detail-primary="Disabled"');
  });

  it('renders adapter-required marketplace details without an install control', () => {
    const plugin = {
      id: 'connector-only',
      name: 'Connector only',
      description: 'Requires runtime adapters.',
      category: 'productivity' as const,
      version: '1.0.0',
      author: 'Fixture',
      installation: 'NOT_AVAILABLE' as const,
      authentication: 'ON_INSTALL' as const,
      installed: false,
      downloads: 0,
      rating: 0,
      tags: [],
      skills: ['connector-skill'],
      tools: ['connector.tool'],
      commands: ['connector-command'],
      compatibility: 'needs-adapter' as const,
      unsupportedCapabilities: ['apps', 'mcpServers'],
    };
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="detail"
        initialPluginSource={{ kind: 'marketplace', plugin }}
      />
    );

    expect(html).toContain('data-codex-detail-unavailable="true"');
    expect(html).not.toContain('data-codex-detail-install');
    expect(html).not.toContain('data-codex-detail-include-action="Install"');
    expect(html).toContain('connector-skill');
    expect(html).toContain('connector.tool');
    expect(html).not.toContain('data-codex-detail-include-section="commands"');
    expect(html).not.toContain('data-codex-detail-include-item="command"');
    expect(html).not.toContain('connector-command');
    expect(html).toContain('需要 Oria 适配器以支持：apps, mcpServers。');

    const emptyCapabilityHtml = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={{ ...settings, language: 'en' }}
        onClose={vi.fn()}
        initialPage="detail"
        initialPluginSource={{
          kind: 'marketplace',
          plugin: { ...plugin, unsupportedCapabilities: [] },
        }}
      />
    );

    expect(emptyCapabilityHtml).toContain('This plugin requires an Oria runtime adapter.');
  });

  it('renders third-level manage item details for plugin skills', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage-item-detail"
        initialManageItem={{
          id: 'browser:skill:browser',
          pluginId: 'browser',
          kind: 'skill',
          title: 'browser',
          icon: {
            kind: 'plugin',
            label: 'browser',
            initials: 'BR',
            tone: 'purple',
          },
          description: 'Control browser targets.',
          developer: 'OpenAI',
          category: 'Skill',
          installed: true,
          enabled: true,
          actionLabel: 'Open',
        }}
      />
    );

    expect(html).toContain('data-codex-manage-item-detail');
    expect(html).toContain('data-codex-manage-item-kind="skill"');
    expect(html).toContain('技能 来自 Browser');
    expect(html).toContain('data-codex-manage-item-status="ready"');
    expect(html).toContain('已启用');
    expect(html).toContain('data-codex-manage-item-detail-shell');
    expect(html).toContain('break-words text-[22px]');
    expect(html).toContain('data-codex-manage-item-primary="Open"');
    expect(html).toContain('data-codex-manage-item-actions-menu');
    expect(html).toContain('data-codex-manage-item-action="Open parent plugin"');
    expect(html).toContain('data-codex-manage-item-action="Copy link"');
    expect(html).toContain('data-codex-manage-item-action="Disable"');
    expect(html).toContain('data-codex-manage-item-action="Uninstall"');
    expect(html).toContain('Browser 启用时，Oria 可使用此技能。');
  });

  it('renders disabled third-level manage item state with enable action', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage-item-detail"
        initialManageItem={{
          id: 'browser:skill:browser',
          pluginId: 'browser',
          kind: 'skill',
          title: 'browser',
          icon: {
            kind: 'plugin',
            label: 'browser',
            initials: 'BR',
            tone: 'purple',
          },
          description: 'Control browser targets.',
          developer: 'OpenAI',
          category: 'Skill',
          installed: true,
          enabled: false,
          actionLabel: 'Open',
        }}
      />
    );

    expect(html).toContain('data-codex-manage-item-status="disabled"');
    expect(html).toContain('已停用');
    expect(html).toContain('data-codex-manage-item-primary="Enable"');
    expect(html).toContain('data-codex-manage-item-action="Enable"');
    expect(html).toContain('启用 Browser 后即可使用此技能。');
  });

  it('renders marketplace source management rows in the Codex manage marketplace tab', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage"
        initialManageTab="marketplace"
        initialMarketplaceSources={[
          {
            id: 'custom-openai',
            name: 'openai/plugins',
            source: 'https://github.com/openai/plugins',
            pluginCount: 0,
            canUpgrade: false,
            canRemove: true,
          },
        ]}
      />
    );

    expect(html).toContain('data-codex-marketplace-controls');
    expect(html).toContain('data-codex-marketplace-source-row');
    expect(html).toContain('OpenAI 内置市场');
    expect(html).toContain('openai/plugins');
    expect(html).toContain('0 插件');
    expect(html).toContain('data-codex-refresh-marketplace');
    expect(html).toContain('刷新');
    expect(html).toContain('data-codex-remove-marketplace');
  });

  it('renders add marketplace dialog with field contracts and required submit state', () => {
    const html = renderToStaticMarkup(
      <AddMarketplaceDialog onCancel={vi.fn()} onSubmit={vi.fn()} />
    );

    expect(html).toContain('data-codex-add-marketplace-dialog');
    expect(html).toContain('data-codex-dialog-surface');
    expect(html).toContain('max-w-[520px]');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain('data-codex-add-marketplace-field="source"');
    expect(html).toContain('data-codex-add-marketplace-field="refName"');
    expect(html).toContain('data-codex-add-marketplace-field="sparsePaths"');
    expect(html).toContain('Required');
    expect(html).toContain('data-codex-add-marketplace-submit');
    expect(html).toContain('data-codex-add-marketplace-submit-state="required"');
    expect(html).toContain('disabled=""');
  });

  it('renders the Codex remove marketplace confirmation dialog copy', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialRemoveMarketplace={{
          id: 'custom-openai',
          name: 'openai/plugins',
          source: 'https://github.com/openai/plugins',
          pluginCount: 0,
          canUpgrade: false,
          canRemove: true,
        }}
      />
    );

    expect(html).toContain('data-codex-remove-marketplace-dialog');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('data-codex-dialog-surface');
    expect(html).toContain('max-w-[420px]');
    expect(html).toContain(
      'aria-describedby="codex-remove-marketplace-description codex-remove-marketplace-summary"'
    );
    expect(html).toContain('移除“openai/plugins”？');
    expect(html).toContain('Oria 会从配置中移除此市场源');
    expect(html).toContain('data-codex-danger-summary');
    expect(html).toContain('市场');
    expect(html).toContain('已安装插件仍可使用。');
    expect(html).toContain('data-codex-confirm-remove-marketplace');
    expect(html).toContain('移除');
  });

  it('does not invent connector readiness from marketplace tags', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialInstallPlugin={{
          id: 'computer-use',
          name: 'Computer Use',
          description: 'Control local desktop apps.',
          category: 'automation',
          version: '1.0.0',
          author: 'OpenAI',
          installation: 'AVAILABLE',
          authentication: 'ON_USE',
          installed: false,
          downloads: 0,
          rating: 0,
          tags: ['desktop'],
        }}
      />
    );

    expect(html).toContain('data-codex-install-dialog');
    expect(html).toContain('data-codex-dialog-surface');
    expect(html).toContain('max-w-[520px]');
    expect(html).toContain('data-codex-install-progress="ready"');
    expect(html).toContain('data-codex-install-progress-ready="0"');
    expect(html).toContain('data-codex-install-progress-total="0"');
    expect(html).toContain('data-codex-install-progress-chip');
    expect(html).toContain('可以安装');
    expect(html).toContain('必需应用与扩展');
    expect(html).toContain('无需连接');
    expect(html).not.toContain('data-codex-required-connection=');
    expect(html).not.toContain('data-codex-connect-required');
    expect(html).toContain('data-codex-install-primary-state="ready"');
    expect(html).toContain('安装');
  });

  it('keeps the marketplace plugin detail visible while the install dialog is open', () => {
    const plugin = {
      id: 'computer-use',
      name: 'Computer Use',
      description: 'Control local desktop apps.',
      category: 'automation' as const,
      version: '1.0.0',
      author: 'OpenAI',
      installation: 'AVAILABLE' as const,
      authentication: 'ON_USE' as const,
      installed: false,
      downloads: 0,
      rating: 0,
      tags: ['desktop'],
    };

    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="detail"
        initialPluginSource={{ kind: 'marketplace', plugin }}
        initialInstallPlugin={plugin}
      />
    );

    expect(html).toContain('id="codex-plugin-detail-title"');
    expect(html).toContain('开发者 OpenAI');
    expect(html).toContain('data-codex-plugin-detail-status="available"');
    expect(html).toContain('data-codex-install-dialog');
  });

  it('rejects metadata-only Computer Use App detail and actions without a connector snapshot', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialPage="manage-item-detail"
        initialManageItem={
          {
            id: 'computer-use:app:computer-use',
            pluginId: 'computer-use',
            kind: 'app',
            title: 'Computer Use',
            icon: {
              kind: 'known-app',
              label: 'Computer Use',
              initials: 'CU',
              tone: 'blue',
              brand: 'computer-use',
            },
            description: 'Control local desktop apps.',
            developer: 'OpenAI',
            category: 'Automation',
            installed: false,
            enabled: false,
            actionLabel: 'Install',
          } as never
        }
        initialInstallPlugin={{
          id: 'computer-use',
          name: 'Computer Use',
          description: 'Control local desktop apps.',
          category: 'automation',
          version: '1.0.0',
          author: 'OpenAI',
          installation: 'AVAILABLE',
          authentication: 'ON_USE',
          installed: false,
          downloads: 0,
          rating: 0,
          tags: ['desktop'],
        }}
      />
    );

    expect(html).toContain('data-codex-manage-tabs');
    expect(html).not.toContain('data-codex-manage-item-detail');
    expect(html).not.toContain('data-codex-manage-item-status="ready"');
    expect(html).not.toContain('data-codex-manage-item-status="required"');
    expect(html).not.toContain('data-codex-manage-item-primary');
    expect(html).not.toContain('data-codex-manage-item-action');
    expect(html).toContain('data-codex-install-dialog');
  });

  it('renders the Codex uninstall confirmation dialog copy', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        onClose={vi.fn()}
        initialUninstallPlugin={{
          id: 'browser',
          title: 'Browser',
          source: 'bundled-reference',
        }}
      />
    );

    expect(html).toContain('data-codex-uninstall-dialog');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('data-codex-dialog-surface');
    expect(html).toContain('max-w-[420px]');
    expect(html).toContain('从 Oria 移除 Browser 插件');
    expect(html).toContain('这会从 Oria 中移除该插件。内置应用仍会保留。');
    expect(html).toContain('data-codex-danger-summary');
    expect(html).toContain('插件');
    expect(html).toContain('在 Oria 中停用此插件');
    expect(html).toContain('取消');
    expect(html).toContain('data-codex-confirm-uninstall');
    expect(html).toContain('从 Oria 移除');
  });

  it('renders Skills as a Codex page-level surface with refresh and creation actions', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub settings={settings} onClose={vi.fn()} initialPage="skills" />
    );

    expect(html).toContain('data-codex-skills-page');
    expect(html).toContain('data-codex-skill-page-header');
    // Shared page-level browse header (Plugins / Skills tabs + Manage + Create + More)
    expect(html).toContain('data-codex-browse-tabs');
    expect(html).toContain('data-codex-browse-tab="plugins"');
    expect(html).toContain('data-codex-browse-tab="skills"');
    expect(html).toContain('插件');
    expect(html).toContain('技能');
    expect(html).toContain('创建');
    expect(html).toContain('刷新');
    expect(html).toContain('data-codex-create-menu');
    expect(html).toContain('创建插件');
    expect(html).toContain('创建技能');
    expect(html).toContain('搜索技能');
    // Installed / SkillHub marketplace switch + local install action
    expect(html).toContain('data-codex-skill-marketplace-tabs');
    expect(html).toContain('data-codex-skill-tab="installed"');
    expect(html).toContain('data-codex-skill-tab="marketplace"');
    expect(html).toContain('已安装');
    expect(html).toContain('SkillHub');
    expect(html).toContain('从本地安装');
    // Skill rows are derived from installed plugin capabilities
    expect(html).toContain('browser');
    expect(html).toContain('Control browser targets.');
    expect(html).not.toContain('data-codex-skill-install-records');
    expect(html).not.toContain('已管理安装');
    expect(html).not.toContain('Managed installs');
  });

  it('matches installed Skill records to scanner ids before showing management actions', () => {
    const skill: SkillEntry = {
      id: 'skills:local-helper',
      name: 'local-helper',
      filePath: '/Users/example/Library/Application Support/new-cc/skills/local-helper/SKILL.md',
      enabled: true,
      tags: ['local'],
    };

    const record = {
      id: 'local-helper',
      slug: 'local-helper',
      name: 'Local Helper',
      version: '0.1.0',
      sourceId: 'local',
      source: 'local' as const,
      scope: 'global' as const,
      path: '/Users/example/Library/Application Support/new-cc/skills/local-helper',
      installedAt: '2026-06-02T00:00:00.000Z',
      updatedAt: '2026-06-02T00:00:00.000Z',
      fileCount: 2,
      requiresApiKey: false,
    };

    expect(skillEntrySlug(skill)).toBe('local-helper');
    expect(findInstalledSkillRecord(skill, [record])).toBe(record);
    expect(shouldShowStandaloneSkill(skill, [record], new Set(['local-helper']))).toBe(true);
  });
});
