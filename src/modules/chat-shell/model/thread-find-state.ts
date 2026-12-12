import type { ChatMessage } from '../../../entities/session';
import { userMessageDisplayText } from '../../../shared/utils';

/** Case-insensitive substring match over visible user / assistant message content. */
export function findThreadMatchMessageIds(
  messages: ChatMessage[],
  query: string,
  language = 'zh'
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const ids: string[] = [];
  for (const message of messages) {
    const content =
      message.role === 'user'
        ? userMessageDisplayText(message.content, '', language)
        : message.content;
    if (content.toLowerCase().includes(needle)) {
      ids.push(message.id);
    }
  }
  return ids;
}

/**
 * Step within a match list with wraparound. A stale current id (e.g. after the
 * query changed) behaves like no selection: forward → first, backward → last.
 */
export function stepThreadFindMatch(
  matchIds: readonly string[],
  currentId: string | null,
  forward: boolean
): string | null {
  if (matchIds.length === 0) return null;
  const currentIndex = currentId ? matchIds.indexOf(currentId) : -1;
  if (currentIndex === -1) {
    return forward ? matchIds[0] : matchIds[matchIds.length - 1];
  }
  const wrapped = (currentIndex + (forward ? 1 : -1) + matchIds.length) % matchIds.length;
  return matchIds[wrapped];
}
