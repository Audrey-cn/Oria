import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ApprovalDecision } from '../../../shared/ui/ApprovalCard';
import type { BotApprovalRequest, BotPendingPrompt } from '../model/botInteractiveCards';
import {
  persistBotRuntimeInteractive,
  readBotRuntimePersistence,
} from '../model/botRuntimePersistence';
import type { BotLanguage } from '../model/types';
import {
  promptKey,
  rememberBotPromptAnswer,
  sealedBotReceipts,
  wasBotPromptAnswered,
  type BotPromptAnswer,
} from './botComposerStores';
import type { BotShellController } from './useBotShell';

export interface UseBotApprovalPromptsOptions {
  controller: BotShellController;
  language: BotLanguage;
  aliveRef: MutableRefObject<boolean>;
}

export function useBotApprovalPrompts({
  controller: c,
  language,
  aliveRef,
}: UseBotApprovalPromptsOptions) {
  const [approvalDecisions, setApprovalDecisions] = useState<Record<string, ApprovalDecision>>({});
  const [seenApprovals, setSeenApprovals] = useState<Record<string, BotApprovalRequest>>({});
  const [submittingApprovals, setSubmittingApprovals] = useState<Record<string, boolean>>({});
  const [selectedApprovalKey, setSelectedApprovalKey] = useState<string | null>(null);
  const [, refreshPendingPrompt] = useState(0);
  const activePromptSession = useRef(c.activeSessionId);
  activePromptSession.current = c.activeSessionId;

  useEffect(() => {
    if (c.pendingApprovals?.length)
      setSeenApprovals((previous) => {
        const next = { ...previous };
        for (const approval of c.pendingApprovals ?? [])
          next[`${approval.sessionId}:${approval.id}`] = approval;
        return next;
      });
  }, [c.pendingApprovals]);

  const currentApprovals = (c.pendingApprovals ?? []).filter(
    (approval) =>
      approval.sessionId === c.activeSessionId &&
      !approvalDecisions[`${approval.sessionId}:${approval.id}`]
  );
  const approvalIndex = Math.max(
    0,
    currentApprovals.findIndex(
      (approval) => `${approval.sessionId}:${approval.id}` === selectedApprovalKey
    )
  );
  const dockApproval = currentApprovals[approvalIndex];

  // The controller re-renders after persisting each interactive event, but only
  // exposes approvals. Read its existing metadata projection for prompt requests.
  const persistedPrompt = c.activeSessionId
    ? readBotRuntimePersistence()[c.activeSessionId]?.interactiveState.pendingPrompt
    : null;
  const pendingPrompt =
    persistedPrompt && !wasBotPromptAnswered(persistedPrompt) ? persistedPrompt : null;
  const currentReceipts = c.activeSessionId
    ? sealedBotReceipts.get(window.electronAPI?.oriaCore)?.get(c.activeSessionId)
    : undefined;

  useEffect(() => {
    if (!persistedPrompt || !wasBotPromptAnswered(persistedPrompt)) return;
    const latest = readBotRuntimePersistence()[persistedPrompt.sessionId]?.interactiveState;
    if (latest?.pendingPrompt && promptKey(latest.pendingPrompt) === promptKey(persistedPrompt))
      persistBotRuntimeInteractive(persistedPrompt.sessionId, { ...latest, pendingPrompt: null });
  }, [persistedPrompt]);

  const answerPrompt = useCallback(
    async (
      prompt: BotPendingPrompt,
      answer: BotPromptAnswer,
      respond: ElectronAPI['oriaCore']['respond']
    ) => {
      const pending = readBotRuntimePersistence()[prompt.sessionId]?.interactiveState.pendingPrompt;
      if (
        !aliveRef.current ||
        activePromptSession.current !== prompt.sessionId ||
        !pending ||
        promptKey(pending) !== promptKey(prompt)
      )
        throw new Error(language === 'zh' ? '此请求已过期。' : 'This request has expired.');
      const bridge = window.electronAPI?.oriaCore;
      const ids = { sessionId: prompt.sessionId, requestId: prompt.requestId };
      if (prompt.kind === 'secret' && typeof answer === 'object') {
        await respond({ kind: 'secret', ...ids, vaultEnvVar: answer.vaultEnvVar });
      } else if (prompt.kind === 'secret' && typeof answer !== 'object') {
        await respond({ kind: 'secret', ...ids, value: answer === false ? null : answer });
      } else if (prompt.kind === 'sudo' && typeof answer !== 'object') {
        await respond({ kind: 'sudo', ...ids, password: answer === false ? null : answer });
      } else if (prompt.kind === 'clarify' && typeof answer === 'string') {
        await respond({ kind: 'clarify', ...ids, answer });
      } else {
        throw new Error(language === 'zh' ? '无效的答复。' : 'Invalid response.');
      }
      if (bridge) rememberBotPromptAnswer(bridge, prompt);
      const latest = readBotRuntimePersistence()[prompt.sessionId]?.interactiveState;
      if (latest?.pendingPrompt && promptKey(latest.pendingPrompt) === promptKey(prompt))
        persistBotRuntimeInteractive(prompt.sessionId, { ...latest, pendingPrompt: null });
      if (aliveRef.current) refreshPendingPrompt((value) => value + 1);
    },
    [aliveRef, language]
  );

  const pendingIds = new Set(
    currentApprovals.map((approval) => `${approval.sessionId}:${approval.id}`)
  );
  const settledApprovals = Object.values(seenApprovals).filter(
    (approval) =>
      approval.sessionId === c.activeSessionId &&
      !pendingIds.has(`${approval.sessionId}:${approval.id}`)
  );

  return {
    approvalDecisions,
    setApprovalDecisions,
    submittingApprovals,
    setSubmittingApprovals,
    setSeenApprovals,
    setSelectedApprovalKey,
    refreshPendingPrompt,
    currentApprovals,
    approvalIndex,
    dockApproval,
    pendingPrompt,
    currentReceipts,
    settledApprovals,
    answerPrompt,
  };
}
