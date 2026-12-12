import type { Tab } from './types';

export class TabManager {
  private tabs: Map<string, Tab> = new Map();
  private activeTabId: string | null = null;

  createTab(url: string = 'about:blank', title: string = 'New Tab'): Tab {
    const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();

    const tab: Tab = {
      id,
      title,
      url,
      isActive: false,
      isLoading: false,
      createdAt: now,
      lastAccessedAt: now,
    };

    this.tabs.set(id, tab);
    console.info(`[TabManager] Created tab: ${id} (${url})`);

    if (!this.activeTabId) {
      this.activateTab(id);
    }

    return tab;
  }

  closeTab(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      console.warn(`[TabManager] Attempted to close non-existent tab: ${tabId}`);
      return false;
    }

    const wasActive = tab.isActive;
    this.tabs.delete(tabId);
    console.info(`[TabManager] Closed tab: ${tabId}`);

    if (wasActive) {
      const remainingTabs = Array.from(this.tabs.values());
      if (remainingTabs.length > 0) {
        this.activateTab(remainingTabs[remainingTabs.length - 1].id);
      } else {
        this.activeTabId = null;
      }
    }

    return true;
  }

  activateTab(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      console.warn(`[TabManager] Attempted to activate non-existent tab: ${tabId}`);
      return false;
    }

    if (this.activeTabId) {
      const previousActive = this.tabs.get(this.activeTabId);
      if (previousActive) {
        previousActive.isActive = false;
      }
    }

    tab.isActive = true;
    tab.lastAccessedAt = new Date().toISOString();
    this.activeTabId = tabId;
    console.info(`[TabManager] Activated tab: ${tabId}`);

    return true;
  }

  getTab(tabId: string): Tab | null {
    return this.tabs.get(tabId) || null;
  }

  getActiveTab(): Tab | null {
    return this.activeTabId ? this.tabs.get(this.activeTabId) || null : null;
  }

  getAllTabs(): Tab[] {
    return Array.from(this.tabs.values());
  }

  updateTab(
    tabId: string,
    updates: Partial<{ title: string; url: string; isLoading: boolean; faviconUrl: string }>
  ): Tab | null {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      console.warn(`[TabManager] Attempted to update non-existent tab: ${tabId}`);
      return null;
    }

    if (updates.title !== undefined) tab.title = updates.title;
    if (updates.url !== undefined) tab.url = updates.url;
    if (updates.isLoading !== undefined) tab.isLoading = updates.isLoading;
    if (updates.faviconUrl !== undefined) tab.faviconUrl = updates.faviconUrl;
    tab.lastAccessedAt = new Date().toISOString();

    console.debug(`[TabManager] Updated tab: ${tabId}`, updates);
    return tab;
  }

  closeAllTabs(): void {
    const count = this.tabs.size;
    this.tabs.clear();
    this.activeTabId = null;
    console.info(`[TabManager] Closed all ${count} tabs`);
  }
}

export const tabManager = new TabManager();
