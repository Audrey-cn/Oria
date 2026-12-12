/**
 * Shared UI components, utilities, and constants extracted from SkillsAndPluginsHub.tsx
 * Used by both Plugins pages and Skills page.
 *
 * This file is the main entry point. It owns CSS classes, i18n copy, action
 * utilities, and the clipboard helper.  Heavier UI components are delegated to:
 *   - plugin-layout.tsx   — structural widgets, hooks, dropdowns
 *   - plugin-render-helpers.tsx — plugin cards, hero rail, featured list
 *
 * Every export that consumers used to get from this file is still available
 * here via re-export.
 */

// ─── CSS Classes ───

export const PAGE_BUTTON_CLASSES =
  'no-drag inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-subtle bg-bg-100 px-2.5 text-[14px] font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50';

export const PRIMARY_BUTTON_CLASSES =
  'border-text-100 bg-text-100 [color:hsl(var(--app-bg))] hover:bg-text-200 hover:[color:hsl(var(--app-bg))]';

export const ICON_BUTTON_CLASSES =
  'no-drag inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100';

export const MENU_ITEM_CLASSES =
  'flex h-8 w-full items-center gap-2 rounded px-2 text-left text-[14px] text-text-200 hover:bg-control-hover hover:text-text-100';

export const CODEX_TOP_BUTTON_CLASSES =
  'no-drag inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-control px-2.5 text-[14px] font-medium text-text-100 transition-colors hover:bg-control-hover disabled:opacity-50';

// `scrollbar-gutter:stable` keeps the centered container at the exact same
// x-position on every hub page, whether or not the page scrolls — without it
// the big page title visibly shifts sideways when switching Plugins <-> Skills.
export const PAGE_MAIN_CLASSES =
  'min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-8 [scrollbar-gutter:stable]';

export const PAGE_CONTAINER_CLASSES = 'mx-auto flex w-full max-w-[1088px] flex-col gap-6';

// ─── Copy / i18n ───

export function pluginPanelLanguage(language?: string) {
  return language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export const pluginPanelCopy = {
  en: {
    addPlugin: 'Add plugin',
    addLocalPlugin: 'Add local plugin',
    addMarketplace: 'Add marketplace',
    addMarketplaceSubtitle: 'Add a plugin marketplace from a GitHub repo, Git URL, or local folder',
    addMore: 'Add more',
    all: 'All',
    appsAndExtensions: 'Apps and extensions',
    back: 'Back',
    backToChat: 'Back to chat',
    app: 'App',
    apps: 'Apps',
    adapterUnavailable: (capabilities: string[]) =>
      capabilities.length > 0
        ? `Requires Oria adapters for: ${capabilities.join(', ')}.`
        : 'This plugin requires an Oria runtime adapter.',
    about: 'About',
    available: 'Available',
    browserExtensions: 'Browser extensions',
    bundled: 'Bundled',
    cancel: 'Cancel',
    capabilities: 'Capabilities',
    category: 'Category',
    chooseCategory: 'Choose a category',
    clear: 'Clear',
    clearFilters: 'Clear filters',
    close: 'Close',
    commands: 'Commands',
    connect: 'Connect',
    connectedPluginsAppear: 'Connected plugins and their capabilities will appear here.',
    copyLink: 'Copy link',
    create: 'Create',
    createPlugin: 'Create plugin',
    createSkill: 'Create skill',
    description: 'Description',
    developer: 'Developer',
    developedBy: 'Developed by',
    disable: 'Disable',
    disabled: 'Disabled',
    edit: 'Edit',
    effect: 'Effect',
    enable: 'Enable',
    enabled: 'Enabled',
    finishSetup: 'Finish setup',
    featured: 'Featured',
    from: 'from',
    gitRef: 'Git ref',
    gitRefPlaceholder: 'main',
    includes: 'Includes',
    included: 'Included',
    information: 'Information',
    install: 'Install',
    installed: 'Installed',
    installing: 'Installing',
    local: 'Local',
    manage: 'Manage',
    managePlugins: 'Manage plugins',
    managePluginsDescription:
      'Review installed plugins, included apps, MCP servers, skills, and marketplace sources.',
    marketplace: 'Marketplace',
    marketplaces: 'Marketplaces',
    marketplaceRemoveBody:
      'Oria will remove this marketplace from your configuration. Plugins already installed from this marketplace will remain in Oria.',
    marketplaceRemoveEffect: 'Removes this marketplace source. Installed plugins remain available.',
    marketplaceRemoveTitle: (name: string) => `Remove “${name}”?`,
    mcp: 'MCP',
    mcps: 'MCPs',
    noAdditionalSetup: 'No additional setup is required.',
    needsAdapter: 'Needs adapter',
    noConnectionRequired: 'No connection required',
    noIncludedCapabilities: 'No included capabilities.',
    noItemsFound: (label: string) => `No ${label} found`,
    noItemsMatch: (label: string) => `No ${label} match your filters`,
    noRequiredConnections: 'No required connections.',
    notInstalled: 'Not installed',
    open: 'Open',
    openParentPlugin: 'Open parent plugin',
    plugin: 'Plugin',
    plugins: 'Plugins',
    ready: 'Ready',
    readyForPlugin: 'Ready for this plugin.',
    readyToInstall: 'Ready to install',
    refresh: 'Refresh',
    remove: 'Remove',
    removeBundledPluginBody:
      'This removes the plugin from Oria. Bundled apps will remain installed.',
    removeBundledPluginTitle: (name: string) => `Remove ${name} plugin from Oria`,
    removeFromCodex: 'Remove from Oria',
    removeFromCodexEffect: 'Removes this plugin from Oria',
    disablesInCodex: 'Disables this plugin in Oria',
    required: 'Required',
    requiredAppsAndExtensions: 'Required apps and extensions',
    requiredBeforeUse: 'Required before this plugin can use connected context.',
    requiredConnectionsReady: (ready: number, total: number) =>
      `${ready} of ${total} required connections ready`,
    search: (label: string) => `Search ${label}`,
    setup: 'Setup',
    setupRequired: 'Setup required',
    share: 'Share',
    source: 'Source',
    sourcePlaceholder: 'openai/plugins or git@github.com:org/repo.git',
    sourceRequired: 'Enter a marketplace source',
    sparsePaths: 'Sparse paths',
    sparsePathsPlaceholder: 'plugins/codex',
    skill: 'Skill',
    skills: 'Skills',
    status: 'Status',
    type: 'Type',
    parentPlugin: 'Parent plugin',
    tools: 'Tools',
    tryClearingSearch: 'Try clearing search or choosing a broader filter.',
    tryInChat: 'Try in chat',
    tryItNow: 'Try it now',
    uninstall: 'Uninstall',
    uninstallPluginBody:
      'This will uninstall the plugin, but it will not uninstall any bundled apps.',
    uninstallPluginTitle: (name: string) => `Uninstall ${name} plugin?`,
    update: 'Update',
    updateAvailable: 'Update available',
    workflowPrompt: 'Have a workflow in mind?',
    // Inline-i18n migration keys
    mcpDesktopOnly: 'MCP is only available in the desktop app.',
    pluginReady: (name: string) => `${name} is ready`,
    pluginInstallFailed: (name: string) => `Failed to install ${name}`,
    pluginLinkCopied: 'Plugin link copied',
    pluginLinkPrefix: 'Plugin link',
    pluginEnabled: (name: string) => `${name} enabled`,
    pluginDisabled: (name: string) => `${name} disabled`,
    pluginRemovedFromCodex: (name: string) => `${name} removed from Oria`,
    pluginUninstalled: (name: string) => `${name} uninstalled`,
    itemLinkCopied: 'Item link copied',
    itemLinkPrefix: 'Item link',
    itemEnabled: (name: string) => `${name} enabled`,
    itemDisabled: (name: string) => `${name} disabled`,
    personalization: 'Personalization',
    personalizationLabel: (name: string) => `Allow ${name} to personalize Oria`,
    fromPlugins: 'From plugins',
    heroGithubPrompt: 'Triage PRs and summarize release blockers',
    heroBrowserPrompt: 'Open the latest preview and check the page',
    heroSpreadsheetPrompt: 'Create a weekly project tracker',
    heroPresentationPrompt: 'Draft a client-ready update deck',
    heroSlackPrompt: 'Summarize unread launch discussions',
    heroNotionPrompt: 'Update the product spec from this chat',
    heroComputerPrompt: 'Control local apps from this conversation',
    setupNotInstalled: (kind: string, parent: string) => `Install ${parent} to use this ${kind}.`,
    setupNotEnabled: (kind: string, parent: string) => `Enable ${parent} to use this ${kind}.`,
    setupAvailable: (kind: string, parent: string) =>
      `Available to Oria when ${parent} is enabled.`,
  },
  zh: {
    addPlugin: '新增插件',
    addLocalPlugin: '添加本地插件',
    addMarketplace: '添加市场',
    addMarketplaceSubtitle: '从 GitHub 仓库、Git URL 或本地文件夹添加插件市场',
    addMore: '添加更多',
    all: '全部',
    appsAndExtensions: '应用与扩展',
    back: '返回',
    backToChat: '返回对话',
    app: '应用',
    apps: '应用',
    adapterUnavailable: (capabilities: string[]) =>
      capabilities.length > 0
        ? `需要 Oria 适配器以支持：${capabilities.join(', ')}。`
        : '此插件需要 Oria 运行时适配器。',
    about: '关于',
    available: '可安装',
    browserExtensions: '浏览器扩展',
    bundled: '内置',
    cancel: '取消',
    capabilities: '能力',
    category: '分类',
    chooseCategory: '选择分类',
    clear: '清除',
    clearFilters: '清除筛选',
    close: '关闭',
    commands: '命令',
    connect: '连接',
    connectedPluginsAppear: '已连接的插件及其能力会显示在这里。',
    copyLink: '复制链接',
    create: '创建',
    createPlugin: '创建插件',
    createSkill: '创建技能',
    description: '描述',
    developer: '开发者',
    developedBy: '开发者',
    disable: '停用',
    disabled: '已停用',
    edit: '编辑',
    effect: '影响',
    enable: '启用',
    enabled: '已启用',
    finishSetup: '完成设置',
    featured: '精选',
    from: '来自',
    gitRef: 'Git 引用',
    gitRefPlaceholder: 'main',
    includes: '包含',
    included: '已包含',
    information: '信息',
    install: '安装',
    installed: '已安装',
    installing: '安装中',
    local: '本地',
    manage: '管理',
    managePlugins: '管理插件',
    managePluginsDescription: '查看已安装插件、包含的应用、MCP 服务、技能和市场源。',
    marketplace: '市场',
    marketplaces: '市场源',
    marketplaceRemoveBody: 'Oria 会从配置中移除此市场源。已从该市场安装的插件仍会保留。',
    marketplaceRemoveEffect: '移除此市场源，已安装插件仍可使用。',
    marketplaceRemoveTitle: (name: string) => `移除“${name}”？`,
    mcp: 'MCP',
    mcps: 'MCP',
    noAdditionalSetup: '无需额外设置。',
    needsAdapter: '需要适配器',
    noConnectionRequired: '无需连接',
    noIncludedCapabilities: '没有包含的能力。',
    noItemsFound: (label: string) => `未找到${label}`,
    noItemsMatch: (label: string) => `没有符合筛选条件的${label}`,
    noRequiredConnections: '没有必需连接。',
    notInstalled: '未安装',
    open: '打开',
    openParentPlugin: '打开所属插件',
    plugin: '插件',
    plugins: '插件',
    ready: '已就绪',
    readyForPlugin: '此插件已就绪。',
    readyToInstall: '可以安装',
    refresh: '刷新',
    remove: '移除',
    removeBundledPluginBody: '这会从 Oria 中移除该插件。内置应用仍会保留。',
    removeBundledPluginTitle: (name: string) => `从 Oria 移除 ${name} 插件`,
    removeFromCodex: '从 Oria 移除',
    removeFromCodexEffect: '从 Oria 中移除此插件',
    disablesInCodex: '在 Oria 中停用此插件',
    required: '必需',
    requiredAppsAndExtensions: '必需应用与扩展',
    requiredBeforeUse: '使用连接上下文前需要先完成此项。',
    requiredConnectionsReady: (ready: number, total: number) =>
      `${ready}/${total} 个必需连接已就绪`,
    search: (label: string) => `搜索${label}`,
    setup: '设置',
    setupRequired: '需要设置',
    share: '分享',
    source: '来源',
    sourcePlaceholder: 'openai/plugins 或 git@github.com:org/repo.git',
    sourceRequired: '请输入市场来源',
    sparsePaths: '稀疏路径',
    sparsePathsPlaceholder: 'plugins/codex',
    skill: '技能',
    skills: '技能',
    status: '状态',
    type: '类型',
    parentPlugin: '所属插件',
    tools: '工具',
    tryClearingSearch: '请清除搜索或选择更宽泛的筛选条件。',
    tryInChat: '在对话中试用',
    tryItNow: '立即试用',
    uninstall: '卸载',
    uninstallPluginBody: '这会卸载该插件，但不会卸载任何随附应用。',
    uninstallPluginTitle: (name: string) => `卸载 ${name} 插件？`,
    update: '更新',
    updateAvailable: '有更新',
    workflowPrompt: '有想固化的工作流吗？',
    // Inline-i18n migration keys
    mcpDesktopOnly: 'MCP 仅在桌面应用中可用。',
    pluginReady: (name: string) => `${name} 已就绪`,
    pluginInstallFailed: (name: string) => `安装 ${name} 失败`,
    pluginLinkCopied: '插件链接已复制',
    pluginLinkPrefix: '插件链接',
    pluginEnabled: (name: string) => `${name} 已启用`,
    pluginDisabled: (name: string) => `${name} 已停用`,
    pluginRemovedFromCodex: (name: string) => `${name} 已从 Oria 移除`,
    pluginUninstalled: (name: string) => `${name} 已卸载`,
    itemLinkCopied: '项目链接已复制',
    itemLinkPrefix: '项目链接',
    itemEnabled: (name: string) => `${name} 已启用`,
    itemDisabled: (name: string) => `${name} 已停用`,
    personalization: '个性化',
    personalizationLabel: (name: string) => `允许 ${name} 个性化 Oria`,
    fromPlugins: '来自插件',
    heroGithubPrompt: '整理 PR 并总结发布阻塞点',
    heroBrowserPrompt: '打开最新预览并检查页面',
    heroSpreadsheetPrompt: '创建每周项目跟踪表',
    heroPresentationPrompt: '起草可交付客户的更新演示',
    heroSlackPrompt: '总结未读的发布讨论',
    heroNotionPrompt: '根据本次对话更新产品规格',
    heroComputerPrompt: '从对话中控制本地应用',
    setupNotInstalled: (kind: string, parent: string) => `安装 ${parent} 后即可使用此${kind}。`,
    setupNotEnabled: (kind: string, parent: string) => `启用 ${parent} 后即可使用此${kind}。`,
    setupAvailable: (kind: string, parent: string) => `${parent} 启用时，Oria 可使用此${kind}。`,
  },
} as const;

type WidenPluginPanelCopy<T> = {
  [K in keyof T]: T[K] extends (...args: infer Args) => infer Return
    ? (...args: Args) => Return
    : string;
};

export type PluginPanelCopy = WidenPluginPanelCopy<(typeof pluginPanelCopy)['en']>;

export function getPluginPanelCopy(language?: string): PluginPanelCopy {
  return pluginPanelCopy[pluginPanelLanguage(language)];
}

export function pluginActionLabel(action: string, copy: PluginPanelCopy) {
  const labels: Record<string, string> = {
    'Copy link': copy.copyLink,
    Disable: copy.disable,
    Edit: copy.edit,
    Enable: copy.enable,
    Install: copy.install,
    'Needs adapter': copy.needsAdapter,
    'Finish setup': copy.finishSetup,
    Connect: copy.connect,
    Included: copy.included,
    Open: copy.open,
    'Open parent plugin': copy.openParentPlugin,
    Remove: copy.remove,
    Share: copy.share,
    'Try in chat': copy.tryInChat,
    'Try it now': copy.tryItNow,
    Uninstall: copy.uninstall,
    Upgrade: copy.update,
  };
  return labels[action] ?? action;
}

export function pluginCommonLabel(value: string, copy: PluginPanelCopy) {
  const labels: Record<string, string> = {
    App: copy.app,
    About: copy.about,
    Apps: copy.apps,
    'Apps and extensions': copy.appsAndExtensions,
    Available: copy.available,
    'Browser extensions': copy.browserExtensions,
    Bundled: copy.bundled,
    Capabilities: copy.capabilities,
    Category: copy.category,
    Commands: copy.commands,
    Description: copy.description,
    Developer: copy.developer,
    Disabled: copy.disabled,
    Enabled: copy.enabled,
    Includes: copy.includes,
    Included: copy.included,
    Information: copy.information,
    Installed: copy.installed,
    Local: copy.local,
    MCP: copy.mcp,
    'MCP server': copy.mcp,
    'MCP servers': copy.mcps,
    Marketplace: copy.marketplace,
    Marketplaces: copy.marketplaces,
    'Not installed': copy.notInstalled,
    'No connection required': copy.noConnectionRequired,
    Plugin: copy.plugin,
    Plugins: copy.plugins,
    Ready: copy.ready,
    Required: copy.required,
    'Required apps and extensions': copy.requiredAppsAndExtensions,
    Setup: copy.setup,
    Skill: copy.skill,
    Skills: copy.skills,
    Status: copy.status,
    Tools: copy.tools,
    Type: copy.type,
    'Parent plugin': copy.parentPlugin,
  };
  return labels[value] ?? value;
}

// ─── Action Utilities ───

export function pluginMenuActionTone(action: string) {
  if (action === 'Uninstall') return 'danger';
  if (action === 'Install' || action === 'Enable') return 'accent';
  return 'default';
}

export function pluginMenuActionGroup(action: string) {
  if (action === 'Try it now' || action === 'Try in chat' || action === 'Open parent plugin') {
    return 'primary';
  }
  if (action === 'Share' || action === 'Copy link') return 'share';
  if (action === 'Edit' || action === 'Install' || action === 'Enable' || action === 'Disable') {
    return 'manage';
  }
  if (action === 'Uninstall') return 'danger';
  return 'default';
}

export function pluginMenuActionSeparated(action: string, previousAction?: string) {
  if (!previousAction) return false;
  return pluginMenuActionGroup(action) !== pluginMenuActionGroup(previousAction);
}

export function pluginMenuItemClasses(action: string, previousAction?: string) {
  const tone = pluginMenuActionTone(action);
  const toneClasses =
    tone === 'danger'
      ? 'text-red-600 hover:bg-red-50 hover:text-red-700'
      : tone === 'accent'
        ? 'text-accent hover:bg-accent/10 hover:text-accent'
        : 'text-text-200 hover:bg-control-hover hover:text-text-100';
  const separatorClasses = pluginMenuActionSeparated(action, previousAction)
    ? 'mt-1 border-t border-border-subtle pt-1'
    : '';
  return `${MENU_ITEM_CLASSES} ${toneClasses} ${separatorClasses}`;
}

// ─── Clipboard ───

export async function writeClipboardText(text: string) {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(text);
  return true;
}

// ─── Re-exports from extracted modules ───
// All consumers that import from './plugins/shared' continue to work unchanged.

export type { BrowseTab } from './plugin-layout';
export {
  useDismissableLayer,
  useMenuListFocus,
  PageHeader,
  BrowseTabs,
  SearchBox,
  DetailSection,
  InfoRows,
  IconTile,
  PluginLogo,
  PluginStatusBadge,
  EmptyPanel,
  CreateDropdown,
  BrowseMarketplaceDropdown,
  BrowseCategoryDropdown,
  PluginIncludeSections,
  PluginIncludeRow,
} from './plugin-layout';

export {
  PluginMenuActionIcon,
  FeaturedPluginList,
  HeroRail,
  PluginCard,
  isCardInteractiveTarget,
} from './plugin-render-helpers';
