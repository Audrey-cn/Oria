import type { RefObject } from 'react';
import { assistantMessageDisplayText } from '../../../shared/utils/assistantMessageDisplayText';
import { userMessageDisplayText } from '../../../shared/utils/userMessageDisplayText';
import {
  completeBotPermissionSession,
  forgetBotPermissionSession,
} from '../model/botPermissionRuntime';
import { botProfileKey } from '../model/botProjection';
import { interruptBotStream } from '../model/botTimeline';
import type { BotInteractiveRuntimeState } from '../model/botInteractiveCards';
import {
  persistDetachedBotRuntimeEvent,
  persistBotRuntimeInteractive,
  persistBotRuntimeThread,
  readBotRuntimePersistence,
  resetBotReplayCursor,
} from '../model/botRuntimePersistence';
import type {
  BotCardView,
  BotOriaCoreApi,
  BotLanguage,
  BotMessage,
  BotThread,
  BotHostEvent,
} from '../model/types';

export const emptyThread = (): BotThread => ({
  messages: [],
  draft: '',
  running: false,
  activeToolIds: [],
  loading: false,
  loaded: false,
  revision: 0,
  error: null,
});
export const rawErrorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
export const appearanceSlug = (card: BotCardView) => (card.sessionId ? card.id : card.profile);

export const cliThreadKey = (cardKey: string) => `cli-bot:${cardKey}`;
export const CHIEF_KEY = botProfileKey(null);
// Remember the executor of Oria Core turns across BotShell remounts/config changes.
export const oriaCoreRunOwners = new WeakMap<BotOriaCoreApi, Map<string, string>>();
export function oriaCoreRunFor(api: BotOriaCoreApi | undefined, key: string) {
  return api ? oriaCoreRunOwners.get(api)?.get(key) : undefined;
}

export function hasLiveBotRuntimeWork(
  threadsRef: RefObject<Record<string, BotThread>>,
  interactiveRef: RefObject<Record<string, BotInteractiveRuntimeState>>,
  includeApprovals = true
): boolean {
  return (
    Object.values(threadsRef.current).some((entry) => entry.running) ||
    Object.values(interactiveRef.current).some(
      (entry) =>
        (includeApprovals && entry.pendingApprovals.length > 0) ||
        entry.tasks.some(
          (task) => task.value.status === 'dispatched' || task.value.status === 'running'
        )
    )
  );
}

export function interruptDelegations(
  state: BotInteractiveRuntimeState,
  reason: string
): BotInteractiveRuntimeState {
  const active = (status: string) => status === 'dispatched' || status === 'running';
  let changed = false;
  const tasks = state.tasks.map((task) => {
    if (!active(task.value.status)) return task;
    changed = true;
    return {
      ...task,
      value: {
        ...task.value,
        status: 'failed' as const,
        result: reason,
        ...(task.value.items
          ? {
              items: task.value.items.map((item) =>
                active(item.status) ? { ...item, status: 'failed' as const, result: reason } : item
              ),
            }
          : {}),
      },
      items: task.items.map((item) =>
        active(item.value.status)
          ? { ...item, value: { ...item.value, status: 'failed' as const, result: reason } }
          : item
      ),
    };
  });
  return changed ? { ...state, tasks } : state;
}

export function isReconnectingExit(event: BotHostEvent) {
  return record(event.payload).status === 'reconnecting';
}

export function persistDetachedEvent(
  event: BotHostEvent,
  live: boolean,
  interactive: boolean,
  runtimeEnded: string
): void {
  if (event.type === 'host.runtime-exit') {
    persistRuntimeExit(runtimeEnded, event.session_id, isReconnectingExit(event));
    return;
  }
  const accepted = persistDetachedBotRuntimeEvent(event, live, interactive);
  if (accepted && event.type === 'message.complete' && event.session_id) {
    const submissionId = record(record(event.payload).persisted_turn).submission_id;
    completeBotPermissionSession(
      event.session_id,
      typeof submissionId === 'string' ? submissionId : undefined
    );
  }
}

export function persistRuntimeExit(
  runtimeEnded: string,
  sessionId?: string,
  reconnecting = false
): void {
  resetBotReplayCursor(sessionId);
  forgetBotPermissionSession(sessionId);
  for (const [id, state] of Object.entries(readBotRuntimePersistence())) {
    if (id.startsWith('cli-bot:') || (sessionId && id !== sessionId)) continue;
    if (state.thread.running || (!reconnecting && state.thread.interruptedTurn?.reconnecting))
      persistBotRuntimeThread(id, {
        ...state.thread,
        ...interruptBotStream(state.thread, runtimeEnded, reconnecting),
      });
    if (reconnecting) continue;
    const next = interruptDelegations(state.interactiveState, runtimeEnded);
    if (next !== state.interactiveState) persistBotRuntimeInteractive(id, next);
  }
}

/** The default Chief profile appears as '', 'default', null or undefined across paths. */
export function normalizeProfileId(profile: string | null | undefined): string | null {
  const value = profile?.trim();
  return !value || value.toLowerCase() === 'default' ? null : value;
}

export function botPreviewText(
  message: Pick<BotMessage, 'role' | 'text'> | undefined,
  language: BotLanguage
) {
  return message?.role === 'user'
    ? userMessageDisplayText(message.text, '', language)
    : message?.text
      ? assistantMessageDisplayText(message.text)
      : message?.text;
}
