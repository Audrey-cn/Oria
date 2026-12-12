import { useCallback, useSyncExternalStore } from 'react';
import type { BotQueuedMessage, BotQueueState } from '../model/botQueueState';
import type { BotComposerDispatchMode } from '../model/botPromptRouter';
import type { BotPendingPrompt } from '../model/botInteractiveCards';
import type { SecretVaultEntrySummary } from '../../../types/secret-vault';

/** In-memory drafts survive conversation panes and the entire Bots surface unmounting. */
export const botComposerDrafts = new Map<string, string>();
/** Follow-ups, like drafts, belong to the Bot rather than its mounted pane. */
export const botComposerQueues = new Map<string, readonly BotQueuedMessage[]>();
export const emptyBotQueue: readonly BotQueuedMessage[] = [];
export const queueListeners = new Set<() => void>();
export const queueRunning = new Map<string, boolean>();
export const queueReady = new Set<string>();
export const queueDispatching = new Set<string>();
export const queueFailed = new Set<string>();
let queueSequence = 0;
export const nextQueueSequence = (): number => ++queueSequence;
export const subscribeToQueues = (listener: () => void) => {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
};
export const readBotQueues = (): BotQueueState => Object.fromEntries(botComposerQueues);
export function writeBotQueues(state: BotQueueState): void {
  for (const key of botComposerQueues.keys()) if (!state[key]) botComposerQueues.delete(key);
  for (const [key, items] of Object.entries(state)) botComposerQueues.set(key, items);
  queueListeners.forEach((listener) => listener());
}
// Legacy prompt responses have no withdrawal event. Keep request receipts across
// pane remounts so a later controller snapshot cannot replay an answered card.
const answeredBotPrompts = new WeakMap<object, Set<string>>();
export const sealedBotReceipts = new WeakMap<
  object,
  Map<string, Map<string, SecretVaultEntrySummary>>
>();
export function sessionVaultReceipts(sessionId: string) {
  const bridge = window.electronAPI?.oriaCore;
  if (!bridge) return;
  const sessions =
    sealedBotReceipts.get(bridge) ?? new Map<string, Map<string, SecretVaultEntrySummary>>();
  const receipts = sessions.get(sessionId) ?? new Map<string, SecretVaultEntrySummary>();
  sessions.set(sessionId, receipts);
  sealedBotReceipts.set(bridge, sessions);
  return receipts;
}
export type BotPromptAnswer = string | false | { vaultEnvVar: string };
export const promptKey = (prompt: BotPendingPrompt) =>
  JSON.stringify([prompt.sessionId, prompt.kind, prompt.requestId]);
export function wasBotPromptAnswered(prompt: BotPendingPrompt): boolean {
  const bridge = window.electronAPI?.oriaCore;
  return !!bridge && !!answeredBotPrompts.get(bridge)?.has(promptKey(prompt));
}
export function rememberBotPromptAnswer(bridge: object, prompt: BotPendingPrompt): void {
  const answered = answeredBotPrompts.get(bridge) ?? new Set<string>();
  answered.add(promptKey(prompt));
  if (answered.size > 1000) answered.delete(answered.values().next().value!);
  answeredBotPrompts.set(bridge, answered);
}
const draftStoragePrefix = 'oria-bot-draft:v1:';
export const processTracePrefKey = 'oria-bot-show-process:v1';
export const processTraceEvent = 'oria:bot-process-pref';

export function readShowBotProcessTrace(): boolean {
  try {
    return (
      typeof window !== 'undefined' && window.localStorage.getItem(processTracePrefKey) === '1'
    );
  } catch {
    return false;
  }
}
const draftListeners = new Set<() => void>();
const subscribeToDrafts = (listener: () => void) => {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
};

function sessionDrafts(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** The map is authoritative; sessionStorage only rehydrates it when the module reloads. */
function hydrateBotComposerDrafts(): void {
  try {
    const storage = sessionDrafts();
    if (!storage) return;
    for (let index = 0; index < storage.length; index += 1) {
      const name = storage.key(index);
      const value = name?.startsWith(draftStoragePrefix) ? storage.getItem(name) : null;
      if (name && value) botComposerDrafts.set(name.slice(draftStoragePrefix.length), value);
    }
  } catch {
    // Blocked storage only costs persistence across reloads.
  }
}
hydrateBotComposerDrafts();

export function readBotComposerDraft(key: string): string {
  return botComposerDrafts.get(key) ?? '';
}

export function writeBotComposerDraft(key: string, value: string): void {
  if (value) botComposerDrafts.set(key, value);
  else botComposerDrafts.delete(key);
  try {
    const storage = sessionDrafts();
    if (value) storage?.setItem(draftStoragePrefix + key, value);
    else storage?.removeItem(draftStoragePrefix + key);
  } catch {
    // Storage may be full or blocked; the in-memory copy still holds the draft.
  }
  // Deleting a draft also deletes the dispatch choice it was attached to, so a
  // later blank draft starts in chat instead of inheriting "background".
  if (!value) writeBotComposerMode(key, 'chat');
}

export function useBotComposerDraft(key: string) {
  const text = useSyncExternalStore(subscribeToDrafts, () => readBotComposerDraft(key));
  const setDraft = useCallback(
    (update: string | ((value: string) => string)) => {
      const previous = readBotComposerDraft(key);
      const next = typeof update === 'function' ? update(previous) : update;
      writeBotComposerDraft(key, next);
      // A pending send still clears its own cache after navigation, never the new pane.
      draftListeners.forEach((listener) => listener());
    },
    [key]
  );
  return [text, setDraft] as const;
}

// The dispatch mode belongs to the same conversation as its draft, so reopening
// that draft restores the explicit choice and other conversations stay untouched.
export const botComposerModes = new Map<string, BotComposerDispatchMode>();
const composerModePrefix = 'oria-bot-mode:v1:';
const modeListeners = new Set<() => void>();
const subscribeToModes = (listener: () => void) => {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
};

export function readBotComposerMode(key: string): BotComposerDispatchMode {
  const mode = botComposerModes.get(key);
  return mode === 'long-running' || mode === 'overnight' ? mode : 'chat';
}

export function writeBotComposerMode(key: string, mode: BotComposerDispatchMode): void {
  if (mode === 'chat') botComposerModes.delete(key);
  else botComposerModes.set(key, mode);
  try {
    const storage = sessionDrafts();
    if (mode === 'chat') storage?.removeItem(composerModePrefix + key);
    else storage?.setItem(composerModePrefix + key, mode);
  } catch {
    // The in-memory map still routes this session correctly.
  }
  modeListeners.forEach((listener) => listener());
}

export function useBotComposerMode(key: string) {
  return useSyncExternalStore(subscribeToModes, () => readBotComposerMode(key));
}

function hydrateBotComposerModes(): void {
  try {
    const storage = sessionDrafts();
    if (!storage) return;
    const stale: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const name = storage.key(index);
      if (!name?.startsWith(composerModePrefix)) continue;
      const key = name.slice(composerModePrefix.length);
      // A choice without its draft has nothing to dispatch; drop it instead of
      // restoring "background" into a blank composer.
      if (!botComposerDrafts.has(key)) {
        stale.push(name);
        continue;
      }
      const value = storage.getItem(name);
      if (value === 'long-running' || value === 'overnight') botComposerModes.set(key, value);
    }
    for (const name of stale) storage.removeItem(name);
  } catch {
    // Blocked storage only costs persistence across reloads.
  }
}
hydrateBotComposerModes();
