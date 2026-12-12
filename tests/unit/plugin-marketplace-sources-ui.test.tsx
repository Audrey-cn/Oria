import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConfirmStore } from '../../src/shared/ui';
import { PluginManagementSection } from '../../src/features/plugin-management/ui/PluginManagementSection';
import type { MarketplaceSource } from '../../src/features/plugin-management/model';
import { AddMarketplaceDialog } from '../../src/widgets/codex-shell/ui/plugins/AddMarketplaceDialog';

const t: Record<string, string> = {
  plugins: '插件',
  pluginsDesc: '管理插件。',
  pluginAdd: '添加本地插件',
  pluginCancel: '取消',
  pluginRemove: '移除',
  pluginTabInstalled: '已安装',
  pluginTabMarketplace: '市场',
  pluginMarketplaceDesc: '浏览并安装市场技能与社区插件。',
  pluginSearchPlaceholder: '搜索技能或插件…',
  pluginAllCategories: '全部分类',
  skillMarketplaceCountLabel: '个技能',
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
  pluginMarketplaceUpgradeTooltipBuiltIn: '内置市场会自动更新',
  pluginMarketplaceUpgradeTooltipLocal: '只能升级 Git 市场',
  pluginMarketplaceRemoveTooltipBuiltIn: '无法移除内置市场',
  pluginMarketplaceRemoveTooltipConfigured: '仅可移除已配置的市场',
  pluginMarketplaceSourceCount: '{count} 个插件',
  pluginMarketplaceSourcesEmpty: '未找到任何市场',
  pluginMarketplaceKindBuiltin: '内置',
  pluginMarketplaceUpgradeAll: '升级',
  pluginMarketplaceUpgradeAllTooltip: '升级所有市场',
  pluginMarketplaceAlreadyAdded: '{name} 已添加',
  pluginLocal: '本地',
  pluginNoDesktop: '仅桌面端可用',
  pluginError: '插件错误',
  builtinSection: '内置插件',
};

const builtinSource: MarketplaceSource = {
  id: 'openai-bundled',
  name: 'OpenAI bundled marketplace',
  kind: 'builtin',
  pluginCount: 3,
  canUpgrade: false,
  canRemove: false,
};

const gitSource: MarketplaceSource = {
  id: 'team-plugins',
  name: '团队插件市场',
  kind: 'git',
  pluginCount: 7,
  canUpgrade: true,
  canRemove: true,
};

function renderSection(props: Partial<Parameters<typeof PluginManagementSection>[0]> = {}) {
  const base = {
    t,
    plugins: [],
    pluginCapabilities: [],
    pluginError: '',
    isPluginFormOpen: false,
    setIsPluginFormOpen: vi.fn(),
    pluginForm: {
      pluginId: '',
      pluginName: '',
      pluginDescription: '',
      pluginPath: '',
    },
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
    marketplaceSources: [builtinSource, gitSource],
    addMarketplaceSource: vi.fn(async () => undefined),
    removeMarketplaceSource: vi.fn(async () => undefined),
    refreshMarketplaceSource: vi.fn(async () => undefined),
    pluginDetails: null,
    pluginDetailsLoading: false,
    pluginDetailsError: '',
    openPluginDetails: vi.fn(async () => undefined),
    closePluginDetails: vi.fn(),
    installFromMarketplace: vi.fn(async () => true),
    installSkillFromMarketplace: vi.fn(async () => true),
    builtinPlugins: [],
    builtinInstalling: null,
    refreshBuiltin: vi.fn(async () => undefined),
    setBuiltinEnabled: vi.fn(async () => undefined),
    installOrUpdateBuiltin: vi.fn(async () => undefined),
    ...props,
  } as Parameters<typeof PluginManagementSection>[0];
  return create(<PluginManagementSection {...base} />);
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

const inputSetter = (input: { props: { onChange: (e: unknown) => void } }, value: string) =>
  input.props.onChange({ target: { value } });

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

describe('marketplace folder selection', () => {
  const pickLocalPath = vi.fn<() => Promise<string | null>>();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    pickLocalPath.mockReset();
    vi.stubGlobal('window', {
      ...window,
      electronAPI: { ...window.electronAPI, modelSettings: { pickLocalPath } },
    });
  });

  it('preserves canceled drafts and replaces duplicate Git sources only on explicit selection', async () => {
    const addMarketplaceSource = vi.fn(async () => undefined);
    const gitUrl = 'https://github.com/team/team-plugins.git';
    const folder = '/Users/example/测试市场 1';
    pickLocalPath.mockResolvedValueOnce(null).mockResolvedValueOnce(folder);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = renderSection({ addMarketplaceSource });
    });
    await act(async () => {
      renderer.root
        .findAllByType('button')
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });
    await act(async () => {
      renderer.root.findByProps({ 'data-plugin-marketplace-add': true }).props.onClick();
    });
    const source = renderer.root.findByProps({ id: 'plugin-marketplace-source' });
    const ref = renderer.root.findByProps({ id: 'plugin-marketplace-ref' });
    const sparse = renderer.root.findByProps({ id: 'plugin-marketplace-sparse' });
    const form = renderer.root.findByProps({ 'data-plugin-marketplace-add-form': true });
    const picker = source.parent!.findByType('button');
    expect(picker.props.type).toBe('button');
    await act(async () => {
      inputSetter(source, gitUrl);
      inputSetter(ref, 'release');
      inputSetter(sparse, 'plugins/codex');
    });
    await act(async () => form.props.onSubmit({ preventDefault: vi.fn() }));
    expect(form.findAllByProps({ role: 'alert' })).toHaveLength(1);

    await act(async () => picker.props.onClick());
    expect(pickLocalPath).toHaveBeenCalledWith('plugin-source');
    expect([source.props.value, ref.props.value, sparse.props.value]).toEqual([
      gitUrl,
      'release',
      'plugins/codex',
    ]);
    expect(form.findAllByProps({ role: 'alert' })).toHaveLength(1);

    await act(async () => picker.props.onClick());
    expect(form.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect([source.props.value, ref.props.value, sparse.props.value]).toEqual([folder, '', '']);
    expect(addMarketplaceSource).not.toHaveBeenCalled();
    await act(async () => form.props.onSubmit({ preventDefault: vi.fn() }));
    expect(addMarketplaceSource).toHaveBeenCalledWith({
      source: folder,
      refName: undefined,
      sparsePaths: undefined,
    });
    await act(async () => renderer.unmount());
  });

  it('fills the shared dialog without submitting and leaves the selected directory editable', async () => {
    const onSubmit = vi.fn();
    const folder = 'C:\\Users\\example\\Plugin Market';
    pickLocalPath.mockResolvedValueOnce(folder);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<AddMarketplaceDialog onCancel={vi.fn()} onSubmit={onSubmit} />);
    });
    const source = renderer.root.findByProps({ id: 'codex-add-marketplace-source' });
    const ref = renderer.root.findByProps({ id: 'codex-add-marketplace-refName' });
    const sparse = renderer.root.findByProps({ id: 'codex-add-marketplace-sparsePaths' });
    const picker = source.parent!.findByType('button');
    expect(picker.props.type).toBe('button');
    await act(async () => {
      inputSetter(source, 'git@github.com:team/plugins.git');
      inputSetter(ref, 'release');
      inputSetter(sparse, 'plugins/codex');
    });
    await act(async () => picker.props.onClick());
    expect(pickLocalPath).toHaveBeenCalledWith('plugin-source');
    expect([source.props.value, ref.props.value, sparse.props.value]).toEqual([folder, '', '']);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(renderer.root.findByProps({ type: 'submit' }).props.disabled).toBe(false);
    await act(async () => inputSetter(source, folder + ' 2'));
    await act(async () =>
      renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })
    );
    expect(onSubmit).toHaveBeenCalledWith({ source: folder + ' 2', refName: '', sparsePaths: '' });
    await act(async () => renderer.unmount());
  });
});

describe('plugin marketplace sources card (Codex appsPage.marketplace 对齐)', () => {
  it('renders source rows with kind badge, count, and disabled built-in actions', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection();
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });

    const text = textOf(renderer!);
    expect(text).toContain('市场');
    expect(text).toContain('添加插件市场');
    expect(text).toContain('内置');
    expect(text).toContain('3 个插件');
    expect(text).toContain('7 个插件');

    const upgradeButtons = renderer!.root.findAllByProps({
      'data-plugin-marketplace-upgrade': true,
    });
    expect(upgradeButtons[0].props.disabled).toBe(true);
    expect(upgradeButtons[0].props.title).toBe('内置市场会自动更新');
    expect(upgradeButtons[1].props.disabled).toBe(false);
    const removeButtons = renderer!.root.findAllByProps({
      'data-plugin-marketplace-remove': true,
    });
    expect(removeButtons[0].props.disabled).toBe(true);
    expect(removeButtons[0].props.title).toBe('无法移除内置市场');
    expect(removeButtons[1].props.disabled).toBe(false);
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('submits the add-marketplace form with source, git ref, and sparse paths', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const addMarketplaceSource = vi.fn(async () => undefined);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection({ addMarketplaceSource });
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-plugin-marketplace-add': true }).props.onClick();
    });
    await act(async () => {
      inputSetter(
        renderer!.root.findByProps({ id: 'plugin-marketplace-source' }),
        'openai/plugins'
      );
      inputSetter(renderer!.root.findByProps({ id: 'plugin-marketplace-ref' }), 'release');
      inputSetter(renderer!.root.findByProps({ id: 'plugin-marketplace-sparse' }), 'plugins/codex');
    });
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-plugin-marketplace-add-form': true })
        .props.onSubmit({ preventDefault: vi.fn() });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(addMarketplaceSource).toHaveBeenCalledWith({
      source: 'openai/plugins',
      refName: 'release',
      sparsePaths: 'plugins/codex',
    });
    expect(
      renderer!.root.findAllByProps({ 'data-plugin-marketplace-add-form': true })
    ).toHaveLength(0);
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('removes a configured marketplace only after confirmation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const removeMarketplaceSource = vi.fn(async () => undefined);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection({ removeMarketplaceSource });
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });
    const removeButtons = renderer!.root.findAllByProps({
      'data-plugin-marketplace-remove': true,
    });
    await act(async () => {
      removeButtons[1].props.onClick();
    });

    const confirmation = useConfirmStore.getState().state;
    expect(confirmation?.title).toBe('是否移除「团队插件市场」？');
    expect(confirmation?.message).toBe(
      '这会从你的配置中移除该市场。除非你重新添加，否则其插件不会显示。'
    );
    expect(removeMarketplaceSource).not.toHaveBeenCalled();

    await act(async () => {
      useConfirmStore.getState().resolveConfirm(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(removeMarketplaceSource).toHaveBeenCalledWith('team-plugins');

    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('upgrades every upgradable source from the upgrade-all button', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const refreshMarketplaceSource = vi.fn(async () => undefined);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection({ refreshMarketplaceSource });
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });

    const upgradeAllButton = renderer!.root.findByProps({
      'data-plugin-marketplace-upgrade-all': true,
    });
    expect(upgradeAllButton.props.title).toBe('升级所有市场');
    await act(async () => {
      upgradeAllButton.props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(refreshMarketplaceSource).toHaveBeenCalledTimes(1);
    expect(refreshMarketplaceSource).toHaveBeenCalledWith('team-plugins');
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('hides the upgrade-all button when nothing is upgradable', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection({ marketplaceSources: [builtinSource] });
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });

    expect(
      renderer!.root.findAllByProps({ 'data-plugin-marketplace-upgrade-all': true })
    ).toHaveLength(0);
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('blocks duplicate marketplace submissions with an inline hint and zero IPC calls', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const addMarketplaceSource = vi.fn(async () => undefined);
    const existing: MarketplaceSource = {
      id: 'openai-plugins',
      name: 'openai/plugins',
      kind: 'git',
      pluginCount: 4,
      canUpgrade: true,
      canRemove: true,
    };
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = await renderSection({
        marketplaceSources: [builtinSource, existing],
        addMarketplaceSource,
      });
    });
    await act(async () => {
      renderer!.root
        .findAllByProps({ type: 'button' })
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-plugin-marketplace-add': true }).props.onClick();
    });
    await act(async () => {
      inputSetter(
        renderer!.root.findByProps({ id: 'plugin-marketplace-source' }),
        'openai/plugins.git'
      );
    });
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-plugin-marketplace-add-form': true })
        .props.onSubmit({ preventDefault: vi.fn() });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(addMarketplaceSource).not.toHaveBeenCalled();
    expect(
      renderer!.root.findByProps({ 'data-plugin-marketplace-duplicate': true }).children
    ).toEqual(['openai/plugins 已添加']);
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
  });
});

describe('installed-first plugin inventory', () => {
  it('keeps uninstalled builtins and inactive references in Marketplace while preserving installed controls', async () => {
    const setBuiltinEnabled = vi.fn(async () => undefined);
    const setPluginEnabled = vi.fn(async () => undefined);
    const installOrUpdateBuiltin = vi.fn(async () => undefined);
    const removePlugin = vi.fn(async () => undefined);
    const openPluginDetails = vi.fn(async () => undefined);
    let renderer: RenderedTree | undefined;
    await act(async () => {
      renderer = renderSection({
        t: {
          ...t,
          pluginDetailsAction: 'Details',
          pluginEnabled: 'Enabled',
          pluginDisabled: 'Disabled',
          builtinInstall: 'Install preset',
        },
        builtinPlugins: [
          {
            id: 'ready',
            name: 'Installed builtin',
            description: '',
            kind: 'tool-group',
            installed: true,
            enabled: false,
            status: 'available',
            installable: false,
          },
          {
            id: 'preset',
            name: 'Uninstalled preset',
            description: '',
            kind: 'skills-package',
            installed: false,
            enabled: false,
            status: 'not-installed',
            installable: true,
          },
        ],
        plugins: [
          {
            id: 'local',
            name: 'Disabled local plugin',
            description: '',
            source: 'local',
            enabled: false,
            status: 'disabled',
            updatedAt: '',
          },
          {
            id: 'active-reference',
            name: 'Active reference',
            description: '',
            source: 'bundled-reference',
            enabled: true,
            status: 'available',
            updatedAt: '',
          },
          {
            id: 'inactive-reference',
            name: 'Inactive reference',
            description: '',
            source: 'bundled-reference',
            enabled: false,
            status: 'available',
            updatedAt: '',
          },
        ],
        setBuiltinEnabled,
        setPluginEnabled,
        installOrUpdateBuiltin,
        removePlugin,
        openPluginDetails,
      });
    });

    expect(textOf(renderer!)).toContain('Installed builtin');
    expect(textOf(renderer!)).toContain('Disabled local plugin');
    expect(textOf(renderer!)).toContain('Active reference');
    expect(textOf(renderer!)).not.toContain('Uninstalled preset');
    expect(textOf(renderer!)).not.toContain('Inactive reference');
    expect(renderer!.root.findAllByProps({ 'data-plugin-marketplace-sources': true })).toHaveLength(
      0
    );
    await act(async () => {
      renderer!.root.findByProps({ 'data-plugin-details-trigger': 'local' }).props.onClick();
      renderer!.root
        .findAllByType('button')
        .find((button) => button.children.join('') === '移除')!
        .props.onClick();
      renderer!.root.findAllByProps({ role: 'switch' })[0].props.onClick();
    });
    expect(openPluginDetails).toHaveBeenCalledWith('local');
    expect(removePlugin).toHaveBeenCalledWith('local');
    expect(setBuiltinEnabled).toHaveBeenCalledWith('ready', true);

    await act(async () => {
      renderer!.root
        .findAllByType('button')
        .find((button) => button.children.join('') === '市场')!
        .props.onClick();
    });
    expect(textOf(renderer!)).toContain('Uninstalled preset');
    expect(textOf(renderer!)).toContain('Inactive reference');
    expect(textOf(renderer!)).not.toContain('Disabled local plugin');
    expect(textOf(renderer!)).not.toContain('Active reference');
    expect(
      renderer!.root.findAll(
        (node) => node.type === 'div' && node.props['data-plugin-marketplace-sources']
      )
    ).toHaveLength(1);
    await act(async () => {
      renderer!.root.findAllByProps({ role: 'switch' })[0].props.onClick();
      renderer!.root
        .findAllByType('button')
        .find((button) => button.children.join('') === 'Install preset')!
        .props.onClick();
    });
    expect(setPluginEnabled).toHaveBeenCalledWith('inactive-reference', true);
    expect(installOrUpdateBuiltin).toHaveBeenCalledWith('preset');
  });
});
