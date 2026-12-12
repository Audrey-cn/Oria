import { useCallback, useEffect, useState } from 'react';

export type InboxStatus = 'todo' | 'in-progress' | 'needs-review' | 'done';

export interface InboxItem {
  id: string;
  type: 'automation-complete' | 'automation-error' | 'approval-needed' | 'update-available';
  title: string;
  description: string;
  timestamp: number;
  read: boolean;
  actionUrl?: string;
  status: InboxStatus;
}

export function useInbox() {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const refreshItems = useCallback(async () => {
    const api = window.electronAPI?.inbox;
    if (!api?.list) return;
    try {
      const result = await api.list();
      if (Array.isArray(result)) {
        setItems(result);
        setUnreadCount(result.filter((item: InboxItem) => !item.read).length);
      }
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    void refreshItems();
  }, [refreshItems]);

  useEffect(() => {
    const api = window.electronAPI?.inbox;
    if (!api?.onUnreadUpdated) return;
    const unsubscribe = api.onUnreadUpdated((count: number) => {
      setUnreadCount(count);
      void refreshItems();
    });
    return unsubscribe;
  }, [refreshItems]);

  const addItem = useCallback(
    async (item: Omit<InboxItem, 'id' | 'timestamp' | 'read'>) => {
      const api = window.electronAPI?.inbox;
      if (!api?.add) return;
      await api.add(item);
      await refreshItems();
    },
    [refreshItems]
  );

  const dismissItem = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.inbox;
      if (!api?.dismiss) return;
      await api.dismiss(id);
      await refreshItems();
    },
    [refreshItems]
  );

  const clearAll = useCallback(async () => {
    const api = window.electronAPI?.inbox;
    if (!api?.clear) return;
    await api.clear();
    await refreshItems();
  }, [refreshItems]);

  const markAsRead = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.inbox;
      if (!api?.markRead) return;
      await api.markRead(id);
      await refreshItems();
    },
    [refreshItems]
  );

  const setStatus = useCallback(
    async (id: string, status: InboxStatus) => {
      const api = window.electronAPI?.inbox;
      if (!api?.setStatus) return;
      await api.setStatus(id, status);
      await refreshItems();
    },
    [refreshItems]
  );

  const advanceStatus = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.inbox;
      if (!api?.advanceStatus) return;
      await api.advanceStatus(id);
      await refreshItems();
    },
    [refreshItems]
  );

  return {
    items,
    unreadCount,
    addItem,
    dismissItem,
    clearAll,
    markAsRead,
    setStatus,
    advanceStatus,
  };
}
