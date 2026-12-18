import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  OriaCoreRuntimeStatusView,
  OriaCoreProfileHandoffPreview,
} from '../../src/modules/oria-shell/model/types';
import { useSidebarStore as useRealSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';

const shellMocks = vi.hoisted(() => {
  const settingsOverlayProps = { current: null as Record<string, any> | null };
  const sidebarPaneProps = { current: null as Record<string, any> | null };
  const renderRealSidebar = { current: false };
  const renderRealSettings = { current: false };
  const botModeOptions = {
    current: null as { onInspectInWorkbench?: (id: string) => void } | null,
  };
  const inputAreaProps = { current: null as Record<string, any> | null };
  const messageListProps = { current: null as Record<string, any> | null };
  const handoffDialogProps = { current: null as Record<string, any> | null };
  const desktopMocks = { openPreview: vi.fn(async () => undefined) };
  const openThreadWindow = vi.fn(async () => ({ ok: true }));
  const continuation = {
    promise: null as Promise<boolean> | null,
    resolve: null as ((value: boolean) => void) | null,
  };
  const closeEmptySession = {
    promise: null as Promise<unknown> | null,
    resolve: null as (() => void) | null,
  };
  const modelCapabilities = { fast: true, reasoning: true };
  const modelIdentities = { main: 'main-model', compliance: 'compliance-model' };
  const settings = {
    language: 'en',
    modelProvider: 'anthropic',
    modelName: 'claude-sonnet-4-20250514',
    modelThinkingMode: 'on',
    modelIntelligence: 'high',
    modelSpeed: 'fast',
    runMode: 'standard',
  };
  const legacyAutomationRunNow = vi.fn(async () => ({ id: 'legacy-automation' }));
  const capabilityHubsOpenHub = vi.fn();
  const capabilityHubsRefreshCronJobs = vi.fn();
  const capabilityHubsOpenCronJobDetail = vi.fn();
  const capabilityHubsPauseCronJob = vi.fn();
  const capabilityHubsResumeCronJob = vi.fn();
  const capabilityHubsCron = [
    {
      id: 'cron-running',
      name: 'Running cron',
      prompt: 'run',
      schedule: { kind: 'cron', expr: '0 * * * *', display: 'Every hour' },
      scheduleDisplay: 'Every hour',
      enabled: true,
      deliver: null,
      model: null,
      provider: null,
      lastRunAt: null,
      lastError: null,
      nextRunAt: null,
      state: 'executing',
    },
    {
      id: 'cron-failed',
      name: 'Failed cron',
      prompt: 'fail',
      schedule: { kind: 'cron', expr: '0 9 * * *', display: 'Every day' },
      scheduleDisplay: 'Every day',
      enabled: true,
      deliver: null,
      model: null,
      provider: null,
      lastRunAt: null,
      lastError: 'delivery failed',
      nextRunAt: null,
      state: 'idle',
    },
    {
      id: 'cron-paused',
      name: 'Paused cron',
      prompt: 'pause',
      schedule: { kind: 'cron', expr: '0 0 * * 0', display: 'Every week' },
      scheduleDisplay: 'Every week',
      enabled: true,
      deliver: null,
      model: null,
      provider: null,
      lastRunAt: null,
      lastError: 'historical failure',
      nextRunAt: null,
      state: ' PaUsEd ',
    },
    {
      id: 'cron-resumable-error',
      name: 'Resumable error cron',
      prompt: 'resume',
      schedule: { kind: 'cron', expr: '30 0 * * *', display: 'Every night' },
      scheduleDisplay: 'Every night',
      enabled: false,
      deliver: null,
      model: null,
      provider: null,
      lastRunAt: null,
      lastError: 'current failure',
      nextRunAt: null,
      state: ' Error ',
    },
  ];
  const profileEntry = (profile: string | null) => ({
    name: profile ?? 'Default',
    profile,
    isDefault: profile === null,
    path: `/profiles/${profile ?? 'default'}`,
    gatewayRunning: profile === 'main',
    model: null,
    provider: null,
    skillCount: 0,
    description: '',
    descriptionAuto: false,
  });
  const profileCatalog = {
    activeProfile: 'main' as string | null,
    profiles: [] as ReturnType<typeof profileEntry>[],
  };
  const resetProfileCatalog = () => {
    profileCatalog.activeProfile = 'main';
    profileCatalog.profiles = [null, 'main', 'compliance', 'qa', 'work'].map(profileEntry);
  };
  resetProfileCatalog();

  const modelController = (profile: string | null) => {
    const provider = 'anthropic';
    const model = profile === 'compliance' ? modelIdentities.compliance : modelIdentities.main;
    return {
      catalog: {
        profile,
        current: { provider, model },
        sessionCurrent: { provider, model },
        deferred: null,
        refreshedAt: '2026-08-16T04:05:06.000Z',
        providers: [
          {
            slug: provider,
            name: 'Anthropic',
            source: 'builtin',
            configured: true,
            authenticated: true,
            available: true,
            current: true,
            userDefined: false,
            authKind: 'api_key',
            warning: null,
            models: [
              {
                provider,
                model,
                name: model,
                featured: false,
                supportsFast: modelCapabilities.fast,
                supportsReasoning: modelCapabilities.reasoning,
                contextWindow: null,
                inputPrice: null,
                outputPrice: null,
                warning: null,
              },
            ],
          },
        ],
      },
      availableProviders: null,
      stale: false,
      loading: false,
      mutation: {
        operation: null,
        pending: false,
        error: null,
        refreshError: null,
        authProvider: null,
        authAttempt: null,
        authStatus: null,
      },
      error: null,
      refresh: vi.fn(async () => 'committed' as const),
      loadAvailableProviders: vi.fn(async () => undefined),
      setModel: vi.fn(),
    };
  };

  const projection = {
    status: { state: 'ready', version: 'fixture-version' } as OriaCoreRuntimeStatusView,
    sessions: [
      {
        sessionId: 'source-a',
        storedSessionId: 'stored-a',
        profile: 'main' as string | null,
      },
    ],
    activeSessionId: 'source-a' as string | null,
    activeTurnStatus: 'idle' as const,
    pendingPrompt: null,
    streamingText: '',
    tools: [],
    approvalsBySession: { 'source-a': {} },
    subagentActivity: { open: [], groups: [] },
  };
  const sourceSession = {
    id: 'source-a',
    title: 'Source A',
    messages: [
      {
        id: 'message-1',
        role: 'user' as const,
        content: 'Existing work',
        timestamp: new Date(0),
      },
    ],
    storedSessionId: 'stored-a',
    oriaCoreProfile: 'main' as string | null,
    workspaceKind: 'projectless' as 'projectless' | 'project',
    workspaceRoot: null as string | null,
    handoffContext: undefined as OriaCoreProfileHandoffPreview['context'] | undefined,
  };

  const prepareProfileHandoff = vi.fn<() => Promise<OriaCoreProfileHandoffPreview>>();
  const cancelProfileHandoff = vi.fn(async () => undefined);
  const commitProfileHandoff = vi.fn();
  const continueFromSemanticArchive = vi.fn<(sessionId: string) => Promise<boolean>>();
  const goalApi = {
    getGoalStatus: vi.fn(async () => ({ goal: null })),
    setGoal: vi.fn(async ({ sessionId, objective }: { sessionId: string; objective: string }) => ({
      goal: {
        sessionId,
        objective,
        status: 'active' as const,
        turnsUsed: 0,
        maxTurns: 20,
        pausedReason: null,
      },
      notice: 'Goal set',
      kickoffPrompt: objective,
    })),
    draftGoal: vi.fn(
      async ({ sessionId, objective }: { sessionId: string; objective: string }) => ({
        goal: {
          sessionId,
          objective: `${objective} with a completion contract`,
          status: 'active' as const,
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal drafted',
        kickoffPrompt: `${objective} with a completion contract`,
      })
    ),
    pauseGoal: vi.fn(async () => ({ goal: null })),
    resumeGoal: vi.fn(async () => ({ goal: null })),
    clearGoal: vi.fn(async () => ({ goal: null })),
  };
  const chat = {
    projection,
    get ownedSessionId() {
      return projection.activeSessionId;
    },
    archivedSessions: [],
    semanticArchiveOperation: null,
    error: null,
    deleteArchivedSessions: vi.fn(async () => []),
    reloadSessions: vi.fn(async () => undefined),
    refreshSessions: vi.fn(async () => ({
      status: 'committed' as const,
      sessions: [
        { sessionId: 'other-id', storedSessionId: 'abc', profile: 'other' },
        { sessionId: 'profile-id', storedSessionId: 'abc', profile: 'profile' },
      ],
      archivedSessions: [],
    })),
    refreshProfileHandoffSessions: vi.fn(async () => ({
      status: 'committed' as const,
      sessions: [] as Array<{
        sessionId: string;
        storedSessionId: string;
        profile: string | null;
      }>,
    })),
    activateSession: vi.fn(async () => ({ status: 'success' as const })),
    enterNewConversationDraft: vi.fn(() => {
      projection.activeSessionId = null;
    }),
    reportError: vi.fn(),
    subscribeHostEvents: vi.fn(() => () => undefined),
    applyReaction: vi.fn(),
    beginSessionCreationIntent: vi.fn(() => ({ generation: 1 })),
    invalidateSessionCreationIntent: vi.fn(),
    isSessionCreationIntentCurrent: vi.fn(() => true),
    isSessionCloseReceiptCurrent: vi.fn(
      (receipt: {
        status: string;
        successor?: { publicSessionId: string; profile: string | null } | null;
      }) => {
        if (receipt.status !== 'committed') return false;
        if (receipt.successor === null) return projection.activeSessionId === null;
        const successor = projection.sessions.find(
          (session) => session.sessionId === receipt.successor?.publicSessionId
        );
        return successor?.profile === receipt.successor?.profile;
      }
    ),
    createSession: vi.fn(async () => 'created-session'),
    branchSession: vi.fn(async () => true),
    closeSession: vi.fn(async () => {
      projection.activeSessionId = null;
      return { status: 'committed' as const, successor: null };
    }),
    submitPrompt: vi.fn(async () => undefined),
    interrupt: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    respond: vi.fn(async () => undefined),
    respondApproval: vi.fn(async () => undefined),
    exportSession: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    archiveSessions: vi.fn(async () => []),
    renameSession: vi.fn(async () => undefined),
    toggleSessionPinned: vi.fn(async () => undefined),
    openSemanticArchive: vi.fn(async () => undefined),
    createSemanticArchive: vi.fn(async () => undefined),
    commitSemanticArchive: vi.fn(async () => undefined),
    cancelSemanticArchive: vi.fn(async () => undefined),
    retainSemanticArchiveSource: vi.fn(async () => undefined),
    purgeSemanticArchiveSource: vi.fn(async () => undefined),
    exportSemanticArchiveSource: vi.fn(async () => undefined),
    continueFromSemanticArchive,
    restoreSession: vi.fn(async () => undefined),
    deleteArchivedSession: vi.fn(async () => undefined),
  };

  return {
    settingsOverlayProps,
    sidebarPaneProps,
    renderRealSidebar,
    renderRealSettings,
    botModeOptions,
    inputAreaProps,
    messageListProps,
    handoffDialogProps,
    desktopMocks,
    openThreadWindow,
    continuation,
    closeEmptySession,
    projection,
    sourceSession,
    prepareProfileHandoff,
    cancelProfileHandoff,
    commitProfileHandoff,
    continueFromSemanticArchive,
    goalApi,
    chat,
    modelController,
    modelCapabilities,
    modelIdentities,
    settings,
    legacyAutomationRunNow,
    capabilityHubsOpenHub,
    capabilityHubsRefreshCronJobs,
    capabilityHubsOpenCronJobDetail,
    capabilityHubsPauseCronJob,
    capabilityHubsResumeCronJob,
    capabilityHubsCron,
    profileEntry,
    profileCatalog,
    resetProfileCatalog,
  };
});

vi.mock('../../src/stores/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/stores/useAppStore')>();
  const store = actual.useAppStore;
  store.setState({
    settings: {
      ...store.getState().settings,
      ...shellMocks.settings,
      defaultLandingMode: 'workbench',
      onboardingCoachmarkDismissed: true,
    } as ReturnType<typeof store.getState>['settings'],
    hydrateSettings: vi.fn(async () => undefined),
  });
  return actual;
});

// 64f4340f9 requires explicit Inspect before a Bot profile appears in Workbench.
vi.mock('../../src/modules/bot-shell/hooks/useBotShellMode', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/modules/bot-shell/hooks/useBotShellMode')
  >('../../src/modules/bot-shell/hooks/useBotShellMode');
  return {
    ...actual,
    useBotShellMode: Object.assign(
      (...args: Parameters<typeof actual.useBotShellMode>) => {
        shellMocks.botModeOptions.current = args[1] ?? null;
        return actual.useBotShellMode(...args);
      },
      { preload: actual.useBotShellMode.preload }
    ),
  };
});

vi.mock('../../src/widgets/composer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/widgets/composer')>()),
  buildComposerMentionItems: () => [],
  InputArea: (props: Record<string, unknown>) => {
    shellMocks.inputAreaProps.current = props;
    return null;
  },
}));

vi.mock('../../src/widgets/codex-shell', async (importOriginal) => {
  const { CodexSidebar, CodexSidebarModeProvider } = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/ui/CodexSidebar')
  >('../../src/widgets/codex-shell/ui/CodexSidebar');
  // barrel 化补充面真值（跨 slice 边界修复：shell.utils/workspaceAccessibility/menuState）
  const shellUtils = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/ui/shell.utils')
  >('../../src/widgets/codex-shell/ui/shell.utils');
  const accessibility = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/ui/workspaceAccessibility')
  >('../../src/widgets/codex-shell/ui/workspaceAccessibility');
  const menuState = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/thread-title-menu-state')
  >('../../src/widgets/codex-shell/model/thread-title-menu-state');
  // ChatShell.utils（证据 chip 回路 2026-08-27 接入）依赖 summary-panel-state 的
  // 模块级几何常量与工厂 —— 展开真值，仅覆写被渲染的组件。
  const panelState = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/summary-panel-state')
  >('../../src/widgets/codex-shell/model/summary-panel-state');
  const tabController = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/workspace-tab-controller')
  >('../../src/widgets/codex-shell/model/workspace-tab-controller');
  return {
    ...(await importOriginal<typeof import('../../src/widgets/codex-shell')>()),
    // barrel 化补充面（跨 slice 边界修复）
    ...shellUtils,
    ...accessibility,
    resolveThreadTitleMoveMenuState: menuState.resolveThreadTitleMoveMenuState,
    CodexSidePanelClosedGlyph: () => null,
    CodexSidePanelOpenGlyph: () => null,
    CodexSidePanelExpandGlyph: () => null,
    CodexSidePanelRestoreGlyph: () => null,
    ...panelState,
    ...tabController,
    CodexSidebar,
    // 3641fba25 routes the mode toggle through the real sidebar context.
    CodexSidebarModeProvider,
    CodexRunLogModal: () => null,
    CodexProgressDock: () => null,
    CodexProgressPopover: () => null,
    ChatSearchPalette: () => null,
    readSummaryPanelPinned: () => false,
    reduceSummaryPanelToggle: (state: Record<string, boolean>) => state,
    resolveSummaryPanelContentInset: () => 0,
    writeSummaryPanelPinned: vi.fn(),
    loadSkillsAndPluginsHub: async () => ({
      default: () => {
        void window.electronAPI.automations?.runNow?.('legacy-automation', 'source-a');
        return null;
      },
    }),
  };
});

vi.mock('../../src/modules/chat-shell', async (importOriginal) => {
  const fileLinks = await import('../../src/modules/chat-shell/model/workspaceFileLink');
  const { ChatShellSettingsOverlay: RealSettingsOverlay } = await vi.importActual<
    typeof import('../../src/modules/chat-shell/components/ChatShellOverlays')
  >('../../src/modules/chat-shell/components/ChatShellOverlays');
  const { ChatShellSidebarPane: RealChatShellSidebarPane } = await vi.importActual<
    typeof import('../../src/modules/chat-shell/components/ChatShellSidebarPane')
  >('../../src/modules/chat-shell/components/ChatShellSidebarPane');
  return {
    ...(await importOriginal<typeof import('../../src/modules/chat-shell')>()),
    ...fileLinks,
    ...(await import('../../src/modules/chat-shell/model/internalOriaCoreCallbacks')),
    // barrel 化补充面：OriaCoreChatShell 经公共入口导入（跨 slice 边界修复）
    useKeyboardShortcuts: () => ({}),
    useActionShortcuts: () => ({}),
    useSideChat: () => ({ sideChatOpen: false, openSideChat: vi.fn(), closeSideChat: vi.fn() }),
    createBrowserEvidenceChip: (item: unknown) => item,
    withBrowserEvidenceNote: (text: string) => text,
    suggestAllPreviewUrls: () => [],
    CodexPlanProgressPill: () => null,
    planProgressFromSteps: () => null,
    CodexPlanDonut: () => null,
    PlanProgressTipContent: () => null,
    useTerminalSessions: () => ({
      sessions: [],
      createSession: vi.fn(),
      terminateSession: vi.fn(),
    }),
    CHAT_HEADER_HEIGHT: 46,
    ChatShellHeaderLayer: () => null,
    ChatShellPrInboxOverlay: () => null,
    ChatShellSettingsOverlay: (props: Record<string, unknown>) => {
      shellMocks.settingsOverlayProps.current = props;
      if (shellMocks.renderRealSettings.current) {
        return <RealSettingsOverlay {...(props as any)} />;
      }
      return null;
    },
    ChatShellSidebarPane: (props: Record<string, any>) => {
      shellMocks.sidebarPaneProps.current = props;
      return shellMocks.renderRealSidebar.current ? <RealChatShellSidebarPane {...props} /> : null;
    },
    loadMessageList: async () => ({
      default: (props: Record<string, any>) => {
        shellMocks.messageListProps.current = props;
        return null;
      },
    }),
    MIN_RIGHT_PANEL_WIDTH: 320,
    MIN_SIDEBAR_WIDTH: 240,
    PROGRESS_DOCK_GAP: 16,
    RIGHT_PANEL_CLOSE_THRESHOLD: 160,
    SHELL_SURFACE_EASING: 'ease',
    SHELL_SURFACE_TRANSITION_MS: 150,
    SIDEBAR_CLOSE_THRESHOLD: 120,
    useShellLayoutController: () => ({
      shellRef: { current: null },
      workspaceStackRef: { current: null },
      isSidebarOpen: true,
      sidebarSurface: { isMounted: true, isExpanded: true, isAnimating: false },
      rightSurface: { isMounted: false, isExpanded: false },
      makeRoomForRightPanel: vi.fn(),
      progressSurface: { isMounted: false, isExpanded: false, isAnimating: false },
      summaryDisplayMode: 'overlay',
      sidebarWidth: 280,
      sidebarResizeMaxWidth: 480,
      rightWorkspaceWidth: 400,
      rightResizeMaxWidth: 720,
      progressDockWidth: 316,
      setIsSidebarOpen: vi.fn(),
      updateSidebarWidth: vi.fn(),
      updateRightWorkspaceWidth: vi.fn(),
      handleToggleSidebar: vi.fn(),
    }),
  };
});

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreChat', () => ({
  useOriaCoreChat: () => shellMocks.chat,
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog', () => ({
  useOriaCoreModelCatalog: ({ profile }: { profile: string | null }) =>
    shellMocks.modelController(profile),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs', () => ({
  useOriaCoreCapabilityHubs: () => ({
    open: false,
    lists: { cron: shellMocks.capabilityHubsCron },
    openHub: shellMocks.capabilityHubsOpenHub,
    refreshCronJobs: shellMocks.capabilityHubsRefreshCronJobs,
    openCronJobDetail: shellMocks.capabilityHubsOpenCronJobDetail,
    pauseCronJob: shellMocks.capabilityHubsPauseCronJob,
    resumeCronJob: shellMocks.capabilityHubsResumeCronJob,
    close: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreSemanticArchiveBatch', () => ({
  useOriaCoreSemanticArchiveBatch: () => ({}),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface', async () => {
  const { createDesktopSurfaceMock } = await import('./helpers/oria-core-desktop-surface-mock');
  return {
    useOriaCoreDesktopSurface: () =>
      createDesktopSurfaceMock({
        openPreview: shellMocks.desktopMocks.openPreview,
        workspaceAvailable: true,
      }),
  };
});

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreProjects', () => ({
  oriaCoreProjectTerminalWorkspace: vi.fn(),
  useOriaCoreProjects: (() => {
    const ensureProjectForProfile = vi.fn(async () => null);
    return () => ({
      projects: [],
      selectedProjectId: null,
      projectTerminalTarget: null,
      refresh: vi.fn(async () => undefined),
      selectProject: vi.fn(),
      clearProjectTerminalTarget: vi.fn(),
      addPath: vi.fn(async () => undefined),
      openFolder: vi.fn(async () => undefined),
      openTerminal: vi.fn(),
      rename: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      ensureProjectForProfile,
    });
  })(),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreManagedWorktreeTasks', () => ({
  consumeOriaCoreWorktreeReconcile: () => [],
  useOriaCoreManagedWorktreeTasks: () => ({
    pendingDelete: null,
    isCreating: false,
    createTask: vi.fn(async () => undefined),
    requestDelete: vi.fn(),
    confirmDelete: vi.fn(async () => undefined),
    cancelDelete: vi.fn(),
  }),
}));

vi.mock(
  '../../src/modules/oria-shell/model/projectOriaCoreProductShell',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../src/modules/oria-shell/model/projectOriaCoreProductShell')
    >()),
    projectOriaCoreArchivedSessions: () => [],
    projectOriaCoreProductSessions: () => [shellMocks.sourceSession],
    projectOriaCoreSemanticArchiveBatchRecord: (value: unknown) => value,
    projectOriaCoreSemanticArchiveOperation: () => null,
    projectOriaCoreTaskStatus: () => ({}),
    selectOriaCoreProjectSession: () => null,
  })
);

vi.mock('../../src/modules/oria-shell/model/oriaCoreActivityAdapter', () => ({
  buildOriaCoreActivitySnapshot: () => ({
    runBlocks: [],
    threadView: null,
    approvalPlacements: {},
    statusDigest: null,
    events: [],
    latestEvent: null,
  }),
}));

vi.mock('../../src/modules/oria-shell/components/ProfileHandoffDialog', () => ({
  ProfileHandoffDialog: (props: Record<string, unknown>) => {
    shellMocks.handoffDialogProps.current = props;
    return null;
  },
}));

vi.mock('../../src/modules/oria-shell/components/ApprovalPrompt', () => ({
  ApprovalPrompt: () => null,
}));
vi.mock('../../src/modules/oria-shell/components/ApprovalCard', () => ({
  ApprovalCard: () => null,
}));
vi.mock('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace', () => ({
  OriaCoreDesktopWorkspace: () => null,
}));
vi.mock('../../src/modules/oria-shell/components/HandoffContextCard', () => ({
  HandoffContextCard: () => null,
}));

import { OriaCoreChatShell } from '../../src/modules/oria-shell/components/OriaCoreChatShell';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function preview(sourceProfile: string | null = 'main'): OriaCoreProfileHandoffPreview {
  return {
    previewToken: 'handoff-source-a',
    workflowId: 'workflow-source-a',
    source: { profile: sourceProfile, storedSessionId: 'stored-a' },
    targetProfile: 'compliance',
    packageHash: 'a'.repeat(64),
    sourceRevision: 'b'.repeat(64),
    context: {
      schemaVersion: 1,
      objective: 'Continue elsewhere',
      originalRequest: 'Existing work',
      facts: [],
      decisions: [],
      completed: [],
      remaining: [],
      risks: [],
      workspace: null,
      attachments: [],
    },
    capabilities: { profileAvailable: true, sameWorkspace: true },
    expiresAt: '2026-08-14T12:30:00.000Z',
  };
}

describe('Hermes semantic archive continuation foreground intent', () => {
  let renderer: RenderedTree | undefined;

  beforeAll(async () => {
    const { preloadBotShell } = await import('../../src/modules/bot-shell/hooks/useBotShellMode');
    await preloadBotShell();
  });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    shellMocks.settingsOverlayProps.current = null;
    shellMocks.sidebarPaneProps.current = null;
    shellMocks.renderRealSidebar.current = false;
    shellMocks.inputAreaProps.current = null;
    shellMocks.messageListProps.current = null;
    shellMocks.handoffDialogProps.current = null;
    shellMocks.desktopMocks.openPreview.mockClear();
    shellMocks.openThreadWindow.mockClear();
    shellMocks.renderRealSettings.current = false;
    shellMocks.settings.language = 'en';
    shellMocks.projection.status = { state: 'ready', version: 'fixture-version' };
    shellMocks.projection.activeSessionId = 'source-a';
    shellMocks.projection.sessions = [
      {
        sessionId: 'source-a',
        storedSessionId: 'stored-a',
        profile: 'main',
      },
    ];
    shellMocks.sourceSession.id = 'source-a';
    shellMocks.sourceSession.storedSessionId = 'stored-a';
    shellMocks.sourceSession.messages = [
      { id: 'message-1', role: 'user', content: 'Existing work', timestamp: new Date(0) },
    ];
    shellMocks.sourceSession.oriaCoreProfile = 'main';
    shellMocks.sourceSession.workspaceKind = 'projectless';
    shellMocks.sourceSession.workspaceRoot = null;
    shellMocks.sourceSession.handoffContext = undefined;
    shellMocks.chat.branchSession.mockClear();
    shellMocks.modelCapabilities.fast = true;
    shellMocks.modelCapabilities.reasoning = true;
    shellMocks.modelIdentities.main = 'main-model';
    shellMocks.modelIdentities.compliance = 'compliance-model';
    shellMocks.legacyAutomationRunNow.mockClear();
    shellMocks.capabilityHubsOpenHub.mockClear();
    shellMocks.capabilityHubsRefreshCronJobs.mockClear();
    shellMocks.capabilityHubsOpenCronJobDetail.mockClear();
    shellMocks.capabilityHubsPauseCronJob.mockClear();
    shellMocks.capabilityHubsResumeCronJob.mockClear();
    useRealSidebarStore.setState({
      activityFilter: 'all',
      isActivityMode: false,
      contextMenu: null,
      chatSearchOpen: false,
    });
    shellMocks.resetProfileCatalog();
    shellMocks.prepareProfileHandoff.mockReset();
    shellMocks.cancelProfileHandoff.mockClear();
    shellMocks.commitProfileHandoff.mockClear();
    shellMocks.chat.refreshProfileHandoffSessions.mockReset();
    shellMocks.chat.refreshProfileHandoffSessions.mockResolvedValue({
      status: 'committed',
      sessions: [],
    });
    shellMocks.chat.activateSession.mockClear();
    shellMocks.chat.beginSessionCreationIntent.mockClear();
    shellMocks.chat.invalidateSessionCreationIntent.mockClear();
    shellMocks.chat.isSessionCreationIntentCurrent.mockReset();
    shellMocks.chat.isSessionCreationIntentCurrent.mockReturnValue(true);
    shellMocks.chat.isSessionCloseReceiptCurrent.mockClear();
    shellMocks.chat.createSession.mockClear();
    shellMocks.chat.closeSession.mockReset();
    shellMocks.chat.closeSession.mockImplementation(async () => {
      shellMocks.projection.activeSessionId = null;
      return { status: 'committed' as const, successor: null };
    });
    shellMocks.chat.submitPrompt.mockClear();
    shellMocks.chat.reportError.mockClear();
    shellMocks.goalApi.getGoalStatus.mockClear();
    shellMocks.goalApi.setGoal.mockClear();
    shellMocks.goalApi.draftGoal.mockClear();
    shellMocks.goalApi.pauseGoal.mockClear();
    shellMocks.goalApi.resumeGoal.mockClear();
    shellMocks.goalApi.clearGoal.mockClear();
    shellMocks.continueFromSemanticArchive.mockReset();
    const continuing = deferred<boolean>();
    shellMocks.continuation.promise = continuing.promise;
    shellMocks.continuation.resolve = continuing.resolve;
    shellMocks.continueFromSemanticArchive.mockReturnValue(continuing.promise);
    shellMocks.closeEmptySession.promise = null;
    shellMocks.closeEmptySession.resolve = null;
    vi.stubGlobal('window', {
      dispatchEvent: window.dispatchEvent.bind(window),
      innerWidth: 1440,
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {
        oriaCoreInitialization: {
          status: vi.fn(async () => ({
            instances: [{ id: 'recovery-fixture', active: false, original: false }],
            backups: [],
          })),
        },
        oriaCore: {
          prepareProfileHandoff: shellMocks.prepareProfileHandoff,
          cancelProfileHandoff: shellMocks.cancelProfileHandoff,
          commitProfileHandoff: shellMocks.commitProfileHandoff,
          getGoalStatus: shellMocks.goalApi.getGoalStatus,
          setGoal: shellMocks.goalApi.setGoal,
          draftGoal: shellMocks.goalApi.draftGoal,
          pauseGoal: shellMocks.goalApi.pauseGoal,
          resumeGoal: shellMocks.goalApi.resumeGoal,
          clearGoal: shellMocks.goalApi.clearGoal,
          createSemanticArchive: vi.fn(),
          commitSemanticArchive: vi.fn(),
          cancelSemanticArchive: vi.fn(),
          retainSemanticArchiveSource: vi.fn(),
          purgeSemanticArchiveSource: vi.fn(),
          exportArchivedConversations: vi.fn(),
          searchSemanticArchives: vi.fn(),
          getProfileCatalog: vi.fn(async () => ({
            activeProfile: shellMocks.profileCatalog.activeProfile,
            profiles: [...shellMocks.profileCatalog.profiles],
          })),
          setActiveProfile: vi.fn(async ({ profile }: { profile: string | null }) => {
            shellMocks.profileCatalog.activeProfile = profile;
            return {
              activeProfile: profile,
              profiles: shellMocks.profileCatalog.profiles.map(({ name, profile, isDefault }) => ({
                name,
                profile,
                isDefault,
              })),
            };
          }),
          createProfile: vi.fn(async ({ name }: { name: string }) => {
            const created = shellMocks.profileEntry(name);
            shellMocks.profileCatalog.profiles.push(created);
            return created;
          }),
          renameProfile: vi.fn(
            async ({ profile, newName }: { profile: string; newName: string }) => {
              const renamed = shellMocks.profileEntry(newName);
              shellMocks.profileCatalog.profiles = shellMocks.profileCatalog.profiles.map(
                (entry) => (entry.profile === profile ? renamed : entry)
              );
              if (shellMocks.profileCatalog.activeProfile === profile) {
                shellMocks.profileCatalog.activeProfile = newName;
              }
              return renamed;
            }
          ),
          deleteProfile: vi.fn(async ({ profile }: { profile: string }) => {
            shellMocks.profileCatalog.profiles = shellMocks.profileCatalog.profiles.filter(
              (entry) => entry.profile !== profile
            );
            return { deletedProfile: profile };
          }),
          importProfile: vi.fn(async () => {
            const imported = shellMocks.profileEntry('imported');
            shellMocks.profileCatalog.profiles.push(imported);
            return { cancelled: false, profile: imported };
          }),
        },
        worktree: { oriaCore: { reconcile: vi.fn(async () => ({ bindings: [] })) } },
        automations: { runNow: shellMocks.legacyAutomationRunNow },
        openThreadWindow: shellMocks.openThreadWindow,
      },
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function stubOfflineRuntimeSettings() {
    Object.assign(window.electronAPI.oriaCore, {
      getTerminalBackends: vi.fn(async () => {
        throw new Error('Gateway is restarting');
      }),
      selectTerminalBackend: vi.fn(),
      getAdvancedConfig: vi.fn(async () => {
        throw new Error('Gateway is restarting');
      }),
      saveAdvancedConfig: vi.fn(),
      restartOriaCoreGateway: vi.fn(),
      getHubActionStatus: vi.fn(),
    });
  }

  async function openRuntimeSettingsThroughShell() {
    if (shellMocks.projection.status.state === 'stopped') {
      await act(async () => {
        renderer!.root
          .findByProps({ 'data-oria-core-open-runtime-settings': true })
          .props.onClick();
      });
    } else {
      // Transient states keep the workspace, including its ordinary Settings
      // entry. Runtime controls live under Projects and workspaces.
      await act(async () => {
        renderer!.root.findByProps({ 'aria-label': 'User · Settings · ⌘,' }).props.onClick();
      });
      await vi.waitFor(() => {
        expect(
          renderer!.root.findAllByProps({ 'data-settings-nav-item': 'projects-workspaces' })
        ).toHaveLength(1);
      });
      await act(async () => {
        renderer!.root
          .findByProps({ 'data-settings-nav-item': 'projects-workspaces' })
          .props.onClick();
      });
    }
    await vi.waitFor(() => {
      expect(
        renderer!.root.findAllByProps({ 'data-oria-core-runtime-settings': true })
      ).toHaveLength(1);
    });
  }

  it('removes the old interruption notice when the composer switches sessions', async () => {
    const receipt = {
      status: 'unknown',
      submissionId: 'request-a',
      admissionId: 'admission-a',
      canResolve: true,
    };
    const getPromptReceipt = vi.fn(async ({ sessionId }: { sessionId: string }) =>
      sessionId === 'source-a' ? receipt : null
    );
    Object.assign(window.electronAPI.oriaCore, { getPromptReceipt, resolveUnknownPrompt: vi.fn() });
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
    });
    const notices = () => renderer!.root.findAllByProps({ 'data-interrupted-prompt': true });
    expect(notices()).toHaveLength(1);
    expect(shellMocks.inputAreaProps.current!.sessionId).toBe('source-a');

    shellMocks.projection.activeSessionId = 'source-b';
    shellMocks.projection.sessions = [
      { sessionId: 'source-b', storedSessionId: 'stored-b', profile: 'main' },
    ];
    shellMocks.sourceSession.id = 'source-b';
    shellMocks.sourceSession.storedSessionId = 'stored-b';
    await act(async () => {
      renderer!.update(<OriaCoreChatShell />);
    });
    expect(getPromptReceipt).toHaveBeenLastCalledWith({ sessionId: 'source-b' });
    expect(shellMocks.inputAreaProps.current!.sessionId).toBe('source-b');
    expect(notices()).toHaveLength(0);
  });

  it('opens Hermes model settings with the composer Profile and exact provider scope', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    const selector = shellMocks.inputAreaProps.current!.modelSelector as {
      props: { onManageModels(input: { profile: string | null; provider: string }): void };
    };

    await act(async () =>
      selector.props.onManageModels({ profile: 'main', provider: 'anthropic' })
    );
    await act(() => vi.dynamicImportSettled());

    expect(shellMocks.settingsOverlayProps.current).toMatchObject({
      isOpen: true,
      initialSection: 'models',
      oriaCoreModel: {
        selectedProfile: 'main',
        focusedProvider: 'anthropic',
      },
    });
  });

  it('uses the default model authority when a Bot profile is globally active', async () => {
    shellMocks.projection.activeSessionId = null;
    shellMocks.profileCatalog.activeProfile = 'work';

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
    });

    expect(
      shellMocks.inputAreaProps.current?.identityControls.props.onSelectProfile
    ).toBeUndefined();
    expect(shellMocks.inputAreaProps.current?.modelSelector.props.profile).toBeNull();
    expect(shellMocks.inputAreaProps.current?.contextChips ?? []).toEqual([]);
  });

  it('opens Models & Providers without Bot management in global Settings', async () => {
    await (
      await import('../../src/modules/chat-shell/components/ChatShellOverlays')
    ).preloadSettingsPanel();
    shellMocks.renderRealSettings.current = true;
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
    });

    await act(async () => {
      shellMocks.inputAreaProps.current!.modelSelector.props.onManageModels({
        profile: null,
        provider: null,
      });
    });

    await act(() => vi.dynamicImportSettled());
    expect(
      renderer!.root.findAllByProps({ 'data-settings-view': 'models' }).length
    ).toBeGreaterThan(0);
    expect(shellMocks.settingsOverlayProps.current?.renderAgentSection).toBeUndefined();
    expect(renderer!.root.findAllByProps({ 'data-settings-model-tab': 'agents' })).toHaveLength(0);
  });

  it('projects durable Hermes handoff attachments into real Context details', async () => {
    shellMocks.sourceSession.handoffContext = {
      schemaVersion: 1,
      objective: 'Review the attached specification',
      originalRequest: 'Continue with evidence',
      facts: [],
      decisions: [],
      completed: [],
      remaining: [],
      risks: [],
      workspace: null,
      attachments: [{ id: 'attachment-1', filename: 'scope-spec.pdf' }],
    };

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    expect(shellMocks.inputAreaProps.current?.contextChips).toEqual([
      expect.objectContaining({
        id: 'oria-core-attachment-attachment-1',
        kind: 'assets',
        label: 'Attachment',
        title: 'scope-spec.pdf',
        canRemove: false,
        contributesToSubmission: false,
      }),
    ]);
  });

  it('routes the existing Duplicate thread affordance to a genuine Hermes branch', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    act(() => shellMocks.sidebarPaneProps.current!.onDuplicateThread('source-a'));

    expect(shellMocks.chat.branchSession).toHaveBeenCalledWith('source-a');
  });

  it('opens the real System Self-Check from an inventory failure action', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    const selector = shellMocks.inputAreaProps.current!.modelSelector as {
      props: { onRunDiagnostics(): void };
    };

    await act(async () => selector.props.onRunDiagnostics());
    await act(() => vi.dynamicImportSettled());

    expect(shellMocks.settingsOverlayProps.current).toMatchObject({
      isOpen: true,
      initialSection: 'self-check',
    });
  });

  it('sets an armed Hermes goal from the main Composer and submits the exact kickoff prompt', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    act(() => shellMocks.inputAreaProps.current!.onAddGoal());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('Ship the goal-mode UX'));
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.goalApi.setGoal).toHaveBeenCalledWith({
      sessionId: 'source-a',
      objective: 'Ship the goal-mode UX',
    });
    expect(shellMocks.chat.submitPrompt).toHaveBeenCalledWith(
      'Ship the goal-mode UX',
      [],
      'source-a'
    );
    expect(shellMocks.inputAreaProps.current!.goalArmed).toBe(false);
  });

  it('treats existing composer text as a draft goal when Add goal is selected', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    act(() => shellMocks.inputAreaProps.current!.onInputChange('Ship the goal-mode UX'));
    act(() => shellMocks.inputAreaProps.current!.onAddGoal());
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.goalApi.draftGoal).toHaveBeenCalledWith({
      sessionId: 'source-a',
      objective: 'Ship the goal-mode UX',
    });
    expect(shellMocks.goalApi.setGoal).not.toHaveBeenCalled();
    expect(shellMocks.chat.submitPrompt).toHaveBeenCalledWith(
      'Ship the goal-mode UX with a completion contract',
      [],
      'source-a'
    );
    expect(shellMocks.inputAreaProps.current!.goalArmed).toBe(false);
  });

  it('runs an explicit goal suggestion through the Hermes draft-goal port', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    act(() => shellMocks.inputAreaProps.current!.onInputChange('Goal: Ship the approvals UI'));
    expect(shellMocks.inputAreaProps.current!.goalSuggestionVisible).toBe(true);
    act(() => shellMocks.inputAreaProps.current!.onArmGoalFromDraft());
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.goalApi.draftGoal).toHaveBeenCalledWith({
      sessionId: 'source-a',
      objective: 'Goal: Ship the approvals UI',
    });
    expect(shellMocks.goalApi.setGoal).not.toHaveBeenCalled();
    expect(shellMocks.chat.submitPrompt).toHaveBeenCalledWith(
      'Goal: Ship the approvals UI with a completion contract',
      [],
      'source-a'
    );
  });

  it('preserves runtime maintenance controls and pending switch across gateway transitions', async () => {
    // This suite pins settings.language to English; recovery copy is localized.
    await (
      await import('../../src/modules/chat-shell/components/ChatShellOverlays')
    ).preloadSettingsPanel();
    stubOfflineRuntimeSettings();
    shellMocks.renderRealSettings.current = true;
    shellMocks.renderRealSidebar.current = true;
    shellMocks.projection.status.state = 'restarting';
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
    });
    await openRuntimeSettingsThroughShell();
    const runtime = renderer!.root.findByProps({ 'data-oria-core-runtime-settings': true });
    expect(renderer!.root.findAllByProps({ 'data-oria-core-backup-pins': true })).toHaveLength(1);
    const switchButton = renderer!.root
      .findAllByType('button')
      .find((node) => node.children.includes('Switch to recovery copy'))!;
    await act(async () => {
      switchButton.props.onClick();
    });
    const pendingSwitch = renderer!.root.findByProps({ 'aria-label': 'Confirm instance switch' });
    const overlay = renderer!.root.findByProps({ 'data-settings-overlay': true });
    for (const state of [
      'ready',
      'restarting',
      'stopping',
      'stopped',
      'starting',
      'ready',
    ] as const) {
      shellMocks.projection.status.state = state;
      await act(async () => {
        renderer!.update(<OriaCoreChatShell />);
      });
      expect(renderer!.root.findByProps({ 'data-oria-core-runtime-settings': true })).toBe(runtime);
      expect(renderer!.root.findByProps({ 'aria-label': 'Confirm instance switch' })).toBe(
        pendingSwitch
      );
      expect(renderer!.root.findByProps({ 'data-settings-overlay': true })).toBe(overlay);
      expect(renderer!.root.findAllByProps({ 'data-oria-core-chat-shell': true })).toHaveLength(
        state === 'stopped' ? 0 : 1
      );
    }
  });

  it('keeps the backup-pin maintenance notice mounted and visible through a maintenance stop', async () => {
    await (
      await import('../../src/modules/chat-shell/components/ChatShellOverlays')
    ).preloadSettingsPanel();
    stubOfflineRuntimeSettings();
    const initialization = window.electronAPI.oriaCoreInitialization as unknown as {
      status: ReturnType<typeof vi.fn>;
    };
    const previousStatus = initialization.status.getMockImplementation();
    // A maintenance (e.g. an import) is running: the main process reports busy.
    initialization.status.mockImplementation(async () => ({
      instances: [{ id: 'recovery-fixture', active: false, original: false }],
      backups: [{ id: 'b1', createdAt: 1_700_000_000, schema: 32, pinned: false, bytes: 10 }],
      busy: true,
    }));
    try {
      shellMocks.renderRealSettings.current = true;
      shellMocks.renderRealSidebar.current = true;
      shellMocks.projection.status.state = 'ready';
      await act(async () => {
        renderer = create(<OriaCoreChatShell />);
      });
      // Open runtime Settings while ready, then let the maintenance stop the gateway.
      await openRuntimeSettingsThroughShell();
      const notice = () =>
        renderer!.root
          .findByProps({ 'data-oria-core-backup-pins': true })
          .findAll((node) => node.props.role === 'alert');
      await vi.waitFor(() => expect(notice()).toHaveLength(1));
      const pins = renderer!.root.findByProps({ 'data-oria-core-backup-pins': true });
      const maintenanceNotice = notice()[0];
      for (const state of ['restarting', 'stopping', 'stopped', 'starting', 'ready'] as const) {
        shellMocks.projection.status.state = state;
        await act(async () => {
          renderer!.update(<OriaCoreChatShell />);
        });
        expect(renderer!.root.findByProps({ 'data-oria-core-backup-pins': true })).toBe(pins);
        expect(notice()).toHaveLength(1);
        expect(notice()[0]).toBe(maintenanceNotice);
        expect(renderer!.root.findAllByProps({ 'data-oria-core-chat-shell': true })).toHaveLength(
          state === 'stopped' ? 0 : 1
        );
      }
    } finally {
      if (previousStatus) initialization.status.mockImplementation(previousStatus);
    }
  });

  it.each(['starting', 'restarting', 'stopped', 'stopping'] as const)(
    'opens runtime Settings while %s',
    async (state) => {
      stubOfflineRuntimeSettings();
      await (
        await import('../../src/modules/chat-shell/components/ChatShellOverlays')
      ).preloadSettingsPanel();
      shellMocks.renderRealSidebar.current = true;
      shellMocks.renderRealSettings.current = true;
      shellMocks.projection.status.state = state;
      await act(async () => {
        renderer = create(<OriaCoreChatShell />);
      });
      expect(renderer!.root.findAllByProps({ 'data-oria-core-chat-shell': true })).toHaveLength(
        state === 'stopped' ? 0 : 1
      );
      await openRuntimeSettingsThroughShell();
      expect(shellMocks.settingsOverlayProps.current).toMatchObject({
        isOpen: true,
        initialSection: state === 'stopped' ? 'terminal-execution' : undefined,
      });
      expect(
        renderer!.root.findByProps({ 'data-settings-nav-item': 'projects-workspaces' }).props[
          'aria-current'
        ]
      ).toBe('page');
    }
  );

  it.each(['invalid', 'crashed'] as const)(
    'retains the runtime repair gate while %s',
    async (state) => {
      shellMocks.projection.status.state = state;
      await act(async () => {
        renderer = create(<OriaCoreChatShell />);
      });
      expect(renderer!.root.findAllByProps({ 'data-oria-core-runtime-repair': true })).toHaveLength(
        1
      );
      expect(
        renderer!.root.findAllByProps({ 'data-oria-core-open-runtime-settings': true })
      ).toHaveLength(0);
    }
  );

  it('routes Settings automations to the embedded automations section without exposing Legacy execution', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    const openCapabilityHub = shellMocks.settingsOverlayProps.current?.onOpenCapabilityHub;

    if (typeof openCapabilityHub === 'function') {
      await act(async () => {
        openCapabilityHub('automations');
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    expect(openCapabilityHub).toBeTypeOf('function');
    // batch-1: capability-kind destinations stay inside Settings (skills/cron/mcp
    // embedded pages) instead of closing Settings for the overlay.
    expect(shellMocks.capabilityHubsOpenHub).not.toHaveBeenCalled();
    expect(shellMocks.settingsOverlayProps.current).toMatchObject({
      isOpen: true,
      initialSection: 'automations',
    });
    expect(shellMocks.legacyAutomationRunNow).not.toHaveBeenCalled();
  });

  // Production break caught: removing the OriaCoreChatShell catalog-to-session label mapping makes
  // this render the immutable profile ID instead of the current user-facing Agent name.
  it('inspects a Bot session with its owning profile and no composer profile picker', async () => {
    shellMocks.renderRealSidebar.current = true;
    // A named session already active in Workbench is visible without Inspect.
    // Start outside that session to exercise the explicit Inspect path.
    shellMocks.projection.activeSessionId = null;
    shellMocks.sourceSession.oriaCoreProfile = 'research';
    shellMocks.projection.sessions = [
      {
        sessionId: 'source-a',
        storedSessionId: 'stored-a',
        profile: 'research',
      },
    ];
    shellMocks.profileCatalog.profiles.push({
      ...shellMocks.profileEntry('research'),
      name: 'Research Team',
    });

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 64f4340f9 hides Bot sessions until Inspect explicitly selects one.
    expect(renderer!.root.findAllByProps({ 'data-sidebar-agent-badge': 'research' })).toHaveLength(
      0
    );
    act(() => shellMocks.sidebarPaneProps.current!.onNew());
    expect(shellMocks.inputAreaProps.current?.onCancelDraft).toBeTypeOf('function');
    const activation = deferred<{ status: 'success' }>();
    shellMocks.chat.activateSession.mockImplementationOnce(() => {
      shellMocks.projection.activeSessionId = 'source-a';
      return activation.promise;
    });
    act(() => shellMocks.botModeOptions.current!.onInspectInWorkbench!('source-a'));
    expect(shellMocks.chat.activateSession).toHaveBeenCalledWith('source-a');
    const initialBadge = renderer!.root.findByProps({
      'data-sidebar-agent-badge': 'research',
    });
    expect(initialBadge.props['data-sidebar-agent-badge']).toBe('research');
    expect(initialBadge.props['aria-label']).toBe('Agent: Research Team');
    expect(initialBadge.children).toEqual(['Research Team']);
    expect(shellMocks.sourceSession.oriaCoreProfile).toBe('research');

    expect(shellMocks.inputAreaProps.current?.sessionId).toBe('source-a');
    expect(shellMocks.inputAreaProps.current?.onCancelDraft).toBeUndefined();
    expect(
      shellMocks.inputAreaProps.current?.identityControls?.props.onSelectProfile
    ).toBeUndefined();
    expect(shellMocks.inputAreaProps.current?.modelSelector.props.profile).toBe('research');
    await act(async () => activation.resolve({ status: 'success' }));
    expect(shellMocks.inputAreaProps.current?.sessionId).toBe('source-a');
    expect(shellMocks.inputAreaProps.current?.modelSelector.props.profile).toBe('research');
  });

  // Production break caught: CodexSidebar accepted automation props, but OriaCoreChatShell never
  // supplied the cron inventory or exact ID-specific capability actions.
  it('passes actionable Hermes cron jobs and exact detail/toggle handlers to the real sidebar boundary', async () => {
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    expect(shellMocks.capabilityHubsRefreshCronJobs).toHaveBeenCalledOnce();
    expect(shellMocks.sidebarPaneProps.current?.automations).toEqual([
      {
        id: 'cron-running',
        name: 'Running cron',
        schedule: 'Every hour',
        status: 'running',
        toggleAction: 'pause',
        threadId: '',
      },
      {
        id: 'cron-failed',
        name: 'Failed cron',
        schedule: 'Every day',
        status: 'error',
        toggleAction: 'pause',
        threadId: '',
      },
      {
        id: 'cron-resumable-error',
        name: 'Resumable error cron',
        schedule: 'Every night',
        status: 'error',
        toggleAction: 'resume',
        threadId: '',
      },
    ]);

    await act(async () => {
      shellMocks.sidebarPaneProps.current!.onSelectAutomation('cron-running');
      await Promise.resolve();
    });
    expect(shellMocks.capabilityHubsOpenHub).not.toHaveBeenCalled();
    expect(shellMocks.settingsOverlayProps.current).toMatchObject({
      isOpen: true,
      initialSection: 'automations',
    });
    expect(shellMocks.capabilityHubsOpenCronJobDetail).toHaveBeenCalledTimes(1);
    expect(shellMocks.capabilityHubsOpenCronJobDetail).toHaveBeenCalledWith('cron-running');

    act(() => shellMocks.sidebarPaneProps.current!.onToggleAutomation('cron-running'));
    act(() => shellMocks.sidebarPaneProps.current!.onToggleAutomation('cron-resumable-error'));
    expect(shellMocks.capabilityHubsPauseCronJob).toHaveBeenCalledTimes(1);
    expect(shellMocks.capabilityHubsPauseCronJob).toHaveBeenCalledWith('cron-running');
    expect(shellMocks.capabilityHubsResumeCronJob).toHaveBeenCalledTimes(1);
    expect(shellMocks.capabilityHubsResumeCronJob).toHaveBeenCalledWith('cron-resumable-error');
  });

  it('renders the failed Cron action as Pause and invokes the exact projected mutation', async () => {
    shellMocks.renderRealSidebar.current = true;
    useRealSidebarStore.setState({ isActivityMode: false, activityFilter: 'all' });
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    // ddc299636 removed the header activity button; retain the cron action contract.
    expect(renderer!.root.findAllByProps({ 'data-sidebar-activity-trigger': true })).toHaveLength(
      0
    );
    expect(renderer!.root.findAllByProps({ 'data-sidebar-automations-dot': true })).toHaveLength(1);
    act(() => useRealSidebarStore.getState().openActivity('all'));
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-activity-filter-trigger': true }).props.onClick()
    );
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-activity-filter': 'all' }).props.onClick()
    );

    const failedRow = renderer!.root.findByProps({
      'data-sidebar-activity-automation': 'cron-failed',
    });
    const pause = failedRow.findByProps({ 'aria-label': 'Pause: Failed cron' });
    expect(failedRow.findAllByProps({ 'aria-label': 'Resume: Failed cron' })).toHaveLength(0);
    act(() => pause.props.onClick());

    expect(shellMocks.capabilityHubsPauseCronJob).toHaveBeenCalledOnce();
    expect(shellMocks.capabilityHubsPauseCronJob).toHaveBeenCalledWith('cron-failed');
    expect(shellMocks.capabilityHubsResumeCronJob).not.toHaveBeenCalled();
  });

  it('omits explicit paused history and renders the resume-capable error action truthfully', async () => {
    shellMocks.renderRealSidebar.current = true;
    useRealSidebarStore.setState({ isActivityMode: false, activityFilter: 'all' });
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    expect(renderer!.root.findAllByProps({ 'data-sidebar-automations-dot': true })).toHaveLength(1);
    act(() => useRealSidebarStore.getState().openActivity('all'));
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-activity-filter-trigger': true }).props.onClick()
    );
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-activity-filter': 'all' }).props.onClick()
    );

    expect(
      renderer!.root.findAllByProps({ 'data-sidebar-activity-automation': 'cron-paused' })
    ).toHaveLength(0);
    const resumableRow = renderer!.root.findByProps({
      'data-sidebar-activity-automation': 'cron-resumable-error',
    });
    const resume = resumableRow.findByProps({
      'aria-label': 'Resume: Resumable error cron',
    });
    act(() => resume.props.onClick());

    expect(shellMocks.capabilityHubsResumeCronJob).toHaveBeenCalledOnce();
    expect(shellMocks.capabilityHubsResumeCronJob).toHaveBeenCalledWith('cron-resumable-error');
    expect(shellMocks.capabilityHubsPauseCronJob).not.toHaveBeenCalled();
  });

  it('invalidates a pending Profile preview before starting archive continuation', async () => {
    const pendingPreview = deferred<OriaCoreProfileHandoffPreview>();
    shellMocks.prepareProfileHandoff.mockReturnValue(pendingPreview.promise);

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    let beginning!: Promise<boolean>;
    await act(async () => {
      beginning = shellMocks.inputAreaProps.current!.onSend();
      await Promise.resolve();
    });

    let continuing!: Promise<void>;
    await act(async () => {
      continuing =
        shellMocks.settingsOverlayProps.current!.semanticArchiveController.onContinue(
          'archived-source'
        );
      await Promise.resolve();
    });
    pendingPreview.resolve(preview());
    await act(async () => {
      await expect(beginning).resolves.toBe(false);
    });

    expect(shellMocks.cancelProfileHandoff).toHaveBeenCalledWith({
      previewToken: 'handoff-source-a',
    });
    expect(shellMocks.handoffDialogProps.current).toBeNull();
    expect(shellMocks.commitProfileHandoff).not.toHaveBeenCalled();

    shellMocks.continuation.resolve!(true);
    await act(async () => {
      await continuing;
    });
    expect(shellMocks.continueFromSemanticArchive).toHaveBeenCalledWith('archived-source');
  });

  it('keeps the Profile command draft when refresh omits the exact committed target', async () => {
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview());
    shellMocks.commitProfileHandoff.mockResolvedValue({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      profile: 'compliance',
      workflowId: 'workflow-source-a',
      handoffId: 'handoff-source-a',
    });
    shellMocks.chat.refreshProfileHandoffSessions.mockResolvedValue({
      status: 'committed',
      sessions: [
        {
          sessionId: 'public-compliance',
          storedSessionId: 'wrong-stored-target',
          profile: 'compliance',
        },
      ],
    });

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    await act(async () => {
      await shellMocks.inputAreaProps.current!.onSend();
    });
    let committedTarget: string | null = 'unexpected';
    await act(async () => {
      committedTarget = await shellMocks.handoffDialogProps.current!.onConfirm();
    });

    expect(committedTarget).toBeNull();
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.input).toBe('/profile compliance');
    expect(shellMocks.handoffDialogProps.current!.phase).toBe('recovery-required');
  });

  it('begins a chained handoff from an authoritative context-only target', async () => {
    shellMocks.sourceSession.messages = [];
    shellMocks.sourceSession.handoffContext = preview().context;
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview());

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.prepareProfileHandoff).toHaveBeenCalledWith({
      sourceSessionId: 'source-a',
      targetProfile: 'compliance',
      attachmentIds: [],
    });
    expect(shellMocks.inputAreaProps.current!.input).toBe('/profile compliance');
  });

  it('begins a handoff from an authoritative persisted session even when it has no messages', async () => {
    shellMocks.sourceSession.messages = [];
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview());

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    await act(async () => {
      await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(shellMocks.prepareProfileHandoff).toHaveBeenCalledTimes(1);
  });

  it('begins a handoff after the locally created conversation receives its first message', async () => {
    shellMocks.projection.sessions = [
      {
        sessionId: 'source-a',
        storedSessionId: 'stored-a',
        profile: 'main',
      },
    ];
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview());

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    await act(async () => {
      await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(shellMocks.prepareProfileHandoff).toHaveBeenCalledTimes(1);
  });

  it('does not begin a handoff from a stale projected active session without an exact authority row', async () => {
    shellMocks.projection.sessions = [];
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview());

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    let submitted = true;
    await act(async () => {
      submitted = await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(submitted).toBe(false);
    expect(shellMocks.prepareProfileHandoff).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.input).toBe('/profile compliance');
  });

  it.each([
    { authorityProfile: null, projectedProfile: 'main' },
    { authorityProfile: 'main', projectedProfile: null },
  ])(
    'fails closed when exact public/stored identity crosses Profile authority ($authorityProfile vs $projectedProfile)',
    async ({ authorityProfile, projectedProfile }) => {
      shellMocks.projection.sessions = [
        {
          sessionId: 'source-a',
          storedSessionId: 'stored-a',
          profile: authorityProfile,
        },
      ];
      shellMocks.sourceSession.oriaCoreProfile = projectedProfile;
      shellMocks.prepareProfileHandoff.mockResolvedValue(preview(projectedProfile));

      await act(async () => {
        renderer = create(<OriaCoreChatShell />);
        await Promise.resolve();
      });
      await act(async () => {
        shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
      });
      let submitted = true;
      await act(async () => {
        submitted = await shellMocks.inputAreaProps.current!.onSend();
      });

      expect(submitted).toBe(false);
      expect(shellMocks.prepareProfileHandoff).not.toHaveBeenCalled();
      expect(shellMocks.inputAreaProps.current!.input).toBe('/profile compliance');
    }
  );

  it('begins a handoff when exact public/stored authority has matching default Profiles', async () => {
    shellMocks.projection.sessions = [
      {
        sessionId: 'source-a',
        storedSessionId: 'stored-a',
        profile: null,
      },
    ];
    shellMocks.sourceSession.oriaCoreProfile = null;
    shellMocks.sourceSession.messages = [];
    shellMocks.prepareProfileHandoff.mockResolvedValue(preview(null));

    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
    await act(async () => {
      shellMocks.inputAreaProps.current!.onInputChange('/profile compliance');
    });
    await act(async () => {
      await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(shellMocks.prepareProfileHandoff).toHaveBeenCalledTimes(1);
  });

  it('passes file, session, and preview action callbacks into the Hermes message surface', async () => {
    // 623a0472a routes projectless file links to fallback viewers. Use a project for rail previews.
    shellMocks.sourceSession.workspaceKind = 'project';
    shellMocks.sourceSession.workspaceRoot = '/workspace/project';
    await act(async () => {
      renderer = create(<OriaCoreChatShell />);
    });

    const messageList = shellMocks.messageListProps.current;
    expect(messageList).not.toBeNull();
    expect(typeof messageList!.onOpenSession).toBe('function');
    expect(typeof messageList!.onNavigateWorkspace).toBe('function');
    expect(typeof messageList!.onOpenPreview).toBe('function');

    await act(async () => {
      await messageList!.onOpenSession('profile/abc');
    });
    expect(shellMocks.chat.refreshSessions).toHaveBeenCalledWith({ requiredProfiles: ['profile'] });
    expect(shellMocks.chat.activateSession).toHaveBeenCalledWith('profile-id');
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalledWith('other-id');
    expect(shellMocks.openThreadWindow).not.toHaveBeenCalled();

    await act(async () => {
      await messageList!.onNavigateWorkspace({
        view: 'file',
        source: 'manual',
        artifact: { type: 'file', path: 'src/main.ts' },
      });
    });
    await act(() => vi.dynamicImportSettled());
    expect(shellMocks.desktopMocks.openPreview).toHaveBeenCalledWith('src/main.ts');

    await act(async () => {
      await messageList!.onOpenPreview('src/preview.ts');
    });
    expect(shellMocks.desktopMocks.openPreview).toHaveBeenCalledWith('src/preview.ts');
  });
});
