import type { BotInfoTab } from './types';

const storageKey = 'new-cc-bot-panels:v1';
export const DEFAULT_BOT_DRAWER_TAB = 'tasks';
export interface BotPanelState {
  sidebarCollapsed: boolean;
  drawerTab: BotInfoTab | null;
}

export function readBotPanelState(openOnFirstUse = false): BotPanelState {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === null && openOnFirstUse)
      return { sidebarCollapsed: false, drawerTab: DEFAULT_BOT_DRAWER_TAB };
    const value: unknown = JSON.parse(stored ?? 'null');
    if (value && typeof value === 'object') {
      const state = value as Record<string, unknown>;
      return {
        sidebarCollapsed: state.sidebarCollapsed === true,
        drawerTab:
          state.drawerTab === 'settings' ||
          state.drawerTab === 'tasks' ||
          state.drawerTab === 'memory' ||
          state.drawerTab === 'routines'
            ? state.drawerTab
            : null,
      };
    }
  } catch {
    // Panel preferences must never prevent the conversation from mounting.
  }
  return { sidebarCollapsed: false, drawerTab: null };
}

export function writeBotPanelState(state: BotPanelState): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Keep working with the current React state when storage is unavailable.
  }
}

const entityTabsSessionKey = 'oria-bot-entity-drawer-tabs:v1';

function readEntityTabMap(): Record<string, BotInfoTab | null> {
  try {
    const raw = sessionStorage.getItem(entityTabsSessionKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const map: Record<string, BotInfoTab | null> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === null || v === 'tasks' || v === 'settings' || v === 'memory' || v === 'routines') {
        map[k] = v;
      }
    }
    return map;
  } catch {
    return {};
  }
}

export function readEntityDrawerTab(
  entityKey: string,
  fallback: BotInfoTab | null = DEFAULT_BOT_DRAWER_TAB
): BotInfoTab | null {
  const map = readEntityTabMap();
  return Object.prototype.hasOwnProperty.call(map, entityKey) ? map[entityKey] : fallback;
}

export function writeEntityDrawerTab(entityKey: string, tab: BotInfoTab | null): void {
  try {
    const map = readEntityTabMap();
    map[entityKey] = tab;
    sessionStorage.setItem(entityTabsSessionKey, JSON.stringify(map));
  } catch {
    // Ignore storage errors when sessionStorage is unavailable.
  }
}
