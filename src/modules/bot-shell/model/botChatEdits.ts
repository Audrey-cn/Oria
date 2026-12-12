import type { BotMessage } from './types';

const STORAGE_KEY = 'oria-bot-chat-edits:v1';

interface BotChatEdits {
  archives: Record<string, string[]>;
  hidden: Record<string, string[]>;
}

export function readBotChatEdits(): BotChatEdits {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    const readIds = (entries: unknown): Record<string, string[]> =>
      entries && typeof entries === 'object' && !Array.isArray(entries)
        ? Object.fromEntries(
            Object.entries(entries).filter(
              ([, ids]) => Array.isArray(ids) && ids.every((id) => typeof id === 'string')
            )
          )
        : {};
    return { archives: readIds(value?.archives), hidden: readIds(value?.hidden) };
  } catch {
    return { archives: {}, hidden: {} };
  }
}

export function writeBotChatEdits(edits: BotChatEdits) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(edits));
  } catch {
    // The current view can still apply the edits when storage is unavailable.
  }
}

export function botMessageIdentity(
  message: Pick<BotMessage, 'id' | 'messageUid' | 'turnId' | 'segment'>
) {
  return (
    message.messageUid ??
    (message.turnId && message.segment !== undefined
      ? `turn:${message.turnId}:${message.segment}`
      : message.id)
  );
}

export function botContextDivider(): BotMessage {
  return {
    id: `context-archive:${crypto.randomUUID()}`,
    role: 'system',
    kind: 'context-archive',
    text: '',
  };
}
