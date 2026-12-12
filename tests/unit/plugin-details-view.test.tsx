import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginManagementSection } from '../../src/features/plugin-management/ui/PluginManagementSection';
import type { PluginDetailsInfo } from '../../src/features/plugin-management/model';

const t: Record<string, string> = {
  plugins: '插件',
  pluginsDesc: '管理插件。',
  pluginAdd: '添加本地插件',
  pluginCancel: '取消',
  pluginRemove: '移除',
  pluginTabInstalled: '已安装',
  pluginTabMarketplace: '市场',
  pluginMarketplaceSourcesTitle: '市场',
  pluginMarketplaceAdd: '添加插件市场',
  pluginMarketplaceAddSubtitle: '从 GitHub 仓库、Git URL 或本地文件夹添加。',
  pluginMarketplaceSourceLabel: '来源',
  pluginMarketplaceSourcePlaceholder: 'openai/plugins 或 git@github.com:org/repo.git',
  pluginMarketplaceRefLabel: 'Git 引用',
  pluginMarketplaceRefPlaceholder: '主分支',
  pluginMarketplaceSparsePathsLabel: '稀疏路径',
  pluginMarketplaceSparsePathsPlaceholder: 'plugins/codex',
  pluginMarketplaceSubmit: '添加市场',
  pluginMarketplaceRemoveTitle: '是否移除「{name}」？',
  pluginMarketplaceRemoveDescription:
    '这会从你的配置中移除该市场。除非你重新添加，否则其插件不会显示。',
  pluginMarketplaceUpgrade: '升级',
  pluginMarketplaceUpgradeAll: '升级',
  pluginMarketplaceUpgradeAllTooltip: '升级所有市场',
  pluginMarketplaceUpgradeTooltipBuiltIn: '内置市场会自动更新',
  pluginMarketplaceUpgradeTooltipLocal: '只能升级 Git 市场',
  pluginMarketplaceRemoveTooltipBuiltIn: '无法移除内置市场',
  pluginMarketplaceRemoveTooltipConfigured: '仅可移除已配置的市场',
  pluginMarketplaceSourceCount: '{count} 个插件',
  pluginMarketplaceSourcesEmpty: '未找到任何市场',
  pluginMarketplaceKindBuiltin: '内置',
  pluginMarketplaceAlreadyAdded: '{name} 已添加',
  pluginMarketplaceDesc: '浏览并安装市场技能与社区插件。',
  pluginSearchPlaceholder: '搜索技能或插件…',
  pluginAllCategories: '全部分类',
  skillMarketplaceCountLabel: '个技能',
  pluginLocal: '本地',
  pluginNoDesktop: '仅桌面端可用',
  pluginError: '插件错误',
  builtinSection: '内置插件',
  pluginPermissions: '权限',
  pluginTools: '工具',
  pluginSkills: '技能',
  pluginRegistryCapabilities: '注册能力',
  pluginRegistryEmpty: '尚未注册能力。',
  pluginManifestMissing: '清单不可用',
  pluginDetailBreadcrumbManage: '管理',
  pluginDetailInformation: '信息',
  pluginDetailInformationVersion: '版本',
  pluginDetailSetup: '设置',
  pluginDetailOpenMcpSettings: '打开 MCP 设置',
  pluginDetailErrorTitle: '无法加载插件',
  pluginDetailLoading: '正在加载',
  pluginDetailMissing: '未找到插件',
  pluginDetailsAction: '详情',
  pluginDetailUpdated: '更新于',
  pluginDetailPath: '路径',
  pluginDetailSource: '来源',
  pluginDetailCalls: '累计调用',
  pluginDetailLastCalled: '最近调用',
  pluginDetailNever: '从未',
  pluginDetailMcpHint: '此插件关联外部 MCP 服务器，可在 MCP 服务器页管理。',
  pluginSave: '保存',
};

const detailsFixture: PluginDetailsInfo = {
  id: 'preview-files',
  name: 'Preview Files',
  description: 'Mock filesystem tools for browser testing.',
  source: 'bundled-reference',
  enabled: true,
  status: 'available',
  path: '/fixtures/preview-files',
  version: '1.4.0',
  updatedAt: '2026-08-27T10:00:00.000Z',
  manifest: {
    name: 'Preview Files',
    version: '1.4.0',
    permissions: ['fs:read'],
    tools: ['list_files', 'read_file'],
    skills: [{ name: 'preview-skill', description: 'demo' }],
  },
  tools: ['list_files', 'read_file'],
  skills: [{ name: 'preview-skill', description: 'demo' }],
  executionStats: { totalCalls: 7, lastCalledAt: '2026-08-27T09:58:00.000Z' },
};

const baseProps = {
  t,
  plugins: [
    {
      id: 'preview-files',
      name: 'Preview Files',
      description: 'Mock filesystem tools for browser testing.',
      source: 'bundled-reference' as const,
      enabled: true,
      status: 'available' as const,
      version: '1.4.0',
      updatedAt: '2026-08-27T10:00:00.000Z',
      manifest: undefined,
    },
  ],
  pluginCapabilities: [{ pluginId: 'preview-files', kind: 'tool', name: 'list_files' }],
  pluginError: '',
  isPluginFormOpen: false,
  setIsPluginFormOpen: vi.fn(),
  pluginForm: { pluginId: '', pluginName: '', pluginDescription: '', pluginPath: '' },
  setPluginForm: vi.fn(),
  addLocalPlugin: vi.fn(async () => undefined),
  setPluginEnabled: vi.fn(async () => undefined),
  removePlugin: vi.fn(async () => undefined),
  marketplacePlugins: [],
  marketplaceSkills: [],
  marketplaceSkillTotal: 0,
  skillMarketplaceError: '',
  installingMarketplaceSkill: null,
  marketplaceSearch: '',
  setMarketplaceSearch: vi.fn(),
  marketplaceCategory: null,
  setMarketplaceCategory: vi.fn(),
  refreshMarketplace: vi.fn(async () => undefined),
  marketplaceSources: [],
  addMarketplaceSource: vi.fn(async () => undefined),
  removeMarketplaceSource: vi.fn(async () => undefined),
  refreshMarketplaceSource: vi.fn(async () => undefined),
  installFromMarketplace: vi.fn(async () => true),
  installSkillFromMarketplace: vi.fn(async () => true),
  builtinPlugins: [],
  builtinInstalling: null,
  refreshBuiltin: vi.fn(async () => undefined),
  setBuiltinEnabled: vi.fn(async () => undefined),
  installOrUpdateBuiltin: vi.fn(async () => undefined),
} as unknown as Parameters<typeof PluginManagementSection>[0];

function renderSection(overrides: Record<string, unknown> = {}) {
  return create(<PluginManagementSection {...baseProps} {...(overrides as object)} />);
}

const textOf = (renderer: RenderedTree): string => {
  let text = '';
  const visit = (instance: { children: unknown[] }) => {
    for (const child of instance.children) {
      if (typeof child === 'string') text += child;
      else visit(child as { children: unknown[] });
    }
  };
  visit(renderer.root as unknown as { children: unknown[] });
  return text;
};

beforeEach(() => {
  vi.stubGlobal('window', {
    electronAPI: { plugins: { list: async () => ({ ok: true, plugins: [] }) } },
    localStorage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('plugin details view (登记册 R6-1 详情分区批)', () => {
  it('renders information and includes sections from getPluginDetails data', () => {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = renderSection({ pluginDetails: detailsFixture });
    });

    const text = textOf(renderer!);
    expect(text).toContain('信息');
    expect(text).toContain('1.4.0');
    expect(text).toContain('更新于');
    expect(text).toContain('/fixtures/preview-files');
    expect(text).toContain('内置');
    expect(text).toContain('累计调用');
    expect(text).toContain('7');
    expect(text).toContain('最近调用');
    expect(text).toContain('fs:read');
    expect(text).toContain('list_files');
    expect(text).toContain('preview-skill');
    expect(text).toContain('tool:list_files');
    expect(renderer!.root.findAllByProps({ 'data-plugin-details-back': true })).toHaveLength(1);
  });

  it('shows never-called placeholder when executionStats.lastCalledAt is absent', () => {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = renderSection({
        pluginDetails: {
          ...detailsFixture,
          executionStats: { totalCalls: 0 },
        },
      });
    });
    expect(textOf(renderer!)).toContain('从未');
  });

  it('shows the loading state while the details IPC is in flight', () => {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = renderSection({ pluginDetailsLoading: true });
    });
    expect(textOf(renderer!)).toContain('正在加载');
  });

  it('shows the error state when the details IPC fails', () => {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = renderSection({ pluginDetailsError: '未找到插件' });
    });
    expect(textOf(renderer!)).toContain('未找到插件');
  });

  it('surfaces the external-MCP hint for external-mcp builtin plugins', () => {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = renderSection({
        pluginDetails: detailsFixture,
        builtinPlugins: [
          {
            id: 'preview-files',
            name: 'Preview Files',
            description: '',
            kind: 'external-mcp',
            enabled: true,
            status: 'available',
            installed: true,
            installable: false,
          },
        ],
      });
    });
    expect(textOf(renderer!)).toContain('此插件关联外部 MCP 服务器');
  });

  it('opens details from the card trigger and returns via the breadcrumb back button', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const openPluginDetails = vi.fn(async () => undefined);
    const closePluginDetails = vi.fn();
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = renderSection({ openPluginDetails, closePluginDetails });
    });

    const trigger = renderer!.root.findByProps({ 'data-plugin-details-trigger': 'preview-files' });
    expect(trigger.children.join('')).toBe('详情');
    await act(async () => {
      trigger.props.onClick();
    });
    expect(openPluginDetails).toHaveBeenCalledWith('preview-files');

    await act(async () => {
      renderer!.update(
        <PluginManagementSection
          {...baseProps}
          pluginDetails={detailsFixture}
          openPluginDetails={openPluginDetails}
          closePluginDetails={closePluginDetails}
        />
      );
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-plugin-details-back': true }).props.onClick();
    });
    expect(closePluginDetails).toHaveBeenCalledTimes(1);
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });
});
