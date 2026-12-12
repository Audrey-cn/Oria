import { describe, expect, it } from 'vitest';
import {
  buildCodexPluginCard,
  buildCodexPluginDiscoverCards,
  buildBuiltinPluginCard,
  buildCodexPluginDetail,
  buildCodexPluginInstallDialog,
  buildCodexPluginManageTabs,
  buildCodexPluginHeroSlides,
  buildCodexManageItemDetail,
  buildCodexManageRows,
  buildCodexSkillGroups,
  buildCodexAddMarketplaceDialog,
  buildCodexCreationPrompt,
  buildCodexTryInChatPrompt,
  buildCodexBrowseCategoryOptions,
  buildCodexBrowseMarketplaceOptions,
  buildMarketplaceFilterOptions,
  filterCodexBrowseCards,
  filterMarketplaceRows,
  buildMarketplaceRows,
} from '../../src/widgets/codex-shell/ui/plugins/plugin-page-presenters';
import type {
  MarketplacePlugin,
  PluginItem,
} from '../../src/features/plugin-management/model/types';

const installedPlugin: PluginItem = {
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
    permissions: ['browser'],
    tools: ['open', 'click'],
    skills: [{ name: 'browser', description: 'Control browser', directory: 'skills/browser' }],
    commands: [],
  },
  manifestError: null,
};

const marketplacePlugin: MarketplacePlugin = {
  id: 'computer-use',
  name: 'Computer Use',
  description: 'Control local desktop apps.',
  category: 'automation',
  version: '1.0.0',
  author: 'OpenAI',
  installation: 'AVAILABLE',
  authentication: 'ON_USE',
  installed: false,
  downloads: 42,
  rating: 4.8,
  tags: ['desktop', 'automation'],
};

const adapterRequiredMarketplacePlugin: MarketplacePlugin = {
  id: 'connector-only',
  name: 'Connector only',
  description: 'Requires runtime adapters.',
  category: 'productivity',
  version: '1.0.0',
  author: 'Fixture',
  installation: 'NOT_AVAILABLE',
  authentication: 'ON_INSTALL',
  installed: false,
  downloads: 0,
  rating: 0,
  tags: [],
  skills: ['connector-skill'],
  tools: ['connector.tool'],
  commands: ['connector-command'],
  compatibility: 'needs-adapter',
  unsupportedCapabilities: ['apps', 'mcpServers'],
};

const browserMarketplacePlugin: MarketplacePlugin = {
  id: 'playwright-browser',
  name: 'Playwright Browser',
  description: 'Automate browser interactions with Playwright.',
  category: 'browser',
  version: '1.2.0',
  author: 'Community',
  installation: 'AVAILABLE',
  authentication: 'NONE',
  installed: false,
  downloads: 12480,
  rating: 4.7,
  tags: ['browser', 'testing', 'automation'],
};

describe('Codex plugin page presenters', () => {
  it('builds installed plugin cards with Codex actions', () => {
    const card = buildCodexPluginCard({ kind: 'installed', plugin: installedPlugin });

    expect(card.id).toBe('browser');
    expect(card.title).toBe('Browser');
    expect(card.icon).toEqual({
      kind: 'known-app',
      label: 'Browser',
      initials: 'BR',
      tone: 'blue',
      brand: 'browser',
    });
    expect(card.statusLabel).toBe('Enabled');
    expect(card.primaryAction).toBe('Try in chat');
    expect(card.menuActions).toEqual([
      'Try it now',
      'Share',
      'Copy link',
      'Edit',
      'Disable',
      'Uninstall',
    ]);
  });

  it('builds marketplace plugin cards as installable entries', () => {
    const card = buildCodexPluginCard({ kind: 'marketplace', plugin: marketplacePlugin });

    expect(card.id).toBe('computer-use');
    expect(card.icon).toEqual({
      kind: 'connector',
      label: 'Computer Use',
      initials: 'CU',
      tone: 'blue',
      brand: 'computer-use',
    });
    expect(card.statusLabel).toBe('Available');
    expect(card.primaryAction).toBe('Install');
    expect(card.menuActions).toEqual(['Share', 'Copy link']);
  });

  it('hides independent updates for an application-managed system runtime', () => {
    const card = buildBuiltinPluginCard({
      id: 'cua-driver',
      name: 'CUA Driver',
      description: 'Desktop runtime',
      kind: 'external-mcp',
      enabled: true,
      status: 'available',
      installed: true,
      installable: true,
      installationSource: 'system',
      canUninstall: false,
      canUpdate: true,
      updateAvailable: true,
      updatePolicy: 'application',
      version: '0.12.6',
      approvedVersion: '0.12.6',
      releaseChannel: 'prerelease',
    });

    expect(card.menuActions).toContain('Disable');
    expect(card.menuActions).not.toContain('Update');
    expect(card.updateAvailable).toBe(false);
    expect(card.updatePolicy).toBe('application');
    expect(card.menuActions).not.toContain('Uninstall');
    expect(card).toMatchObject({
      approvedVersion: '0.12.6',
      releaseChannel: 'prerelease',
    });
  });

  it('offers only installation actions when CUA Driver has no runtime', () => {
    const card = buildBuiltinPluginCard({
      id: 'cua-driver',
      name: 'CUA Driver',
      description: 'Desktop runtime',
      kind: 'external-mcp',
      enabled: false,
      status: 'not-installed',
      installed: false,
      installable: true,
      installationSource: 'verified-release',
      repository: 'https://github.com/trycua/cua',
      canUninstall: false,
      canUpdate: false,
      updateAvailable: false,
      canInstallManaged: false,
      canRepair: false,
    });

    expect(card.primaryAction).toBe('Install');
    expect(card.menuActions).toEqual(['GitHub']);
  });

  it('separates managed install and repair from a real builtin update', () => {
    const managedInstall = buildBuiltinPluginCard({
      id: 'cua-driver',
      name: 'CUA Driver',
      description: 'Desktop runtime',
      kind: 'external-mcp',
      enabled: false,
      status: 'available',
      installed: true,
      installable: true,
      installationSource: 'system',
      canUninstall: false,
      canUpdate: false,
      updateAvailable: false,
      canInstallManaged: true,
      canRepair: false,
      version: '0.12.6',
    });
    expect(managedInstall.updateAvailable).toBe(false);
    expect(managedInstall.menuActions).toContain('Install managed');
    expect(managedInstall.menuActions).not.toContain('Update');
    expect(managedInstall.menuActions).not.toContain('Uninstall');

    const repair = buildBuiltinPluginCard({
      id: 'cua-driver',
      name: 'CUA Driver',
      description: 'Desktop runtime',
      kind: 'external-mcp',
      enabled: true,
      status: 'available',
      installed: true,
      installable: true,
      installationSource: 'verified-release',
      canUninstall: true,
      canUpdate: false,
      updateAvailable: false,
      canInstallManaged: false,
      canRepair: true,
      version: '0.12.6',
    });
    expect(repair.menuActions).toContain('Repair');
    expect(repair.menuActions).not.toContain('Update');
    expect(repair.menuActions).toContain('Uninstall');
  });

  it('marks an installed marketplace plugin update when its recorded source has a new version', () => {
    const cards = buildCodexPluginDiscoverCards({
      builtin: [],
      installed: [
        {
          ...installedPlugin,
          id: 'market-update',
          name: 'Market Update',
          source: 'local',
          version: '1.0.0',
          marketplaceSourceId: 'source-a',
        },
      ],
      marketplace: [
        {
          ...marketplacePlugin,
          id: 'market-update',
          name: 'Market Update',
          version: '2.0.0',
          installed: true,
          sourceId: 'source-a',
        },
      ],
      query: '',
    });

    expect(cards.find((card) => card.id === 'market-update')).toMatchObject({
      installed: true,
      updateAvailable: true,
      primaryAction: 'Update',
      menuActions: expect.arrayContaining(['Update', 'Uninstall']),
    });
  });

  it('marks connector-backed marketplace packages as needing an adapter instead of installable', () => {
    const card = buildCodexPluginCard({
      kind: 'marketplace',
      plugin: {
        ...marketplacePlugin,
        id: 'connector-backed',
        installation: 'NOT_AVAILABLE',
        compatibility: 'needs-adapter',
        unsupportedCapabilities: ['apps', 'mcpServers'],
      },
    });

    expect(card).toMatchObject({
      installed: false,
      statusLabel: 'Needs adapter',
      primaryAction: 'Needs adapter',
    });
  });

  it('builds details with Codex information and includes sections', () => {
    const detail = buildCodexPluginDetail({ kind: 'installed', plugin: installedPlugin });

    expect(detail.sections.map((section) => section.title)).toEqual([
      'Description',
      'Information',
      'Includes',
      'Setup',
    ]);
    expect(detail.icon.kind).toBe('known-app');
    expect(detail.icon.initials).toBe('BR');
    expect(detail.information).toContainEqual({ label: 'Developer', value: 'OpenAI' });
    expect(detail.includes).toContainEqual({ label: 'Skills', value: '1' });
    expect(detail.includes).toContainEqual({ label: 'Tools', value: '2' });
    expect(detail.includeGroups).toEqual([
      { title: 'Skills', items: ['browser'] },
      { title: 'Tools', items: ['open', 'click'] },
    ]);
    expect(detail.includeGroups.map((group) => group.title)).not.toContain('Commands');
    expect(detail.includeItems).toEqual([
      expect.objectContaining({
        kind: 'skill',
        title: 'browser',
        actionLabel: 'Open',
        statusLabel: 'Enabled',
      }),
      expect.objectContaining({
        kind: 'tool',
        title: 'open',
        actionLabel: 'Included',
        statusLabel: 'Included',
      }),
      expect.objectContaining({
        kind: 'tool',
        title: 'click',
        actionLabel: 'Included',
        statusLabel: 'Included',
      }),
    ]);
    expect(detail.primaryAction).toBe('Try in chat');
    expect(detail.menuActions).toEqual(['Share', 'Copy link', 'Edit', 'Disable', 'Uninstall']);
  });

  it('builds disabled installed plugin detail with Enable as the primary action', () => {
    const detail = buildCodexPluginDetail({
      kind: 'installed',
      plugin: { ...installedPlugin, enabled: false },
    });

    expect(detail.primaryAction).toBe('Enable');
    expect(detail.menuActions).toEqual(['Share', 'Copy link', 'Edit', 'Enable', 'Uninstall']);
  });

  it('marks adapter-required marketplace details as unavailable instead of installable', () => {
    const detail = buildCodexPluginDetail({
      kind: 'marketplace',
      plugin: adapterRequiredMarketplacePlugin,
    });

    expect(detail.primaryAction).toBe('Needs adapter');
    expect(detail.unavailableCapabilities).toEqual(['apps', 'mcpServers']);
    expect(detail.primaryAction).not.toBe('Install');
    expect(detail.includeItems).toEqual([
      expect.objectContaining({
        kind: 'skill',
        title: 'connector-skill',
        statusLabel: 'Included',
        actionLabel: 'Included',
      }),
      expect.objectContaining({
        kind: 'tool',
        title: 'connector.tool',
        statusLabel: 'Included',
        actionLabel: 'Included',
      }),
    ]);
    expect(detail.includeItems.some((item) => item.kind === 'command')).toBe(false);
    expect(detail.includeItems.some((item) => item.title === 'connector-command')).toBe(false);
  });

  it('builds manage rows for installed and marketplace plugins', () => {
    const rows = buildMarketplaceRows({
      installed: [installedPlugin],
      marketplace: [marketplacePlugin],
    });

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'browser',
        pluginId: 'browser',
        kind: 'plugin',
        actionLabel: 'Remove',
        installed: true,
      }),
      expect.objectContaining({
        id: 'computer-use',
        pluginId: 'computer-use',
        kind: 'plugin',
        actionLabel: 'Install',
        installed: false,
      }),
    ]);
  });

  it('does not infer app rows from plugin text or marketplace tags', () => {
    const textOnlyInstalled: PluginItem = {
      ...installedPlugin,
      id: 'desktop-browser-helper',
      name: 'Desktop Browser Helper',
      description: 'Computer accessibility integration',
      manifest: {
        ...installedPlugin.manifest!,
        permissions: ['desktop', 'accessibility'],
      },
    };
    const tagOnlyMarketplace: MarketplacePlugin = {
      ...marketplacePlugin,
      tags: ['desktop', 'browser', 'computer-use'],
    };

    expect(
      buildCodexManageRows({
        tab: 'apps',
        installed: [textOnlyInstalled],
        marketplace: [tagOnlyMarketplace],
      })
    ).toEqual([]);
    expect(
      buildCodexPluginDetail({ kind: 'installed', plugin: textOnlyInstalled }).includeItems.some(
        (item) => item.kind === 'app'
      )
    ).toBe(false);
  });

  it('does not infer MCP rows from capability names or marketplace tags', () => {
    const textOnlyInstalled: PluginItem = {
      ...installedPlugin,
      id: 'mcp-looking-plugin',
      manifest: {
        ...installedPlugin.manifest!,
        permissions: ['mcp:browser'],
        tools: ['open', 'mcp.browser'],
        commands: ['start-mcp'],
      },
    };
    const tagOnlyMarketplace: MarketplacePlugin = {
      ...marketplacePlugin,
      id: 'mcp-tag-only',
      tags: ['mcp'],
    };

    expect(
      buildCodexManageRows({
        tab: 'mcps',
        installed: [textOnlyInstalled],
        marketplace: [tagOnlyMarketplace],
      })
    ).toEqual([]);

    const includeItems = buildCodexPluginDetail({
      kind: 'installed',
      plugin: textOnlyInstalled,
    }).includeItems;
    expect(includeItems.some((item) => item.kind === 'mcp')).toBe(false);
    expect(includeItems).toContainEqual(
      expect.objectContaining({ kind: 'tool', title: 'mcp.browser', statusLabel: 'Included' })
    );
  });

  it('keeps App and MCP tabs empty without runtime metadata while building skill rows', () => {
    const mcpPlugin: PluginItem = {
      ...installedPlugin,
      manifest: {
        ...installedPlugin.manifest!,
        permissions: ['browser', 'mcp:browser'],
        tools: ['open', 'mcp.browser'],
      },
    };
    const skillMarketplace: MarketplacePlugin = {
      ...marketplacePlugin,
      id: 'skill-pack',
      name: 'Skill Pack',
      tags: ['skill', 'mcp'],
    };

    expect(
      buildCodexManageRows({
        tab: 'apps',
        installed: [mcpPlugin],
        marketplace: [marketplacePlugin],
      })
    ).toEqual([]);

    expect(
      buildCodexManageRows({
        tab: 'mcps',
        installed: [mcpPlugin],
        marketplace: [skillMarketplace],
      })
    ).toEqual([]);

    expect(
      buildCodexManageRows({
        tab: 'skills',
        installed: [mcpPlugin],
        marketplace: [skillMarketplace],
      })
    ).toEqual([
      expect.objectContaining({ pluginId: 'browser', kind: 'skill', title: 'browser' }),
      expect.objectContaining({ pluginId: 'skill-pack', kind: 'skill', actionLabel: 'Install' }),
    ]);
  });

  it('builds Codex third-level manage item details', () => {
    const skillRow = buildCodexManageRows({
      tab: 'skills',
      installed: [installedPlugin],
      marketplace: [],
    })[0];

    const detail = buildCodexManageItemDetail({
      row: skillRow,
      installed: [installedPlugin],
      marketplace: [],
    });

    expect(detail).toEqual(
      expect.objectContaining({
        id: 'browser:skill:browser',
        pluginId: 'browser',
        kind: 'skill',
        title: 'browser',
        parentPluginName: 'Browser',
        statusLabel: 'Enabled',
        statusTone: 'ready',
        primaryAction: 'Open',
        menuActions: ['Open parent plugin', 'Copy link', 'Disable', 'Uninstall'],
      })
    );
    expect(detail?.information).toContainEqual({ label: 'Type', value: 'Skill' });
    expect(detail?.includes).toContainEqual({ label: 'Skill', value: 'browser' });
    expect(detail?.setupItems).toContain('Available to Oria when Browser is enabled.');
  });

  it('builds disabled third-level manage item details with enable actions', () => {
    const disabledPlugin: PluginItem = { ...installedPlugin, enabled: false };
    const skillRow = buildCodexManageRows({
      tab: 'skills',
      installed: [disabledPlugin],
      marketplace: [],
    })[0];

    const detail = buildCodexManageItemDetail({
      row: skillRow,
      installed: [disabledPlugin],
      marketplace: [],
    });

    expect(skillRow).toEqual(expect.objectContaining({ enabled: false }));
    expect(detail).toEqual(
      expect.objectContaining({
        statusLabel: 'Disabled',
        statusTone: 'disabled',
        primaryAction: 'Enable',
        menuActions: ['Open parent plugin', 'Copy link', 'Enable', 'Uninstall'],
      })
    );
    expect(detail?.setupItems).toContain('Enable Browser to use this skill.');
  });

  it('builds not-installed third-level manage item details with install menu action', () => {
    const skillMarketplace: MarketplacePlugin = {
      ...marketplacePlugin,
      id: 'skill-pack',
      name: 'Skill Pack',
      tags: ['skill'],
    };
    const skillRow = buildCodexManageRows({
      tab: 'skills',
      installed: [],
      marketplace: [skillMarketplace],
    })[0];

    const detail = buildCodexManageItemDetail({
      row: skillRow,
      installed: [],
      marketplace: [skillMarketplace],
    });

    expect(detail).toEqual(
      expect.objectContaining({
        statusLabel: 'Not installed',
        statusTone: 'required',
        primaryAction: 'Install',
        menuActions: ['Open parent plugin', 'Install', 'Copy link'],
      })
    );
    expect(detail?.setupItems).toContain('Install Skill Pack to use this skill.');
  });

  it('builds marketplace filter options and filters marketplace rows', () => {
    const rows = buildMarketplaceRows({
      installed: [installedPlugin],
      marketplace: [marketplacePlugin, browserMarketplacePlugin],
    });

    expect(buildMarketplaceFilterOptions(rows)).toEqual([
      { id: 'all', label: 'All', count: 2 },
      { id: 'automation', label: 'Automation', count: 1 },
      { id: 'browser', label: 'Browser', count: 1 },
    ]);
    expect(filterMarketplaceRows(rows, { categoryId: 'browser', query: 'playwright' })).toEqual([
      expect.objectContaining({ id: 'playwright-browser' }),
    ]);
  });

  it('builds Codex browse filters for marketplace and category controls', () => {
    const cards = [
      buildCodexPluginCard({ kind: 'installed', plugin: installedPlugin }),
      buildCodexPluginCard({ kind: 'marketplace', plugin: marketplacePlugin }),
      buildCodexPluginCard({ kind: 'marketplace', plugin: browserMarketplacePlugin }),
    ];

    expect(buildCodexBrowseMarketplaceOptions(cards)).toEqual([
      { id: 'all', label: 'All sources', count: 3 },
    ]);
    expect(buildCodexBrowseCategoryOptions(cards)).toEqual([
      { id: 'all', label: 'All' },
      { id: 'automation', label: 'Automation', count: 1 },
      { id: 'browser', label: 'Browser', count: 1 },
      { id: 'bundled', label: 'Bundled', count: 1 },
    ]);
    expect(filterCodexBrowseCards(cards, { categoryId: 'browser' })).toEqual([
      expect.objectContaining({ id: 'playwright-browser' }),
    ]);
  });

  it('builds Codex hero slides from create plugin and visible plugin cards', () => {
    const cards = [
      buildCodexPluginCard({ kind: 'installed', plugin: installedPlugin }),
      buildCodexPluginCard({ kind: 'marketplace', plugin: marketplacePlugin }),
      buildCodexPluginCard({ kind: 'marketplace', plugin: browserMarketplacePlugin }),
    ];

    expect(buildCodexPluginHeroSlides(cards)).toEqual([
      { kind: 'create-plugin', id: 'create-plugin' },
      { kind: 'plugin', id: 'browser', plugin: expect.objectContaining({ title: 'Browser' }) },
      {
        kind: 'plugin',
        id: 'computer-use',
        plugin: expect.objectContaining({ title: 'Computer Use' }),
      },
      {
        kind: 'plugin',
        id: 'playwright-browser',
        plugin: expect.objectContaining({ title: 'Playwright Browser' }),
      },
    ]);
  });

  it('builds Codex manage tabs with counts', () => {
    // Skills have their dedicated page; plugin management exposes registered capabilities only.
    const tabs = buildCodexPluginManageTabs({
      pluginsCount: 2,
      appsCount: 0,
      mcpsCount: 1,
      marketplacesCount: 2,
    });

    expect(tabs).toEqual([
      { id: 'plugins', label: 'Plugins', count: 2 },
      { id: 'apps', label: 'Apps', count: 0 },
      { id: 'mcps', label: 'MCPs', count: 1 },
      { id: 'marketplace', label: 'Marketplace', count: 2 },
    ]);
  });

  it('builds install dialog content with Codex setup sections', () => {
    const dialog = buildCodexPluginInstallDialog(marketplacePlugin);

    expect(dialog.title).toBe('Install Computer Use');
    expect(dialog.primaryAction).toBe('Install');
    expect(dialog.developerLine).toBe('Developed by OpenAI');
    expect(dialog.sections.map((section) => section.title)).toEqual([
      'About',
      'Capabilities',
      'Includes',
      'Required apps and extensions',
    ]);
    expect(dialog.sections[1].items).toContain('desktop');
    expect(dialog.sections[2].items).toEqual(['Plugin']);
    expect(dialog.requiredConnections).toEqual([]);
    expect(dialog.personalizationToggle).toBeNull();
  });

  it('builds Codex skill groups for installed and recommended sections', () => {
    const groups = buildCodexSkillGroups([
      {
        id: 'browser',
        name: 'Browser',
        filePath: '/skills/browser/SKILL.md',
        enabled: true,
        tags: ['installed'],
      },
    ]);

    expect(groups).toEqual([
      {
        id: 'installed',
        title: 'Installed',
        skills: [expect.objectContaining({ name: 'Browser' })],
      },
      {
        id: 'recommended',
        title: 'Recommended',
        skills: [],
      },
    ]);
  });

  it('builds the Codex add marketplace dialog contract', () => {
    const dialog = buildCodexAddMarketplaceDialog();

    expect(dialog.title).toBe('Add marketplace');
    expect(dialog.subtitle).toBe(
      'Add a plugin marketplace from a GitHub repo, Git URL, or local folder'
    );
    expect(dialog.fields).toEqual([
      {
        id: 'source',
        label: 'Source',
        placeholder: 'openai/plugins or git@github.com:org/repo.git',
        required: true,
        multiline: false,
      },
      {
        id: 'refName',
        label: 'Git ref',
        placeholder: 'main',
        required: false,
        multiline: false,
      },
      {
        id: 'sparsePaths',
        label: 'Sparse paths',
        placeholder: 'plugins/codex',
        required: false,
        multiline: true,
      },
    ]);
    expect(dialog.cancelLabel).toBe('Cancel');
    expect(dialog.submitLabel).toBe('Add marketplace');
    expect(dialog.sourceRequiredMessage).toBe('Enter a marketplace source');
  });

  it('builds Codex creation prompts for plugin and skill chat starts', () => {
    expect(buildCodexCreationPrompt('plugin')).toContain('Create a plugin');
    expect(buildCodexCreationPrompt('plugin')).toContain('tools, docs, and ways of working');
    expect(buildCodexCreationPrompt('skill')).toContain('Create a skill');
    expect(buildCodexCreationPrompt('skill')).toContain('SKILL.md');
  });

  it('builds Codex try-in-chat prompts for plugin activation', () => {
    expect(
      buildCodexTryInChatPrompt({
        id: 'browser',
        title: 'Browser',
        defaultPrompt: 'Open and inspect local web targets.',
      })
    ).toBe('@Browser Open and inspect local web targets.');
    expect(buildCodexTryInChatPrompt({ id: 'computer-use', title: 'Computer Use' })).toBe(
      '@Computer Use'
    );
  });
});
