// Oria 真实快捷键中央注册表（R4-1 第一步：只读展示，编辑器随后续批次接入）。
// 每条均有代码出处，禁止登记未实现的绑定：
// - electron/modules/native-menu/service.ts（菜单加速器）
// - src/shared/hooks/useKeyboardShortcuts.ts（shell 级钩子）
// - src/modules/oria-shell/components/OriaCoreChatShell.tsx（面板组，Codex
//   defaultKeybindings 真相表落地，契约 2026-08-25-right-sidebar-toggle-tabs）
// - 设置内 ⌘F：SettingsPanel（Codex xn SearchInput accelerator，本轮 B2）

export type SettingsKeybindingGroup = 'general' | 'navigation' | 'panels' | 'composer';

export interface SettingsKeybinding {
  id: string;
  group: SettingsKeybindingGroup;
  /** 显示按键串（空格分段渲染为 kbd 芯片）。 */
  keys: string;
  label: { zh: string; en: string };
  description: { zh: string; en: string };
}

export const SETTINGS_KEYBINDINGS: readonly SettingsKeybinding[] = [
  {
    id: 'general.open-settings',
    group: 'general',
    keys: '⌘ ,',
    label: { zh: '打开设置', en: 'Open Settings' },
    description: { zh: '从应用菜单打开设置面板', en: 'Open the Settings panel from the app menu' },
  },
  {
    id: 'general.quit',
    group: 'general',
    keys: '⌘ Q',
    label: { zh: '退出应用', en: 'Quit the app' },
    description: { zh: '退出 Oria', en: 'Quit Oria' },
  },
  {
    id: 'general.zoom-reset',
    group: 'general',
    keys: '⌘ 0',
    label: { zh: '界面缩放重置', en: 'Reset zoom' },
    description: { zh: '恢复默认界面缩放', en: 'Restore the default interface zoom' },
  },
  {
    id: 'general.zoom-in',
    group: 'general',
    keys: '⌘ +',
    label: { zh: '放大界面', en: 'Zoom in' },
    description: { zh: '增大界面缩放', en: 'Increase the interface zoom' },
  },
  {
    id: 'general.zoom-out',
    group: 'general',
    keys: '⌘ -',
    label: { zh: '缩小界面', en: 'Zoom out' },
    description: { zh: '减小界面缩放', en: 'Decrease the interface zoom' },
  },
  {
    id: 'navigation.new-chat',
    group: 'navigation',
    keys: '⌘ N',
    label: { zh: '新对话', en: 'New chat' },
    description: { zh: '开始一个新对话', en: 'Start a new conversation' },
  },
  {
    id: 'navigation.search-chats',
    group: 'navigation',
    keys: '⌘ K',
    label: { zh: '搜索对话', en: 'Search chats' },
    description: { zh: '打开聊天搜索面板', en: 'Open the chat search palette' },
  },
  {
    id: 'navigation.command-palette',
    group: 'navigation',
    keys: '⌘ ⇧ P',
    label: { zh: '命令面板', en: 'Command palette' },
    description: { zh: '打开命令面板', en: 'Open the command palette' },
  },
  {
    id: 'navigation.toggle-sidebar',
    group: 'navigation',
    keys: '⌘ B',
    label: { zh: '显示/隐藏侧栏', en: 'Toggle sidebar' },
    description: { zh: '切换左侧边栏显示', en: 'Show or hide the left sidebar' },
  },
  {
    id: 'navigation.history-back',
    group: 'navigation',
    keys: '⌘ [',
    label: { zh: '后退', en: 'Go back' },
    description: { zh: '返回上一个会话', en: 'Return to the previous session' },
  },
  {
    id: 'navigation.history-forward',
    group: 'navigation',
    keys: '⌘ ]',
    label: { zh: '前进', en: 'Go forward' },
    description: { zh: '前往下一个会话', en: 'Advance to the next session' },
  },
  {
    id: 'navigation.toggle-activity',
    group: 'navigation',
    keys: '⌘ ⌥ U',
    label: { zh: '切换活动', en: 'Toggle activity' },
    description: { zh: '打开或关闭侧栏活动视图', en: 'Open or close the sidebar activity view' },
  },
  {
    id: 'panels.toggle-right-panel',
    group: 'panels',
    keys: '⌥ ⌘ B',
    label: { zh: '切换右侧面板', en: 'Toggle side panel' },
    description: { zh: '显示或隐藏右侧面板', en: 'Show or hide the right panel' },
  },
  {
    id: 'panels.open-changes',
    group: 'panels',
    keys: '⌃ ⇧ G',
    label: { zh: '打开变更标签页', en: 'Open changes tab' },
    description: { zh: '在右侧面板打开变更视图', en: 'Open the changes view in the right panel' },
  },
  {
    id: 'panels.open-terminal',
    group: 'panels',
    keys: '⌃ `',
    label: { zh: '打开终端标签页', en: 'Open terminal tab' },
    description: { zh: '在右侧面板打开终端', en: 'Open the terminal in the right panel' },
  },
  {
    id: 'panels.open-browser',
    group: 'panels',
    keys: '⌘ T',
    label: { zh: '打开浏览器标签页', en: 'Open browser tab' },
    description: { zh: '在右侧面板打开浏览器', en: 'Open the browser in the right panel' },
  },
  {
    id: 'panels.open-files',
    group: 'panels',
    keys: '⌘ P',
    label: { zh: '打开文件标签页', en: 'Open files tab' },
    description: { zh: '在右侧面板打开文件视图', en: 'Open the files view in the right panel' },
  },
  {
    id: 'panels.open-side-chat',
    group: 'panels',
    keys: '⌥ ⌘ S',
    label: { zh: '打开侧边聊天', en: 'Open side chat' },
    description: { zh: '在右侧面板打开侧边聊天', en: 'Open the side chat in the right panel' },
  },
  {
    id: 'composer.send',
    group: 'composer',
    keys: 'Enter',
    label: { zh: '发送消息', en: 'Send message' },
    description: { zh: '发送输入框中的消息', en: 'Send the composed message' },
  },
  {
    id: 'composer.newline',
    group: 'composer',
    keys: '⇧ Enter',
    label: { zh: '插入换行', en: 'Insert newline' },
    description: { zh: '在输入框中换行而不发送', en: 'Add a newline without sending' },
  },
  {
    id: 'composer.smart-rewrite',
    group: 'composer',
    keys: 'Tab',
    label: { zh: '智能改写', en: 'Smart Rewrite' },
    description: {
      zh: '预览草稿改写，再按 Tab 采纳',
      en: 'Preview a draft rewrite, then press Tab again to accept it',
    },
  },
  {
    id: 'composer.undo-rewrite',
    group: 'composer',
    keys: '⌘Z',
    label: { zh: '撤销改写', en: 'Undo Rewrite' },
    description: {
      zh: '采纳改写后恢复原草稿，也可按 Ctrl+Z',
      en: 'Restore the original draft after accepting a rewrite. Ctrl+Z also works.',
    },
  },
  {
    id: 'composer.settings-find',
    group: 'composer',
    keys: '⌘ F',
    label: { zh: '设置内搜索', en: 'Search settings' },
    description: {
      zh: '设置打开时聚焦设置搜索框',
      en: 'Focus the settings search while Settings is open',
    },
  },
  {
    id: 'composer.escape',
    group: 'composer',
    keys: 'Esc',
    label: { zh: '关闭浮层', en: 'Dismiss layers' },
    description: { zh: '关闭设置、菜单与浮层', en: 'Close Settings, menus, and overlays' },
  },
] as const;

export const KEYBINDING_GROUP_LABELS: Record<SettingsKeybindingGroup, { zh: string; en: string }> =
  {
    general: { zh: '通用', en: 'General' },
    navigation: { zh: '导航', en: 'Navigation' },
    panels: { zh: '面板', en: 'Panels' },
    composer: { zh: '对话', en: 'Composer' },
  };

export interface SettingsKeybindingRow {
  id: string;
  groupLabel: string;
  label: string;
  description: string;
  keys: string;
}

export function buildSettingsKeybindingRows(language: 'zh' | 'en'): SettingsKeybindingRow[] {
  return SETTINGS_KEYBINDINGS.map((binding) => ({
    id: binding.id,
    groupLabel: KEYBINDING_GROUP_LABELS[binding.group][language],
    label: binding.label[language],
    description: binding.description[language],
    keys: binding.keys,
  }));
}
