import type { BotAttachment } from './botAttachments';
import type { BotComposerDispatchMode } from './botPromptRouter';

export interface BotQueuedMessage {
  id: string;
  text: string;
  createdAt: number;
  attachments?: readonly BotAttachment[];
  /** The explicit composer choice captured when the message was queued. */
  mode?: BotComposerDispatchMode;
}

export type BotQueueState = Readonly<Record<string, readonly BotQueuedMessage[]>>;
export const BOT_QUEUE_LIMIT = 20;

export function enqueueBotMessage(
  state: BotQueueState,
  key: string,
  message: BotQueuedMessage
): BotQueueState {
  const items = state[key] ?? [];
  if (
    (!message.text.trim() && !message.attachments?.length) ||
    items.length >= BOT_QUEUE_LIMIT ||
    items.some((item) => item.id === message.id)
  )
    return state;
  return { ...state, [key]: [...items, message] };
}

export function removeQueuedBotMessage(
  state: BotQueueState,
  key: string,
  id: string
): BotQueueState {
  const items = state[key];
  if (!items?.some((item) => item.id === id)) return state;
  const remaining = items.filter((item) => item.id !== id);
  return remaining.length ? { ...state, [key]: remaining } : clearBotQueue(state, key);
}

export function takeQueuedBotMessage(state: BotQueueState, key: string, id: string) {
  const message = state[key]?.find((item) => item.id === id);
  return { state: message ? removeQueuedBotMessage(state, key, id) : state, message };
}

export function popNextQueuedBotMessage(state: BotQueueState, key: string) {
  const message = state[key]?.[0];
  return { state: message ? removeQueuedBotMessage(state, key, message.id) : state, message };
}

export function clearBotQueue(state: BotQueueState, key: string): BotQueueState {
  if (!Object.hasOwn(state, key)) return state;
  const next = { ...state };
  delete next[key];
  return next;
}
