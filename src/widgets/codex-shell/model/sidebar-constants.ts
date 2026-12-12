import type { CollapsedState, SidebarOrganizeMode, ThreadSortKey } from './sidebar-types';

export const STORAGE_KEYS = {
  ORGANIZE_MODE: 'sidebar-organize-mode',
  COLLAPSED_GROUPS: 'sidebar-collapsed-groups',
  COLLAPSED_SECTIONS: 'sidebar-collapsed-sections',
  SORT_KEY: 'sidebar-sort-key',
} as const;

export const DEFAULT_ORGANIZE_MODE: SidebarOrganizeMode = 'projects';

export const DEFAULT_SORT_KEY: ThreadSortKey = 'updated_at';

// Chats 区默认展示条数（Codex Jv=false 时 50）
export const CHATS_DEFAULT_MAX_ITEMS = 50;

// Project 组内 thread 默认展示条数（Codex nVl=5）
export const PROJECT_THREAD_MAX_ITEMS = 5;

// Show more 每次展开增量（Codex GMl 硬编码 10）
export const SHOW_MORE_INCREMENT = 10;

// Projects 顶层分组数上限（Codex maxGroups=5，非 connection 模式）
export const PROJECT_GROUP_MAX_GROUPS = 5;

export const DEFAULT_COLLAPSED_SECTIONS: CollapsedState['sections'] = {
  pinned: false,
  chats: false,
  threads: false,
  automations: false,
  projects: false,
};
