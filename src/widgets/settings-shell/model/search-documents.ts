import { tLang } from '../../../shared/i18n';
import { i18n } from './i18n';
import { localConnectorLabels } from './local-connector-sources';
import { resolveSettingsDestination } from './catalog';
import type {
  SettingsAvailability,
  SettingsDestination,
  SettingsNavGroup,
  SettingsNavItem,
  SettingsView,
} from './types';

// 镜像自 Codex v26.818.41509 · _virtual_settings-search-documents + Lt/Rt/Ht/Vt 匹配引擎
// （契约 docs/codex-alignment/2026-08-27-settings-shell-contract.md §3.5 / 复用对账 R3-1、R3-2：
// minified 评分逻辑按反编译结构重写；数据形状 = 每节 {messages, terms, panelLabel}）。

export interface SettingsSearchDocument {
  /** 结果展示文本（行 label）。 */
  label: string;
  /** 所属面板标题（页面名）。 */
  panelLabel: string;
  /** 参与匹配的文本组（label/描述/关键词/补充检索词）。 */
  texts: string[];
  destination: SettingsDestination;
  /** 行级目标（row 文档才有；跳转后滚动+闪烁该行，Codex OXl targetText 语义）。 */
  rowId?: string;
  /** 目录序（同分稳定排序锚，Codex 用 visibleSectionSlugs 次序）。 */
  order: number;
}

export interface SettingsSearchIndex {
  documents: SettingsSearchDocument[];
}

/** 每视图补充检索词（zh/en 别名；Codex 同形：chronicle/connections/general 语种 terms）。 */
const VIEW_TERMS: Record<string, string[]> = {
  general: [
    '语言',
    '主题',
    '头像',
    '显示名称',
    '通知',
    '系统通知',
    'language',
    'theme',
    'avatar',
    'display name',
    'notifications',
    'skill',
    'context',
    'chat',
    '技能创建',
    '上下文卫生',
    '聊天行为',
    '对话',
    'notification',
    'tab smart rewrite',
    'tab rewrite',
    'preferences',
    'behavior',
    'skill creation',
    'context hygiene',
    'keep awake',
  ],
  appearance: [
    'avatar',
    'language',
    'reduce motion',
    '减少动画',
    '透明度',
    'interface',
    'account',
    'display',
    'profile',
    'accent',
    'color',
    'ui scale',
    '外观',
    '显示',
    '强调色',
    '界面缩放',
    '主题',
    '缩放',
    '透明',
    '深色',
    '浅色',
    'theme',
    'zoom',
    'translucency',
    'dark',
    'light',
  ],
  shortcuts: ['键盘', '快捷键', 'keyboard', 'hotkey'],
  'data-privacy': [
    'data',
    'app-data',
    'data controls',
    '隐私',
    '本地数据',
    '导出',
    '缓存',
    'privacy',
    'cache',
  ],
  agents: [
    'sub-agents',
    'Bot',
    'Bots',
    'Bot 管理',
    'Bot Management',
    '配置',
    'Agent',
    '代理',
    'profile',
  ],
  models: [
    'connections',
    'integrations',
    '提供商',
    '模型',
    '服务商',
    'API',
    '密钥',
    '连接测试',
    '备用模型',
    '回退模型',
    'Fallback',
    'model routing',
    'model library',
    'model',
    'provider',
    'api key',
  ],
  permissions: [
    'context-permissions',
    '安全与权限',
    'Safety & Permissions',
    'security',
    '权限',
    '安全',
    '审批',
    'permission',
    'approval',
    'safety',
  ],
  'memory-context': [
    '记忆',
    '上下文',
    '夜间灵感',
    '灵感模型',
    '深度研报',
    'memory',
    'context',
    'nightly dream',
    'dream model',
    'research brief',
  ],
  'skills-plugins': [
    'skills-plugins',
    'capabilities',
    '能力中心',
    '技能',
    '插件',
    '工具集',
    'skill',
    'plugin',
    'toolset',
  ],
  mcp: [
    'MCP',
    '服务器',
    '外部工具',
    'server',
    '本机连接',
    '连接器',
    '搜索服务',
    'Web Search',
    'X Search',
    'Blender',
    'Adobe Express',
    'Jira',
    'GitLab',
    'Obsidian',
    '资料库',
    'Markdown',
    'NAS',
    '推特',
    'Twitter',
    'Microsoft 365',
    'OneDrive',
    'Apple Notes',
    '备忘录',
    'Dropbox',
    'RSS / Atom',
    'YouTube',
    '哔哩哔哩',
    '微博',
    'Reddit',
    '小红书',
    '思源笔记',
    'Zotero',
    'WebDAV / NAS',
    'Discord',
    'Microsoft 365',
    'OneDrive',
    'Apple Notes',
    '钉钉',
    '企业微信',
    ...Object.values(localConnectorLabels),
    'connectors',
    'on this device',
  ],
  automations: [
    'scheduled',
    '计划',
    '定时',
    '自动化',
    '自动化模板',
    '每日早报',
    '晨间简报',
    '晨间工作区简报',
    'schedule',
    'automation',
    'cron',
    'morning briefing',
    'morning workspace brief',
  ],
  'projects-workspaces': [
    'projects-workspaces',
    'dev & environment',
    '开发与环境',
    '项目',
    '工作区',
    '扫描',
    'projects',
    'project',
    'workspace',
  ],
  environments: [
    'credentials',
    'environment',
    '凭据',
    '环境变量',
    'credential',
    'env',
    'environment variable',
  ],
  'terminal-execution': [
    '终端',
    '运行时',
    '网关',
    '重启网关',
    'terminal',
    'runtime',
    'gateway',
    'restart gateway',
  ],
  browser: ['浏览器', '缓存', '清除', 'browser', 'download', 'cache'],
  'computer-use': ['电脑操控', 'computer', 'cua', '屏幕'],
  'pocket-server': ['口袋服务器', 'pocket server', 'omarchy', 'android', 'tailscale', 'vnc'],
  ssh: ['SSH', '远程', '主机指纹', 'known_hosts', 'TOFU', 'remote', 'host key'],
  'agent-channels': [
    '频道',
    '消息',
    '配对',
    '飞书',
    '钉钉',
    'telegram',
    'feishu',
    'slack',
    'discord',
    'channel',
    'messaging',
    'pairing',
  ],

  git: ['commit', 'Git', '分支前缀', '草稿', 'branch', 'draft'],
  worktrees: ['工作树', 'Worktrees'],
  'engines-routing': ['执行引擎', '任务路由', 'CLI', 'engine', 'task routing'],
  engines: [
    'engines-routing',
    'engines & routing',
    '执行与路由',
    '执行引擎',
    'CLI',
    'engine',
    'auxiliary model',
  ],
  routing: ['engines-routing', 'task routing', '任务路由', '辅助模型'],
  usage: ['analytics', '用量', '计费', 'usage', 'billing'],
  voice: ['语音', '听写', '麦克风', 'voice', 'dictation', 'microphone', 'voice-dictation'],
  'archived-chats': ['归档', '已归档', '恢复', 'archive', 'archived', 'archived chats', 'restore'],
  about: ['版本', '关于', 'version', 'about'],
  diagnostics: [
    'advanced',
    'hermes-desktop',
    'app-server',
    '自检',
    '诊断',
    '反馈',
    '日志',
    'self-check',
    'diagnostics',
    'feedback',
    'logs',
  ],
};

export function settingsSearchTerms(view: SettingsView): readonly string[] {
  return VIEW_TERMS[view] ?? [];
}

export function buildSettingsSearchIndex(
  catalog: readonly SettingsNavGroup[],
  rowDocuments: readonly SettingsSearchDocument[] = []
): SettingsSearchIndex {
  const documents: SettingsSearchDocument[] = [];
  let order = 0;
  for (const group of catalog) {
    for (const item of group.items) {
      const terms = [
        item.id,
        item.label,
        item.description,
        ...item.keywords,
        ...(VIEW_TERMS[item.id] ?? []),
      ];
      const existing = documents.find((document) =>
        document.destination.kind === 'internal' && item.destination.kind === 'internal'
          ? document.destination.view === item.destination.view
          : document.destination.kind === 'capability' &&
            item.destination.kind === 'capability' &&
            document.destination.page === item.destination.page
      );
      if (existing) {
        existing.texts.push(...terms);
        continue;
      }
      documents.push({
        label: item.label,
        panelLabel: item.label,
        texts: terms,
        destination: item.destination,
        order: order++,
      });
    }
  }
  const baseOrder = order;
  for (const row of rowDocuments) documents.push({ ...row, order: baseOrder + row.order });
  return { documents };
}

/** 逐词得分：词首命中 > 子串命中（Codex A/Vt 的值级近似，多词 AND）。 */
function termScore(text: string, term: string): number {
  const lowerText = text.toLocaleLowerCase();
  const lowerTerm = term.toLocaleLowerCase();
  if (!lowerText.includes(lowerTerm)) return 0;
  if (lowerText === lowerTerm) return 3;
  if (lowerText.startsWith(lowerTerm)) return 2;
  return 1;
}

/** 文本组对整个查询的得分：每个词都需命中（product 汇总，Codex Ht 语义）。 */
function queryScore(texts: readonly string[], terms: readonly string[]): number {
  let total = 1;
  for (const term of terms) {
    let best = 0;
    for (const text of texts) {
      const score = termScore(text, term);
      if (score > best) best = score;
    }
    if (best === 0) return 0;
    total *= best;
  }
  return total;
}

export interface SettingsSearchMatch {
  label: string;
  panelLabel: string;
  destination: SettingsDestination;
  rowId?: string;
}

/**
 * 行级文档（契约 §6 B2b；Codex 搜索文档 = 页面内全部行 message）。逐字标签取自
 * 各页 i18n 键；zh/en 双语可检索（Codex 每语言一份索引，NC 用当前语言 + 双语词）。
 */
export function buildSettingsRowDocuments(language: 'zh' | 'en'): SettingsSearchDocument[] {
  const t = { ...i18n.en, ...i18n[language] } as Record<string, string>;
  const shared = (key: string) => tLang(language, key);
  const doc = (
    view: 'general' | 'appearance',
    rowId: string,
    label: string,
    texts: string[],
    order: number
  ): SettingsSearchDocument | null =>
    label
      ? {
          label,
          panelLabel: t[view] ?? view,
          texts,
          destination: resolveSettingsDestination(view),
          rowId,
          order,
        }
      : null;
  return [
    doc(
      'appearance',
      'appearance.language',
      t.language ?? '',
      [t.language ?? '', t.languageDesc ?? '', '语言', 'language', '中文', 'English'],
      0
    ),
    doc(
      'appearance',
      'appearance.avatar',
      t.localAvatarLabel ?? '',
      [t.localAvatarLabel ?? '', t.localAvatarDesc ?? '', '头像', 'avatar'],
      1
    ),
    doc(
      'appearance',
      'appearance.display-name',
      t.displayName ?? '',
      [t.displayName ?? '', t.displayNameDesc ?? '', '显示名称', 'display name'],
      2
    ),
    doc(
      'general',
      'general.chat-behavior',
      t.chatBehavior ?? '',
      [t.chatBehavior ?? '', '聊天行为', 'chat behavior', '个性', '时区'],
      4
    ),
    doc(
      'general',
      'general.notifications',
      t.notifications,
      [
        t.notifications,
        t.inAppNotifications,
        t.systemNotifications,
        '通知',
        '系统通知',
        'notifications',
        'system notification',
      ],
      5
    ),
    doc(
      'appearance',
      'appearance.theme',
      t.theme ?? '',
      [
        t.theme ?? '',
        t.themeDesc ?? '',
        '主题',
        'theme',
        '浅色',
        '深色',
        '系统',
        'light',
        'dark',
        'system',
      ],
      8
    ),
    doc(
      'appearance',
      'appearance.translucency',
      shared('settings.appearance.translucencyTitle'),
      [
        shared('settings.appearance.translucencyTitle'),
        shared('settings.appearance.translucencyDesc'),
        '透明',
        '半透明',
        'translucency',
      ],
      9
    ),
    doc(
      'appearance',
      'appearance.ui-scale',
      shared('settings.appearance.uiScaleTitle'),
      [shared('settings.appearance.uiScaleTitle'), '缩放', '字号', 'zoom', 'scale'],
      10
    ),
    doc(
      'appearance',
      'appearance.reduce-motion',
      t.reduceMotion ?? '',
      [t.reduceMotion ?? '', t.reduceMotionDesc ?? '', '动效', 'reduce motion', 'motion'],
      11
    ),
    doc(
      'appearance',
      'appearance.show-line-numbers',
      t.showLineNumbers ?? '',
      [t.showLineNumbers ?? '', t.showLineNumbersDesc ?? '', '行号', 'line numbers'],
      12
    ),
    doc(
      'general',
      'appearance.keep-awake',
      shared('settings.interface.keepAwakeTitle'),
      [
        shared('settings.interface.keepAwakeTitle'),
        shared('settings.interface.keepAwakeDesc'),
        '休眠',
        '唤醒',
        'keep awake',
      ],
      13
    ),
    doc(
      'general',
      'general.window-close',
      t.windowCloseBehavior,
      [
        t.windowCloseBehavior,
        t.keepDaemon,
        t.quitWithWindow,
        '后台常驻',
        '随窗退出',
        'quit with window',
        'background',
      ],
      14
    ),
    doc(
      'general',
      'general.close-to-companion',
      t.closeToCompanion,
      [t.closeToCompanionDescription, 'Desktop Companion', '桌面伴侣'],
      14
    ),
    doc(
      'general',
      'capabilities.skill-creation',
      t.skillCreationTitle,
      [t.skillCreationTitle, t.skillCreationDescription, '智能技能创建', 'smart skill creation'],
      15
    ),
  ].filter((value): value is SettingsSearchDocument => value != null);
}

/** Explicit folded targets keep search results useful after sidebar consolidation. */
export function buildSettingsSubsectionDocuments(
  language: 'zh' | 'en',
  availability: SettingsAvailability
): SettingsSearchDocument[] {
  const t = { ...i18n.en, ...i18n[language] } as Record<string, string>;
  const sections: Array<{
    view: SettingsView;
    label: string;
    available: boolean | undefined;
    terms?: string[];
    rowId?: string;
  }> = [
    {
      view: 'agents',
      label: t.modelsBotManagementTab,
      available: availability.agents,
      rowId: 'models.bots',
    },
    { view: 'environments', label: t.environments, available: availability.environments },
    {
      view: 'terminal-execution',
      label: t.terminalExecution,
      available: availability.terminalExecution,
    },
    { view: 'worktrees', label: t.worktrees, available: availability.worktrees },
    { view: 'computer-use', label: t.computerUsePage, available: availability.computerUse },
    {
      view: 'archived-chats',
      label: t.archivedThreadsTitle,
      available: availability.archivedChats,
    },
    {
      view: 'memory-context',
      label: t.dataPrivacy,
      available: availability.memoryContext && availability.dataPrivacy,
      terms: VIEW_TERMS['data-privacy'],
      rowId: 'memory.local-data',
    },
    {
      view: 'maintenance',
      label: t.maintenance,
      available: availability.maintenance,
      terms: ['ops', 'doctor', 'purge', '维护', 'data migration', 'import', '数据迁移', '导入'],
    },
  ];
  return sections
    .filter((section) => section.available)
    .map((section, order) => ({
      label: section.label,
      panelLabel: section.label,
      texts: [
        section.view,
        section.label,
        ...(VIEW_TERMS[section.view] ?? []),
        ...(section.terms ?? []),
      ],
      destination: resolveSettingsDestination(section.view),
      rowId: section.rowId ?? `subsection.${section.view}`,
      order: 100 + order,
    }));
}

export function searchSettingsDocuments(
  index: SettingsSearchIndex,
  query: string
): SettingsSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const terms = trimmed.split(/\s+/).filter(Boolean);

  const scored = index.documents.flatMap((document) => {
    // 优先级 0：面板标题整词命中（Codex Rt 的 panelLabel 短路）。
    const labelScore = queryScore([document.label], terms);
    const contentScore = queryScore(document.texts, terms);
    if (labelScore === 0 && contentScore === 0) return [];
    return [
      {
        document,
        matchPriority: labelScore > 0 ? 0 : 1,
        score: labelScore > 0 ? labelScore : contentScore,
      },
    ];
  });

  return scored
    .sort(
      (left, right) =>
        left.matchPriority - right.matchPriority ||
        right.score - left.score ||
        left.document.order - right.document.order
    )
    .map(({ document }) => ({
      label: document.label,
      panelLabel: document.panelLabel,
      destination: document.destination,
      rowId: document.rowId,
    }));
}

export type { SettingsNavItem };
