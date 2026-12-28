import { LaunchTaskDraftSlot } from '../../../shared/ui/LaunchTaskDraftSlot';
import { InterruptedPromptNotice } from '../../../shared/ui/InterruptedPromptNotice';
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { GitBranch } from 'lucide-react';

import {
  InputArea,
  type buildComposerMentionItems,
  type ComposerContextChip,
  type ComposerWorkspaceFileItem,
} from '../../../widgets/composer';
import type { CodexProgressDock } from '../../../widgets/codex-shell';
import type { WelcomePromptWorkspace } from '../../../features/usage-tracking';
import { LazyBotRoutineModal, type useBotShellMode } from '../../bot-shell';
import type { SettingsSection } from '../../../widgets/settings-shell';
import type { ChatSession, ChatMessage } from '../../../entities/session';
import type { AppSettings } from '../../../types';

import { type BrowserEvidenceComposerItem, type WorkspaceTarget } from '../../chat-shell';
import {
  ClarificationQuestionCard,
  HarnessProgressBar,
  type HarnessProgressState,
} from '../../harness-ui';

import type { OriaCoreApprovalView } from '../model/types';
import {
  setOriaCoreComposerText,
  type useOriaCoreComposerSubmit,
} from '../hooks/useOriaCoreComposerSubmit';
import type { useOriaCoreChat } from '../hooks/useOriaCoreChat';
import type { useOriaCoreModelCatalog } from '../hooks/useOriaCoreModelCatalog';
import type { useOriaCoreComposerCatalog } from '../hooks/useOriaCoreComposerCatalog';
import type { OriaCoreModelIdentity, OriaCoreModelOption } from '../model/oriaCoreModelCatalog';
import type {
  useOriaCoreNewConversationDraft,
  OriaCoreNewConversationDraftController,
} from '../hooks/useOriaCoreNewConversationDraft';
import type { useOriaCoreDesktopSurface } from '../hooks/useOriaCoreDesktopSurface';
import type { useOriaCoreProjects } from '../hooks/useOriaCoreProjects';
import {
  acceptedOriaCoreTurnControl,
  type useOriaCoreTurnQueue,
} from '../hooks/useOriaCoreTurnQueue';
import { isLikelyGoalIntent, type useOriaCoreGoal } from '../hooks/useOriaCoreGoal';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../model/oriaCoreProductShellCapabilities';
import type { buildOriaCoreActivitySnapshot } from '../model/oriaCoreActivityAdapter';
import type { buildOriaCoreTurnOutcomeIndex } from '../model/oriaCoreTurnOutcomes';
import {
  oriaCoreComposerWorkspaceKey,
  type projectOriaCoreComposerWorkspaces,
  type resolveOriaCoreComposerIdentity,
} from '../model/oriaCoreComposerIdentity';
import {
  prepareOriaCoreProjectDraft,
  canonicalOriaCoreWorkspaceRoot,
  type OriaCoreLogicalProject,
} from '../model/oriaCoreLogicalProjects';
import type { useOriaCorePermissionMode } from '../hooks/useOriaCorePermissionMode';

import { ComposerDockQueue } from '../../../shared/ui/ComposerDockQueue';
import { SealedVaultReceipt } from '../../../shared/ui/VaultSecretCard';
import { ApprovalPrompt } from './ApprovalPrompt';
import { ApprovalCard } from './ApprovalCard';
import { composerErrorSettingsSection } from '../../../shared/lib/oria-core/composer-errors';
import { ComposerErrorRecovery } from './ComposerErrorRecovery';
import { ComposerIdentityControls } from './ComposerIdentityControls';
import { ScopedJsonRecoveryCard } from './ScopedJsonRecoveryCard';
import { ComposerDragContext } from './ComposerDragContext';
import { HandoffContextCard } from './HandoffContextCard';
import { ModelSelector, type OriaCoreModelCapabilitySelection } from './ModelSelector';
import { GoalControl } from './GoalControl';
import { PermissionModeSelector } from './PermissionModeSelector';
import { TurnQueuePanel } from './TurnQueuePanel';
import { OriaCoreConversationMessageList } from './OriaCoreConversationMessageList';
import { resolveWelcomePromptProject } from '../model/resolveWelcomePromptProject';
import { WorkbenchWelcome } from './WorkbenchWelcome';
import { isOriaCoreInterruptedTurnText } from '../model/projectOriaCoreProductShell';

export const INITIAL_COMPOSER_HEIGHT = 156;

const FullAccessWarning = lazy(() =>
  import('./FullAccessWarning').then((m) => ({ default: m.FullAccessWarning }))
);

interface OriaCoreConversationSurfaceOptions {
  workbenchActive: boolean;
  welcomeAvailable: boolean;
  onOpenWelcomeSession: (sessionId: string) => void;
  onOpenParentSession: (sessionId: string) => void;
  onOpenConversationReference?: (reference: string) => void;
  referenceMessageFocus?: { messageId?: string; nonce: number };
  onQuoteMessage?: (text: string, messageId: string) => void;
  openBotTarget: ReturnType<typeof useBotShellMode>['openBotTarget'];
  activeSession: ChatSession | undefined;
  settings: AppSettings;
  showingDraftSubmission: boolean;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  chat: ReturnType<typeof useOriaCoreChat>;
  activityMessages: ChatMessage[];
  draftSubmissionMessages: ChatMessage[];
  isResponding: boolean;
  coolingAssetCount: number;
  workspaceMutationVersion?: number;
  prefetchedPaths?: ReadonlySet<string>;
  onOpenContextHygiene: () => void;
  composerHeight: number;
  overviewRightInset: number;
  compactFilePreview?: boolean;
  harnessProgress?: HarnessProgressState;
  activeProject: OriaCoreLogicalProject | undefined;
  activity: ReturnType<typeof buildOriaCoreActivitySnapshot>;
  activeToolCall: ComponentProps<typeof CodexProgressDock>['activeToolCall'];
  turnOutcomeIndex: ReturnType<typeof buildOriaCoreTurnOutcomeIndex>;
  inlineApprovalPlacements: ReturnType<typeof buildOriaCoreActivitySnapshot>['approvalPlacements'];
  desktop: ReturnType<typeof useOriaCoreDesktopSurface>;
  revealSessionWorkspace: () => void;
  openOriaCoreWorkspaceTarget: (target: WorkspaceTarget) => void;
  openSubagentsPanel: (agentId: string) => void;
  activeApprovals: OriaCoreApprovalView[];
  recoveredApprovals: OriaCoreApprovalView[];
  newConversationStartUncertainty: string | null;
  openSettings: (section?: SettingsSection) => void;
  permissionMode: ReturnType<typeof useOriaCorePermissionMode>;
  attachmentConsumeNonce: number;
  activeNewConversationDraft: ReturnType<typeof useOriaCoreNewConversationDraft>['draft'];
  composerText: string;
  isLocalProfileCommand: boolean;
  composerIdentity: OriaCoreModelIdentity | null;
  composerIdentityProjection: ReturnType<typeof resolveOriaCoreComposerIdentity>;
  mentionItems: ReturnType<typeof buildComposerMentionItems>;
  composerAgentStatus: ComponentProps<typeof InputArea>['agentStatus'];
  composerAgentStatusReason: string | undefined;
  cancelNewConversationDraft: ReturnType<
    typeof useOriaCoreComposerSubmit
  >['cancelNewConversationDraft'];
  configuringConversation: boolean;
  composerWorkspaceOptions: ReturnType<typeof projectOriaCoreComposerWorkspaces>;
  newConversationDraftRef: RefObject<OriaCoreNewConversationDraftController>;
  projects: OriaCoreLogicalProject[];
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  profileContextChips: ComposerContextChip[];
  handoffAttachmentContextChips: ComposerContextChip[];
  browserEvidenceChips: BrowserEvidenceComposerItem[];
  removeOriaCoreBrowserEvidenceChip: (id: string) => void;
  updateOriaCoreBrowserEvidenceChip: (id: string, note: string) => void;
  composerCatalog: ReturnType<typeof useOriaCoreComposerCatalog>;
  listComposerWorkspaceFiles: (prefix: string) => Promise<ComposerWorkspaceFileItem[]>;
  goalArmed: boolean;
  goalController: ReturnType<typeof useOriaCoreGoal>;
  setGoalArmingMode: Dispatch<SetStateAction<'draft' | 'set' | null>>;
  setDraft: Dispatch<SetStateAction<string>>;
  send: ReturnType<typeof useOriaCoreComposerSubmit>['send'];
  composerModelController: ReturnType<typeof useOriaCoreModelCatalog>;
  composerProfile: string | null;
  composerSessionId: string | null;
  draftModelOverride: OriaCoreModelIdentity | null;
  composerCapabilitySelection: OriaCoreModelCapabilitySelection;
  startNewConversationDraft: ReturnType<
    typeof useOriaCoreComposerSubmit
  >['startNewConversationDraft'];
  composerModelOption: OriaCoreModelOption | null;
  setComposerCapabilityState: Dispatch<
    SetStateAction<{ authorityKey: string; selection: OriaCoreModelCapabilitySelection }>
  >;
  composerCapabilityAuthorityKey: string;
  openModelSettings: (input: { profile: string | null; provider: string | null }) => void;
  queuedTurns: ComponentProps<typeof InputArea>['queuedTurns'];
  turnQueue: ReturnType<typeof useOriaCoreTurnQueue>;
  armComposerGoal: () => void;
  handleSetPermissionMode: ReturnType<typeof useOriaCorePermissionMode>['setMode'];
  refreshMode: () => Promise<boolean>;
  setComposerHeight: Dispatch<SetStateAction<number>>;
}

function OriaCoreHistorySkeleton({ language }: { language?: string }) {
  return (
    <div
      data-oria-core-history-skeleton
      role="status"
      aria-label={language === 'zh' ? '正在读取对话记录' : 'Loading conversation history'}
      className="pointer-events-none mx-auto flex w-full max-w-[var(--thread-content-max-width)] flex-col gap-3 px-5 py-8"
    >
      <div aria-hidden="true" className="h-3 w-2/3 rounded bg-control-hover" />
      <div aria-hidden="true" className="h-3 w-1/2 rounded bg-control-hover" />
    </div>
  );
}

export function renderOriaCoreConversationSurface(options: OriaCoreConversationSurfaceOptions) {
  return <OriaCoreConversationSurface {...options} />;
}

function OriaCoreConversationSurface({
  workbenchActive,
  welcomeAvailable,
  onOpenWelcomeSession,
  onOpenParentSession,
  onOpenConversationReference,
  referenceMessageFocus,
  onQuoteMessage,
  openBotTarget,
  activeSession,
  settings,
  showingDraftSubmission,
  projection,
  chat,
  activityMessages,
  draftSubmissionMessages,
  isResponding,
  coolingAssetCount,
  workspaceMutationVersion,
  prefetchedPaths,
  onOpenContextHygiene,
  composerHeight,
  overviewRightInset,
  compactFilePreview,
  harnessProgress,
  activeProject,
  activity,
  activeToolCall,
  turnOutcomeIndex,
  inlineApprovalPlacements,
  desktop,
  revealSessionWorkspace,
  openOriaCoreWorkspaceTarget,
  openSubagentsPanel,
  activeApprovals,
  recoveredApprovals,
  newConversationStartUncertainty,
  openSettings,
  permissionMode,
  attachmentConsumeNonce,
  activeNewConversationDraft,
  composerText,
  isLocalProfileCommand,
  composerIdentity,
  composerIdentityProjection,
  mentionItems,
  composerAgentStatus,
  composerAgentStatusReason,
  cancelNewConversationDraft,
  configuringConversation,
  composerWorkspaceOptions,
  newConversationDraftRef,
  projects,
  projectsController,
  profileContextChips,
  handoffAttachmentContextChips,
  browserEvidenceChips,
  removeOriaCoreBrowserEvidenceChip,
  updateOriaCoreBrowserEvidenceChip,
  composerCatalog,
  listComposerWorkspaceFiles,
  goalArmed,
  goalController,
  setGoalArmingMode,
  setDraft,
  send,
  composerModelController,
  composerProfile,
  composerSessionId,
  draftModelOverride,
  composerCapabilitySelection,
  startNewConversationDraft,
  composerModelOption,
  setComposerCapabilityState,
  composerCapabilityAuthorityKey,
  openModelSettings,
  queuedTurns,
  turnQueue,
  armComposerGoal,
  handleSetPermissionMode,
  refreshMode,
  setComposerHeight,
}: OriaCoreConversationSurfaceOptions) {
  const [hasDraftAttachments, setHasDraftAttachments] = useState(false);
  const parentSessionId = activeSession?.parentSessionId;
  const pendingSessionId = projection.pendingPrompt?.sessionId;
  const promptOwner = pendingSessionId
    ? (projection.sessions.find((session) => session.sessionId === pendingSessionId) ??
      (activeSession?.id === pendingSessionId
        ? {
            profile: activeSession.oriaCoreProfile,
            workspaceKind: activeSession.workspaceKind,
            cwd: activeSession.workspaceRoot,
          }
        : undefined))
    : undefined;
  const vaultReceipts = chat.vaultReceipts?.[projection.activeSessionId ?? ''] ?? [];
  const error = newConversationStartUncertainty ?? chat.error;
  const hasProgress = Boolean(harnessProgress?.focus || harnessProgress?.steps?.steps.length);
  const dockSlot = projection.pendingPrompt
    ? 'prompt'
    : recoveredApprovals.length > 0
      ? 'approval'
      : harnessProgress?.pendingQuestion
        ? 'question'
        : error
          ? 'error'
          : hasProgress
            ? 'progress'
            : null;
  const waitingCount =
    (dockSlot === 'prompt' ? recoveredApprovals.length : 0) +
    (dockSlot !== 'question' && harnessProgress?.pendingQuestion ? 1 : 0) +
    (dockSlot !== 'error' && error ? 1 : 0);
  const [selectedApproval, setSelectedApproval] = useState<OriaCoreApprovalView>();
  const approvalIndex = Math.max(
    0,
    recoveredApprovals.findIndex(
      (approval) =>
        approval.sessionId === selectedApproval?.sessionId &&
        approval.approvalId === selectedApproval.approvalId
    )
  );
  const dockApproval = recoveredApprovals[approvalIndex];
  const displaySessionId = activeSession?.id ?? projection.activeSessionId;
  const decisionSessionId =
    dockSlot === 'prompt'
      ? pendingSessionId
      : dockSlot === 'approval'
        ? dockApproval?.sessionId
        : displaySessionId;
  const inlineDecision = Boolean(
    !activeNewConversationDraft &&
    displaySessionId &&
    displaySessionId === decisionSessionId &&
    (dockSlot === 'prompt' || dockSlot === 'approval' || dockSlot === 'question')
  );
  const inlineProgress = Boolean(
    !activeNewConversationDraft && displaySessionId && dockSlot === 'progress'
  );
  const floatingDock = dockSlot && !inlineDecision && !inlineProgress;
  const dockRef = useRef<HTMLDivElement>(null);
  const [dockHeight, setDockHeight] = useState(0);
  const bottomInset = composerHeight + (floatingDock ? dockHeight : 0);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const measure = () => setDockHeight(Math.ceil(dock.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [dockSlot, floatingDock]);

  const [bulkBusy, setBulkBusy] = useState(false);
  const canApproveAll =
    recoveredApprovals.length > 1 &&
    recoveredApprovals.every(
      (approval) =>
        approval.sessionId === dockApproval?.sessionId && approval.choices.includes('once')
    );
  const approveAll = async () => {
    if (
      !dockApproval ||
      !canApproveAll ||
      bulkBusy ||
      recoveredApprovals.some((approval) => approval.submittingChoice)
    )
      return;
    setBulkBusy(true);
    try {
      for (const approval of recoveredApprovals) await chat.respondApproval(approval, 'once');
    } finally {
      setBulkBusy(false);
    }
  };

  const hasSelectedConversation = Boolean(
    activeSession || projection.activeSessionId || showingDraftSubmission
  );
  const hasMessages = !activeNewConversationDraft && Boolean(activeSession?.messages.length);
  const loadingHistory = Boolean(
    chat.loadingSessionId &&
    chat.loadingSessionId === projection.activeSessionId &&
    activityMessages.length === 0
  );
  const parentTitle = parentSessionId
    ? projection.sessions.find((session) => session.sessionId === parentSessionId)?.title?.trim() ||
      (settings.language === 'zh' ? '父会话' : 'Parent conversation')
    : null;
  const updateComposerText = (text: string) =>
    setOriaCoreComposerText(newConversationDraftRef.current, setDraft, text);
  const selectWelcomePrompt = (text: string, target?: WelcomePromptWorkspace) => {
    const controller = newConversationDraftRef.current;
    const project = resolveWelcomePromptProject(projects, text, target, controller.draft?.profile);
    if (
      !project ||
      (!controller.draft && composerIdentityProjection.workspace?.key === project.logicalRootKey)
    ) {
      updateComposerText(text);
      return;
    }

    if (controller.draft) controller.setProject(project);
    else startNewConversationDraft({ origin: 'project', project });
    controller.setText(text);
    projectsController.recordWorkspaceSelection(project, controller.draft?.profile ?? null);
  };
  const composerWorkspacePath = composerIdentityProjection.workspace?.path;
  const composerGitSession = activeNewConversationDraft
    ? projection.sessions.find(
        (session) =>
          session.cwd &&
          composerWorkspacePath &&
          canonicalOriaCoreWorkspaceRoot(session.cwd) ===
            canonicalOriaCoreWorkspaceRoot(composerWorkspacePath)
      )?.sessionId
    : activeSession?.id;
  const assignComposerWorkspace = (project: OriaCoreLogicalProject | null) => {
    const controller = newConversationDraftRef.current;
    // Remember the user's choice independently of committing the first turn.
    if (project)
      projectsController.recordWorkspaceSelection(
        project,
        controller.draft ? controller.draft.profile : composerProfile
      );
    if (controller.draft) {
      controller.setProject(project);
      return;
    }
    const origin = project ? 'project' : 'global';
    // The initial launchpad already owns the draft composer. Choosing a folder only binds it.
    if (!hasSelectedConversation) controller.start({ origin, project, profile: composerProfile });
    else startNewConversationDraft({ origin, project });
    if (composerText) controller.setText(composerText);
  };
  const workspaceSelection = useRef<typeof assignComposerWorkspace | null>(null);
  const selectionOwner = useRef(0);
  useLayoutEffect(() => {
    workspaceSelection.current = assignComposerWorkspace;
  });
  useLayoutEffect(
    () => () => {
      selectionOwner.current += 1;
    },
    [
      activeNewConversationDraft?.draftId,
      projection.activeSessionId,
      showingDraftSubmission,
      composerProfile,
    ]
  );
  const selectComposerWorkspace = async () => {
    try {
      const owner = ++selectionOwner.current;
      const captured = newConversationDraftRef.current.draft;
      const rootPath = await window.electronAPI?.filesystem?.selectWorkspace();
      if (!rootPath || owner !== selectionOwner.current) return;
      const controller = newConversationDraftRef.current;
      if (captured ? !controller.isCurrent(captured) : controller.draft) return;
      const project = prepareOriaCoreProjectDraft(rootPath, captured?.profile ?? composerProfile);
      if (project) workspaceSelection.current?.(project);
    } catch (cause) {
      chat.reportError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const progressCard =
    dockSlot === 'progress' && harnessProgress ? (
      <div
        data-oria-core-harness-rail
        className="pointer-events-auto mx-auto w-full max-w-[var(--thread-content-max-width)]"
      >
        <HarnessProgressBar
          language={settings.language}
          focus={harnessProgress.focus}
          steps={harnessProgress.steps}
          onDismiss={harnessProgress.clearProgress}
        />
      </div>
    ) : null;
  const decisionCard = (
    <>
      {dockSlot === 'prompt' && projection.pendingPrompt ? (
        <div data-oria-core-prompt-rail>
          <ApprovalPrompt
            key={JSON.stringify([
              projection.pendingPrompt.sessionId,
              projection.pendingPrompt.requestId,
            ])}
            embedded={inlineDecision && projection.pendingPrompt.kind === 'clarify'}
            prompt={projection.pendingPrompt}
            language={settings.language}
            profile={promptOwner?.profile}
            projectPath={promptOwner?.workspaceKind === 'project' ? promptOwner.cwd : null}
            onSealed={(summary) =>
              chat.sealVaultReceipt(projection.pendingPrompt!.sessionId, summary)
            }
            onRespond={(value) => chat.respond(projection.pendingPrompt!, value)}
          />
        </div>
      ) : null}
      {dockSlot === 'approval' && dockApproval ? (
        <div
          data-oria-core-recovered-approvals
          className="pointer-events-auto mx-auto w-full max-w-[var(--thread-content-max-width)]"
        >
          <ApprovalCard
            approval={dockApproval}
            language={settings.language === 'zh' ? 'zh' : 'en'}
            onRespond={chat.respondApproval}
            queueIndex={approvalIndex + 1}
            queueTotal={recoveredApprovals.length}
            onQueueStep={(direction) =>
              setSelectedApproval(
                recoveredApprovals[
                  (approvalIndex + direction + recoveredApprovals.length) %
                    recoveredApprovals.length
                ]
              )
            }
            queueBusy={
              bulkBusy || recoveredApprovals.some((approval) => Boolean(approval.submittingChoice))
            }
            onApproveAll={canApproveAll ? approveAll : undefined}
          />
        </div>
      ) : null}
      {dockSlot === 'question' && harnessProgress ? (
        <div
          data-oria-core-harness-rail
          className="pointer-events-auto mx-auto w-full max-w-[var(--thread-content-max-width)]"
        >
          <ClarificationQuestionCard
            embedded={inlineDecision}
            payload={harnessProgress.pendingQuestion}
            onSubmitAnswer={(answer) => {
              void send(undefined, [], answer);
            }}
            onFillDraft={updateComposerText}
            language={settings.language === 'zh' ? 'zh' : 'en'}
            onDismiss={harnessProgress.clearQuestion}
          />
        </div>
      ) : null}
    </>
  );
  return (
    <div
      data-oria-core-conversation-column
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div
        data-oria-core-conversation-content
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {parentSessionId ? (
          <div
            data-oria-core-conversation-lineage
            className="shrink-0"
            style={{ marginRight: overviewRightInset || undefined }}
          >
            <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-5 pt-2">
              <button
                type="button"
                onClick={() => onOpenParentSession(parentSessionId)}
                className="inline-flex max-w-full items-center gap-1.5 rounded px-1 py-1 text-xs text-text-500 transition-colors hover:bg-control-hover hover:text-text-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <GitBranch size={12} aria-hidden="true" className="shrink-0" />
                <span className="truncate">
                  {settings.language === 'zh' ? '分支自' : 'Branched from'} · {parentTitle} ↗
                </span>
              </button>
            </div>
          </div>
        ) : null}
        {hasSelectedConversation ? (
          <Suspense fallback={<OriaCoreHistorySkeleton language={settings.language} />}>
            <div
              data-oria-core-conversation-canvas
              className="relative flex min-h-0 flex-1 flex-col"
            >
              {loadingHistory ? (
                <div
                  className="pointer-events-none absolute inset-x-0 top-0"
                  style={{ right: overviewRightInset || undefined }}
                >
                  <OriaCoreHistorySkeleton language={settings.language} />
                </div>
              ) : null}
              {activeSession?.handoffContext ? (
                <div className="shrink-0" style={{ marginRight: overviewRightInset || undefined }}>
                  <HandoffContextCard
                    context={activeSession.handoffContext}
                    sourceProfile={activeSession.handoffFrom?.profile ?? null}
                    language={settings.language}
                  />
                </div>
              ) : null}
              <OriaCoreConversationMessageList
                focusMessageId={referenceMessageFocus?.messageId}
                focusNonce={referenceMessageFocus?.nonce}
                onAddSelectedText={onQuoteMessage}
                workspaceAvailable={desktop.workspaceAvailable}
                compactFilePreview={compactFilePreview}
                workspaceRoot={activeSession?.workspaceRoot}
                onReportError={chat.reportError}
                oriaCoreTurnPresentation
                oriaCoreProfile={activeSession?.oriaCoreProfile ?? null}
                onOpenSkillPreview={(skill) => {
                  revealSessionWorkspace();
                  desktop.openSkillPreview(skill);
                }}
                onOpenProposalPreview={desktop.openProposalPreview}
                sessionId={activeSession?.id ?? projection.activeSessionId ?? 'oria-core-draft'}
                messages={
                  activeSession || projection.activeSessionId
                    ? activityMessages
                    : (draftSubmissionMessages ?? [])
                }
                chatMaxWidth="var(--thread-content-max-width)"
                contentRightInset={overviewRightInset}
                isPendingApproval={inlineDecision}
                isResponding={isResponding}
                suppressWelcome={
                  Boolean(activeSession) ||
                  Boolean(projection.activeSessionId) ||
                  showingDraftSubmission ||
                  projection.activeTurnStatus === 'running'
                }
                isStreaming={Boolean(projection.streamingText)}
                streamingText={projection.streamingText}
                showUserMessageNavigationRail
                bottomInset={bottomInset + 24}
                timelineTail={
                  inlineDecision || inlineProgress || vaultReceipts.length > 0 ? (
                    <>
                      {inlineDecision && (
                        <section
                          data-workbench-pending-decision
                          className="mx-auto mt-3 w-full max-w-[var(--thread-content-max-width)]"
                        >
                          {decisionCard}
                          <ComposerDockQueue count={waitingCount} language={settings.language} />
                        </section>
                      )}
                      {inlineProgress && progressCard}
                      {vaultReceipts.length > 0 && (
                        <div className="mt-3 space-y-2" data-oria-core-vault-receipts>
                          <p className="text-xs text-text-400">
                            {settings.language === 'zh'
                              ? '本会话的凭据回执'
                              : 'Credential receipts for this conversation'}
                          </p>
                          {vaultReceipts.map((summary) => (
                            <SealedVaultReceipt
                              key={JSON.stringify([
                                summary.envVar,
                                summary.scope,
                                summary.projectPath,
                              ])}
                              summary={summary}
                              language={settings.language}
                              onRevoked={() => chat.revokeVaultReceipt(summary)}
                            />
                          ))}
                        </div>
                      )}
                    </>
                  ) : undefined
                }
                language={settings.language}
                selectedProject={activeProject}
                onSelectPrompt={selectWelcomePrompt}
                runBlocks={activity?.runBlocks?.filter(
                  (block) =>
                    !(
                      block.kind === 'approval' &&
                      block.status !== 'running' &&
                      block.status !== 'pending'
                    )
                )}
                runThreadView={activity?.threadView}
                activeToolCall={activeToolCall}
                turnOutcomeIndex={turnOutcomeIndex}
                approvalPlacements={inlineApprovalPlacements}
                onOpenPreview={(filePath) => {
                  if (!filePath) return;
                  revealSessionWorkspace();
                  void desktop.openPreview(filePath).catch((cause: unknown) => {
                    chat.reportError(cause instanceof Error ? cause.message : String(cause));
                  });
                }}
                onNavigateWorkspace={openOriaCoreWorkspaceTarget}
                onRevealWorkspace={revealSessionWorkspace}
                onOpenSession={onOpenConversationReference}
                subagentActivityGroups={projection.subagentActivity?.groups}
                liveSubagentActivity={
                  projection.subagentActivity?.open.length > 0
                    ? { items: projection.subagentActivity.open }
                    : null
                }
                onOpenSubagent={openSubagentsPanel}
                liveThinkingText={projection.thinkingText || null}
                liveThinkingStartedAt={projection.thinkingStartedAt}
                liveTurnSegments={projection.turnSegments}
                hasMoreMessages={chat.hasMoreMessages}
                onLoadMore={chat.loadMoreMessages}
                onEditAndRegenerate={
                  activeSession && !isResponding
                    ? (messageId, content) => chat.editAndRegenerate(messageId, content)
                    : undefined
                }
                onSubmitProposalDecision={async (promptText) => {
                  if ((await chat.submitPrompt(promptText, [], activeSession?.id)) === false) {
                    throw new Error(
                      settings.language === 'zh'
                        ? '无法发送提案决定，请重试。'
                        : 'Could not send the proposal decision. Please retry.'
                    );
                  }
                }}
                onBranchToNewChat={
                  activeSession
                    ? (messageId) => {
                        const anchor = activityMessages.find((message) => message.id === messageId);
                        const anchorRowId = anchor?.oriaCoreRowId;
                        // UI ids identify projected rows; only the runtime's persisted row id
                        // can anchor a branch. An absent anchor must never copy the tail.
                        if (
                          anchor?.role !== 'assistant' ||
                          anchorRowId === undefined ||
                          !Number.isSafeInteger(anchorRowId) ||
                          anchorRowId <= 0
                        ) {
                          chat.reportError(
                            settings.language === 'zh'
                              ? '此消息尚无已保存的分支位置，请稍后重试。'
                              : 'This message has no saved branch position yet. Please try again later.'
                          );
                          return;
                        }
                        void chat.branchSession(activeSession.id, anchorRowId);
                      }
                    : undefined
                }
                renderApprovalCard={(approvalId) => {
                  const approval = activeApprovals.find((item) => item.approvalId === approvalId);
                  return approval ? (
                    <ApprovalCard
                      approval={approval}
                      language={settings.language === 'zh' ? 'zh' : 'en'}
                      onRespond={chat.respondApproval}
                    />
                  ) : null;
                }}
              />
            </div>
          </Suspense>
        ) : null}
        {!hasSelectedConversation ? (
          <div
            data-oria-core-welcome
            data-companion-reach="welcome"
            className="flex flex-col items-center overflow-y-auto py-6"
            style={
              {
                marginRight: overviewRightInset || undefined,
                height: `calc(100% - ${bottomInset}px)`,
                '--welcome-inset-correction': `${(bottomInset - INITIAL_COMPOSER_HEIGHT) / 2}px`,
              } as CSSProperties
            }
          >
            <div className="flex w-full shrink-0 justify-center">
              {welcomeAvailable && (
                <WorkbenchWelcome
                  sessionsReady={
                    chat.sessionsAreAuthoritative && projection.status.state === 'ready'
                  }
                  workspacePath={composerWorkspacePath}
                  language={settings.language === 'zh' ? 'zh' : 'en'}
                  key={activeNewConversationDraft?.profile ?? composerProfile ?? ''}
                  profile={activeNewConversationDraft?.profile ?? composerProfile}
                  modelConfigured={
                    composerModelController.stale || !composerModelController.catalog
                      ? null
                      : Boolean(composerModelOption)
                  }
                  onRetryModel={
                    composerModelController.error
                      ? () => void composerModelController.refresh({ force: true })
                      : undefined
                  }
                  sessions={projection.sessions}
                  projects={projects}
                  approvals={projection.approvalsBySession}
                  prompts={projection.pendingPromptBuffer}
                  hasDraft={Boolean(composerText || hasDraftAttachments)}
                  onOpenSession={onOpenWelcomeSession}
                  onOpenBot={openBotTarget}
                  onRespond={chat.respondApproval}
                  onOpenMemory={() => openSettings('memory')}
                  onOpenModel={() =>
                    openModelSettings({ profile: composerProfile, provider: null })
                  }
                  onOpenFolder={() => void selectComposerWorkspace()}
                  onFillDraft={(text, target) => {
                    // Existing text and attachments belong to the currently selected workspace.
                    if (composerText || hasDraftAttachments || !target)
                      updateComposerText(composerText ? `${composerText}\n\n${text}` : text);
                    else selectWelcomePrompt(text, target);
                    document
                      .querySelector<HTMLElement>('[data-oria-core-composer] [data-composer-input]')
                      ?.focus();
                  }}
                />
              )}
            </div>
          </div>
        ) : null}

        {projection.streamingText ? (
          <div data-oria-core-streaming className="sr-only">
            {projection.streamingText}
          </div>
        ) : null}
        {floatingDock ? (
          // Keep the dock above the absolute composer and reserve its measured height in the timeline.
          <div
            data-oria-core-composer-dock
            ref={dockRef}
            className="pointer-events-none absolute left-0 z-popover flex max-h-[45%] flex-col gap-2 overflow-y-auto px-5 [&>*]:shrink-0"
            style={{ bottom: composerHeight + 8, right: overviewRightInset }}
          >
            <ComposerDockQueue count={waitingCount} language={settings.language} />
            {progressCard}
            {dockSlot === 'error' && error ? (
              <div data-oria-core-error-rail className="-mx-5">
                <ComposerErrorRecovery
                  error={error}
                  language={settings.language}
                  recovery={
                    ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer.desktopParity
                      .errorRecovery
                  }
                  onRetry={
                    newConversationStartUncertainty === null
                      ? () => void chat.reloadSessions()
                      : undefined
                  }
                  onRunDiagnostics={() => openSettings('self-check')}
                  onOpenSettings={() => openSettings(composerErrorSettingsSection(error))}
                />
              </div>
            ) : null}
            {decisionCard}
          </div>
        ) : null}
        <div
          data-oria-core-composer-backdrop
          aria-hidden="true"
          className="oria-core-composer-backdrop z-panel"
          style={{ height: composerHeight, right: overviewRightInset }}
        >
          <div data-oria-core-composer-fade className="oria-core-composer-fade" />
        </div>
        {/* Composer popovers must receive clicks above the approval dock. */}
        <fieldset
          data-oria-core-composer
          disabled={projection.status.state !== 'ready'}
          aria-busy={projection.status.state !== 'ready'}
          className="z-popover m-0 min-w-0 shrink-0 border-0 p-0"
        >
          {!activeNewConversationDraft &&
            projection.activeSessionId &&
            chat.ownedSessionId === projection.activeSessionId &&
            projection.status.state === 'ready' && (
              <InterruptedPromptNotice
                key={`interrupted-prompt:${projection.activeSessionId}`}
                sessionId={projection.activeSessionId}
                language={settings.language}
                onResolved={() => void chat.reloadSessions()}
              />
            )}
          <Suspense fallback={null}>
            <FullAccessWarning
              fullAccess={permissionMode.state?.currentModeId === 'dont_ask'}
              hasMessages={hasMessages || showingDraftSubmission}
              userJustToggledFullAccess={permissionMode.userJustToggledFullAccess}
              language={settings.language}
              sessionKey={activeNewConversationDraft?.draftId ?? projection.activeSessionId}
            />
          </Suspense>
          <LaunchTaskDraftSlot
            SetupModal={LazyBotRoutineModal}
            key={JSON.stringify([
              'launch-draft',
              activeNewConversationDraft?.draftId,
              projection.activeSessionId,
            ])}
            active={workbenchActive}
            space="workbench"
            language={settings.language}
            draft={composerText}
            hasAttachments={hasDraftAttachments}
            onChange={updateComposerText}
            profile={activeNewConversationDraft?.profile ?? composerProfile}
          />
          <ComposerDragContext
            key={
              activeNewConversationDraft?.draftId ?? projection.activeSessionId ?? 'oria-core-draft'
            }
            sessionKey={projection.activeSessionId ?? 'oria-core-draft'}
            language={settings.language}
          >
            {({ serialize, clear }) => (
              <InputArea
                composerNotice={
                  !activeNewConversationDraft &&
                  activeSession &&
                  activeSession.id === projection.activeSessionId &&
                  chat.ownedSessionId === activeSession.id &&
                  projection.status.state === 'ready' && (
                    <ScopedJsonRecoveryCard
                      key={JSON.stringify([
                        activeSession.id,
                        activeSession.workspaceRoot,
                        activeSession.oriaCoreProfile,
                        composerProfile,
                      ])}
                      sessionId={activeSession.id}
                      language={settings.language === 'zh' ? 'zh' : 'en'}
                    />
                  )
                }
                coolingAssetCount={coolingAssetCount}
                prefetchedPaths={prefetchedPaths}
                onOpenContextHygiene={onOpenContextHygiene}
                capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer}
                chatMaxWidth="var(--thread-content-max-width)"
                rightInset={overviewRightInset}
                attachmentConsumeNonce={attachmentConsumeNonce}
                sessionId={
                  activeNewConversationDraft
                    ? 'oria-core-draft'
                    : (projection.activeSessionId ?? 'oria-core-draft')
                }
                rewriteProfile={composerIdentityProjection.profile}
                rewriteModelConfigured={Boolean(composerModelOption)}
                rewriteContext={{
                  workspacePath: composerWorkspacePath,
                  gitSessionId: composerGitSession,
                  gitRevision: workspaceMutationVersion,
                  recentTurns: activeNewConversationDraft
                    ? undefined
                    : activeSession?.messages
                        .filter((message) => !message.interim && message.content.trim())
                        .slice(-2)
                        .map(({ role, content }) => ({ role, summary: content })),
                }}
                input={composerText}
                isResponding={Boolean(projection.activeSessionId) && isResponding}
                localComposerCommand={isLocalProfileCommand}
                modelProvider={composerIdentity?.provider ?? ''}
                modelName={composerIdentity?.model ?? ''}
                mode="auto"
                runMode={settings.runMode}
                showRunModeSelector={false}
                selectedProjectName={composerIdentityProjection.workspace?.name}
                language={settings.language}
                mentionItems={mentionItems}
                voice={{
                  endpoint: settings.voiceTranscriptionEndpoint,
                  model: settings.voiceTranscriptionModel,
                  apiKey: settings.voiceTranscriptionApiKey,
                  deviceId: settings.voiceDictationDeviceId,
                }}
                hasMessages={hasMessages}
                agentStatus={composerAgentStatus}
                agentStatusReason={composerAgentStatusReason}
                onCancelDraft={
                  activeNewConversationDraft ? () => void cancelNewConversationDraft() : undefined
                }
                identityControls={
                  configuringConversation || !activeSession?.messages.length ? (
                    <ComposerIdentityControls
                      language={settings.language}
                      editable={composerIdentityProjection.editable}
                      authorityKey={JSON.stringify([
                        projection.activeSessionId ?? 'oria-core-draft',
                        composerIdentityProjection.workspace?.key ?? null,
                        composerIdentityProjection.profile,
                      ])}
                      selectedWorkspace={composerIdentityProjection.workspace}
                      workspaces={composerWorkspaceOptions}
                      onSelectWorkspace={(workspace) => {
                        const selected = workspace
                          ? projects.find(
                              (project) => oriaCoreComposerWorkspaceKey(project) === workspace.key
                            )
                          : null;
                        if (workspace && !selected) {
                          chat.reportError(
                            'Oria Core could not resolve the selected project identity.'
                          );
                          return;
                        }
                        assignComposerWorkspace(selected ?? null);
                      }}
                      onAddProject={selectComposerWorkspace}
                    />
                  ) : undefined
                }
                contextChips={[
                  ...profileContextChips,
                  ...handoffAttachmentContextChips,
                  ...browserEvidenceChips,
                ]}
                onRemoveContextChip={removeOriaCoreBrowserEvidenceChip}
                onUpdateContextChip={updateOriaCoreBrowserEvidenceChip}
                slashCommands={composerCatalog.slashCommands}
                onListWorkspaceFiles={listComposerWorkspaceFiles}
                onSearchWorkspaceFiles={
                  activeSession?.workspaceRoot || composerWorkspacePath
                    ? async (query) => {
                        const search = window.electronAPI?.filesystem?.searchWorkspaceFiles;
                        if (!search) return [];
                        const result = await search(
                          activeSession?.workspaceRoot ?? composerWorkspacePath ?? '',
                          query,
                          30,
                          projection.activeSessionId ?? undefined
                        );
                        return result.ok ? (result.files ?? []) : [];
                      }
                    : undefined
                }
                goalArmed={goalArmed}
                goalSuggestionVisible={Boolean(
                  projection.activeSessionId &&
                  !goalArmed &&
                  !goalController.snapshot &&
                  isLikelyGoalIntent(composerText)
                )}
                onArmGoalFromDraft={() => setGoalArmingMode('draft')}
                onInputChange={updateComposerText}
                onSend={async (mode, attachments, _kernelId, contentOverride) => {
                  // A source command may include private paths or credentials. Keep it local
                  // and preserve the draft while the user reviews the current MCP settings.
                  if (/^\/source\b/i.test((contentOverride ?? composerText).trim())) {
                    openSettings('mcp');
                    return false;
                  }
                  const accepted = await send(
                    mode,
                    attachments,
                    serialize(contentOverride ?? composerText)
                  );
                  if (accepted) clear();
                  return accepted;
                }}
                onResumeInterrupted={(() => {
                  if (showingDraftSubmission || isResponding || activeNewConversationDraft) {
                    return undefined;
                  }
                  const lastMsg = activityMessages[activityMessages.length - 1];
                  if (
                    lastMsg?.role === 'assistant' &&
                    isOriaCoreInterruptedTurnText(lastMsg.content)
                  ) {
                    return () => {
                      void send(
                        undefined,
                        [],
                        settings.language === 'zh'
                          ? '继续上次被中断的任务，从中断前已完成的进度接着往下做。'
                          : 'Continue the interrupted task from where it left off.'
                      );
                    };
                  }
                  return undefined;
                })()}
                modelSelector={
                  <ModelSelector
                    controller={composerModelController}
                    profile={composerProfile}
                    sessionId={composerSessionId}
                    language={settings.language === 'zh' ? 'zh' : 'en'}
                    hasMessages={hasMessages}
                    busy={projection.activeTurnStatus === 'running'}
                    draftModel={draftModelOverride}
                    capabilitySelection={composerCapabilitySelection}
                    onDraftModelChange={(identity) => {
                      const controller = newConversationDraftRef.current;
                      if (!controller.draft) {
                        startNewConversationDraft({ origin: 'global' });
                        controller.setText(composerText);
                      }
                      controller.setModelOverride(identity);
                    }}
                    onCapabilitySelectionChange={(selection) => {
                      const nextSelection = {
                        fast: composerModelOption?.supportsFast ? selection.fast : false,
                        reasoningEffort: selection.reasoningEffort,
                        reasoningIntent: selection.reasoningIntent,
                      } as OriaCoreModelCapabilitySelection;
                      const controller = newConversationDraftRef.current;
                      if (!composerSessionId) {
                        if (!controller.draft) {
                          startNewConversationDraft({ origin: 'global' });
                          controller.setText(composerText);
                        }
                        controller.setCapabilitySelection(nextSelection);
                      } else {
                        setComposerCapabilityState({
                          authorityKey: composerCapabilityAuthorityKey,
                          selection: nextSelection,
                        });
                      }
                    }}
                    onManageModels={openModelSettings}
                    onRunDiagnostics={() => openSettings('self-check')}
                    className="min-w-0 shrink"
                  />
                }
                queuedTurns={queuedTurns}
                onQueue={async (turn) => {
                  if (turn.attachmentPaths.length) {
                    chat.reportError(
                      settings.language === 'zh'
                        ? '附件已保留。请等当前任务结束后再发送。'
                        : 'Attachments are ready. Send them after the current turn ends.'
                    );
                    return false;
                  }
                  const accepted = await turnQueue.enqueue(serialize(turn.content));
                  if (accepted) clear();
                  return accepted;
                }}
                onEditQueuedTurn={turnQueue.edit}
                onMoveQueuedTurn={turnQueue.move}
                onRemoveQueuedTurn={turnQueue.remove}
                onSendQueuedTurnNow={turnQueue.sendNow}
                onResumeQueue={turnQueue.resume}
                renderQueuePanel={() => (
                  <TurnQueuePanel
                    snapshot={turnQueue.snapshot}
                    pendingAction={turnQueue.pendingAction}
                    language={settings.language}
                    isTurnRunning={projection.activeTurnStatus === 'running'}
                    onEditQueuedTurn={turnQueue.edit}
                    onMoveQueuedTurn={turnQueue.move}
                    onReorderQueuedTurns={turnQueue.reorder}
                    onRemoveQueuedTurn={turnQueue.remove}
                    onSendQueuedTurnNow={turnQueue.sendNow}
                    onResumeQueue={turnQueue.resume}
                  />
                )}
                onAddGoal={
                  !configuringConversation && !goalArmed && !goalController.snapshot
                    ? armComposerGoal
                    : undefined
                }
                goalControl={
                  configuringConversation || goalArmed || goalController.snapshot ? (
                    <GoalControl
                      iconOnly
                      snapshot={goalController.snapshot}
                      pendingAction={goalController.pendingAction}
                      language={settings.language}
                      disabled={false}
                      armed={goalArmed}
                      onArm={armComposerGoal}
                      onCancelArm={() => setGoalArmingMode(null)}
                      onSet={async (objective) => {
                        const kickoffPrompt = await goalController.set(objective);
                        if (kickoffPrompt) {
                          await chat.submitPrompt(kickoffPrompt);
                          setDraft('');
                          setGoalArmingMode(null);
                        }
                        return kickoffPrompt;
                      }}
                      onPause={goalController.pause}
                      onResume={goalController.resume}
                      onClear={goalController.clear}
                    />
                  ) : (
                    <></>
                  )
                }
                permissionWarning={Boolean(
                  permissionMode.state &&
                  (permissionMode.state.currentModeId === 'dont_ask' ||
                    permissionMode.state.executionPolicy === 'full-auto')
                )}
                permissionControl={
                  <PermissionModeSelector
                    iconOnly={hasMessages}
                    menuAlign={hasMessages ? 'right' : 'left'}
                    allowFullAutoMode={settings.allowFullAutoMode}
                    state={permissionMode.state}
                    pending={permissionMode.pending}
                    language={settings.language}
                    disabled={false}
                    onSelect={handleSetPermissionMode}
                    onRetry={refreshMode}
                  />
                }
                onOpenSettings={() =>
                  openModelSettings({ profile: composerProfile, provider: null })
                }
                onStop={async () => {
                  try {
                    const receipt = await chat.interrupt();
                    if (receipt?.queue) turnQueue.adoptSnapshot(receipt.queue);
                    return acceptedOriaCoreTurnControl(receipt, chat.reportError);
                  } catch (cause) {
                    chat.reportError(cause instanceof Error ? cause.message : String(cause));
                    return false;
                  }
                }}
                onSteer={async (message) => {
                  try {
                    const receipt = await chat.steer(serialize(message));
                    const accepted = acceptedOriaCoreTurnControl(receipt, chat.reportError);
                    if (accepted) clear();
                    return accepted;
                  } catch (cause) {
                    chat.reportError(cause instanceof Error ? cause.message : String(cause));
                    return false;
                  }
                }}
                onDraftAttachmentsChange={setHasDraftAttachments}
                onHeightChange={setComposerHeight}
              />
            )}
          </ComposerDragContext>
        </fieldset>
      </div>
    </div>
  );
}
