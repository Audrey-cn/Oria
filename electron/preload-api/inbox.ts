import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export type InboxStatusPreload = 'todo' | 'in-progress' | 'needs-review' | 'done';

export interface InboxItemPreload {
  id: string;
  type: 'automation-complete' | 'automation-error' | 'approval-needed' | 'update-available';
  title: string;
  description: string;
  timestamp: number;
  read: boolean;
  actionUrl?: string;
  status: InboxStatusPreload;
}

export function createInboxApi(ipcRenderer: IpcRenderer) {
  return {
    list: () => ipcRenderer.invoke(ch('inbox:list')),
    add: (item: Omit<InboxItemPreload, 'id' | 'timestamp' | 'read' | 'status'>) =>
      ipcRenderer.invoke(ch('inbox:add'), item),
    dismiss: (id: string) => ipcRenderer.invoke(ch('inbox:dismiss'), id),
    clear: () => ipcRenderer.invoke(ch('inbox:clear')),
    markRead: (id: string) => ipcRenderer.invoke(ch('inbox:mark-read'), id),
    setStatus: (id: string, status: InboxStatusPreload) =>
      ipcRenderer.invoke(ch('inbox:set-status'), id, status),
    advanceStatus: (id: string) => ipcRenderer.invoke(ch('inbox:advance-status'), id),
    unreadCount: () => ipcRenderer.invoke(ch('inbox:unread-count')),
    onUnreadUpdated: (callback: (count: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, count: number) => callback(count);
      ipcRenderer.on('inbox:unread-updated', handler);
      return () => ipcRenderer.removeListener('inbox:unread-updated', handler);
    },
  };
}
