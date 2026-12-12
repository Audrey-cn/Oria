import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  SidebarStoreState,
  SidebarStoreActions,
  ContextMenuState,
  SidebarAgentDisplayMode,
  SidebarActivityFilter,
  SidebarOrganizeMode,
  ThreadSortKey,
} from './sidebar-types';
import {
  DEFAULT_ORGANIZE_MODE,
  DEFAULT_SORT_KEY,
  DEFAULT_COLLAPSED_SECTIONS,
} from './sidebar-constants';

type SidebarStore = SidebarStoreState & SidebarStoreActions;

export function buildSidebarPersistedState(state: SidebarStore) {
  return {
    agentDisplayMode: state.agentDisplayMode,
    organizeMode: state.organizeMode,
    collapsedGroups: state.collapsedGroups,
    collapsedSections: state.collapsedSections,
    threadSortKey: state.threadSortKey,
  };
}

export function migrateSidebarPersistedState(persistedState: unknown, _version: number) {
  if (!persistedState || typeof persistedState !== 'object') return {};
  const migrated = { ...(persistedState as Record<string, unknown>) };
  delete migrated.taskFilter;
  delete migrated.activityFilter;
  delete migrated.isActivityMode;
  if (migrated.agentDisplayMode !== 'all' && migrated.agentDisplayMode !== 'filter') {
    migrated.agentDisplayMode = 'all';
  }
  if (migrated.organizeMode === 'connections') migrated.organizeMode = DEFAULT_ORGANIZE_MODE;
  return migrated;
}

export const useSidebarStore = create<SidebarStore>()(
  persist(
    (set) => ({
      agentDisplayMode: 'all',
      organizeMode: DEFAULT_ORGANIZE_MODE,
      activityFilter: 'all',
      isActivityMode: false,
      collapsedGroups: {},
      collapsedSections: { ...DEFAULT_COLLAPSED_SECTIONS },
      chatSearchOpen: false,
      contextMenu: null,
      isUserMenuOpen: false,
      threadSortKey: DEFAULT_SORT_KEY,

      setAgentDisplayMode: (mode: SidebarAgentDisplayMode) => set({ agentDisplayMode: mode }),

      setOrganizeMode: (mode: SidebarOrganizeMode) => set({ organizeMode: mode }),

      openActivity: (filter?: SidebarActivityFilter) =>
        set((state) => ({
          activityFilter: filter ?? state.activityFilter,
          isActivityMode: true,
        })),

      closeActivity: () => set({ isActivityMode: false }),

      toggleActivity: () => set((state) => ({ isActivityMode: !state.isActivityMode })),

      setActivityFilter: (filter: SidebarActivityFilter) => set({ activityFilter: filter }),

      toggleGroupCollapsed: (groupId: string) =>
        set((state) => {
          const next = { ...state.collapsedGroups };
          if (next[groupId]) {
            delete next[groupId];
          } else {
            next[groupId] = true;
          }
          return { collapsedGroups: next };
        }),

      toggleSectionCollapsed: (sectionId: string) =>
        set((state) => ({
          collapsedSections: {
            ...state.collapsedSections,
            [sectionId]: !state.collapsedSections[sectionId],
          },
        })),

      setChatSearchOpen: (open: boolean) => set({ chatSearchOpen: open }),

      openContextMenu: (state: ContextMenuState) => set({ contextMenu: state }),

      closeContextMenu: () => set({ contextMenu: null }),

      setUserMenuOpen: (open: boolean) => set({ isUserMenuOpen: open }),

      setThreadSortKey: (key: ThreadSortKey) => set({ threadSortKey: key }),
    }),
    {
      name: 'new-cc-sidebar',
      version: 3,
      migrate: migrateSidebarPersistedState,
      partialize: buildSidebarPersistedState,
    }
  )
);
