import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type {
  AgentMode,
  ChatSession,
  SidebarProjectRestoreTarget,
} from '../../../entities/session';
import type { AppSettings } from '../../../shared/types/app-settings';
import {
  DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION,
  type OriaCoreModelCapabilitySelection,
} from '../components/ModelSelector';
import type { OriaCoreSidePanelAddKind } from '../components/NewTabPage';
import {
  isSelectableOriaCoreModelIdentity,
  projectOriaCoreModelCatalog,
  type OriaCoreModelIdentity,
  type OriaCoreModelOption,
  type OriaCoreModelCatalog,
} from '../model/oriaCoreModelCatalog';
import {
  prepareOriaCoreProjectDraft,
  type OriaCoreLogicalProject,
} from '../model/oriaCoreLogicalProjects';
import { parseOriaCoreProfileCommand } from '../model/parseOriaCoreProfileCommand';
import { resolveTurnSubmitReadiness } from '../model/coreTurnContract';
import {
  parseOriaCoreSideChatCommand,
  sideChatCommandCopy,
} from '../model/parseOriaCoreSideChatCommand';
import { acceptedOriaCoreTurnControl, type useOriaCoreTurnQueue } from './useOriaCoreTurnQueue';
import type { useOriaCoreChat, OriaCoreSessionCreateOptions } from './useOriaCoreChat';
import type {
  OriaCoreDraftSubmissionSnapshot,
  OriaCoreNewConversationDraft,
  OriaCoreNewConversationDraftController,
} from './useOriaCoreNewConversationDraft';
import type { useOriaCoreGoal } from './useOriaCoreGoal';
import type { useOriaCoreProjects } from './useOriaCoreProjects';
import type { useOriaCoreProfileHandoff } from './useOriaCoreProfileHandoff';
import type { useOriaCoreDesktopSurface } from './useOriaCoreDesktopSurface';
import type { OriaCoreModelCatalogController } from './useOriaCoreModelCatalog';
import { formatOriaCoreDesktopError } from './oriaCoreDesktopErrorFormatting';
import {
  mapReasoningIntent,
  reasoningIntentFromEffort,
  resolveReasoningCapability,
} from '../model/reasoningCapability';

export function oriaCoreCapabilityRuntimeOptions(
  model: OriaCoreModelOption | null,
  selection: OriaCoreModelCapabilitySelection
) {
  if (!model) return {};
  const capability = resolveReasoningCapability(model);
  const effort =
    selection.reasoningEffort || selection.reasoningIntent
      ? selection.reasoningEffort && capability.efforts.includes(selection.reasoningEffort)
        ? selection.reasoningEffort
        : mapReasoningIntent(
            selection.reasoningIntent ?? reasoningIntentFromEffort(selection.reasoningEffort),
            capability
          )
      : null;
  return {
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(model.supportsFast ? { fast: selection.fast } : {}),
  };
}

export interface PendingConversationGoal {
  sessionId: string;
  objective: string;
}

export function setOriaCoreComposerText(
  controller: OriaCoreNewConversationDraftController,
  setDraft: (text: string) => void,
  text: string
): void {
  if (controller.draft) controller.setText(text);
  else setDraft(text);
}

interface OriaCoreComposerSubmitOptions {
  chat: ReturnType<typeof useOriaCoreChat>;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  activeSession: ChatSession | undefined;
  newConversationDraftRef: RefObject<OriaCoreNewConversationDraftController>;
  activeNewConversationDraft: OriaCoreNewConversationDraft | null;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  newConversationStartUncertainty: string | null;
  setNewConversationStartUncertainty: Dispatch<SetStateAction<string | null>>;
  setAttachmentConsumeNonce: Dispatch<SetStateAction<number>>;
  goalArmed: boolean;
  goalArmingMode: 'set' | 'draft' | null;
  setGoalArmingMode: Dispatch<SetStateAction<'set' | 'draft' | null>>;
  goalController: ReturnType<typeof useOriaCoreGoal>;
  pendingGoalRef: RefObject<PendingConversationGoal | null>;
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  profileHandoff: ReturnType<typeof useOriaCoreProfileHandoff>;
  markProfileHandoffSelectionIntent: (sessionId: string | null) => void;
  turnQueue: ReturnType<typeof useOriaCoreTurnQueue>;
  desktop: ReturnType<typeof useOriaCoreDesktopSurface>;
  openSidePanelTab: (kind: OriaCoreSidePanelAddKind) => void;
  setSideChatCommandNotice: Dispatch<SetStateAction<string | null>>;
  settings: Pick<AppSettings, 'language'>;
  draftPermissionMode?: Parameters<
    ReturnType<typeof useOriaCoreChat>['startConversation']
  >[0]['permissionMode'];
  composerModelOption: OriaCoreModelOption | null;
  composerIdentity?: OriaCoreModelIdentity | null;
  composerModelController?: Pick<OriaCoreModelCatalogController, 'setModel'>;
  composerCatalogRef: RefObject<{
    authorityKey: string;
    catalog: OriaCoreModelCatalog | null;
    stale: boolean;
  }>;
  composerCapabilityAuthorityRef: RefObject<{
    profile: string | null;
    catalogProfile: string | null | undefined;
    stale: boolean;
    model: OriaCoreModelOption | null;
    selection: OriaCoreModelCapabilitySelection;
  }>;
}

export function useOriaCoreComposerSubmit({
  chat,
  projection,
  activeSession,
  newConversationDraftRef,
  activeNewConversationDraft,
  draft,
  setDraft,
  newConversationStartUncertainty,
  setNewConversationStartUncertainty,
  setAttachmentConsumeNonce,
  goalArmed,
  goalArmingMode,
  setGoalArmingMode,
  goalController,
  pendingGoalRef,
  projectsController,
  profileHandoff,
  markProfileHandoffSelectionIntent,
  turnQueue,
  desktop,
  openSidePanelTab,
  setSideChatCommandNotice,
  settings,
  draftPermissionMode,
  composerModelOption,
  composerIdentity,
  composerModelController,
  composerCatalogRef,
  composerCapabilityAuthorityRef,
}: OriaCoreComposerSubmitOptions) {
  const sendAuthorityKey = JSON.stringify([
    projection.activeSessionId,
    activeSession?.storedSessionId,
    activeSession?.oriaCoreProfile,
    activeNewConversationDraft?.draftId,
    composerIdentity?.provider,
    composerIdentity?.model,
  ]);
  const sendAuthorityRef = useRef({ key: sendAuthorityKey, generation: 0, mounted: true });
  if (sendAuthorityRef.current.key !== sendAuthorityKey) {
    sendAuthorityRef.current.key = sendAuthorityKey;
    sendAuthorityRef.current.generation += 1;
  }
  useEffect(() => {
    const authority = sendAuthorityRef.current;
    authority.mounted = true;
    return () => {
      authority.mounted = false;
    };
  }, []);
  const durableSubmitPendingRef = useRef(false);
  const sameModel = (left: OriaCoreModelIdentity | null, right: OriaCoreModelIdentity | null) =>
    Boolean(left && right && left.provider === right.provider && left.model === right.model);
  const submitDurablePrompt = async (text: string, attachmentPaths: string[] = []) => {
    const sessionId = projection.activeSessionId;
    if (!sessionId || durableSubmitPendingRef.current) return false;
    const generation = sendAuthorityRef.current.generation;
    const isCurrent = () =>
      sendAuthorityRef.current.mounted &&
      sendAuthorityRef.current.generation === generation &&
      !newConversationDraftRef.current.draft;
    // Older callers without a model controller retain their existing submit contract.
    if (composerIdentity === undefined && !composerModelController) {
      return chat.submitPrompt(text, attachmentPaths, sessionId);
    }
    const session = projection.sessions.find((candidate) => candidate.sessionId === sessionId);
    const identity = composerIdentity ?? null;
    const profile = session?.profile ?? null;
    const authorityKey = JSON.stringify([profile, sessionId]);
    const exactComposerCatalog = () => {
      const committed = composerCatalogRef.current;
      return committed.authorityKey === authorityKey &&
        !committed.stale &&
        committed.catalog?.profile === profile
        ? committed.catalog
        : null;
    };
    const readExactCatalog = async () => {
      // A default-Profile historical session can be displayed while the shell's
      // selector still holds the currently selected named Profile. Read using
      // the durable session's exact scope rather than rejecting that UI lag or
      // sending a model mutation through a differently scoped controller.
      const raw = await window.electronAPI.oriaCore.listModelOptions({
        profile,
        sessionId,
        explicitOnly: true,
        refresh: true,
      });
      return raw.profile === profile ? projectOriaCoreModelCatalog(raw) : null;
    };
    const selectorError =
      settings.language === 'zh'
        ? '无法确认所选模型已在当前对话生效，请在下方输入框的模型选择器中重新选择可用模型后重试。'
        : 'The selected model could not be confirmed for this conversation. Choose an available model in the model selector below the conversation, then retry.';
    const fail = (message = selectorError) => {
      if (isCurrent()) chat.reportError(formatOriaCoreDesktopError(message, settings.language));
      return false;
    };
    if (
      !isCurrent() ||
      !identity ||
      !session?.storedSessionId ||
      session.storedSessionId !== activeSession?.storedSessionId ||
      profile !== (activeSession?.oriaCoreProfile ?? null)
    )
      return fail();
    durableSubmitPendingRef.current = true;
    try {
      const controllerCatalog = exactComposerCatalog();
      let catalog = controllerCatalog ?? (await readExactCatalog());
      if (!isCurrent()) return false;
      if (!catalog || !isSelectableOriaCoreModelIdentity(catalog, identity)) return fail();
      // A previously accepted next-turn override already represents the displayed
      // identity. Do not replace its once/deferred semantics with persistent scope.
      if (!sameModel(catalog.deferred ?? catalog.sessionCurrent, identity)) {
        const input = {
          ...identity,
          scope: 'session' as const,
          sessionId,
        };
        const throughController = Boolean(controllerCatalog && composerModelController);
        const result = throughController
          ? await composerModelController!.setModel(input)
          : await window.electronAPI.oriaCore.setModel({ ...input, profile });
        if (!isCurrent()) return false;
        if (
          result.deferred ||
          result.confirmationRequired ||
          result.scope !== 'session' ||
          !sameModel(result, identity)
        )
          return fail();
        // setModel also refreshes the selector catalog. A refresh failure is
        // distinct from a rejected write; recover its authority with an exact
        // read before sending. Optional capability UI state is not model proof.
        if (throughController) {
          catalog = exactComposerCatalog() ?? (await readExactCatalog());
          if (!isCurrent()) return false;
          if (!catalog || !isSelectableOriaCoreModelIdentity(catalog, identity)) return fail();
        }
      }
      if (!isCurrent()) return false;
      return (await chat.submitPrompt(text, attachmentPaths, sessionId)) !== false;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const desktopMessage = formatOriaCoreDesktopError(message, settings.language);
      return fail(desktopMessage === message ? selectorError : desktopMessage);
    } finally {
      durableSubmitPendingRef.current = false;
    }
  };
  const draftReturnSessionIdRef = useRef<string | null>(null);
  const sessionRuntimeOptions = (targetProfile: string | null) => {
    const capabilityAuthority = composerCapabilityAuthorityRef.current;
    if (
      capabilityAuthority.profile !== targetProfile ||
      capabilityAuthority.stale ||
      capabilityAuthority.catalogProfile !== targetProfile ||
      !capabilityAuthority.model
    ) {
      return {};
    }
    return oriaCoreCapabilityRuntimeOptions(
      capabilityAuthority.model,
      capabilityAuthority.selection
    );
  };
  const draftRuntimeOptions = (
    targetProfile: string | null,
    identity: OriaCoreModelIdentity | null,
    capabilitySelection: OriaCoreModelCapabilitySelection
  ): OriaCoreSessionCreateOptions => {
    const committed = composerCatalogRef.current;
    const model = identity
      ? (committed.catalog?.providers
          .find((provider) => provider.slug === identity.provider && provider.configured)
          ?.models.find(
            (candidate) =>
              candidate.provider === identity.provider && candidate.model === identity.model
          ) ?? null)
      : composerModelOption;
    const runtimeOptions = model
      ? oriaCoreCapabilityRuntimeOptions(model, capabilitySelection)
      : sessionRuntimeOptions(targetProfile);
    if (
      !identity ||
      committed.stale ||
      !committed.catalog ||
      committed.catalog.profile !== targetProfile ||
      !isSelectableOriaCoreModelIdentity(committed.catalog, identity)
    ) {
      return runtimeOptions;
    }
    return {
      ...runtimeOptions,
      modelOverride: { catalog: committed.catalog, identity },
    };
  };
  const abandonNewConversationDraft = useCallback(
    (preserveSessionText = false) => {
      pendingGoalRef.current = null;
      newConversationDraftRef.current.abandon();
      if (!preserveSessionText) setDraft('');
      setGoalArmingMode(null);
      setAttachmentConsumeNonce((current) => current + 1);
      chat.invalidateSessionCreationIntent();
      if (newConversationStartUncertainty !== null) {
        setNewConversationStartUncertainty(null);
        chat.reportError(null);
      }
      // chat 依赖整对象（文件既有约定，同 handleReassignSessionWorkspace）：
      // useOriaCoreChat 返回对象未 memo，成员为稳定 useCallback/setState setter，
      // 与 newConversationStartUncertainty 状态读取共同决定重建时机。
    },
    [
      chat,
      newConversationStartUncertainty,
      newConversationDraftRef,
      pendingGoalRef,
      setAttachmentConsumeNonce,
      setDraft,
      setGoalArmingMode,
      setNewConversationStartUncertainty,
    ]
  );
  const startNewConversationDraft = useCallback(
    (input: {
      origin: 'global' | 'recent' | 'project';
      project?: OriaCoreLogicalProject | null;
    }) => {
      const controller = newConversationDraftRef.current;
      if (!controller.draft) {
        draftReturnSessionIdRef.current = projection.activeSessionId;
      }
      abandonNewConversationDraft(Boolean(projection.activeSessionId));
      markProfileHandoffSelectionIntent(null);
      chat.enterNewConversationDraft();
      controller.start({ origin: input.origin, project: input.project ?? null, profile: null });
    },
    [
      abandonNewConversationDraft,
      newConversationDraftRef,
      chat,
      markProfileHandoffSelectionIntent,
      projection.activeSessionId,
    ]
  );
  const removedProjectNamesRef = useRef(new Map<string, string>());
  const addProjectAndStartDraft = useCallback(
    async (target?: SidebarProjectRestoreTarget) => {
      const draftIdAtStart = newConversationDraftRef.current.draft?.draftId ?? null;
      const rootPath = target?.rootPath ?? (await window.electronAPI.filesystem?.selectWorkspace());
      if (!rootPath) return;
      const project = prepareOriaCoreProjectDraft(rootPath, target?.profile ?? null);
      const draftIdAfterAdd = newConversationDraftRef.current.draft?.draftId ?? null;
      if (!project || draftIdAfterAdd !== draftIdAtStart) return;

      if (target && 'profile' in target) {
        await projectsController.ensureProjectForProfile(
          {
            ...project,
            name:
              removedProjectNamesRef.current.get(project.rootPath) ?? target.name ?? project.name,
          },
          target.profile
        );
        return;
      }
      projectsController.clearProjectTerminalTarget();
      startNewConversationDraft({ origin: 'project', project });
    },
    [newConversationDraftRef, projectsController, startNewConversationDraft]
  );
  const cancelNewConversationDraft = async () => {
    abandonNewConversationDraft();
    const returnSessionId = draftReturnSessionIdRef.current;
    draftReturnSessionIdRef.current = null;
    if (returnSessionId) {
      markProfileHandoffSelectionIntent(returnSessionId);
      await chat.activateSession(returnSessionId);
    }
  };
  // Session navigation leaves project-only tools before activating the destination.
  const focusAfterSearch = useRef<string | null>(null);
  useEffect(() => {
    const target = focusAfterSearch.current;
    if (!target || projection.activeSessionId !== target) return;
    focusAfterSearch.current = null;
    if (document.activeElement === document.body) {
      document
        .querySelector<HTMLTextAreaElement>('[data-oria-core-composer] [data-composer-input]')
        ?.focus();
    }
  });
  const handleChatSearchSelect = (
    sessionId: string,
    options?: { discardComposer?: true; focusComposer?: true }
  ) => {
    focusAfterSearch.current = options?.focusComposer ? sessionId : null;
    if (options?.discardComposer || newConversationDraftRef.current.draft) {
      abandonNewConversationDraft();
    }
    projectsController.selectProject(null);
    projectsController.clearProjectTerminalTarget();
    markProfileHandoffSelectionIntent(sessionId);
    void chat.activateSession(sessionId);
  };
  // 契约 §1.3-4：ChatSearchPalette 停止当前任务 —— 与 composer onStop 同源：
  // chat.interrupt() + turnQueue.adoptSnapshot(receipt.queue) + acceptedOriaCoreTurnControl 上报。
  const handleChatSearchStopTask = async () => {
    try {
      const receipt = await chat.interrupt();
      if (receipt?.queue) turnQueue.adoptSnapshot(receipt.queue);
      return acceptedOriaCoreTurnControl(receipt, chat.reportError);
    } catch (cause) {
      chat.reportError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };
  const send = async (
    _modeOverride?: AgentMode,
    attachmentPaths: string[] = [],
    contentOverride?: string
  ) => {
    const inputValue = contentOverride ?? activeNewConversationDraft?.text ?? draft;
    const rawValue =
      (inputValue.trim() ? inputValue : '') ||
      (attachmentPaths.length
        ? settings.language === 'zh'
          ? '请查看附件。'
          : 'Please review the attachments.'
        : '');
    const value = rawValue.trim();
    // Runtime/model readiness remains authoritative in chat's submit/start
    // operations, which also preserve their existing errors and recovery paths.
    if (resolveTurnSubmitReadiness({ text: value, runtimeState: 'ready' }) === 'blocked_empty')
      return false;
    if (
      attachmentPaths.length &&
      (goalArmed ||
        /^\/(?:side|source)(?:\s|$)/iu.test(value) ||
        (/^\/profile(?:\s|$)/iu.test(value) && !newConversationDraftRef.current.draft))
    ) {
      chat.reportError(
        settings.language === 'zh'
          ? '请用普通消息发送附件。'
          : 'Send attachments in a regular message.'
      );
      return false;
    }
    if (goalArmed) {
      if (projection.activeSessionId) {
        const generation = sendAuthorityRef.current.generation;
        const kickoffPrompt =
          goalArmingMode === 'draft'
            ? await goalController.draft(value)
            : await goalController.set(value);
        if (!kickoffPrompt || sendAuthorityRef.current.generation !== generation) return false;
        if ((await submitDurablePrompt(kickoffPrompt)) === false) return false;
      }
      setDraft('');
      setGoalArmingMode(null);
      if (projection.activeSessionId) return true;
    }
    // /side 斜杠命令（openSideChat 契约 §1.3）：打开侧边聊天，不发往内核。
    // 拦截序（对齐 Codex）：无活跃会话 → unavailable；已在侧边聊天 → unavailableInSideChat。
    if (parseOriaCoreSideChatCommand(value)) {
      const t = sideChatCommandCopy[settings.language === 'zh' ? 'zh' : 'en'];
      if (!projection.activeSessionId) {
        setSideChatCommandNotice(t.unavailable);
        return false;
      }
      const alreadyInSideChat = desktop.tabs.some(
        (tab) => tab.kind === 'side-chat' && tab.id === desktop.activeTabId
      );
      if (alreadyInSideChat) {
        setSideChatCommandNotice(t.unavailableInSideChat);
        return false;
      }
      openSidePanelTab('side-chat');
      setDraft('');
      return true;
    }
    const profileCommand = parseOriaCoreProfileCommand(value);
    const activeOriaCoreSession = projection.sessions.find(
      (session) => session.sessionId === projection.activeSessionId
    );
    const hasExactActiveSession = Boolean(
      activeSession?.storedSessionId &&
      activeOriaCoreSession?.storedSessionId === activeSession.storedSessionId &&
      activeOriaCoreSession.profile === (activeSession.oriaCoreProfile ?? null)
    );
    if (profileCommand) {
      const controller = newConversationDraftRef.current;
      if (controller.draft) {
        controller.setProfileFromCommand(profileCommand.targetProfile);
        controller.setModelOverride(null);
        controller.setCapabilitySelection(DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION);
        if (controller.draft.text === rawValue) controller.setText('');
        return false;
      }
      if (projection.activeSessionId && !hasExactActiveSession) return false;
      if (!hasExactActiveSession) return false;
      chat.invalidateSessionCreationIntent();
      if (!projection.activeSessionId) return false;
      return profileHandoff.begin({
        sourceSessionId: projection.activeSessionId,
        targetProfile: profileCommand.targetProfile,
        attachmentIds: profileHandoff.approvedAttachments.map((attachment) => attachment.id),
      });
    }
    if (goalArmed) {
      return submitRawValue(rawValue, {
        attachmentPaths,
        clearComposer: true,
        goalObjective: value,
      });
    }
    return submitRawValue(rawValue, { attachmentPaths, clearComposer: true });
  };
  const submitRawValue = async (
    rawValue: string,
    options: { attachmentPaths?: string[]; clearComposer?: boolean; goalObjective?: string } = {}
  ): Promise<boolean> => {
    const value = rawValue.trim();
    if (resolveTurnSubmitReadiness({ text: value, runtimeState: 'ready' }) === 'blocked_empty')
      return false;
    const attachmentPaths = options.attachmentPaths ?? [];
    const controller = newConversationDraftRef.current;
    let snapshot: OriaCoreDraftSubmissionSnapshot | null = null;
    if (controller.draft) {
      if (!controller.draft.text.trim() && attachmentPaths.length) controller.setText(rawValue);
      snapshot = controller.beginSubmission({ attachmentPaths });
      if (!snapshot) return false;
    } else if (!projection.activeSessionId) {
      // Same empty-shell start path as send(): presets submit through the
      // create-then-submit chain when no session is active.
      startNewConversationDraft({ origin: 'global' });
      controller.setText(rawValue);
      snapshot = controller.beginSubmission({ attachmentPaths });
      if (!snapshot) return false;
    }
    if (snapshot) {
      const binding = snapshot.project
        ? await projectsController.ensureProjectForProfile(snapshot.project, snapshot.profile)
        : null;
      if (!controller.isCurrent(snapshot)) return false;
      if (snapshot.project && !binding) {
        newConversationDraftRef.current.fail(
          snapshot,
          'Oria Core could not resolve the selected logical project.'
        );
        return false;
      }
      const runtimeOptions = draftRuntimeOptions(
        snapshot.profile,
        snapshot.modelOverride,
        snapshot.capabilitySelection
      );
      if (snapshot.modelOverride && !runtimeOptions.modelOverride) {
        const error =
          settings.language === 'zh'
            ? '已选模型不再属于当前代理的最新列表。'
            : 'The selected model is no longer in the current Agent catalog.';
        if (binding?.created && !(await projectsController.discardProjectBinding(binding))) {
          newConversationDraftRef.current.fail(
            snapshot,
            `${error} The provisional project could not be discarded.`
          );
          return false;
        }
        newConversationDraftRef.current.fail(snapshot, error);
        chat.reportError(error);
        return false;
      }
      const intent = chat.beginSessionCreationIntent();
      let result: Awaited<ReturnType<typeof chat.startConversation>>;
      try {
        result = await chat.startConversation({
          workspace: binding
            ? {
                workspaceKind: 'project',
                projectId: binding.projectId,
                cwd: binding.cwd,
                ...(binding.profile ? { profile: binding.profile } : {}),
              }
            : {
                workspaceKind: 'projectless',
                ...(snapshot.profile ? { profile: snapshot.profile } : {}),
              },
          options: runtimeOptions,
          text: snapshot.normalizedText,
          attachmentPaths: snapshot.attachmentPaths,
          intent,
          permissionMode: draftPermissionMode,
          onRuntimeCreated: () => newConversationDraftRef.current.markSubmitting(snapshot),
        });
      } catch (cause) {
        if (newConversationDraftRef.current.isCurrent(snapshot)) {
          pendingGoalRef.current = null;
          const error = cause instanceof Error ? cause.message : String(cause);
          setNewConversationStartUncertainty(error);
          chat.reportError(error);
        }
        return false;
      }
      if (
        result.status !== 'committed' &&
        result.status !== 'accepted-reconciled' &&
        newConversationDraftRef.current.isCurrent(snapshot)
      ) {
        pendingGoalRef.current = null;
      }
      if (result.status === 'failed') {
        if (binding?.created) {
          const discarded = await projectsController.discardProjectBinding(binding);
          if (!discarded) {
            newConversationDraftRef.current.fail(
              snapshot,
              `${result.error} The provisional project could not be discarded.`
            );
            return false;
          }
        }
        newConversationDraftRef.current.fail(snapshot, result.error);
        return false;
      }
      if (result.status === 'uncertain') {
        if (newConversationDraftRef.current.isCurrent(snapshot)) {
          setNewConversationStartUncertainty(result.error);
        } else {
          chat.reportError(null);
        }
        return false;
      }
      if (result.status === 'abandoned') return false;
      if (!newConversationDraftRef.current.commit(snapshot)) return true;
      draftReturnSessionIdRef.current = null;
      if (
        options.goalObjective &&
        (result.status === 'committed' || result.status === 'accepted-reconciled')
      ) {
        pendingGoalRef.current = { sessionId: result.sessionId, objective: options.goalObjective };
      }
      if (result.status === 'committed') {
        markProfileHandoffSelectionIntent(result.sessionId);
        // commitCreatedConversation 已在同一投影提交中激活会话；再 hydrate 会把
        // 首轮 running/optimistic user 冲掉，正是欢迎页闪回的根因。
      } else if (result.status === 'accepted-reconciled') {
        markProfileHandoffSelectionIntent(result.sessionId);
        await chat.activateSession(result.sessionId, { preserveInFlight: true });
      }
      return true;
    }

    if (!projection.activeSessionId) return false;
    // Optimistically clear the composer immediately when submitting so the text
    // never lingers in the input box for seconds after the user bubble appears.
    // Restore the draft if submission fails and the user has not typed anew.
    const optimisticallyCleared = Boolean(options.clearComposer && draft === rawValue);
    if (optimisticallyCleared) {
      setDraft('');
    }
    if ((await submitDurablePrompt(value, attachmentPaths)) === false) {
      if (optimisticallyCleared) {
        setDraft((current) => (current === '' ? rawValue : current));
      }
      return false;
    }
    return true;
  };
  return {
    abandonNewConversationDraft,
    startNewConversationDraft,
    removedProjectNamesRef,
    addProjectAndStartDraft,
    cancelNewConversationDraft,
    handleChatSearchSelect,
    handleChatSearchStopTask,
    send,
    submitRawValue,
  };
}
