import { useCallback, useMemo, useState } from 'react';
import type { OpenTabOptions, PanelController, PanelId, PanelTab } from './types';

interface UsePanelControllerOptions<TKind extends string> {
  panelId: PanelId;
  initialTabs: PanelTab<TKind>[];
  initialActiveTabId?: string;
  initiallyOpen?: boolean;
}

function nextActiveTabId<TKind extends string>(
  tabs: PanelTab<TKind>[],
  closedTabId: string,
  currentActiveTabId: string
) {
  if (closedTabId !== currentActiveTabId) return currentActiveTabId;
  const closedIndex = tabs.findIndex((tab) => tab.id === closedTabId);
  const nextTab = tabs[closedIndex + 1] ?? tabs[closedIndex - 1] ?? tabs[0];
  return nextTab?.id ?? '';
}

export function usePanelController<TKind extends string>({
  panelId,
  initialTabs,
  initialActiveTabId,
  initiallyOpen = false,
}: UsePanelControllerOptions<TKind>): PanelController<TKind> {
  const [isOpen, setIsOpen] = useState(initiallyOpen);
  const [tabs, setTabs] = useState(initialTabs);
  const [activeTabId, setActiveTabId] = useState(initialActiveTabId || initialTabs[0]?.id || '');

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0],
    [activeTabId, tabs]
  );

  const openPanel = useCallback((tabId?: string) => {
    if (tabId) setActiveTabId(tabId);
    setIsOpen(true);
  }, []);

  const closePanel = useCallback(() => setIsOpen(false), []);

  const togglePanel = useCallback(() => setIsOpen((value) => !value), []);

  const activateTab = useCallback((tabId: string) => {
    setActiveTabId(tabId);
    setIsOpen(true);
  }, []);

  const openTab = useCallback((tab: PanelTab<TKind>, options: OpenTabOptions = {}) => {
    const { activate = true, replacePreview = true } = options;

    setTabs((currentTabs) => {
      const withoutReplacedPreview =
        tab.isPreview && replacePreview
          ? currentTabs.filter((item) => !item.isPreview || item.id === tab.id)
          : currentTabs;
      const existingIndex = withoutReplacedPreview.findIndex((item) => item.id === tab.id);

      if (existingIndex === -1) {
        return [...withoutReplacedPreview, tab];
      }

      return withoutReplacedPreview.map((item, index) =>
        index === existingIndex ? { ...item, ...tab } : item
      );
    });

    if (activate) {
      setActiveTabId(tab.id);
      setIsOpen(true);
    }
  }, []);

  const closeTab = useCallback((tabId: string) => {
    setTabs((currentTabs) => {
      const target = currentTabs.find((tab) => tab.id === tabId);
      if (!target || target.isClosable === false) return currentTabs;

      const remainingTabs = currentTabs.filter((tab) => tab.id !== tabId);
      setActiveTabId((currentActiveTabId) =>
        nextActiveTabId(currentTabs, tabId, currentActiveTabId)
      );
      if (remainingTabs.length === 0) setIsOpen(false);
      return remainingTabs;
    });
  }, []);

  const updateTab = useCallback((tabId: string, patch: Partial<PanelTab<TKind>>) => {
    setTabs((currentTabs) =>
      currentTabs.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab))
    );
  }, []);

  const pinTab = useCallback(
    (tabId: string) => {
      updateTab(tabId, { isPreview: false });
    },
    [updateTab]
  );

  return {
    panelId,
    isOpen,
    tabs,
    activeTabId: activeTab?.id ?? activeTabId,
    activeTab,
    openPanel,
    closePanel,
    togglePanel,
    activateTab,
    openTab,
    closeTab,
    updateTab,
    pinTab,
  };
}
