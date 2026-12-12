import type {
  SettingsAvailability,
  SettingsDestination,
  SettingsGroupId,
  SettingsNavGroup,
  SettingsNavItem,
  SettingsSection,
  SettingsView,
} from './types';

type SettingsCatalogItemId = SettingsView;

interface SettingsCatalogLabels {
  groups: Record<SettingsGroupId, string>;
  views: Record<SettingsCatalogItemId, string>;
}

interface SettingsCatalogDefinition {
  id: SettingsCatalogItemId;
  availability: readonly (keyof SettingsAvailability)[];
  destination: SettingsDestination;
  keywords: readonly string[];
}

interface SettingsCatalogGroupDefinition {
  id: SettingsGroupId;
  items: readonly SettingsCatalogDefinition[];
}

export interface BuildSettingsCatalogOptions {
  labels: SettingsCatalogLabels;
  availability: SettingsAvailability;
}

// Sidebar IDs own pages; retained views remain addressable as tabs.
const SETTINGS_CATALOG: readonly SettingsCatalogGroupDefinition[] = [
  {
    id: 'personal',
    items: [
      internal('general', 'general', [
        'general',
        'appearance',
        'theme',
        'avatar',
        '常规',
        '外观',
        '主题',
        '头像',
        'notifications',
        '通知',
        'preferences',
        'behavior',
        'skill',
        'skill creation',
        'context',
        'context hygiene',
        'chat',
        'keep awake',
        'tab smart rewrite',
        'tab rewrite',
        '技能创建',
        '上下文卫生',
        '聊天行为',
        '对话',
        'display',
        'profile',
        'language',
        'accent',
        'color',
        'translucency',
        'ui scale',
        'reduce motion',
        '显示',
        '语言',
        '强调色',
        '透明度',
        '界面缩放',
        '减少动画',
      ]),
      internal('archived-chats', 'archivedChats', [
        'archived chats',
        'archive',
        'restore',
        '已归档对话',
        '归档',
        '恢复',
      ]),
    ],
  },
  {
    id: 'integrations',
    items: [
      internal(
        'models',
        ['models', 'agents', 'usage', 'enginesRouting'],
        [
          'model',
          'provider',
          'api key',
          '模型',
          '提供商',
          'usage',
          'billing',
          '用量',
          '计费',
          'engine',
          'routing',
          '执行引擎',
          '任务路由',
        ]
      ),
      internal(
        'agent-channels',
        ['agentChannels', 'capabilityCenter', 'pocketServer'],
        [
          'mcp',
          'server',
          'channel',
          'messaging',
          'telegram',
          'feishu',
          'slack',
          'discord',
          '频道',
          '消息',
          '配对',
          'pairing',
          'pocket server',
          '口袋服务器',
          'omarchy',
          'android',
          'tailscale',
          'vnc',
        ]
      ),
      internal('skills-plugins', 'capabilityCenter', [
        'skills',
        'plugins',
        '技能',
        '插件',
        '能力',
        'automation',
        'scheduled',
        'schedule',
        '自动化',
        '定时',
      ]),
    ],
  },
  {
    id: 'coding',
    items: [
      internal('permissions', 'permissions', ['safety', 'security', 'permissions', '审批', '权限']),
      internal(
        'memory-context',
        ['memoryContext', 'dataPrivacy', 'maintenance'],
        [
          'memory',
          'context',
          'privacy',
          'data',
          'maintenance',
          '维护',
          'ops',
          'doctor',
          'purge',
          '记忆',
          '数据',
        ]
      ),
    ],
  },
  {
    id: 'archived',
    items: [
      internal(
        'projects-workspaces',
        ['projectsWorkspaces', 'environments', 'terminalExecution', 'git', 'worktrees', 'ssh'],
        [
          'projects',
          'workspace',
          '工作区',
          'environments',
          '环境变量',
          'env',
          'credentials',
          'terminal',
          '终端',
          'runtime',
          '运行时',
          'git',
          'worktrees',
          '工作树',
          'ssh',
          'remote',
          '远程',
        ]
      ),
      internal(
        'voice',
        ['voice', 'browser', 'computerUse'],
        [
          'voice',
          'dictation',
          'microphone',
          '语音',
          'browser',
          '浏览器',
          'computer use',
          '电脑操控',
          'cua',
        ]
      ),
      internal(
        'about',
        ['about', 'general', 'developerMode', 'shortcuts'],
        ['about', 'version', 'diagnostics', 'logs', 'shortcuts', '关于', '诊断', '日志', '快捷键']
      ),
    ],
  },
];

const LEGACY_DESTINATIONS: Record<SettingsSection | SettingsView, SettingsView> = {
  general: 'general',
  account: 'appearance',
  appearance: 'appearance',
  models: 'models',
  'sub-agents': 'models',
  'context-permissions': 'permissions',
  connections: 'models',
  integrations: 'models',
  ssh: 'ssh',
  'pocket-server': 'pocket-server',
  permissions: 'permissions',
  capabilities: 'skills-plugins',
  automations: 'automations',
  artifacts: 'general',
  maintenance: 'data-privacy',
  'skills-plugins': 'skills-plugins',
  mcp: 'mcp',
  browser: 'browser',
  'computer-use': 'browser',
  'agent-channels': 'agent-channels',
  git: 'git',
  worktrees: 'git',
  usage: 'usage',
  'engines-routing': 'engines',
  engines: 'engines',
  routing: 'routing',
  voice: 'voice',
  'voice-dictation': 'voice',
  plugins: 'skills-plugins',
  notifications: 'general',
  memory: 'memory-context',
  data: 'data-privacy',
  'data-privacy': 'data-privacy',
  'app-data': 'data-privacy',
  advanced: 'diagnostics',
  interface: 'appearance',
  shortcuts: 'shortcuts',
  'hermes-desktop': 'diagnostics',
  about: 'about',
  'self-check': 'diagnostics',
  'app-server': 'diagnostics',
  logs: 'diagnostics',
  agents: 'models',
  'memory-context': 'memory-context',
  'projects-workspaces': 'projects-workspaces',
  environments: 'projects-workspaces',
  'terminal-execution': 'projects-workspaces',
  'archived-chats': 'archived-chats',
  diagnostics: 'diagnostics',
};

export function buildSettingsCatalog({
  labels,
  availability,
}: BuildSettingsCatalogOptions): SettingsNavGroup[] {
  return SETTINGS_CATALOG.flatMap((group) => {
    const items = group.items
      .filter((item) => item.availability.some((key) => availability[key] === true))
      .map<SettingsNavItem>((item) => ({
        id: item.id,
        label: labels.views[item.id],
        description: labels.views[item.id],
        keywords: item.keywords,
        destination: item.destination,
      }));

    return items.length === 0 ? [] : [{ id: group.id, label: labels.groups[group.id], items }];
  });
}

export function searchSettingsCatalog(
  catalog: readonly SettingsNavGroup[],
  query: string
): SettingsNavItem[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [];

  return catalog
    .flatMap((group) => group.items)
    .filter((item) => searchableText(item).includes(normalizedQuery));
}

export function resolveSettingsDestination(
  section: SettingsSection | SettingsView = 'appearance'
): {
  kind: 'internal';
  view: SettingsView;
} {
  return {
    kind: 'internal',
    view: LEGACY_DESTINATIONS[section],
  };
}

function internal(
  id: Extract<SettingsCatalogItemId, SettingsView>,
  availability: keyof SettingsAvailability | readonly (keyof SettingsAvailability)[],
  keywords: readonly string[]
): SettingsCatalogDefinition {
  return {
    id,
    availability: typeof availability === 'string' ? [availability] : availability,
    destination: { kind: 'internal', view: id },
    keywords,
  };
}

function searchableText(item: SettingsNavItem): string {
  return [item.label, item.description, ...item.keywords].join(' ').toLocaleLowerCase();
}
