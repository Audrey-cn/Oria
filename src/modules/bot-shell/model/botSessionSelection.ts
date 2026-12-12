type BotSelection = 'card' | 'group';

const selectionKey = (kind: BotSelection) => `new-cc-bot-selection:${kind}:v1`;

export function readBotSessionSelection(kind: BotSelection): string | null {
  try {
    return sessionStorage.getItem(selectionKey(kind)) || null;
  } catch {
    return null;
  }
}

export function writeBotSessionSelection(kind: BotSelection, id: string | null): void {
  try {
    if (id === null) sessionStorage.removeItem(selectionKey(kind));
    else sessionStorage.setItem(selectionKey(kind), id);
  } catch {
    // Keep the current selection when session storage is unavailable.
  }
}
