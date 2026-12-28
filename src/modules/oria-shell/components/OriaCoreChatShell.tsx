import { WorkspaceSitePreview } from './WorkspaceSitePreview';
import { McpProfileContext } from '../../../shared/lib/mcpProfile';
import {
  ConnectorBrowserContext,
  connectorWebsite,
  type ConnectorBrowserActions,
} from '../../../shared/lib/connectorBrowser';
import { clearPendingConnectorInspect } from '../../../shared/lib/connectorNavigation';
import { AppUpdateNotice } from '@/shared/ui/AppUpdateNotice';
import { Butterbar, useButterbarItems } from '@/shared/ui/Butterbar';
import Modal from '../../../shared/ui/Modal';
import type { ContextCoolingAsset } from '../../../types/electron-api-workspace';
import { useCompanionBridge } from '../hooks/useCompanionBridge';
import { useMissionControlState } from '../hooks/useMissionControlState';
import { MissionControlPill } from './MissionControlPill';
import { MissionKanbanDrawer } from './MissionKanbanDrawer';
import { WorkspaceTakeoverProvider } from '../../../widgets/detail-panel';
import {
  cloneElement,
  Component,
  Fragment,
  lazy,
  Suspense,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from 'react';

import {
  preloadMemoryStarmap,
  scheduleOriaAppWarmup,
  scheduleRecentSessionHistoryWarmup,
} from '../model/appWarmup';

const MemoryStarmapWorkspace = lazy(preloadMemoryStarmap);

class MemoryStarmapErrorBoundary extends Component<
  { language: string; children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  private retry = () => this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 }));

  render() {
    if (!this.state.failed) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }
    const zh = this.props.language.startsWith('zh');
    return (
      <div
        role="alert"
        className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--oria-surface-canvas)] px-6 text-center"
      >
        <strong className="text-sm font-medium text-text-100">
          {zh ? '记忆星图加载失败' : 'Memory Starmap failed to load'}
        </strong>
        <p className="max-w-sm text-xs text-text-400">
          {zh
            ? '界面遇到异常，可以重试恢复；你的本地记忆不会被修改。'
            : 'Something went wrong while rendering. Retry to recover; your local memories are unchanged.'}
        </p>
        <button
          type="button"
          className="rounded-lg border border-border-subtle px-3 py-1.5 text-xs text-text-100 hover:bg-control-hover"
          onClick={this.retry}
        >
          {zh ? '重试' : 'Retry'}
        </button>
      </div>
    );
  }
}

import { tLang } from '../../../shared/i18n';
import { OPEN_VOICE_DICTATION_SETTINGS } from '../../../shared/lib/voiceDictationSettings';
import { copyText } from '../../../shared/utils';
import { useAppStore } from '../../../stores/useAppStore';
import { useKeybindingStore } from '../../../stores/useKeybindingStore';
import { BotSurfaceVisibleContext, useBotShellMode, useOptionalBotRuntime } from '../../bot-shell';
import {
  buildComposerMentionItems,
  type ComposerContextChip,
  type ComposerWorkspaceFileItem,
} from '../../../widgets/composer';
import {
  CodexSidebarModeProvider,
  type SidebarAgentScope,
  useSidebarStore,
} from '../../../widgets/codex-shell';
import { useMenuRequestEvents } from '../../../shared/hooks/useMenuRequestEvents';
import type { CapabilityCenterPage, SettingsSection } from '../../../widgets/settings-shell';
import type { ProjectItem } from '../../../entities/session';
import { resolveWorkbenchSteps, type WorkbenchStep } from '../../../entities/run';

import {
  useActionShortcuts,
  createBrowserEvidenceChip,
  withBrowserEvidenceNote,
  type BrowserEvidenceComposerItem,
  ChatShellHeaderLayer,
  SHELL_SURFACE_EASING,
  SHELL_SURFACE_TRANSITION_MS,
  useShellLayoutController,
  type WorkspaceTarget,
} from '../../chat-shell';

import { useOriaCoreThreadHeader } from '../hooks/useOriaCoreThreadHeader';
import { useOriaCoreShellActivity } from '../hooks/useOriaCoreShellActivity';
import { useOriaCoreShellModelSelection } from '../hooks/useOriaCoreShellModelSelection';
import {
  useOriaCoreShellSessions,
  useOriaCoreSidebarWorkspace,
  useOriaCoreUnreadSessions,
} from '../hooks/useOriaCoreShellSessions';
import {
  openOriaCoreWorkspaceTarget as openWorkspaceTarget,
  useOriaCoreSessionRightPanel,
  useOriaCoreShellWorkspace,
  useOriaCoreWorkspaceChrome,
  useOriaCoreWorkspaceTabNavigation,
} from '../hooks/useOriaCoreShellWorkspace';
import {
  setOriaCoreComposerText,
  useOriaCoreComposerSubmit,
  type PendingConversationGoal,
} from '../hooks/useOriaCoreComposerSubmit';
import { OriaCoreWorkspaceMutationContext } from '../hooks/oriaCoreWorkspaceMutationContext';
import { WorkspaceBootContext, useWorkspaceBootReady } from '../model/workspaceBoot';
import { isMainWorkspaceWindow } from '../../../shared/lib/workspaceWindow';
import { botOwnedSessionIds } from '../../../shared/lib/sessionOwnership';
import { useOriaCoreComposerDraft } from '../hooks/useOriaCoreComposerDraft';
import { useOriaCoreChat } from '../hooks/useOriaCoreChat';
import { useOriaCoreProfiles } from '../hooks/useOriaCoreProfiles';
import {
  useOriaCoreCapabilityHubs,
  type OriaCoreCapabilityHubsController,
} from '../hooks/useOriaCoreCapabilityHubs';
import { useOriaCoreComposerCatalog } from '../hooks/useOriaCoreComposerCatalog';
import {
  type OriaCoreProfileHandoffForegroundSession,
  type OriaCoreProfileHandoffSelectionIntent,
  useOriaCoreProfileHandoff,
} from '../hooks/useOriaCoreProfileHandoff';
import { useOriaCoreNewConversationDraft } from '../hooks/useOriaCoreNewConversationDraft';
import {
  useOriaCoreSemanticArchiveBatch,
  type OriaCoreSemanticArchiveBatchPorts,
} from '../hooks/useOriaCoreSemanticArchiveBatch';
import {
  oriaCoreProjectTerminalWorkspace,
  useOriaCoreProjects,
} from '../hooks/useOriaCoreProjects';
import {
  projectAuthoritativeOriaCoreTurnQueueNavigationTargets,
  selectOriaCoreTurnQueueTargets,
  useOriaCoreTurnQueue,
} from '../hooks/useOriaCoreTurnQueue';
import { useOriaCoreGoal } from '../hooks/useOriaCoreGoal';
import { useNavigationHistory } from '../hooks/useNavigationHistory';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../model/oriaCoreProductShellCapabilities';
import { parseOriaCoreProfileCommand } from '../model/parseOriaCoreProfileCommand';
import {
  projectOriaCoreSemanticArchiveBatchRecord,
  resolveOriaCoreQuoteRow,
} from '../model/projectOriaCoreProductShell';
import {
  projectOriaCoreComposerAgents,
  projectOriaCoreComposerWorkspaces,
  resolveOriaCoreComposerIdentity,
} from '../model/oriaCoreComposerIdentity';
import { buildOriaCoreComposerMentions } from '../model/oriaCoreComposerMentions';
import { useOriaCorePermissionMode } from '../hooks/useOriaCorePermissionMode';

import { renderOriaCoreShellFrame } from './renderOriaCoreShellFrame';
import { renderOriaCoreSettingsOverlay } from './renderOriaCoreSettingsOverlay';
import {
  INITIAL_COMPOSER_HEIGHT,
  renderOriaCoreConversationSurface,
} from './renderOriaCoreConversationSurface';
import { useHarnessProgress } from '../../harness-ui';
import { OriaCoreWorkspaceTabStrip } from './OriaCoreWorkspaceTabStrip';
import { OriaEngineRepair } from './OriaEngineRepair';
import { sidePanelAddItems, type OriaCoreSidePanelAddKind } from './NewTabPage';
import { oriaCoreWorkspaceLauncherKind } from '../model/oria-core-workspace-topology';
import { RuntimeStoppedNotice } from './RuntimeStoppedNotice';
import { OnboardingCoachmark } from './OnboardingCoachmark';

const settingsCapabilitySection: Record<CapabilityCenterPage, SettingsSection> = {
  discover: 'skills-plugins',
  skills: 'skills-plugins',
  mcp: 'mcp',
  automations: 'automations',
};

export { projectOriaCoreWorkbenchSessions } from '../hooks/useOriaCoreShellSessions';

export function oriaCoreProjectSessionWorkspace(
  project: Pick<ProjectItem, 'id' | 'oriaCoreProjectId' | 'rootPath' | 'profile'>
) {
  return {
    workspaceKind: 'project' as const,
    projectId: project.oriaCoreProjectId ?? project.id,
    cwd: project.rootPath,
    profile: project.profile ?? null,
  };
}

type OriaCoreCronSidebarJob = NonNullable<
  OriaCoreCapabilityHubsController['lists']['cron']
>[number];

function effectiveOriaCoreCronState(job: OriaCoreCronSidebarJob): string {
  const explicitState = job.state?.trim().toLowerCase() ?? '';
  return explicitState || (job.enabled === false ? 'disabled' : 'scheduled');
}

export function projectOriaCoreCronSidebarAutomation(job: OriaCoreCronSidebarJob) {
  const state = effectiveOriaCoreCronState(job);
  const toggleAction =
    state === 'paused' || state === 'disabled'
      ? ('resume' as const)
      : state === 'running' || state === 'executing' || state === 'enabled' || state === 'scheduled'
        ? ('pause' as const)
        : job.enabled === false
          ? ('resume' as const)
          : ('pause' as const);

  if (state === 'paused' || state === 'disabled') return null;

  const status =
    state === 'running' || state === 'executing'
      ? ('running' as const)
      : state === 'failed' || state === 'error' || job.lastError?.trim()
        ? ('error' as const)
        : null;
  if (!status) return null;

  return {
    id: job.id,
    name: job.name || job.id,
    schedule: job.scheduleDisplay || job.schedule?.display || job.schedule?.expr || '—',
    status,
    toggleAction,
    threadId: '',
  };
}

export function OriaCoreChatShell() {
  return (
    <WorkspaceTakeoverProvider>
      <ChatShellContent />
    </WorkspaceTakeoverProvider>
  );
}

// Lives inside the same Suspense boundary as both surfaces. A commit of the
// loading fallback cannot report that the workspace has rendered.
function WorkspaceReady({ ready, bots }: { ready: boolean; bots: boolean }) {
  const runtime = useOptionalBotRuntime();
  const companionReady =
    !runtime ||
    (!runtime.shell.loading &&
      (!bots ||
        (runtime.groups.activeGroupId
          ? runtime.groups.historyStatus !== 'loading'
          : !runtime.shell.thread.loading)));
  useWorkspaceBootReady(ready && companionReady);
  return null;
}

function ChatShellContent() {
  const chat = useOriaCoreChat();
  const semanticArchiveBatchPorts = useMemo<OriaCoreSemanticArchiveBatchPorts>(
    () => ({
      create: (sessionId) => window.electronAPI.oriaCore.createSemanticArchive(sessionId),
      commit: (previewToken) => window.electronAPI.oriaCore.commitSemanticArchive(previewToken),
      cancel: (previewToken) => window.electronAPI.oriaCore.cancelSemanticArchive({ previewToken }),
      retain: async (sessionId, retain) =>
        projectOriaCoreSemanticArchiveBatchRecord(
          await window.electronAPI.oriaCore.retainSemanticArchiveSource(sessionId, retain)
        ),
      purge: async (sessionId) => {
        await window.electronAPI.oriaCore.purgeSemanticArchiveSource(sessionId);
      },
      exportMany: (sessionIds) =>
        window.electronAPI.oriaCore.exportArchivedConversations(sessionIds),
      deleteMany: chat.deleteArchivedSessions,
      search: (input) => window.electronAPI.oriaCore.searchSemanticArchives(input),
      refresh: chat.reloadSessions,
    }),
    [chat.deleteArchivedSessions, chat.reloadSessions]
  );
  const semanticArchiveBatchController = useOriaCoreSemanticArchiveBatch(semanticArchiveBatchPorts);
  const { projection } = chat;
  const settings = useAppStore((state) => state.settings);
  const [memoryStarmapOpen, setMemoryStarmapOpen] = useState(false);
  const [memoryStarmapFocusNodeId, setMemoryStarmapFocusNodeId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string } | undefined>).detail;
      startTransition(() => {
        setMemoryStarmapFocusNodeId(typeof detail?.nodeId === 'string' ? detail.nodeId : null);
        setIsSettingsOpen(false);
        setMemoryStarmapOpen(true);
      });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') startTransition(() => setMemoryStarmapOpen(false));
    };
    const navigation = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('[data-shell-sidebar]') &&
        target.closest('button, a') &&
        !target.closest('[data-memory-starmap-trigger]')
      )
        startTransition(() => setMemoryStarmapOpen(false));
    };
    window.addEventListener('oria:open-memory-starmap', open);
    window.addEventListener('keydown', key);
    document.addEventListener('click', navigation, true);
    return () => {
      window.removeEventListener('oria:open-memory-starmap', open);
      window.removeEventListener('keydown', key);
      document.removeEventListener('click', navigation, true);
    };
  }, []);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('oria:memory-starmap-state', { detail: memoryStarmapOpen })
    );
  }, [memoryStarmapOpen]);
  const [inspectedBotSessionId, setInspectedBotSessionId] = useState<string | null>(null);
  const inspectedBotSessionRef = useRef<string | null>(null);
  const preInspectWorkbenchSessionRef = useRef<string | null>(null);
  const butterbarItems = useButterbarItems();
  const runtimeState = projection.status.state;
  const runtimeNeedsRepair = runtimeState === 'invalid' || runtimeState === 'crashed';
  const { isBotsMode, showBotsSurface, modeToggle, botsSurface, switchToBots, openBotTarget } =
    useBotShellMode(settings.language === 'zh' ? 'zh' : 'en', {
      deferToParentSuspense: true,
      runtimeNeedsRepair,
      prerenderBots: isMainWorkspaceWindow(),
      onOpenSettings: () => openSettings(),
      onInspectInWorkbench: (sessionId: string) => {
        if (inspectedBotSessionRef.current === null)
          preInspectWorkbenchSessionRef.current = projection.activeSessionId;
        inspectedBotSessionRef.current = sessionId;
        setInspectedBotSessionId(sessionId);
        selectWorkbenchSession(sessionId);
      },
      userAvatar:
        typeof settings.userAvatar === 'string'
          ? settings.userAvatar
          : JSON.stringify(settings.userAvatar),
      userName: settings.userName,
    });
  const updateSettings = useAppStore((state) => state.updateSettings);
  const [draft, setDraft] = useOriaCoreComposerDraft(projection);
  const [referenceFocus, setReferenceFocus] = useState<{
    sessionId: string;
    row: number;
    nonce: number;
  } | null>(null);
  const newConversationDraft = useOriaCoreNewConversationDraft();
  const newConversationDraftRef = useRef(newConversationDraft);
  newConversationDraftRef.current = newConversationDraft;
  const updateComposerText = useCallback(
    (text: string) => setOriaCoreComposerText(newConversationDraftRef.current, setDraft, text),
    [setDraft]
  );
  useEffect(() => {
    const onStartTask = (event: Event) => {
      const prompt = (event as CustomEvent<{ prompt?: string }>).detail?.prompt?.trim();
      if (prompt) updateComposerText(prompt);
    };
    window.addEventListener('oria:start-task', onStartTask);
    window.addEventListener('oria:diagnose-logs', onStartTask);
    return () => {
      window.removeEventListener('oria:start-task', onStartTask);
      window.removeEventListener('oria:diagnose-logs', onStartTask);
    };
  }, [updateComposerText]);
  const [attachmentConsumeNonce, setAttachmentConsumeNonce] = useState(0);
  const [newConversationStartUncertainty, setNewConversationStartUncertainty] = useState<
    string | null
  >(null);
  const [goalArmingMode, setGoalArmingMode] = useState<'set' | 'draft' | null>(null);
  const goalArmed = goalArmingMode !== null;
  const pendingGoalRef = useRef<PendingConversationGoal | null>(null);
  const [renameState, setRenameState] = useState<{
    sessionId: string;
    currentTitle: string;
  } | null>(null);
  const [pendingMenuDeleteSessionId, setPendingMenuDeleteSessionId] = useState<string | null>(null);
  // 侧边聊天关闭确认门（openSideChat 契约 §2.3）：「不再询问」已勾选则跳过弹窗。
  const [pendingSideChatCloseTabId, setPendingSideChatCloseTabId] = useState<string | null>(null);
  // /side 命令拦截反馈（openSideChat 契约 §1.3）：短暂提示后自动消失。
  const [sideChatCommandNotice, setSideChatCommandNotice] = useState<string | null>(null);
  const { toggleSessionUnread, isUnreadBySessionId } = useOriaCoreUnreadSessions(
    projection.activeSessionId,
    chat.subscribeHostEvents
  );
  const oriaCoreProfiles = useOriaCoreProfiles();
  const sidebarAgentDisplayMode = useSidebarStore((state) => state.agentDisplayMode);
  const sidebarAgentScope = useMemo<SidebarAgentScope>(
    () => (sidebarAgentDisplayMode === 'filter' ? oriaCoreProfiles.scope : { kind: 'all' }),
    [oriaCoreProfiles.scope, sidebarAgentDisplayMode]
  );
  // Keep the gateway's first slots for the session list and active conversation.
  const booting = useContext(WorkspaceBootContext) !== null;
  const warmMentions = !booting || chat.sessionsAreAuthoritative || !!chat.error;
  // Capability-kind destinations → Settings 内嵌页面（overlay 已移除）
  const openSettingsCapability = useCallback((page: CapabilityCenterPage) => {
    startTransition(() => {
      setIsSettingsOpen(true);
      setSettingsSection(settingsCapabilitySection[page]);
    });
  }, []);
  useEffect(() => {
    const onOpenSettingsEvent = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          view?: string;
          connectorId?: string;
          profile?: string | null;
        }>
      ).detail;
      const view = detail?.view || undefined;
      const connector = view === 'mcp' && detail.connectorId;
      if (!connector) clearPendingConnectorInspect();
      startTransition(() => {
        setConnectorProfile(view === 'mcp' ? detail.profile : undefined);
        setIsSettingsOpen(true);
        if (view && view in settingsCapabilitySection) {
          setSettingsSection(settingsCapabilitySection[view as CapabilityCenterPage]);
        } else {
          setSettingsSection(view as SettingsSection | undefined);
        }
      });
    };
    window.addEventListener('oria:open-settings', onOpenSettingsEvent);
    window.dispatchEvent(new CustomEvent('oria:settings-navigation-ready'));
    return () => window.removeEventListener('oria:open-settings', onOpenSettingsEvent);
  }, []);
  const composerCatalog = useOriaCoreComposerCatalog();
  const listComposerWorkspaceFiles = useCallback(
    (prefix: string) => {
      const sessionId = projection.activeSessionId;
      if (!sessionId) return Promise.resolve([]);
      return composerCatalog.listWorkspaceFiles(sessionId, prefix);
    },
    [composerCatalog, projection.activeSessionId]
  );
  // Workspace root listing feeding the @-mention file section; refreshed per
  // active session and capped by the mention builder.
  const listWorkspaceFiles = composerCatalog.listWorkspaceFiles;
  const [mentionWorkspaceFiles, setMentionWorkspaceFiles] = useState<ComposerWorkspaceFileItem[]>(
    []
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  // A Bot card can target a different profile from the Workbench composer.
  // An explicit null means the default profile. Ordinary navigation follows
  // the composer again, including after closing before a lazy drawer loads.
  const [connectorProfile, setConnectorProfile] = useState<string | null>();
  useEffect(() => {
    if (isSettingsOpen && settingsSection === 'mcp') return;
    clearPendingConnectorInspect();
    setConnectorProfile(undefined);
  }, [isSettingsOpen, settingsSection]);
  useEffect(() => {
    const openDictation = () => {
      startTransition(() => {
        setModelCenterFocusedProvider(null);
        setSettingsSection('voice-dictation');
        setIsSettingsOpen(true);
      });
    };
    window.addEventListener(OPEN_VOICE_DICTATION_SETTINGS, openDictation);
    return () => window.removeEventListener(OPEN_VOICE_DICTATION_SETTINGS, openDictation);
    // The setter is stable and declared below the session projection it needs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [composerHeight, setComposerHeight] = useState(INITIAL_COMPOSER_HEIGHT);
  const projectsController = useOriaCoreProjects({ reportError: chat.reportError });
  const projectTerminalWorkspace = projectsController.projectTerminalTarget
    ? oriaCoreProjectTerminalWorkspace(projectsController.projectTerminalTarget)
    : null;
  const workspacePanelKey = projectTerminalWorkspace?.key ?? projection.activeSessionId;
  const {
    isRightPanelOpen,
    setIsRightPanelOpen: setRightPanelOpen,
    isRightPanelFullWidth: fullWidthRequested,
    closeRightPanel,
    toggleRightPanelFullWidth,
    handleToggleWorkspace: toggleWorkspace,
    openRightPanelForSession: openSessionRightPanel,
  } = useOriaCoreSessionRightPanel(workspacePanelKey);
  const [isRunLogOpen, setIsRunLogOpen] = useState(false);
  const [isOverviewDocked, setIsOverviewDocked] = useState(false);
  const [isBottomWorkspaceVisible, setIsBottomWorkspaceVisible] = useState(false);
  // T-7 fork 对话框状态
  const [showForkDialog, setShowForkDialog] = useState(false);
  const [forkToast, setForkToast] = useState<{ message: string; type: 'success' | 'error' } | null>(
    null
  );
  const layout = useShellLayoutController({
    sessionKey: workspacePanelKey,
    enabled: projection.status.state === 'ready' && !isBotsMode,
    defaultSidebarOpen: true,
    isRightPanelOpen,
    isProgressDockOpen: false,
    isBottomWorkspaceVisible,
    onCloseRightSurface: closeRightPanel,
    onCloseBottomSurface: () => setIsBottomWorkspaceVisible(false),
  });
  const { makeRoomForRightPanel } = layout;
  const setIsRightPanelOpen = useCallback(
    (open: SetStateAction<boolean>) =>
      startTransition(() => {
        if (open === true) makeRoomForRightPanel();
        setRightPanelOpen(open);
      }),
    [makeRoomForRightPanel, setRightPanelOpen]
  );
  const handleToggleWorkspace = useCallback(
    () => startTransition(toggleWorkspace),
    [toggleWorkspace]
  );
  const openRightPanelForSession = useCallback(
    (key: string) =>
      startTransition(() => {
        makeRoomForRightPanel();
        openSessionRightPanel(key);
      }),
    [makeRoomForRightPanel, openSessionRightPanel]
  );

  useEffect(() => scheduleOriaAppWarmup(), []);
  // Legacy shell's sidebar help entry opens the About settings section; mirror
  // it so the reused CodexSidebar help affordance has a working destination.
  const handleOpenHelp = useCallback(() => {
    startTransition(() => {
      setSettingsSection('about');
      setIsSettingsOpen(true);
    });
  }, []);
  const {
    sessions,
    workbenchSessions,
    archivedSessions,
    semanticArchiveOperation,
    activeSession,
    managedWorktrees,
  } = useOriaCoreShellSessions(
    chat,
    projectsController,
    oriaCoreProfiles,
    inspectedBotSessionId,
    settings
  );
  const canShowWorkspace =
    layout.rightPanelFits !== false && Boolean(activeSession || projectTerminalWorkspace);
  const isRightSurfaceExpanded =
    canShowWorkspace &&
    !isBotsMode &&
    !memoryStarmapOpen &&
    isRightPanelOpen &&
    layout.rightSurface.isExpanded;
  const isRightPanelFullWidth = fullWidthRequested && isRightSurfaceExpanded;
  const prefetchRecentHistory = useEffectEvent(async (signal: AbortSignal) => {
    const recent = workbenchSessions
      .filter((session) => session.id !== projection.activeSessionId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, 20);
    const batchSize = 4;
    for (let index = 0; index < recent.length && !signal.aborted; index += batchSize) {
      await Promise.all(
        recent.slice(index, index + batchSize).map(({ id }) => chat.prefetchSessionHistory(id))
      );
    }
  });
  const canPrefetchRecentHistory =
    projection.status.state === 'ready' &&
    chat.sessionsAreAuthoritative &&
    workbenchSessions.length > 0;
  useEffect(() => {
    if (canPrefetchRecentHistory) {
      return scheduleRecentSessionHistoryWarmup(prefetchRecentHistory);
    }
  }, [canPrefetchRecentHistory]);

  const activeNewConversationDraft = newConversationDraft.draft;
  const {
    modelCenterProfile,
    setModelCenterProfile,
    modelCenterFocusedProvider,
    setModelCenterFocusedProvider,
    oriaCoreModelController,
    composerProfile,
    composerSessionId,
    composerModelController,
    draftModelOverride,
    lifecycleProfiles,
    composerCatalogRef,
    composerIdentity,
    composerModelOption,
    composerCapabilityAuthorityKey,
    setComposerCapabilityState,
    composerCapabilitySelection,
    composerCapabilityAuthorityRef,
  } = useOriaCoreShellModelSelection(
    activeSession,
    isSettingsOpen,
    activeNewConversationDraft,
    newConversationDraftRef,
    oriaCoreProfiles,
    Boolean(activeSession && chat.ownedSessionId !== activeSession.id)
  );
  const capabilityHubs = useOriaCoreCapabilityHubs({
    warmWorkspace: isMainWorkspaceWindow() && warmMentions,
    warmMentions,
    mcpProfile: composerProfile,
  });
  const { refreshCronJobs, openCronJobDetail, pauseCronJob, resumeCronJob } = capabilityHubs;
  const cronJobs = capabilityHubs.lists.cron;
  useEffect(() => {
    refreshCronJobs();
  }, [refreshCronJobs]);
  const sidebarAutomations = useMemo(
    () => (cronJobs ?? []).flatMap((job) => projectOriaCoreCronSidebarAutomation(job) ?? []),
    [cronJobs]
  );
  const selectSidebarAutomation = useCallback(
    (automationId: string) => {
      openSettingsCapability('automations');
      openCronJobDetail(automationId);
    },
    [openSettingsCapability, openCronJobDetail]
  );
  const toggleSidebarAutomation = useCallback(
    (automationId: string) => {
      const automation = sidebarAutomations.find((candidate) => candidate.id === automationId);
      if (!automation) return;
      if (automation.toggleAction === 'pause') {
        pauseCronJob(automationId);
      } else {
        resumeCronJob(automationId);
      }
    },
    [pauseCronJob, resumeCronJob, sidebarAutomations]
  );
  const profileHandoffActiveSession: OriaCoreProfileHandoffForegroundSession | null =
    activeSession?.storedSessionId
      ? {
          sessionId: activeSession.id,
          profile: activeSession.oriaCoreProfile ?? null,
          storedSessionId: activeSession.storedSessionId,
        }
      : null;
  const [profileHandoffSelectionIntent, setProfileHandoffSelectionIntent] =
    useState<OriaCoreProfileHandoffSelectionIntent>({ generation: 0, session: null });
  const markProfileHandoffSelectionIntent = useCallback(
    (sessionId: string | null) => {
      const selected = sessionId
        ? sessions.find((session) => session.id === sessionId && session.storedSessionId)
        : undefined;
      setProfileHandoffSelectionIntent((current) => ({
        generation: current.generation + 1,
        session:
          selected && selected.storedSessionId
            ? {
                sessionId: selected.id,
                profile: selected.oriaCoreProfile ?? null,
                storedSessionId: selected.storedSessionId,
              }
            : null,
      }));
    },
    [sessions]
  );
  const handoffPorts = useMemo(
    () => ({
      refreshSessions: chat.refreshProfileHandoffSessions,
      activateSession: chat.activateSession,
      reportError: chat.reportError,
    }),
    [chat.activateSession, chat.refreshProfileHandoffSessions, chat.reportError]
  );
  const profileHandoff = useOriaCoreProfileHandoff(
    handoffPorts,
    profileHandoffActiveSession,
    profileHandoffSelectionIntent
  );
  const turnQueueTargets = useMemo(
    () =>
      projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        projection.sessions
      ),
    [chat.sessionsAreAuthoritative, projection.sessions]
  );
  const eligibleTurnQueueTargets = useMemo(
    () =>
      selectOriaCoreTurnQueueTargets(
        projection.activeSessionId,
        chat.queueOwner,
        chat.provisionalSessionId,
        turnQueueTargets
      ),
    [chat.provisionalSessionId, chat.queueOwner, projection.activeSessionId, turnQueueTargets]
  );
  const turnQueue = useOriaCoreTurnQueue(
    eligibleTurnQueueTargets.activeTarget?.sessionId ?? null,
    eligibleTurnQueueTargets.activeTarget?.profile ?? null,
    chat.reportError,
    eligibleTurnQueueTargets.navigationTargets
  );
  const goalController = useOriaCoreGoal(chat.ownedSessionId, chat.reportError);
  const permissionMode = useOriaCorePermissionMode(chat.ownedSessionId, chat.reportError, {
    runMode: settings.runMode,
    turnRunning: projection.activeTurnStatus === 'running',
    draftId: activeNewConversationDraft?.draftId,
  });
  const handleSetPermissionMode = permissionMode.setMode;
  const refreshMode = permissionMode.refresh;
  useEffect(() => {
    const pendingGoal = pendingGoalRef.current;
    if (
      !pendingGoal ||
      !chat.ownedSessionId ||
      chat.ownedSessionId !== projection.activeSessionId ||
      chat.ownedSessionId !== pendingGoal.sessionId
    )
      return;
    pendingGoalRef.current = null;
    void goalController.set(pendingGoal.objective);
  }, [chat.ownedSessionId, projection.activeSessionId, goalController]);
  const subscribeHostEvents = chat.subscribeHostEvents;
  const reportQueueEvent = turnQueue.reportEvent;
  useEffect(
    () => subscribeHostEvents((event) => void reportQueueEvent(event)),
    [reportQueueEvent, subscribeHostEvents]
  );
  const queuedTurns = useMemo(
    () =>
      turnQueue.snapshot?.items.map((item) => ({
        id: item.queueItemId,
        content: item.text,
        attachmentPaths: [],
      })) ?? [],
    [turnQueue.snapshot]
  );
  const queuedTurnCountBySessionId = useMemo(
    () =>
      Object.fromEntries(
        turnQueue.snapshots.map(({ target, snapshot }) => [target.sessionId, snapshot.items.length])
      ),
    [turnQueue.snapshots]
  );
  const pausedTurnQueueBySessionId = useMemo(
    () =>
      Object.fromEntries(
        turnQueue.snapshots
          .filter(({ snapshot }) => snapshot.state !== 'active')
          .map(({ target }) => [target.sessionId, true])
      ),
    [turnQueue.snapshots]
  );
  const { desktop, workspacePanel, revealSessionWorkspace } = useOriaCoreShellWorkspace({
    allowBrowserAssistance: !activeNewConversationDraft && !isSettingsOpen,
    sessions,
    chat,
    layout,
    openRightPanelForSession,
    projectsController,
    projectTerminalWorkspace,
    activeSession,
    sidebarAutomations,
    closeRightPanel,
    setPendingSideChatCloseTabId,
    settings,
    isRightPanelOpen: isRightSurfaceExpanded,
    setIsRightPanelOpen,
  });
  const {
    workspaceTabs,
    dirtyFileTabIds,
    fileCloseConfirmation,
    workspaceActiveTabId,
    workspaceSessionId,
    workspaceChangedFileCount,
    workspaceMutationVersion,
    reportWorkspaceChangesCount,
    headerWorkspaceTabStripAddMenu,
    workspaceSessionArtifacts,
    summaryBrowserTabs,
    desktopCloseTab,
    desktopUpdateTabState,
    closeWorkspaceTab,
    closeOtherWorkspaceTabs,
    closeWorkspaceTabsToRight,
    renameWorkspaceTab,
    terminalSessions,
    summaryProcesses,
    runningProcesses,
    openWorkspaceProcess,
  } = workspacePanel;
  useEffect(() => {
    const sessionId = chat.ownedSessionId;
    setMentionWorkspaceFiles([]);
    if (!sessionId) return;
    let cancelled = false;
    void listWorkspaceFiles(sessionId, '').then(
      (rows) => {
        if (!cancelled) setMentionWorkspaceFiles(rows);
      },
      () => {
        /* Keep the composer usable when a workspace read fails. */
      }
    );
    return () => {
      cancelled = true;
    };
  }, [
    listWorkspaceFiles,
    chat.ownedSessionId,
    activeSession?.workspaceRoot,
    workspaceMutationVersion,
  ]);
  const { activateWorkspaceTab, openSidePanelTab } = useOriaCoreWorkspaceTabNavigation(
    activeSession,
    projectsController,
    openRightPanelForSession,
    revealSessionWorkspace,
    desktop,
    workspacePanel
  );
  const navigation = useNavigationHistory(projection.activeSessionId ?? null);
  const { hidePreview } = desktop;
  const {
    sideChat,
    activeWorkspaceView,
    oriaCoreRightWidth,
    oriaCoreRightMaxWidth,
    updateOriaCoreRightWidth,
    resetOriaCoreRightWidth,
  } = useOriaCoreWorkspaceChrome(
    activeSession,
    settings,
    projectsController,
    projectTerminalWorkspace,
    desktop,
    layout,
    isBotsMode,
    workspacePanel
  );
  const {
    taskStatusBySessionId,
    subagentSummaryBySessionId,
    activeApprovals,
    activity,
    activeToolCall,
    activityMessages,
    sessionRadarEvents,
    draftSubmissionMessages,
    showingDraftSubmission,
    turnOutcomeIndex,
    activityStatus,
    isResponding,
    recoveredApprovals,
    inlineApprovalPlacements,
  } = useOriaCoreShellActivity(projection, activeSession, activeNewConversationDraft);
  const planSteps = useMemo(() => {
    let steps: readonly WorkbenchStep[] = [];
    for (const message of activityMessages) {
      if (message.role === 'user') continue;
      steps = resolveWorkbenchSteps(message.planSteps ?? steps, message.runBlocks ?? []);
      if (message.toolCall) {
        const { toolName, status, input, result, error } = message.toolCall;
        steps = resolveWorkbenchSteps(steps, [
          { id: message.id, kind: 'tool', title: toolName, toolName, status, input, result, error },
        ]);
      }
    }
    if (isResponding) steps = resolveWorkbenchSteps(steps, activity.runBlocks);
    return [...steps];
  }, [activityMessages, activity.runBlocks, isResponding]);
  const { projects } = projectsController;
  const activeOriaCoreSession =
    projection.sessions.find((session) => session.sessionId === projection.activeSessionId) ??
    projection.archivedSessions?.find(
      (session) => session.sessionId === projection.activeSessionId
    ) ??
    null;
  const composerIdentityProjection = resolveOriaCoreComposerIdentity({
    session: activeNewConversationDraft ? null : (activeOriaCoreSession ?? null),
    projects,
    hasCommittedMessages: Boolean(activeSession?.messages.length),
    hasHandoffContext: Boolean(activeSession?.handoffContext),
    selectedWorkspace: activeNewConversationDraft?.project,
    selectedProfile: activeNewConversationDraft?.profile,
  });
  // A local `/profile` slash command on a new-conversation draft advertises the
  // profile that the first message will create the conversation in.
  const profileContextChips = useMemo<ComposerContextChip[]>(() => {
    if (!activeNewConversationDraft?.profileCommanded) return [];
    return [
      {
        id: 'oria-core-new-conversation-profile',
        kind: 'context',
        label: settings.language === 'zh' ? '配置' : 'Profile',
        title:
          activeNewConversationDraft.profile ?? (settings.language === 'zh' ? '默认' : 'Default'),
        subtitle:
          settings.language === 'zh'
            ? '首条消息将由此配置创建新对话'
            : 'The first message will create a conversation in this Profile',
        canRemove: false,
      },
    ];
  }, [activeNewConversationDraft, settings.language]);
  const handoffAttachmentContextChips = useMemo<ComposerContextChip[]>(
    () =>
      (activeSession?.handoffContext?.attachments ?? []).map((attachment) => ({
        id: `oria-core-attachment-${attachment.id}`,
        kind: 'assets',
        label: settings.language === 'zh' ? '附件' : 'Attachment',
        title: attachment.filename,
        detail: attachment.filename,
        canRemove: false,
        contributesToSubmission: false,
      })),
    [activeSession?.handoffContext?.attachments, settings.language]
  );
  // 浏览器证据 chip 状态（R3 镜像自 chat-shell useComposerBridge add/remove/update，
  // 2026-08-27：工厂与注记工具 R1 复用 ChatShell.utils，不重写；差异仅两处——
  // 无 legacy ownerSessionId 守卫（本右栏按 session key 重挂载，迟到回调随卸载销毁）、
  // 会话切换即清空（useEffect 依赖 activeSessionId）。上限 6 条、最新在前逐字对齐。
  const [browserEvidenceChips, setBrowserEvidenceChips] = useState<BrowserEvidenceComposerItem[]>(
    []
  );
  const addOriaCoreBrowserEvidence = useCallback(
    (summary: string, attachmentPaths?: string[], thumbnailUrl?: string) => {
      setBrowserEvidenceChips((current) =>
        [createBrowserEvidenceChip(summary, attachmentPaths, thumbnailUrl), ...current].slice(0, 6)
      );
    },
    []
  );
  const removeOriaCoreBrowserEvidenceChip = useCallback((id: string) => {
    setBrowserEvidenceChips((current) => current.filter((chip) => chip.id !== id));
  }, []);
  const updateOriaCoreBrowserEvidenceChip = useCallback((id: string, note: string) => {
    setBrowserEvidenceChips((current) =>
      current.map((chip) => {
        if (chip.id !== id) return chip;
        const summary = withBrowserEvidenceNote(chip.summary, note);
        return { ...chip, note, summary, detail: summary.split(/\r?\n/).slice(1).join('\n') };
      })
    );
  }, []);
  useEffect(() => {
    setBrowserEvidenceChips([]);
  }, [projection.activeSessionId]);
  const composerWorkspaceOptions = projectOriaCoreComposerWorkspaces(projects);
  const composerAgentOptions = projectOriaCoreComposerAgents(
    oriaCoreProfiles.profiles,
    settings.language === 'zh' ? '默认' : 'Default'
  );
  const mentionItems = useMemo(() => {
    const oriaCoreItems = buildOriaCoreComposerMentions(
      {
        agents: composerAgentOptions,
        apps: capabilityHubs.lists.mcp?.servers ?? [],
        files: mentionWorkspaceFiles,
        threads: workbenchSessions.flatMap((session) =>
          session.storedSessionId
            ? [
                {
                  id: session.id,
                  title: session.title,
                  reference: `@session:${session.oriaCoreProfile ?? 'default'}/${session.storedSessionId}`,
                },
              ]
            : []
        ),
      },
      settings.language === 'zh' ? 'zh' : 'en'
    );
    return [...oriaCoreItems, ...buildComposerMentionItems(settings.language)];
  }, [
    capabilityHubs.lists.mcp,
    composerAgentOptions,
    mentionWorkspaceFiles,
    workbenchSessions,
    settings.language,
  ]);
  const activeProject = projects.find(
    (project) => project.id === projectsController.selectedProjectId
  );
  const agentWorkspace = useOriaCoreSidebarWorkspace(
    workbenchSessions,
    projects,
    sidebarAgentScope,
    inspectedBotSessionId,
    chat.profileHandoffWorkflows
  );
  const isSidebarExpandedForLayout = layout.isSidebarOpen && layout.sidebarSurface.isExpanded;
  const openRunningProcesses = () => {
    const process = runningProcesses[0];
    if (process) {
      revealSessionWorkspace();
      openWorkspaceProcess(process.id);
    }
  };
  const chatSearchOpen = useSidebarStore((state) => state.chatSearchOpen);
  const setChatSearchOpen = useSidebarStore((state) => state.setChatSearchOpen);
  const toggleCommandPalette = useCallback(() => {
    setChatSearchOpen(!useSidebarStore.getState().chatSearchOpen);
  }, [setChatSearchOpen]);
  // Keep the default palette chords available while the palette input has focus.
  // The window-level shortcut honors the document listener's preventDefault().
  useEffect(() => {
    if (isBotsMode) return undefined;
    if (typeof document === 'undefined') return undefined;
    const toggleChatSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      if (useKeybindingStore.getState().overrides['toggle-command-palette']) return;
      const key = event.key.toLowerCase();
      const isCommandMenuKey = (key === 'k' && !event.shiftKey) || (key === 'p' && event.shiftKey);
      if (!isCommandMenuKey) return;
      event.preventDefault();
      toggleCommandPalette();
    };
    document.addEventListener('keydown', toggleChatSearch);
    return () => document.removeEventListener('keydown', toggleChatSearch);
  }, [isBotsMode, toggleCommandPalette]);
  useLayoutEffect(() => {
    if (!isRightSurfaceExpanded) void hidePreview();
  }, [hidePreview, isRightSurfaceExpanded]);
  useEffect(() => {
    setIsRunLogOpen(false);
  }, [projection.activeSessionId]);
  const openSettings = (section?: SettingsSection) => {
    startTransition(() => {
      if (section !== 'models') setModelCenterFocusedProvider(null);
      setSettingsSection(section);
      setIsSettingsOpen(true);
    });
  };
  const openModelSettings = (input: { profile: string | null; provider: string | null }) => {
    setModelCenterProfile(input.profile);
    setModelCenterFocusedProvider(input.provider);
    openSettings('models');
  };
  const {
    abandonNewConversationDraft,
    startNewConversationDraft,
    removedProjectNamesRef,
    addProjectAndStartDraft,
    cancelNewConversationDraft,
    handleChatSearchSelect: selectWorkbenchSession,
    handleChatSearchStopTask,
    send,
  } = useOriaCoreComposerSubmit({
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
    draftPermissionMode: permissionMode.state
      ? {
          modeId: permissionMode.state.currentModeId,
          executionPolicy: permissionMode.state.executionPolicy,
        }
      : undefined,
    composerModelOption,
    composerCatalogRef,
    composerCapabilityAuthorityRef,
    composerIdentity,
    composerModelController,
  });
  const restoreWorkbenchAfterInspection = useEffectEvent(
    (restoreSessionId: string | null, inspectedSessionId: string) => {
      if (
        restoreSessionId !== null &&
        restoreSessionId !== inspectedSessionId &&
        projection.sessions.some((session) => session.sessionId === restoreSessionId) &&
        !botOwnedSessionIds(projection.sessions).has(restoreSessionId)
      ) {
        selectWorkbenchSession(restoreSessionId);
      } else {
        markProfileHandoffSelectionIntent(null);
        chat.enterNewConversationDraft();
      }
    }
  );
  const previousWorkbenchNavigation = useRef({ isBotsMode, sessionId: projection.activeSessionId });
  useLayoutEffect(() => {
    const previous = previousWorkbenchNavigation.current;
    const activeSessionId = projection.activeSessionId;
    previousWorkbenchNavigation.current = { isBotsMode, sessionId: activeSessionId };
    const inspectedSessionId = inspectedBotSessionRef.current;
    if (inspectedSessionId === null) return;

    const returningToBots = isBotsMode && !previous.isBotsMode;
    // Inspect can open Workbench before the new active session is projected.
    const navigatedInWorkbench =
      !previous.isBotsMode &&
      activeSessionId !== previous.sessionId &&
      activeSessionId !== inspectedSessionId;
    if (!returningToBots && !navigatedInWorkbench) return;

    const restoreSessionId = preInspectWorkbenchSessionRef.current;
    inspectedBotSessionRef.current = null;
    preInspectWorkbenchSessionRef.current = null;
    setInspectedBotSessionId(null);
    if (returningToBots && !navigatedInWorkbench)
      restoreWorkbenchAfterInspection(restoreSessionId, inspectedSessionId);
  }, [isBotsMode, projection.activeSessionId]);
  const handleNewChat = () => startNewConversationDraft({ origin: 'global' });
  const navigateHistory = (target: string | null | undefined) => {
    if (target) selectWorkbenchSession(target, { discardComposer: true });
  };
  const goBack = () => navigateHistory(navigation.goBack());
  const goForward = () => navigateHistory(navigation.goForward());
  const handleOpenSettings = () => openSettings();
  useMenuRequestEvents({
    onOpenFolder: () => void projectsController.addPath(),
    onOpenUpdates: () => openSettings('about'),
    onOpenSettings: handleOpenSettings,
    onNewChat: handleNewChat,
    onToggleSidebar: layout.handleToggleSidebar,
    onCommandPalette: toggleCommandPalette,
  });
  useActionShortcuts(
    isBotsMode
      ? []
      : [
          { actionId: 'new-chat', handler: handleNewChat },
          { actionId: 'open-settings', handler: handleOpenSettings },
          { actionId: 'toggle-sidebar', handler: layout.handleToggleSidebar },
          { actionId: 'toggle-command-palette', handler: toggleCommandPalette },
          { actionId: 'toggle-side-panel', handler: () => handleToggleWorkspace() },
          { actionId: 'open-review-tab', handler: () => openSidePanelTab('changes') },
          { actionId: 'open-terminal-tab', handler: () => openSidePanelTab('terminal') },
          { actionId: 'open-browser-tab', handler: () => openSidePanelTab('browser') },
          { actionId: 'open-files-tab', handler: () => openSidePanelTab('files') },
          { actionId: 'open-side-chat', handler: () => openSidePanelTab('side-chat') },
          { actionId: 'go-back', handler: goBack },
          { actionId: 'go-forward', handler: goForward },
        ]
  );
  const openOriaCoreWorkspaceTarget = (target: WorkspaceTarget) =>
    openWorkspaceTarget(target, desktop, revealSessionWorkspace, activity.events);

  const composerText = activeNewConversationDraft?.text ?? draft;
  // A blank shell is an intentional cold-start state, not a model failure. It submits
  // through create-then-submit, so readiness follows the Oria Core runtime instead of
  // requiring an already-selected session.
  const composerAgentStatus =
    projection.status.state === 'ready'
      ? ('configured' as const)
      : projection.status.state === 'crashed' || projection.status.state === 'invalid'
        ? ('error' as const)
        : ('preview' as const);
  const composerAgentStatusReason =
    projection.status.state === 'crashed' || projection.status.state === 'invalid'
      ? (projection.status.failure?.message ?? `Oria Core runtime ${projection.status.state}`)
      : undefined;
  const isLocalProfileCommand = parseOriaCoreProfileCommand(composerText) !== null;
  const {
    copyConversation,
    copyWorkingDirectory,
    copySessionAsMarkdown,
    threadHeaderActions,
    historyOverlay,
    worktreeMergeToast,
    openThreadHistory,
    handleReassignSessionWorkspace,
    isMac,
    threadTitleMenuGroups,
  } = useOriaCoreThreadHeader({
    chat,
    projection,
    sessions,
    activeSession,
    activeNewConversationDraft,
    settings,
    onViewRunLog: () => setIsRunLogOpen(true),
    isRightPanelOpen: isRightSurfaceExpanded,
    isRightPanelFullWidth,
    toggleRightPanelFullWidth,
    handleToggleWorkspace,
    setShowForkDialog,
    projectsController,
    projects,
    taskStatusBySessionId,
    setRenameState,
    setPendingMenuDeleteSessionId,
    managedWorktrees,
    openSettingsCapability,
    startNewConversationDraft,
    openSidePanelTab,
  });
  // Keep the same keyed overlay under the same root element through gateway
  // maintenance/backoff transitions, preserving the section and unsaved drafts.
  const refreshComposerModels = composerModelController.refresh;
  useEffect(() => {
    if (!isSettingsOpen) return;
    const closeSettings = () => {
      setIsSettingsOpen(false);
      void refreshComposerModels();
    };
    window.addEventListener('oria:close-settings', closeSettings);
    return () => window.removeEventListener('oria:close-settings', closeSettings);
  }, [isSettingsOpen, refreshComposerModels]);

  const settingsPartner =
    isSettingsOpen && settingsSection === 'mcp' && connectorProfile !== undefined
      ? connectorProfile
      : composerProfile;
  const canUseComposer =
    !isBotsMode &&
    !memoryStarmapOpen &&
    settingsPartner === composerProfile &&
    (activeNewConversationDraft || (activeSession && chat.ownedSessionId === activeSession.id));
  const browserSession =
    !isBotsMode &&
    !memoryStarmapOpen &&
    !activeNewConversationDraft &&
    layout.rightPanelFits !== false &&
    activeSession?.id === chat.ownedSessionId &&
    activeSession?.id === projection.activeSessionId
      ? projection.activeSessionId
      : null;
  const [sitePreview, setSitePreview] = useState<string>();
  const browserSessionRef = useRef(browserSession);
  browserSessionRef.current = browserSession;
  const connectorBrowser: ConnectorBrowserActions = {
    open: window.electronAPI?.browserView
      ? async (service) => {
          const home = connectorWebsite(service);
          if (!home || browserSessionRef.current !== browserSession)
            throw new Error('Workspace unavailable');
          if (!browserSession) {
            setSitePreview(home);
            setIsSettingsOpen(false);
            return;
          }
          await desktop.openPreview(home);
          if (browserSessionRef.current !== browserSession) throw new Error('Workspace changed');
          revealSessionWorkspace();
          setIsSettingsOpen(false);
        }
      : undefined,
    prepare:
      canUseComposer && !composerText && !goalArmed
        ? (text) => {
            updateComposerText(text);
            setIsSettingsOpen(false);
          }
        : undefined,
  };
  const settingsOverlay = renderOriaCoreSettingsOverlay({
    isSettingsOpen,
    settings,
    setIsSettingsOpen,
    composerModelController,
    updateSettings,
    openSettingsCapability,
    projectsController,
    capabilityHubs,
    settingsSection,
    projection,
    oriaCoreModelController,
    lifecycleProfiles,
    modelCenterProfile,
    modelCenterFocusedProvider,
    archivedSessions,
    chat,
    semanticArchiveOperation,
    markProfileHandoffSelectionIntent,
    semanticArchiveBatchController,
    onOpenArtifact: (artifactId) => {
      setIsSettingsOpen(false);
      desktop.openArtifactPreview(artifactId);
    },
  });
  // AppBootSplash owns cold startup. After it reveals or is bypassed, keep
  // the workspace mounted through transient runtime states; the composer
  // stays disabled until ready and the header tracks live gateway status.

  const openSubagentsPanel = (agentId: string) => {
    revealSessionWorkspace();
    desktop.ensureExplorerTab('timeline', {
      selectedEventKey: `item:subagent:${agentId}`,
      focusRequest: Date.now(),
    });
  };

  // Codex「+ 菜单 / 空态页动作」（ta/Si/Bi 镜像）：打开一个新侧边 tab。行为与快捷键
  // 共用 openSidePanelTab（见其注释：side-chat 已实施 / 详情 mcp-apps 不实施）。
  const openNewTab = (kind: OriaCoreSidePanelAddKind) => {
    openSidePanelTab(kind);
  };

  const [missionOpen, setMissionOpen] = useState(false);
  const [missionFocus, setMissionFocus] = useState<{ id: string }>();
  const missionState = useMissionControlState({
    latestOutcome: turnOutcomeIndex.latest,
    onOpenOutput: async (kind, value) => {
      if (!projection.activeSessionId || workspaceSessionId !== projection.activeSessionId)
        throw new Error('Companion delivery session changed');
      revealSessionWorkspace();
      if (kind === 'registry') {
        if (
          !workspaceSessionArtifacts.some(
            (record) => record.id === value && record.sessionId === workspaceSessionId
          )
        )
          throw new Error('Companion delivery preview is no longer available');
        desktop.openArtifactPreview(value);
      } else {
        await desktop.openPreview(value);
      }
    },
    sessionId: projection.activeSessionId ?? undefined,
    activity: projection.subagentActivity,
    approvals: activeApprovals,
    worktrees: workbenchSessions.filter((session) => Boolean(session.worktreeBindingId)),
    taskStatuses: taskStatusBySessionId,
    drawerOpen: missionOpen,
    onApproval: chat.respondApprovalChecked,
    onInspectTask: (id) => {
      setMissionFocus({ id: `kanban:${id}` });
      setMissionOpen(true);
    },
    onInspectAgent: openSubagentsPanel,
    onInspectSession: (id, approvalId) => {
      if (id) {
        selectWorkbenchSession(id, { discardComposer: true });
      } else {
        const exact = approvalId
          ? Array.from(document.querySelectorAll('[data-oria-core-approval-card]')).find(
              (element) => element.getAttribute('data-oria-core-approval-card') === approvalId
            )
          : undefined;
        const target =
          exact ??
          document.querySelector(
            '[data-workbench-pending-decision], [data-oria-core-prompt-rail], [data-oria-core-recovered-approvals]'
          );
        target?.scrollIntoView({ block: 'nearest' });
      }
    },
    pendingPrompt: projection.pendingPrompt,
    language: settings.language === 'zh' ? 'zh' : 'en',
  });

  const engineState = projection.status.state;
  useCompanionBridge(
    missionState,
    settings.closeToCompanion === true,
    settings.reduceMotion,
    engineState === 'crashed' || engineState === 'invalid'
      ? 'error'
      : engineState === 'restarting'
        ? 'starting'
        : engineState === 'stopping'
          ? 'stopped'
          : engineState,
    openBotTarget
  );

  const configuringConversation = Boolean(activeNewConversationDraft || !activeSession);
  const armComposerGoal = () => setGoalArmingMode(composerText.trim() ? 'draft' : 'set');

  const [hygieneOpen, setHygieneOpen] = useState(false);
  const [coolingAssets, setCoolingAssets] = useState<ContextCoolingAsset[]>([]);
  const [coolingPoolUnavailable, setCoolingPoolUnavailable] = useState(false);
  const [prefetchedPaths, setPrefetchedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const runtimeReady = projection.status.state === 'ready';
  const activeWorkspaceKey = activeProject?.id ?? '';
  useEffect(() => {
    setPrefetchedPaths(new Set());
  }, [activeWorkspaceKey]);
  useEffect(() => {
    if (!composerText.includes('@') || mentionItems.length === 0) return;
    const mentionLookup = new Map<string, string>();
    for (const item of mentionItems) {
      if (item.category !== 'file') continue;
      if (item.label) mentionLookup.set(item.label, item.description || item.label);
      if (item.description) mentionLookup.set(item.description, item.description);
    }
    const candidates: Array<{ label: string; targetPath: string }> = [];
    const tokenRe = /@([^\s@,;:!?()[\]{}"'`]+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(composerText)) !== null && candidates.length < 6) {
      const token = match[1];
      const resolved = mentionLookup.get(token);
      if (resolved && !prefetchedPaths.has(token)) {
        candidates.push({ label: token, targetPath: resolved });
      }
    }
    if (candidates.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const prefetchApi = window.electronAPI?.filesystem;
      void Promise.all(
        candidates.map(async ({ label, targetPath }) => {
          try {
            const result = await prefetchApi?.readFile?.(targetPath);
            return result?.success ? label : null;
          } catch {
            return null;
          }
        })
      ).then((warmed) => {
        if (cancelled || !warmed.some((label) => label !== null)) return;
        setPrefetchedPaths((prev) => {
          const next = new Set(prev);
          for (const label of warmed) {
            if (label !== null) next.add(label);
          }
          while (next.size > 12) {
            const oldest = next.values().next().value;
            if (!oldest) break;
            next.delete(oldest);
          }
          return next;
        });
      });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [composerText, mentionItems, prefetchedPaths]);
  useEffect(() => {
    if (!runtimeReady) return;
    const request = window.electronAPI?.contextEngine?.getCoolingPool?.();
    if (!request) return;
    let expired = false;
    const unavailable = () => {
      if (!expired) setCoolingPoolUnavailable(true);
    };
    void request.then((response) => {
      if (expired) return;
      if (response.ok) {
        setCoolingAssets(response.result);
        setCoolingPoolUnavailable(false);
      } else {
        unavailable();
      }
    }, unavailable);
    return () => {
      expired = true;
    };
  }, [runtimeReady, hygieneOpen]);

  const harnessProgress = useHarnessProgress(
    activeNewConversationDraft ? null : (activeSession?.id ?? null)
  );

  const mainSurface = renderOriaCoreConversationSurface({
    workbenchActive: !isBotsMode,
    welcomeAvailable:
      !isBotsMode &&
      !memoryStarmapOpen &&
      !isResponding &&
      !projection.streamingText &&
      projection.activeTurnStatus !== 'running',
    onOpenWelcomeSession: (id) => selectWorkbenchSession(id, { discardComposer: true }),
    onOpenParentSession: selectWorkbenchSession,
    onOpenConversationReference: (value) => {
      const match = /^(?:([\w.-]+)\/)?([\w-]+)(?:#([1-9]\d*))?$/.exec(value);
      if (!match) return;
      const [, profile, storedId, row] = match;
      const targetProfile = profile ?? (activeSession?.oriaCoreProfile || 'default');
      void chat
        .refreshSessions({ requiredProfiles: [targetProfile === 'default' ? null : targetProfile] })
        .then((result) => {
          if (result.status !== 'committed') return;
          const item = [...result.sessions, ...result.archivedSessions].find(
            (entry) =>
              (entry.sessionId === storedId || entry.storedSessionId === storedId) &&
              targetProfile === (entry.profile || 'default')
          );
          if (!item) return;
          if (row)
            setReferenceFocus({ sessionId: item.sessionId, row: Number(row), nonce: Date.now() });
          selectWorkbenchSession(item.sessionId);
        });
    },
    referenceMessageFocus:
      referenceFocus?.sessionId === activeSession?.id && referenceFocus
        ? {
            messageId: activityMessages.find(
              (message) => message.oriaCoreRowId === referenceFocus.row
            )?.id,
            nonce: referenceFocus.nonce,
          }
        : undefined,
    onQuoteMessage: (text, messageId) => {
      if (!activeSession?.storedSessionId || inspectedBotSessionId === activeSession.id) return;
      const index = activityMessages.findIndex((message) => message.id === messageId);
      const message = activityMessages[index];
      if (!message) return;
      const reference = `@session:${activeSession.oriaCoreProfile ?? 'default'}/${activeSession.storedSessionId}`;
      const quote = text
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n');
      const append = (rowId: number | undefined) => {
        if (rowId === undefined) {
          chat.reportError(
            settings.language === 'zh'
              ? '原文锚点暂不可用，请重新选择引用。'
              : 'The original message anchor is unavailable. Select the quote again.'
          );
          return;
        }
        setDraft((previous) =>
          [previous.trimEnd(), `${reference}#${rowId}\n${quote}`].filter(Boolean).join('\n\n')
        );
      };
      if (message.oriaCoreRowId !== undefined) {
        append(message.oriaCoreRowId);
      } else {
        const preceding = activityMessages
          .slice(0, index)
          .findLast((item) => item.oriaCoreRowId !== undefined);
        const following = activityMessages
          .slice(index + 1)
          .find((item) => item.oriaCoreRowId !== undefined);
        void window.electronAPI.oriaCore.getHistory(activeSession.id).then(
          (history) =>
            append(
              resolveOriaCoreQuoteRow(
                message.content,
                history,
                preceding?.oriaCoreRowId,
                following?.oriaCoreRowId
              )
            ),
          () => append(undefined)
        );
      }
    },
    openBotTarget,
    workspaceMutationVersion,
    coolingAssetCount: coolingAssets.length,
    prefetchedPaths,
    onOpenContextHygiene: () => setHygieneOpen(true),
    activeSession,
    settings,
    showingDraftSubmission,
    projection,
    chat,
    activityMessages,
    draftSubmissionMessages,
    isResponding,
    composerHeight,
    compactFilePreview: layout.rightPanelFits === false,
    overviewRightInset: activeSession && isOverviewDocked && !isRightSurfaceExpanded ? 296 + 16 : 0,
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
  });

  // 头行右槽 tab 条（勘误 2026-08-25：mac 展开态 tab 行与 Top Bar 齐平——Codex 实测
  // 面板 tab 行在工具行带内（tab 高 28，+ 紧贴 tabs 右侧），不是第二行。stripPlacement
  // ='header' 时 aside 内不再渲染 tab 条（同一面板只有一个 tablist）。
  const headerTabStripSuggested = workspaceSessionArtifacts
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4)
    .map((record) => ({ id: record.id, title: record.title || record.slug }));
  const headerWorkspaceTabStrip = workspaceTabs
    ? (() => {
        const language = settings.language === 'zh' ? 'zh' : 'en';
        const headerStripAddSelectedKind: OriaCoreSidePanelAddKind | undefined =
          oriaCoreWorkspaceLauncherKind(
            workspaceTabs.find((tab) => tab.id === workspaceActiveTabId)
          );
        return (
          <OriaCoreWorkspaceTabStrip
            variant="window"
            sessionId={workspaceSessionId}
            language={language}
            tabs={workspaceTabs}
            dirtyFileTabIds={dirtyFileTabIds}
            changedFileCount={workspaceChangedFileCount}
            activeTabId={workspaceActiveTabId}
            onActivateTab={activateWorkspaceTab}
            onCloseTab={closeWorkspaceTab}
            onCloseOtherTabs={closeOtherWorkspaceTabs}
            onCloseTabsToRight={closeWorkspaceTabsToRight}
            onRenameTab={renameWorkspaceTab}
            showAddButton={workspaceTabs.length > 0}
            addItems={sidePanelAddItems(language)}
            onAddItem={(item) => {
              headerWorkspaceTabStripAddMenu.closeAddMenu();
              openNewTab(item.kind);
            }}
            addSuggested={headerTabStripSuggested}
            onOpenSuggested={(id) => {
              headerWorkspaceTabStripAddMenu.closeAddMenu();
              revealSessionWorkspace();
              desktop.openArtifactPreview(id);
            }}
            addSelectedKind={headerStripAddSelectedKind}
            addMenuOpen={headerWorkspaceTabStripAddMenu.addMenuOpen}
            onToggleAddMenu={headerWorkspaceTabStripAddMenu.toggleAddMenu}
          />
        );
      })()
    : null;

  // 窗口行头行（勘误 2026-08-24 §3）：mac → in-flow 挂载于主表面列顶部（grid col 1，
  // 随右栏收展同步位移）；非 mac → 保持 absolute 覆盖（原行为）。
  const renderThreadHeader = (sessionOverview: ReactNode) => (
    <ChatShellHeaderLayer
      capabilities={{
        ...ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.header,
        workspace: canShowWorkspace,
      }}
      sessionOverview={
        missionState.isVisible ? (
          <>
            {sessionOverview}
            <span className="mission-anchor">
              <MissionControlPill
                state={missionState}
                language={settings.language === 'zh' ? 'zh' : 'en'}
                open={missionOpen}
                onToggle={() => {
                  setMissionFocus(undefined);
                  setMissionOpen((open) => !open);
                }}
              />
              <MissionKanbanDrawer
                focus={missionFocus}
                state={missionState}
                language={settings.language === 'zh' ? 'zh' : 'en'}
                open={missionOpen}
              />
            </span>
          </>
        ) : (
          sessionOverview
        )
      }
      onReturnToBot={
        inspectedBotSessionId && inspectedBotSessionId === projection.activeSessionId
          ? switchToBots
          : undefined
      }
      title={activeSession?.title ?? tLang(settings.language, 'shell.session.defaultTitle')}
      language={settings.language}
      selectedProject={activeProject}
      activityCount={activity.runBlocks.length}
      activityStatus={activityStatus}
      isWorkspaceOpen={isRightSurfaceExpanded}
      summaryDisplayMode={layout.summaryDisplayMode}
      isProgressOpen={false}
      runningProcessCount={runningProcesses.length}
      onOpenRunningProcesses={openRunningProcesses}
      activeView={activeWorkspaceView}
      runtimeBadge={
        projection.activeTurnStatus === 'reconnecting'
          ? tLang(settings.language, 'oriaCore.reconnecting')
          : projection.activeTurnStatus === 'interrupted'
            ? tLang(settings.language, 'oriaCore.interrupted')
            : undefined
      }
      isSidebarOpen={isSidebarExpandedForLayout}
      threadId={projection.activeSessionId ?? ''}
      messages={activeSession?.messages ?? []}
      rightSurfaceMounted={layout.rightSurface.isMounted}
      rightWorkspaceWidth={oriaCoreRightWidth}
      transitionMs={layout.isSessionSwitching ? 0 : SHELL_SURFACE_TRANSITION_MS}
      transitionEasing={SHELL_SURFACE_EASING}
      headerActions={
        canShowWorkspace
          ? threadHeaderActions
          : threadHeaderActions.filter(
              (action) =>
                action.actionId !== 'thread-panel-toggles' &&
                action.actionId !== 'thread-right-panel-full-width-toggle'
            )
      }
      rightSurfaceTabs={isMac && !isRightPanelFullWidth ? headerWorkspaceTabStrip : undefined}
      leftSurfaceTabs={isMac ? headerWorkspaceTabStrip : undefined}
      isRightPanelFullWidth={isRightPanelFullWidth}
      titleMenuGroups={threadTitleMenuGroups}
      floatingWindowHeader={isMac}
      inFlow={isMac}
      onNewChat={handleNewChat}
      onToggleSidebar={layout.handleToggleSidebar}
      onToggleWorkspace={handleToggleWorkspace}
      onCopyTitle={() => void copyText(activeSession?.title ?? '')}
      onCopyThreadId={() => void copyText(projection.activeSessionId ?? '')}
      onCopyContent={() => void copyConversation()}
      onOpenInNewWindow={
        projection.activeSessionId
          ? () => void window.electronAPI.openThreadWindow?.(projection.activeSessionId!)
          : undefined
      }
      onExportThread={
        projection.activeSessionId
          ? () => void chat.exportSession(projection.activeSessionId!)
          : undefined
      }
      onArchive={
        projection.activeSessionId
          ? () => void chat.archiveSession(projection.activeSessionId!)
          : undefined
      }
      onNavigateBack={navigation.canGoBack ? goBack : undefined}
      onNavigateForward={navigation.canGoForward ? goForward : undefined}
    />
  );

  const shellFrame = renderOriaCoreShellFrame({
    layout,
    projection,
    isSidebarExpandedForLayout,
    isMac,
    handleOpenHelp,
    agentWorkspace,
    projectsController,
    activeProject,
    settings,
    sidebarAutomations,
    taskStatusBySessionId,
    subagentSummaryBySessionId,
    queuedTurnCountBySessionId,
    pausedTurnQueueBySessionId,
    selectSidebarAutomation,
    toggleSidebarAutomation,
    newConversationDraftRef,
    abandonNewConversationDraft,
    markProfileHandoffSelectionIntent,
    chat,
    startNewConversationDraft,
    sessions: workbenchSessions,
    managedWorktrees,
    handleReassignSessionWorkspace,
    copyWorkingDirectory,
    copySessionAsMarkdown,
    openThreadHistory,
    toggleSessionUnread,
    isUnreadBySessionId,
    openSettings,
    openSettingsCapability,
    addProjectAndStartDraft,
    desktop,
    openProjectTerminal: (project) => {
      projectsController.openTerminal(project);
      desktop.selectView('terminal');
      openRightPanelForSession(`project:${project.id}`);
    },
    removedProjectNamesRef,
    renderThreadHeader: memoryStarmapOpen ? () => null : renderThreadHeader,
    workspaceSessionArtifacts,
    workspaceChangedFileCount,
    summaryBrowserTabs,
    summaryProcesses,
    runningProcesses,
    openWorkspaceProcess,
    isOverviewDocked,
    onOverviewDockedChange: setIsOverviewDocked,
    continueSubagent: activeSession
      ? (agentId) => {
          const lead =
            settings.language === 'zh'
              ? `请用 delegate_task 的 continue 操作续办子代理 ${agentId}，在原任务上下文中完成以下要求。\n`
              : `Continue subagent ${agentId} using delegate_task with action "continue". Follow up in its original task context.\n`;
          updateComposerText([lead, draft.trim()].filter(Boolean).join('\n'));
        }
      : undefined,
    isRightPanelOpen,
    isRightSurfaceExpanded,
    isRightPanelFullWidth,
    oriaCoreRightWidth,
    oriaCoreRightMaxWidth,
    mainSurface: (
      <Suspense fallback={null}>
        {memoryStarmapOpen ? (
          <MemoryStarmapErrorBoundary language={settings.language}>
            <MemoryStarmapWorkspace
              language={settings.language}
              profile={composerProfile}
              focusNodeId={memoryStarmapFocusNodeId}
              onOpenDreamSettings={() => openSettings('memory')}
              onReferenceInChat={(note) => {
                const title = note.title.replace(/\s+/g, ' ').trim();
                const content = Array.from(note.content.replace(/\s+/g, ' ').trim());
                const excerpt = content.slice(0, 240).join('') + (content.length > 240 ? '…' : '');
                const reference = excerpt ? `[[${title}]]\n${excerpt}` : `[[${title}]]`;
                startTransition(() => setMemoryStarmapOpen(false));
                const appendReference = (prev: string) =>
                  [prev.trimEnd(), reference].filter(Boolean).join('\n\n');
                const currentDraft = newConversationDraftRef.current;
                if (currentDraft.draft) currentDraft.setText(appendReference);
                else setDraft(appendReference);
              }}
            />
          </MemoryStarmapErrorBoundary>
        ) : (
          mainSurface
        )}
      </Suspense>
    ),
    activeSession,
    projectTerminalWorkspace,
    workspaceSessionId,
    reportWorkspaceChangesCount,
    terminalSessions,
    activity,
    turnOutcomeIndex,
    composerIdentity,
    desktopUpdateTabState,
    planSteps,
    sideChat,
    addOriaCoreBrowserEvidence,
    updateOriaCoreRightWidth,
    resetOriaCoreRightWidth,
    closeRightPanel,
    workspaceTabs,
    dirtyFileTabIds,
    fileCloseConfirmation,
    workspaceActiveTabId,
    activateWorkspaceTab,
    closeWorkspaceTab,
    closeOtherWorkspaceTabs,
    closeWorkspaceTabsToRight,
    renameWorkspaceTab,
    openNewTab,
    openSubagentsPanel,
    sessionRadarEvents,
    isRunLogOpen,
    closeRunLog: () => setIsRunLogOpen(false),
    openOriaCoreWorkspaceTarget,
    pendingMenuDeleteSessionId,
    setPendingMenuDeleteSessionId,
    pendingSideChatCloseTabId,
    desktopCloseTab,
    setPendingSideChatCloseTabId,
    showForkDialog,
    setShowForkDialog,
    setForkToast,
    forkToast,
    sideChatCommandNotice,
    setSideChatCommandNotice,
    renameState,
    setRenameState,
    profileHandoff,
    setDraft,
    chatSearchOpen,
    setChatSearchOpen,
    handleChatSearchSelect: selectWorkbenchSession,
    handleChatSearchStopTask,
  });

  const workbenchSurface = runtimeNeedsRepair ? (
    <OriaEngineRepair language={settings.language} status={projection.status} error={chat.error} />
  ) : runtimeState === 'stopped' ? (
    <div className="h-screen overflow-hidden bg-app text-text-100">
      <RuntimeStoppedNotice
        language={settings.language}
        status={projection.status}
        onOpenRuntimeSettings={() => openSettings('terminal-execution' as SettingsSection)}
      />
    </div>
  ) : (
    shellFrame
  );

  // Workbench brief actions and Bot Shell select through the same Bot runtime.
  return (
    <CodexSidebarModeProvider modeToggle={modeToggle}>
      <OriaCoreWorkspaceMutationContext.Provider value={workspaceMutationVersion}>
        <div data-companion-shell data-butterbar-active={butterbarItems.length > 0 || undefined}>
          {butterbarItems.length > 0 && (
            <style>{`[data-companion-shell][data-butterbar-active] [data-shell-surface], [data-companion-shell][data-butterbar-active] [data-oria-core-chat-shell] { height: calc(100vh - 24px); }`}</style>
          )}
          <ConnectorBrowserContext.Provider value={connectorBrowser}>
            <Suspense
              fallback={
                <div aria-busy="true" className="h-screen bg-[var(--oria-surface-canvas)]" />
              }
            >
              {cloneElement(
                botsSurface,
                undefined,
                <>
                  <WorkspaceReady
                    bots={showBotsSurface}
                    ready={
                      runtimeState === 'ready' &&
                      (chat.sessionsAreAuthoritative || !!chat.error) &&
                      !chat.loadingSessionId &&
                      projectsController.loadState !== 'loading' &&
                      !oriaCoreProfiles.loading &&
                      !!(composerModelController.catalog || composerModelController.error)
                    }
                  />
                  <BotSurfaceVisibleContext.Provider value={!showBotsSurface}>
                    <div
                      className="shell-mode-surface h-screen overflow-hidden"
                      data-shell-surface="workbench"
                      aria-hidden={showBotsSurface}
                      inert={showBotsSurface}
                    >
                      {workbenchSurface}
                      <Modal
                        isOpen={hygieneOpen}
                        onClose={() => setHygieneOpen(false)}
                        title={
                          settings.language === 'zh'
                            ? '上下文卫生 · 冷却池'
                            : 'Context Hygiene · Cooling Pool'
                        }
                        closeLabel={settings.language === 'zh' ? '关闭' : 'Close'}
                      >
                        {coolingPoolUnavailable && (
                          <p role="status" className="text-sm text-text-300">
                            {settings.language === 'zh'
                              ? '无法刷新冷却池。'
                              : 'Could not refresh the cooling pool.'}
                          </p>
                        )}
                        {coolingAssets.length > 0 ? (
                          <ul className="max-h-80 space-y-3 overflow-auto">
                            {coolingAssets.map((asset) => (
                              <li key={JSON.stringify([asset.kind, asset.id])}>
                                <p className="text-sm font-medium text-text-100">{asset.name}</p>
                                <p className="text-sm text-text-300">{asset.summary}</p>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          !coolingPoolUnavailable && (
                            <p className="text-sm text-text-300">
                              {settings.language === 'zh'
                                ? '冷却池为空。'
                                : 'The cooling pool is empty.'}
                            </p>
                          )
                        )}
                      </Modal>
                    </div>
                  </BotSurfaceVisibleContext.Provider>
                  {botsSurface.props.children}
                </>
              )}
            </Suspense>
            <McpProfileContext.Provider value={settingsPartner}>
              <Suspense fallback={null}>{settingsOverlay}</Suspense>
            </McpProfileContext.Provider>
          </ConnectorBrowserContext.Provider>
          {sitePreview && (
            <WorkspaceSitePreview
              home={sitePreview}
              language={settings.language === 'zh' ? 'zh' : 'en'}
              onClose={() => setSitePreview(undefined)}
            />
          )}
          {historyOverlay}
          {worktreeMergeToast}
          {isMainWorkspaceWindow() && (
            <AppUpdateNotice
              language={settings.language}
              settingsOpen={isSettingsOpen}
              onOpenAbout={handleOpenHelp}
            />
          )}
          <OnboardingCoachmark language={settings.language} />
          {butterbarItems.length > 0 && (
            <div className="fixed inset-x-0 bottom-0 z-50">
              <Butterbar />
            </div>
          )}
        </div>
      </OriaCoreWorkspaceMutationContext.Provider>
    </CodexSidebarModeProvider>
  );
}
