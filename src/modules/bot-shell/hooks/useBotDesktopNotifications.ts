import { useEffect, useRef } from 'react';
import type { BotLanguage } from '../model/types';

export interface BotDesktopNotificationEvent {
  kind: 'task-complete' | 'approval-request';
  botName: string;
  body: string;
  sessionId?: string;
}

interface ElectronNotificationsBridge {
  show?: (options: {
    title: string;
    body: string;
    type?: 'info' | 'success' | 'warning' | 'error' | 'task-complete' | 'approval-request';
    sessionId?: string;
  }) => Promise<unknown>;
}

/**
 * Sends a native desktop notification ONLY when the Oria window is unfocused/hidden
 * so active foreground users are never spammed.
 */
export function notifyBotEventWhenUnfocused(
  event: BotDesktopNotificationEvent,
  language: BotLanguage,
  bridge?: ElectronNotificationsBridge | null
): boolean {
  const isHiddenOrUnfocused =
    typeof document !== 'undefined' &&
    (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
  if (!isHiddenOrUnfocused) return false;

  const api =
    bridge ??
    (typeof window !== 'undefined'
      ? (window.electronAPI as { notifications?: ElectronNotificationsBridge } | undefined)
          ?.notifications
      : undefined);
  if (typeof api?.show !== 'function') return false;

  const title =
    event.kind === 'approval-request'
      ? language === 'zh'
        ? `${event.botName} 需要你的授权`
        : `${event.botName} needs approval`
      : language === 'zh'
        ? `${event.botName} 已完成回复`
        : `${event.botName} finished replying`;

  void api.show({
    title,
    body: event.body.trim().slice(0, 200) || title,
    type: event.kind,
    sessionId: event.sessionId,
  });
  return true;
}

const LEDGER_RECENT_MS = 60_000;

/**
 * Ledger-tracked tasks are announced by the main process (BotTaskNotifier), the single
 * owner for them. A thread counts as ledger-owned while it has an unsettled task, or one
 * that settled moments ago, so this hook does not announce the same event twice.
 */
export function hasLedgerTaskForThread(
  tasks: ReadonlyArray<{
    sessionId?: string;
    groupId?: string;
    status: string;
    finishedAt?: number;
    updatedAt: number;
  }>,
  sessionId?: string | null,
  groupId?: string | null,
  now: number = Date.now()
): boolean {
  return tasks.some((task) => {
    const sameThread = groupId
      ? task.groupId === groupId
      : !!sessionId && task.sessionId === sessionId;
    if (!sameThread) return false;
    if (task.status === 'cancelled') return false;
    const terminal = task.status === 'completed' || task.status === 'failed';
    return !terminal || now - (task.finishedAt ?? task.updatedAt) < LEDGER_RECENT_MS;
  });
}

/**
 * Watches active Bot turn completion & pending approvals to trigger native desktop
 * notifications when the app window is in the background.
 */
export function useBotDesktopNotifications({
  language,
  botName,
  sessionId,
  running,
  lastAssistantText,
  pendingApprovalCount,
  ledgerOwnsThread = false,
}: {
  language: BotLanguage;
  botName: string;
  sessionId?: string | null;
  running: boolean;
  lastAssistantText?: string;
  pendingApprovalCount: number;
  /** The main-process ledger notifier owns this thread's events; stay silent. */
  ledgerOwnsThread?: boolean;
}): void {
  const ledgerOwnsRef = useRef(ledgerOwnsThread);
  ledgerOwnsRef.current = ledgerOwnsThread;
  const prevRunningRef = useRef(running);
  const prevApprovalsRef = useRef(pendingApprovalCount);

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;
    if (wasRunning && !running && lastAssistantText?.trim() && !ledgerOwnsRef.current) {
      notifyBotEventWhenUnfocused(
        {
          kind: 'task-complete',
          botName,
          body: lastAssistantText,
          sessionId: sessionId ?? undefined,
        },
        language
      );
    }
  }, [running, lastAssistantText, botName, sessionId, language]);

  useEffect(() => {
    const prevCount = prevApprovalsRef.current;
    prevApprovalsRef.current = pendingApprovalCount;
    if (pendingApprovalCount > prevCount && !ledgerOwnsRef.current) {
      notifyBotEventWhenUnfocused(
        {
          kind: 'approval-request',
          botName,
          body:
            language === 'zh'
              ? '有一项操作正在等待你确认后继续。'
              : 'An action is waiting for your approval to continue.',
          sessionId: sessionId ?? undefined,
        },
        language
      );
    }
  }, [pendingApprovalCount, botName, sessionId, language]);
}
