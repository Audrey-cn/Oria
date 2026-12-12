import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AgentMode } from '../../../entities/session';
import type { ContextControlState } from '../../../entities/run';
import type { ProjectItem } from '../../../entities/session';
import type { AppSettings, ModelPreferences } from '../../../types';
import { parseAdvisoryMention, type AdvisoryDelegationHint } from '../../../widgets/composer';
import type { SubAgentDiagnostic } from '../../desktop-bridge';
import type { SendGuard, SendRuntimeContext } from './useSessionMessageActions';
import { type GoalData } from '../../../shared/goal-store';
import {
  BrowserEvidenceComposerItem,
  createBrowserEvidenceChip,
  formatSelectedTextReference,
  withBrowserEvidenceNote,
} from '../components/ChatShell.utils';

type SendMessage = (
  modeOverride?: AgentMode,
  guard?: SendGuard,
  runtimeContext?: SendRuntimeContext
) => Promise<boolean>;

interface GoalCommandApi {
  setGoal?: (sessionId: string, patch: { objective: string }) => Promise<GoalData>;
  clearGoal?: (sessionId: string) => Promise<{ cleared: boolean }>;
}

export async function setGoalAndAcknowledge(
  api: GoalCommandApi | undefined,
  sessionId: string,
  objective: string
): Promise<GoalData | null> {
  if (!api?.setGoal) return null;
  return api.setGoal(sessionId, { objective });
}

export async function clearGoalAndAcknowledge(
  api: GoalCommandApi | undefined,
  sessionId: string
): Promise<boolean> {
  if (!api?.clearGoal) return false;
  const result = await api.clearGoal(sessionId);
  return result.cleared === true;
}

interface UseComposerBridgeOptions {
  language: AppSettings['language'];
  input: string;
  setInput: (value: string) => void;
  sendMessage: SendMessage;
  /** Intercept a composer command (e.g. `/source …`); return true if handled. */
  handleSlashCommand?: (raw: string) => boolean;
  canUseAgent: boolean;
  agentStatusReason: string;
  sessionId?: string;
  selectedProject?: ProjectItem;
  /**
   * The open conversation's own bound folder (session.workspaceRoot). Preferred
   * over selectedProject so a run stays tied to the folder the conversation was
   * created with, independent of the app-level active-project selection.
   */
  currentWorkspaceRoot?: string;
  contextControls: ContextControlState;
  recentFilePaths: string[];
  modelPreferences: ModelPreferences;
  modelProvider: string;
  modelName: string;
  kernelId?: string;
}

interface PreparedComposerSend {
  ownerSessionId?: string;
  originalInput: string;
  cleanedInput: string;
  modeOverride?: AgentMode;
  runtimeContext: SendRuntimeContext;
}

const EMPTY_BROWSER_EVIDENCE: BrowserEvidenceComposerItem[] = [];

export interface PendingAdvisorySend extends PreparedComposerSend {
  advisory: AdvisoryDelegationHint;
  status: 'consent' | 'setup' | 'connecting';
  diagnostic?: SubAgentDiagnostic;
  error?: string;
}

export function useComposerBridge({
  language,
  input,
  setInput,
  sendMessage,
  handleSlashCommand,
  canUseAgent,
  agentStatusReason,
  sessionId,
  selectedProject,
  currentWorkspaceRoot,
  contextControls,
  recentFilePaths,
  modelPreferences,
  modelProvider,
  modelName,
  kernelId,
}: UseComposerBridgeOptions) {
  const activeSessionIdRef = useRef(sessionId);
  activeSessionIdRef.current = sessionId;
  const [focusNonce, setFocusNonce] = useState(0);
  const [contextChipState, setContextChipState] = useState<{
    ownerSessionId?: string;
    items: BrowserEvidenceComposerItem[];
  }>({ ownerSessionId: sessionId, items: [] });
  const contextChips =
    contextChipState.ownerSessionId === sessionId ? contextChipState.items : EMPTY_BROWSER_EVIDENCE;
  const [pendingAdvisoryState, setPendingAdvisorySend] = useState<PendingAdvisorySend | null>(null);
  const pendingAdvisorySend =
    pendingAdvisoryState?.ownerSessionId === sessionId ? pendingAdvisoryState : null;
  const [attachmentConsumeNonce, setAttachmentConsumeNonce] = useState(0);

  useLayoutEffect(() => {
    setContextChipState({ ownerSessionId: sessionId, items: [] });
    setPendingAdvisorySend(null);
    setAttachmentConsumeNonce((current) => current + 1);
  }, [sessionId]);

  // Resolve the working folder for a run, binding to the conversation's OWN folder
  // first (currentWorkspaceRoot) and only falling back to the actively-selected
  // project. This mirrors how Kun treats the workspace as an intrinsic property of
  // each thread: the run stays scoped to the folder the conversation was created
  // with even if the active-project selection drifts or the project record is gone.
  const resolveProjectContext = useCallback((): { name: string; rootPath: string } | undefined => {
    const rootPath = currentWorkspaceRoot?.trim() || selectedProject?.rootPath;
    if (!rootPath) return undefined;
    const name =
      selectedProject && selectedProject.rootPath === rootPath
        ? selectedProject.name
        : rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath;
    return { name, rootPath };
  }, [currentWorkspaceRoot, selectedProject]);

  const addBrowserEvidence = useCallback(
    (summary: string, attachmentPaths?: string[]) => {
      if (activeSessionIdRef.current !== sessionId) return;
      const chip = createBrowserEvidenceChip(summary, attachmentPaths);
      setContextChipState((current) => ({
        ownerSessionId: sessionId,
        items: [chip, ...(current.ownerSessionId === sessionId ? current.items : [])].slice(0, 6),
      }));
      setFocusNonce(Date.now());
    },
    [sessionId]
  );

  const addSelectedTextToChat = useCallback(
    (text: string) => {
      const reference = formatSelectedTextReference(text, language);
      const nextInput = input.trim() ? `${input.trimEnd()}\n\n${reference}` : reference;
      setInput(nextInput);
      setFocusNonce(Date.now());
    },
    [input, language, setInput]
  );

  const removeContextChip = useCallback(
    (id: string) => {
      if (activeSessionIdRef.current !== sessionId) return;
      setContextChipState((current) =>
        current.ownerSessionId === sessionId
          ? { ...current, items: current.items.filter((item) => item.id !== id) }
          : current
      );
    },
    [sessionId]
  );

  const updateContextChip = useCallback(
    (id: string, note: string) => {
      if (activeSessionIdRef.current !== sessionId) return;
      setContextChipState((current) => {
        if (current.ownerSessionId !== sessionId) return current;
        return {
          ...current,
          items: current.items.map((item) => {
            if (item.id !== id) return item;
            const summary = withBrowserEvidenceNote(item.summary, note);
            return {
              ...item,
              note,
              summary,
              detail: summary.split(/\r?\n/).slice(1).join('\n'),
            };
          }),
        };
      });
    },
    [sessionId]
  );

  const dispatchPreparedSend = useCallback(
    async (pending: PreparedComposerSend, advisory?: AdvisoryDelegationHint): Promise<boolean> => {
      if (activeSessionIdRef.current !== pending.ownerSessionId) return false;
      const accepted = await sendMessage(
        pending.modeOverride,
        {
          canUseAgent,
          reason: agentStatusReason,
        },
        {
          ...pending.runtimeContext,
          inputOverride: pending.cleanedInput,
          displayInputOverride: pending.originalInput,
          ...(advisory ? { advisory } : {}),
        }
      );
      if (accepted) {
        setPendingAdvisorySend(null);
        setContextChipState({ ownerSessionId: pending.ownerSessionId, items: [] });
        setAttachmentConsumeNonce((current) => current + 1);
      }
      return accepted;
    },
    [agentStatusReason, canUseAgent, sendMessage]
  );

  const prepareAndSend = useCallback(
    async (
      content: string,
      modeOverride: AgentMode | undefined,
      runtimeContext: SendRuntimeContext
    ): Promise<boolean> => {
      if (activeSessionIdRef.current !== sessionId) return false;
      let parsed: ReturnType<typeof parseAdvisoryMention>;
      try {
        parsed = parseAdvisoryMention(content);
      } catch (error) {
        console.warn('[Composer] Invalid Sub-agent route:', error);
        return false;
      }

      const base: PreparedComposerSend = {
        ownerSessionId: sessionId,
        originalInput: content.trim(),
        cleanedInput: parsed.message,
        modeOverride,
        runtimeContext,
      };
      if (!parsed.advisory) {
        return dispatchPreparedSend(base, undefined);
      }

      const pendingBase: PreparedComposerSend & { advisory: AdvisoryDelegationHint } = {
        ...base,
        advisory: parsed.advisory,
      };
      if (!runtimeContext.projectContext?.rootPath) {
        setPendingAdvisorySend({
          ...pendingBase,
          status: 'setup',
          error: 'Sub-agent advisers are available only in project conversations.',
        });
        return false;
      }

      const api = window.electronAPI?.agent;
      if (!api?.listAdvisers) {
        setPendingAdvisorySend({
          ...pendingBase,
          status: 'setup',
          error: 'CLI discovery is available in the desktop app.',
        });
        return false;
      }

      try {
        const response = await api.listAdvisers();
        if (activeSessionIdRef.current !== sessionId) return false;
        const diagnostic = response.advisers.find(
          (item) => item.agentId === parsed.advisory?.agentId
        );
        if (!diagnostic?.acknowledged) {
          setPendingAdvisorySend({ ...pendingBase, status: 'consent', diagnostic });
          return false;
        }
        if (diagnostic.health !== 'ready') {
          setPendingAdvisorySend({ ...pendingBase, status: 'setup', diagnostic });
          return false;
        }
        return dispatchPreparedSend(pendingBase, parsed.advisory);
      } catch (error) {
        if (activeSessionIdRef.current !== sessionId) return false;
        setPendingAdvisorySend({
          ...pendingBase,
          status: 'setup',
          error: error instanceof Error ? error.message : 'Unable to check the adviser.',
        });
        return false;
      }
    },
    [dispatchPreparedSend, sessionId]
  );

  const send = useCallback(
    async (
      modeOverride?: AgentMode,
      attachmentPaths?: string[],
      kernelIdOverride?: string
    ): Promise<boolean> => {
      // Composer commands (e.g. `/source …`, `/goal …`) are intercepted before
      // they are ever sent to the agent.
      if (/^\/goal\b/i.test(input.trim())) {
        const arg = input
          .trim()
          .replace(/^\/goal\s*/i, '')
          .trim();
        const clearAliases = ['clear', 'stop', 'off', 'reset', 'none', 'cancel'];

        if (clearAliases.includes(arg.toLowerCase())) {
          // /goal clear — remove the active goal.
          if (!sessionId) return false;
          try {
            const cleared = await clearGoalAndAcknowledge(window.electronAPI?.agent, sessionId);
            if (!cleared) return false;
            if (activeSessionIdRef.current !== sessionId) return false;
          } catch (error) {
            console.warn('[ChatShell] Goal clear failed:', error);
            return false;
          }
        } else if (!arg) {
          // /goal (no args) leaves the authoritative App Protocol projection unchanged.
        } else {
          // /goal <condition> — set goal and immediately start a turn.
          if (!sessionId) return false;
          try {
            const goalData = await setGoalAndAcknowledge(window.electronAPI?.agent, sessionId, arg);
            if (!goalData) return false;
            if (activeSessionIdRef.current !== sessionId) return false;
          } catch (error) {
            console.warn('[ChatShell] Goal set failed:', error);
            return false;
          }
          setInput('');
          // Immediately trigger an agent turn with the goal condition.
          // The native-kernel-adapter will prepend "Goal: <objective>" automatically.
          const projectContext = resolveProjectContext();
          return prepareAndSend(arg, modeOverride, {
            ...(projectContext ? { projectContext } : {}),
            attachmentPaths: [],
            modelPreferences,
            modelProvider,
            modelName,
            kernelId,
          });
        }
        setInput('');
        return true;
      }
      if (handleSlashCommand?.(input)) {
        setInput('');
        return true;
      }
      const browserEvidence = contextChips;
      const browserAttachmentPaths = browserEvidence.flatMap((item) => item.attachmentPaths);
      const projectContext = resolveProjectContext();
      return prepareAndSend(input, modeOverride, {
        ...(projectContext ? { projectContext } : {}),
        attachmentPaths: Array.from(
          new Set([...(attachmentPaths ?? []), ...browserAttachmentPaths])
        ),
        extraContextSections: browserEvidence.map((item) => item.summary),
        displayContextLabels: browserEvidence.map((item) => `${item.label}: ${item.summary}`),
        contextControls,
        recentFilePaths,
        modelPreferences,
        modelProvider,
        modelName,
        kernelId: kernelIdOverride ?? kernelId,
      });
    },
    [
      contextChips,
      contextControls,
      handleSlashCommand,
      input,
      sessionId,
      setInput,
      modelName,
      modelPreferences,
      modelProvider,
      kernelId,
      recentFilePaths,
      resolveProjectContext,
      prepareAndSend,
    ]
  );

  const sendWithInput = useCallback(
    async (
      content: string,
      modeOverride?: AgentMode,
      attachmentPaths?: string[],
      kernelIdOverride?: string,
      options?: { clearDraft?: boolean }
    ) => {
      const trimmed = content.trim();
      if (!trimmed) return false;
      const projectContext = resolveProjectContext();
      return prepareAndSend(content, modeOverride, {
        ...(projectContext ? { projectContext } : {}),
        clearDraft: options?.clearDraft,
        attachmentPaths: attachmentPaths ?? [],
        contextControls,
        recentFilePaths,
        modelPreferences,
        modelProvider,
        modelName,
        kernelId: kernelIdOverride ?? kernelId,
      });
    },
    [
      contextControls,
      kernelId,
      modelName,
      modelPreferences,
      modelProvider,
      recentFilePaths,
      resolveProjectContext,
      prepareAndSend,
    ]
  );

  const confirmPendingAdvisory = useCallback(async () => {
    const pending = pendingAdvisorySend;
    if (!pending || activeSessionIdRef.current !== pending.ownerSessionId) return;
    const api = window.electronAPI?.agent;
    if (!api?.acknowledgeAdviser) {
      setPendingAdvisorySend({ ...pending, status: 'setup', error: 'Desktop app required.' });
      return;
    }
    try {
      const result = await api.acknowledgeAdviser(pending.advisory.agentId);
      if (activeSessionIdRef.current !== pending.ownerSessionId) return;
      if (result.ok && result.diagnostic?.health === 'ready') {
        dispatchPreparedSend(pending, pending.advisory);
        return;
      }
      setPendingAdvisorySend({
        ...pending,
        status: 'setup',
        diagnostic: result.diagnostic,
        error: result.error,
      });
    } catch (error) {
      if (activeSessionIdRef.current !== pending.ownerSessionId) return;
      setPendingAdvisorySend({
        ...pending,
        status: 'setup',
        error: error instanceof Error ? error.message : 'Unable to save confirmation.',
      });
    }
  }, [dispatchPreparedSend, pendingAdvisorySend]);

  const connectPendingAdvisory = useCallback(async () => {
    const pending = pendingAdvisorySend;
    if (!pending || activeSessionIdRef.current !== pending.ownerSessionId) return;
    const api = window.electronAPI?.agent;
    if (!pending.runtimeContext.projectContext?.rootPath) {
      setPendingAdvisorySend({
        ...pending,
        status: 'setup',
        error: 'Sub-agent advisers are available only in project conversations.',
      });
      return;
    }
    if (!api?.connectAdviser) {
      setPendingAdvisorySend({ ...pending, status: 'setup', error: 'Desktop app required.' });
      return;
    }
    setPendingAdvisorySend({ ...pending, status: 'connecting', error: undefined });
    try {
      const result = await api.connectAdviser(pending.advisory.agentId);
      if (activeSessionIdRef.current !== pending.ownerSessionId) return;
      if (result.ok && result.diagnostic?.health === 'ready') {
        dispatchPreparedSend(pending, pending.advisory);
        return;
      }
      setPendingAdvisorySend({
        ...pending,
        status: 'setup',
        diagnostic: result.diagnostic,
        error: result.error,
      });
    } catch (error) {
      if (activeSessionIdRef.current !== pending.ownerSessionId) return;
      setPendingAdvisorySend({
        ...pending,
        status: 'setup',
        error: error instanceof Error ? error.message : 'Unable to connect the adviser.',
      });
    }
  }, [dispatchPreparedSend, pendingAdvisorySend]);

  const continuePendingWithNewCC = useCallback(() => {
    if (!pendingAdvisorySend) return;
    dispatchPreparedSend(pendingAdvisorySend, undefined);
  }, [dispatchPreparedSend, pendingAdvisorySend]);

  const cancelPendingAdvisory = useCallback(() => {
    setPendingAdvisorySend(null);
  }, []);

  return {
    focusNonce,
    contextChips,
    addBrowserEvidence,
    addSelectedTextToChat,
    removeContextChip,
    updateContextChip,
    pendingAdvisorySend,
    attachmentConsumeNonce,
    confirmPendingAdvisory,
    connectPendingAdvisory,
    continuePendingWithNewCC,
    cancelPendingAdvisory,
    send,
    sendWithInput,
  };
}
