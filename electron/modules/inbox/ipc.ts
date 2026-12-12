import { ipcMain, webContents } from 'electron';
import { z } from 'zod';
import {
  addInboxItem,
  getInboxItems,
  dismissInboxItem,
  clearInbox,
  markAsRead,
  setInboxStatus,
  advanceInboxStatus,
  subscribeInboxChanges,
} from './service';
import type { InboxItem } from './service';
import { windowRegistryService } from '../window-registry';

type InboxIpcEvent = {
  sender: { id: number; isDestroyed?: () => boolean };
};

const idSchema = z.string().trim().min(1).max(256);
const statusSchema = z.enum(['todo', 'in-progress', 'needs-review', 'done']);
const rendererInboxItemSchema = z
  .object({
    type: z.literal('update-available'),
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().max(2_000),
  })
  .strict();

let unsubscribeChanges: (() => void) | undefined;

function senderEntry(event: InboxIpcEvent) {
  if (event.sender.isDestroyed?.() === true) return undefined;
  return windowRegistryService.getByWebContentsId(event.sender.id);
}

function isMainWindow(event: InboxIpcEvent): boolean {
  return senderEntry(event)?.type === 'main';
}

function assertRegistered(event: InboxIpcEvent): void {
  if (!senderEntry(event)) throw new Error('Unauthorized inbox access.');
}

function assertMainWindow(event: InboxIpcEvent): void {
  if (!isMainWindow(event)) throw new Error('Main window access required.');
}

function canAccessItem(event: InboxIpcEvent, item: InboxItem): boolean {
  const entry = senderEntry(event);
  if (!entry) return false;
  if (entry.type === 'main') return true;
  const sessionId = item.entityRefs?.sessionId;
  return !!sessionId && windowRegistryService.isSessionAuthorized(event.sender.id, sessionId);
}

function authorizedItems(event: InboxIpcEvent): InboxItem[] {
  assertRegistered(event);
  return getInboxItems().filter((item) => canAccessItem(event, item));
}

function requireAccessibleItem(event: InboxIpcEvent, id: string): InboxItem {
  const item = getInboxItems().find((candidate) => candidate.id === id);
  if (!item || !canAccessItem(event, item)) throw new Error('Unauthorized inbox access.');
  return item;
}

function notifyRegisteredWindows(): void {
  const items = getInboxItems();
  for (const entry of windowRegistryService.getAll()) {
    const wc = webContents.fromId(entry.webContentsId);
    if (!wc || wc.isDestroyed()) continue;
    const count = items.filter((item) => {
      if (item.read) return false;
      if (entry.type === 'main') return true;
      return !!entry.sessionId && item.entityRefs?.sessionId === entry.sessionId;
    }).length;
    try {
      wc.send('inbox:unread-updated', count);
    } catch {
      // Window ownership can change between registry lookup and delivery.
    }
  }
}

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

export function registerInboxIpc(): void {
  unsubscribeChanges?.();
  unsubscribeChanges = subscribeInboxChanges(notifyRegisteredWindows);

  ipcMain.handle('inbox:list', async (event: InboxIpcEvent) => {
    try {
      return authorizedItems(event);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('inbox:add', async (event: InboxIpcEvent, input: unknown) => {
    try {
      assertMainWindow(event);
      const parsed = rendererInboxItemSchema.safeParse(input);
      if (!parsed.success) throw new Error('Invalid inbox item.');
      return addInboxItem(parsed.data);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('inbox:dismiss', async (event: InboxIpcEvent, input: unknown) => {
    try {
      const id = idSchema.parse(input);
      requireAccessibleItem(event, id);
      dismissInboxItem(id);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('inbox:clear', async (event: InboxIpcEvent) => {
    try {
      assertMainWindow(event);
      clearInbox();
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('inbox:mark-read', async (event: InboxIpcEvent, input: unknown) => {
    try {
      const id = idSchema.parse(input);
      requireAccessibleItem(event, id);
      markAsRead(id);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle('inbox:unread-count', async (event: InboxIpcEvent) => {
    try {
      return authorizedItems(event).filter((item) => !item.read).length;
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle(
    'inbox:set-status',
    async (event: InboxIpcEvent, rawId: unknown, rawStatus: unknown) => {
      try {
        const id = idSchema.parse(rawId);
        const status = statusSchema.parse(rawStatus);
        requireAccessibleItem(event, id);
        const result = setInboxStatus(id, status);
        if (!result) return { ok: false, error: 'Invalid item or transition' };
        return { ok: true, item: result };
      } catch (error) {
        return failure(error);
      }
    }
  );

  ipcMain.handle('inbox:advance-status', async (event: InboxIpcEvent, input: unknown) => {
    try {
      const id = idSchema.parse(input);
      requireAccessibleItem(event, id);
      const result = advanceInboxStatus(id);
      if (!result) return { ok: false, error: 'Invalid item or transition' };
      return { ok: true, item: result };
    } catch (error) {
      return failure(error);
    }
  });
}
