import { ipcMain } from 'electron';
import { windowRegistryService } from '../window-registry';
import type { BotTaskNotifier } from './notifications';

function idOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}

/** The main renderer reports which Bot thread it shows so the notifier can stay quiet for it. */
export function registerBotTaskViewingIpc(
  notifier: Pick<BotTaskNotifier, 'setViewing'>
): () => void {
  const listener = (
    event: { sender: { id: number; isDestroyed?: () => boolean } },
    input: unknown
  ) => {
    if (event.sender.isDestroyed?.() === true) return;
    if (windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main') return;
    const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    notifier.setViewing({ sessionId: idOrNull(value.sessionId), groupId: idOrNull(value.groupId) });
  };
  ipcMain.on('bot-task-notifications:set-viewing', listener);
  return () => {
    ipcMain.removeListener('bot-task-notifications:set-viewing', listener);
  };
}
