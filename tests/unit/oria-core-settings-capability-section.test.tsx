import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CAPABILITIES_CHANGED_EVENT,
  notifyCapabilitiesChanged,
} from '../../src/shared/lib/capabilityLifecycle';
import { SettingsCapabilitySection } from '../../src/modules/oria-shell/components/SettingsCapabilitySection';
import type { OriaCoreCapabilityHubsController } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs';

function textOf(renderer: RenderedTree): string {
  let text = '';
  const visit = (instance: { children: unknown[] }) => {
    for (const child of instance.children) {
      if (typeof child === 'string') text += child;
      else visit(child as { children: unknown[] });
    }
  };
  visit(renderer.root as unknown as { children: unknown[] });
  return text;
}

// The skills panel reads its hub state eagerly; an empty-state controller is
// enough for a mount test (no user interactions are exercised here).
function emptyHubController(): OriaCoreCapabilityHubsController {
  return {
    open: true,
    hub: 'skills',
    loading: false,
    error: null,
    lists: { skills: [] },
    detail: null,
    detailLoading: false,
    detailError: null,
    ops: {},
    usage: {},
    kanban: {},
    achievements: {},
    skillsHub: {
      query: '',
      pendingDelete: null,
      actions: {},
      toggling: {},
      preview: null,
      sources: null,
      search: null,
      sourcesLoading: false,
      sourcesOffline: false,
      searchOffline: false,
      searching: false,
    },
    webhookMutation: {},
    cronMutation: {},
    cronProfile: null,
    setCronProfile: vi.fn(),
    mcpMutation: {},
    memoryMutation: {},
    curator: {},
    starmapRefreshKey: 0,
    openHub: vi.fn(),
    activateHub: vi.fn(),
    refresh: vi.fn(),
    refreshCronJobs: vi.fn(),
    close: vi.fn(),
    openSkillDetail: vi.fn(),
    openCronJobDetail: vi.fn(),
    openMemoryProviderDetail: vi.fn(),
    openWebhookDetail: vi.fn(),
    closeDetail: vi.fn(),
    runOp: vi.fn(),
    setUsageDays: vi.fn(),
    openKanbanBoard: vi.fn(),
    rescanAchievements: vi.fn(),
    toggleSkill: vi.fn(),
    loadSkillHubSources: vi.fn(),
    searchSkillHub: vi.fn(),
    previewSkillHub: vi.fn(),
    scanSkillHub: vi.fn(),
    installSkill: vi.fn(),
    requestSkillDelete: vi.fn(),
    cancelSkillDelete: vi.fn(),
    confirmSkillDelete: vi.fn(),
    updateSkills: vi.fn(),
    closeSkillHubPreview: vi.fn(),
    enableWebhooks: vi.fn(),
    createWebhook: vi.fn(),
    requestWebhookDelete: vi.fn(),
    cancelWebhookDelete: vi.fn(),
    confirmWebhookDelete: vi.fn(),
    toggleWebhook: vi.fn(),
    clearWebhookCreated: vi.fn(),
    loadCronFormData: vi.fn(),
    createCronJob: vi.fn(),
    updateCronJob: vi.fn(),
    pauseCronJob: vi.fn(),
    resumeCronJob: vi.fn(),
    triggerCronJob: vi.fn(),
    requestCronDelete: vi.fn(),
    cancelCronDelete: vi.fn(),
    confirmCronDelete: vi.fn(),
    instantiateBlueprint: vi.fn(),
    testMcpServer: vi.fn(),
    toggleMcpServer: vi.fn(),
    installMcpEntry: vi.fn(),
    startMcpOAuth: vi.fn(),
    startMemoryProviderOAuth: vi.fn(),
    refreshMemoryProviderOAuth: vi.fn(),
    requestMemoryReset: vi.fn(),
    cancelMemoryReset: vi.fn(),
    confirmMemoryReset: vi.fn(),
    dismissMemoryResetResult: vi.fn(),
    loadCuratorStatus: vi.fn(),
    setCuratorPaused: vi.fn(),
    requestRunCurator: vi.fn(),
    cancelRunCurator: vi.fn(),
    confirmRunCurator: vi.fn(),
  };
}

// Single-area theme tabs (skills / plugins): exactly one panel
// renders per theme. The plugin hook tolerates a partial plugins API and
// falls back with the settings copy when the desktop registry is absent.
beforeEach(() => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      electronAPI: {
        plugins: { list: async () => ({ ok: true, plugins: [] }) },
      },
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SettingsCapabilitySection single-area theme tabs', () => {
  const renderSection = async (
    language: 'zh' | 'en',
    initialTheme?: 'skills' | 'plugins',
    controller = emptyHubController(),
    page: 'discover' | 'skills' | 'mcp' = 'discover'
  ) => {
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = create(
        <SettingsCapabilitySection
          page={page}
          controller={controller}
          projects={[]}
          language={language}
          initialTheme={initialTheme}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    return renderer!;
  };

  const radioFor = (renderer: RenderedTree, label: string) =>
    renderer.root
      .findAllByProps({ role: 'radio' })
      .find((radio) => radio.children.join('') === label);

  it('starts with the installed skill inventory and keeps Hermes marketplace on demand', async () => {
    const controller = emptyHubController();
    controller.lists.skills = [
      {
        name: 'My installed skill',
        description: 'Local capability in Hermes',
        category: 'data',
        provenance: 'agent',
        enabled: false,
        usage: 0,
      },
    ];
    const renderer = await renderSection('en', undefined, controller);
    expect(textOf(renderer)).toContain('My installed skill');
    expect(textOf(renderer)).toContain('Local capability in Oria Core');
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-skill-hub-search-input': true })
    ).toHaveLength(0);
    expect(controller.loadSkillHubSources).not.toHaveBeenCalled();
    await act(async () => {
      radioFor(renderer, 'Skill marketplace')!.props.onClick();
    });
    expect(controller.loadSkillHubSources).toHaveBeenCalledTimes(1);
    expect(textOf(renderer).match(/Search, preview, and install new skills/g)).toHaveLength(1);
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-skill-hub-search-input': true })
    ).toHaveLength(1);
    expect(textOf(renderer)).not.toContain('My installed skill');
    await act(async () => {
      radioFor(renderer, 'Installed')!.props.onClick();
    });
    expect(textOf(renderer)).toContain('My installed skill');
  });

  it('shows a muted notice and a retry on the marketplace when sources are offline', async () => {
    const controller = emptyHubController();
    controller.skillsHub.sourcesOffline = true;
    const renderer = await renderSection('zh', undefined, controller);
    expect(textOf(renderer)).not.toContain('暂时无法连接技能市场来源');
    await act(async () => radioFor(renderer, '技能市场')!.props.onClick());
    const notice = renderer.root
      .findAllByProps({ role: 'status' })
      .find((row) => row.children.includes('暂时无法连接技能市场来源。'));
    expect(notice).toBeDefined();
    expect(notice?.parent?.props.className).toContain('text-text-400');
    expect(renderer.root.findAllByProps({ 'data-oria-core-skill-hub-error': true })).toHaveLength(
      0
    );
    const retry = renderer.root
      .findAllByType('button')
      .find((button) => button.children.includes('重试'));
    await act(async () => retry!.props.onClick());
    expect(controller.loadSkillHubSources).toHaveBeenLastCalledWith(true);
  });

  it('keeps a cached marketplace preview out of the installed landing page', async () => {
    const controller = emptyHubController();
    controller.lists.skills = [
      {
        name: 'Local skill',
        description: '',
        category: '',
        provenance: 'agent',
        enabled: true,
        usage: 0,
      },
    ];
    controller.skillsHub.sources = {
      sources: [],
      indexAvailable: true,
      featured: [],
      installed: {},
    };
    controller.skillsHub.preview = {
      name: 'Uninstalled market skill',
      description: 'Available from the Hermes marketplace',
      source: 'community',
      identifier: 'community:market-skill',
      trustLevel: 'community',
      repo: null,
      tags: [],
      skillMd: '# Market skill',
      files: [],
    };
    const renderer = await renderSection('en', undefined, controller);
    expect(textOf(renderer)).toContain('Local skill');
    expect(textOf(renderer)).not.toContain('Uninstalled market skill');
    expect(renderer.root.findAllByProps({ 'data-oria-core-skill-install': true })).toHaveLength(0);
    await act(async () => {
      radioFor(renderer, 'Skill marketplace')!.props.onClick();
    });
    expect(textOf(renderer)).toContain('Uninstalled market skill');
    expect(textOf(renderer)).toContain('Available from the Oria Core marketplace');
    await act(async () => {
      renderer.root.findByProps({ 'data-oria-core-skill-install': true }).props.onClick();
    });
    expect(controller.installSkill).toHaveBeenCalledWith('community:market-skill');
  });

  it('sanitizes localized skill copy and marketplace source labels', async () => {
    const controller = emptyHubController();
    const candidate = {
      name: 'Sample skill',
      description: 'Configure in Hermes',
      source: 'hermes-index',
      identifier: 'sample:skill',
      trustLevel: 'community' as const,
      repo: null,
      tags: [],
    };
    controller.skillsHub.sources = {
      sources: [
        {
          id: 'hermes-index',
          label: 'Hermes Index',
          available: true,
          rateLimited: false,
          searchable: true,
        },
      ],
      indexAvailable: true,
      featured: [candidate],
      installed: {},
    };
    const localizeSkillDescriptions = vi.fn(async ({ entries }) =>
      Object.fromEntries(
        entries.map(({ name }: { name: string }) => [name, '在 Hermes 中设置示例'])
      )
    );
    Object.assign(window.electronAPI!, { oriaCore: { localizeSkillDescriptions } });
    const renderer = await renderSection('zh', undefined, controller);
    await act(async () => {
      radioFor(renderer, '技能市场')!.props.onClick();
    });

    expect(textOf(renderer)).not.toContain('Hermes');
    expect(textOf(renderer)).toContain('Oria 核心引擎 Index');
    expect(textOf(renderer)).toContain('在 Oria 核心引擎 中设置示例');
    renderer.root.findByProps({ 'data-oria-core-skill-preview': true }).props.onClick();
    expect(controller.previewSkillHub).toHaveBeenCalledWith('sample:skill');
  });

  it('separates configured MCP servers from discoverable catalog installs', async () => {
    const controller = emptyHubController();
    controller.lists.mcp = {
      diagnostics: [],
      servers: [
        {
          name: 'Configured MCP',
          transport: 'stdio',
          command: 'node',
          url: null,
          args: [],
          enabled: false,
          tools: [],
        },
      ],
      entries: [
        {
          name: 'Catalog MCP',
          source: 'community',
          enabled: false,
          needsInstall: true,
          description: 'Download this server',
          transport: 'stdio',
          installed: false,
          authType: 'none',
          requiredEnv: [],
        },
      ],
    };
    controller.lists.mcp.servers.push({ ...controller.lists.mcp.servers[0], name: 'cua-driver' });
    controller.lists.mcp.entries.push({ ...controller.lists.mcp.entries[0], name: 'Superpowers' });
    controller.mcpMutation = { tests: {}, toggling: {}, installs: {}, oauth: {}, error: null };
    const renderer = await renderSection('en', undefined, controller, 'mcp');
    expect(textOf(renderer)).toContain('Configured MCP');
    expect(textOf(renderer)).not.toContain('cua-driver');
    expect(textOf(renderer)).not.toContain('Catalog MCP');
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-mcp-install-toggle': true })
    ).toHaveLength(0);
    await act(async () => {
      radioFor(renderer, 'Discover')!.props.onClick();
    });
    expect(textOf(renderer)).toContain('Catalog MCP');
    expect(textOf(renderer)).not.toContain('Superpowers');
    expect(textOf(renderer)).not.toContain('Configured MCP');
    await act(async () => {
      renderer.root.findByProps({ 'data-oria-core-mcp-install-toggle': true }).props.onClick();
    });
    expect(renderer.root.findAllByProps({ 'data-oria-core-mcp-install-form': true })).toHaveLength(
      1
    );
    await act(async () => {
      renderer.root
        .findByProps({ 'data-oria-core-mcp-install-form': true })
        .props.onSubmit({ preventDefault() {} });
    });
    expect(controller.installMcpEntry).toHaveBeenCalledWith('Catalog MCP', {});
    await act(async () => {
      radioFor(renderer, 'Installed')!.props.onClick();
    });
    expect(textOf(renderer)).toContain('Configured MCP');
    await act(async () => {
      renderer.root.findByProps({ 'data-oria-core-mcp-test': true }).props.onClick();
    });
    expect(controller.testMcpServer).toHaveBeenCalledWith('Configured MCP');
  });

  it('lands on the skills theme and renders exactly one panel', async () => {
    const renderer = await renderSection('en');
    const text = textOf(renderer);
    expect(text).toContain('Skills');
    expect(text).toContain('Plugins');
    expect(text).not.toContain('Toolsets');
    // 单区域：默认技能主题不挂插件段。
    expect(text).not.toContain('Manage local plugins and Oria reference plugins.');
  });

  it('moves a plugin from Marketplace into Installed after the real hook refreshes its installation', async () => {
    let installed = false;
    Object.assign(window.electronAPI.plugins!, {
      listBuiltin: async () => [
        {
          id: 'downloadable-plugin',
          name: 'Downloadable plugin',
          description: 'Available capability',
          kind: 'skills-package',
          installed,
          enabled: installed,
          status: installed ? 'available' : 'not-installed',
          installable: true,
        },
      ],
      listMarketplace: async () => [],
      installOrUpdateBuiltin: async () => {
        installed = true;
        return [];
      },
    });
    const changed = vi.fn();
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, changed);
    const renderer = await renderSection('en', 'plugins');
    const buttonFor = (label: string) =>
      renderer.root.findAllByType('button').find((button) => button.children.join('') === label)!;
    expect(textOf(renderer)).not.toContain('Downloadable plugin');
    await act(async () => {
      buttonFor('Marketplace').props.onClick();
    });
    expect(textOf(renderer)).toContain('Downloadable plugin');
    await act(async () => {
      buttonFor('Install').props.onClick();
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(textOf(renderer)).not.toContain('Downloadable plugin');
    await act(async () => {
      buttonFor('Installed').props.onClick();
    });
    expect(textOf(renderer)).toContain('Downloadable plugin');
    expect(renderer.root.findAllByProps({ role: 'switch', 'aria-checked': true })).toHaveLength(1);
    installed = false;
    await act(async () => notifyCapabilitiesChanged());
    expect(textOf(renderer)).not.toContain('Downloadable plugin');
    window.removeEventListener(CAPABILITIES_CHANGED_EVENT, changed);
  });

  it('mounts the plugin management section on the plugins theme', async () => {
    const renderer = await renderSection('en');
    await act(async () => {
      radioFor(renderer, 'Plugins')!.props.onClick();
    });

    const text = textOf(renderer);
    expect(text).toContain('Manage local plugins and Oria reference plugins.');
  });

  it('deep-links straight to the plugins theme via initialTheme', async () => {
    const renderer = await renderSection('zh', 'plugins');
    const text = textOf(renderer);
    expect(text).toContain('管理本地插件和 Oria 参考插件');
    expect(text).not.toContain('内置');
  });

  it('exposes Skills and Plugins as the only extension tabs', async () => {
    const renderer = await renderSection('zh', 'plugins');
    expect(radioFor(renderer, '工具集')).toBeUndefined();
    await act(async () => {
      radioFor(renderer, '技能')!.props.onClick();
    });
    expect(textOf(renderer)).not.toContain('管理本地插件和 Oria 参考插件');

    await act(async () => {
      radioFor(renderer, '插件')!.props.onClick();
    });
    expect(textOf(renderer)).toContain('管理本地插件和 Oria 参考插件');
  });
});
