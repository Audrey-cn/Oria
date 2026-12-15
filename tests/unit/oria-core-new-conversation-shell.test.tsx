import '@testing-library/jest-dom/vitest';
import { Children, isValidElement } from 'react';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { oriaStarterRoutines } from '../../src/shared/lib/oriaStarterRoutines';
import { McpProfileContext } from '../../src/shared/lib/mcpProfile';
import {
  openConnectorInSettings,
  consumePendingConnectorInspect,
} from '../../src/shared/lib/connectorNavigation';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';
import type { ChatMessage } from '../../src/entities/session';
import {
  createOriaCoreWorkspacePanelState,
  ensureOriaCoreWorkspaceSingletonTab,
  type OriaCoreWorkspacePanelState,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { CodexSidebarModeProvider } from '../../src/widgets/codex-shell';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import { SessionOverviewPopover } from '../../src/modules/oria-shell/components/SessionOverviewPopover';

const browserWindow = window;
const browserElectronApiDescriptor = Object.getOwnPropertyDescriptor(window, 'electronAPI');

const realExistingSession: OriaCoreSessionView = {
  sessionId: 'existing-public',
  storedSessionId: 'existing-stored',
  parentSessionId: null,
  title: 'Existing conversation',
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
  profile: null,
  updatedAt: '2026-08-22T00:00:00.000Z',
  pinned: false,
  semanticArchive: null,
};

const realCreatedSession = {
  sessionId: 'runtime-new',
  storedSessionId: 'stored-new',
  workspaceKind: 'project' as const,
  projectId: 'work-project',
  cwd: '/repo/app',
  profile: 'work',
};

const shellMocks = vi.hoisted(() => {
  const inputAreaProps = { current: null as Record<string, any> | null };
  const useRealInput = { current: false };
  const sidebarProps = { current: null as Record<string, any> | null };
  const messageListProps = { current: null as Record<string, any> | null };
  const headerLayerProps = { current: null as Record<string, any> | null };
  const searchPaletteProps = { current: null as Record<string, any> | null };
  const project = {
    id: 'oria-core-logical-project:app',
    oriaCoreProjectId: 'launch-project',
    name: 'App',
    rootPath: '/repo/app',
    profile: null,
    isAuto: false,
    description: '',
    createdAt: new Date('2026-08-22T00:00:00.000Z'),
    updatedAt: new Date('2026-08-22T00:00:00.000Z'),
    logicalRootKey: 'local\0/repo/app',
    bindings: [
      {
        projectId: 'launch-project',
        profile: null,
        rootPath: '/repo/app',
        name: 'App',
        isAuto: false,
        lastActive: null,
      },
      {
        projectId: 'work-project',
        profile: 'work',
        rootPath: '/repo/app',
        name: 'App',
        isAuto: true,
        lastActive: null,
      },
    ],
  };
  const pickedProject = {
    ...project,
    id: 'oria-core-logical-project:picked',
    oriaCoreProjectId: 'picked-project',
    name: 'Picked',
    rootPath: '/repo/picked',
    logicalRootKey: 'local\0/repo/picked',
    bindings: [
      {
        projectId: 'picked-project',
        profile: 'work',
        rootPath: '/repo/picked',
        name: 'Picked',
        isAuto: false,
        lastActive: null,
      },
    ],
  };
  const durableSession = {
    id: 'durable-1',
    title: 'Durable conversation',
    messages: [
      { id: 'message-1', role: 'user', content: 'Existing work', timestamp: new Date(0) },
    ] as ChatMessage[],
    parentSessionId: undefined as string | undefined,
    storedSessionId: 'stored-durable-1',
    // The existing Recent row belongs to Workbench; named Bot profiles are hidden there.
    oriaCoreProfile: null,
    workspaceKind: 'projectless' as const,
    workspaceRoot: null as string | null,
  };
  const projection = {
    status: { state: 'ready' as const, version: '0.20.0' },
    sessions: [
      {
        sessionId: 'durable-1',
        storedSessionId: 'stored-durable-1',
        parentSessionId: null,
        title: 'Durable conversation',
        workspaceKind: 'projectless' as const,
        projectId: null,
        cwd: null,
        profile: null,
        updatedAt: '2026-08-22T00:00:00.000Z',
        pinned: false,
        semanticArchive: null,
      },
    ] as OriaCoreSessionView[],
    activeSessionId: 'durable-1' as string | null,
    activeTurnStatus: 'idle' as const,
    pendingPrompt: null,
    streamingText: '',
    tools: [],
    approvalsBySession: { 'durable-1': {} },
    subagentActivity: { open: [], groups: [] },
  };
  const startResult = {
    current: { status: 'committed', sessionId: 'runtime-new' } as
      | { status: 'committed'; sessionId: string }
      | { status: 'accepted-reconciled'; sessionId: string }
      | { status: 'accepted-stale' }
      | { status: 'failed'; error: string }
      | { status: 'uncertain'; error: string }
      | { status: 'abandoned' },
  };
  const runtimeDraftAcceptance = { current: null as boolean | null };
  const retainedRightSurface = { current: false };
  const rightPanelFits = { current: true };
  const summaryPinned = { current: false };
  const summaryDisplayMode = { current: 'overlay' as 'overlay' | 'shift' | 'gutter' };
  const summaryContentInset = { current: 0 };
  const chat = {
    projection,
    archivedSessions: [],
    profileHandoffWorkflows: [],
    archivedProfileHandoffWorkflows: [],
    semanticArchiveOperation: null,
    error: null as string | null,
    provisionalSessionId: null,
    sessionsAreAuthoritative: true,
    queueOwner: null,
    reportError: vi.fn((error: string | null) => {
      chat.error = error;
    }),
    enterNewConversationDraft: vi.fn(() => {
      projection.activeSessionId = null;
    }),
    beginSessionCreationIntent: vi.fn(() => ({ generation: 11 })),
    invalidateSessionCreationIntent: vi.fn(),
    isSessionCreationIntentCurrent: vi.fn(() => true),
    startConversation: vi.fn(async (input: Record<string, any>) => {
      await Promise.resolve();
      runtimeDraftAcceptance.current = input.onRuntimeCreated?.() ?? true;
      if (!runtimeDraftAcceptance.current) return { status: 'abandoned' as const };
      const result = startResult.current;
      if (result.status === 'committed') projection.activeSessionId = result.sessionId;
      return result;
    }),
    createSession: vi.fn(async () => 'legacy-created'),
    activateSession: vi.fn(async (sessionId: string) => {
      projection.activeSessionId = sessionId;
      return { status: 'success' as const };
    }),
    closeSession: vi.fn(async () => ({ status: 'committed' as const, successor: null })),
    deleteSession: vi.fn(async () => undefined),
    reassignSessionWorkspace: vi.fn(async () => true),
    refreshProfileHandoffSessions: vi.fn(async () => ({ status: 'committed', sessions: [] })),
    reloadSessions: vi.fn(async () => undefined),
    subscribeHostEvents: vi.fn(() => () => undefined),
    applyReaction: vi.fn(),
    branchSession: vi.fn(async () => true),
    archiveSession: vi.fn(async () => true),
    archiveSessions: vi.fn(async () => ({ failedIds: [] })),
    renameProfileHandoffWorkflow: vi.fn(),
    archiveProfileHandoffWorkflow: vi.fn(),
    restoreProfileHandoffWorkflow: vi.fn(),
    renameSession: vi.fn(),
    toggleSessionPinned: vi.fn(),
    exportSession: vi.fn(),
    deleteArchivedSessions: vi.fn(async () => []),
    restoreSession: vi.fn(),
    deleteArchivedSession: vi.fn(),
    openSemanticArchive: vi.fn(),
    createSemanticArchive: vi.fn(),
    commitSemanticArchive: vi.fn(),
    cancelSemanticArchive: vi.fn(),
    retainSemanticArchiveSource: vi.fn(),
    purgeSemanticArchiveSource: vi.fn(),
    exportSemanticArchiveSource: vi.fn(),
    continueFromSemanticArchive: vi.fn(),
    submitPrompt: vi.fn(async () => undefined),
    interrupt: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    respond: vi.fn(),
    respondApproval: vi.fn(),
  };
  const projectsController = {
    projects: [project, pickedProject],
    selectedProjectId: null,
    projectTerminalTarget: null as
      | import('../../src/modules/oria-shell/hooks/useOriaCoreProjects').OriaCoreProjectTerminalTarget
      | null,
    loadState: 'ready' as const,
    error: null as string | null,
    refresh: vi.fn(async () => [project, pickedProject]),
    selectProject: vi.fn(),
    clearProjectTerminalTarget: vi.fn(() => {
      projectsController.projectTerminalTarget = null;
    }),
    addPath: vi.fn(async () => pickedProject),
    recordWorkspaceSelection: vi.fn(),
    openFolder: vi.fn(),
    openTerminal: vi.fn((project: { id: string; rootPath: string }) => {
      projectsController.projectTerminalTarget = {
        uiId: project.id,
        project: { id: project.id, path: project.rootPath, profile: null, isAuto: false },
      };
    }),
    rename: vi.fn(),
    remove: vi.fn(),
    discardProjectBinding: vi.fn(async () => true),
    ensureProjectForProfile: vi.fn(
      async (
        _project: unknown,
        profile: string | null
      ): Promise<{
        projectId: string;
        cwd: string;
        profile: string | null;
        isAuto: boolean;
        created?: boolean;
      } | null> => ({
        projectId: profile ? 'work-project' : 'launch-project',
        cwd: '/repo/app',
        profile,
        isAuto: true,
        created: false,
      })
    ),
  };
  const selectWorkspace = vi.fn(async () => '/repo/picked');
  const upsertProjectPath = vi.fn();
  const modelCatalogStale = { current: false };
  const modelCatalogReady = { current: true };
  const modelCatalogReasoningEffort = { current: null as string | null };
  const useRealChat = { current: false };
  const loadMessageList = vi.fn(async () => ({
    default: (props: Record<string, unknown>) => {
      shellMocks.messageListProps.current = props;
      return null;
    },
  }));
  const workspaceTopologies = { current: {} as Record<string, OriaCoreWorkspacePanelState> };

  return {
    openPreview: vi.fn(async () => undefined),
    openArtifactPreview: vi.fn(),
    inputAreaProps,
    useRealInput,
    sidebarProps,
    messageListProps,
    headerLayerProps,
    searchPaletteProps,
    project,
    pickedProject,
    durableSession,
    projection,
    startResult,
    runtimeDraftAcceptance,
    retainedRightSurface,
    rightPanelFits,
    summaryPinned,
    summaryDisplayMode,
    summaryContentInset,
    chat,
    projectsController,
    selectWorkspace,
    upsertProjectPath,
    modelCatalogStale,
    modelCatalogReady,
    modelCatalogReasoningEffort,
    useRealChat,
    loadMessageList,
    workspaceTopologies,
  };
});

vi.mock('../../src/stores/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/stores/useAppStore')>();
  const store = actual.useAppStore;
  store.setState({
    settings: {
      ...store.getState().settings,
      language: 'en',
      runMode: 'standard',
      skillCreationMode: 'auto',
    },
    hydrateSettings: vi.fn(async () => undefined),
  });
  return actual;
});

vi.mock('../../src/widgets/composer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/widgets/composer')>();
  return {
    ...actual,
    buildComposerMentionItems: () => [],
    InputArea: (props: Record<string, unknown>) => {
      shellMocks.inputAreaProps.current = props;
      if (shellMocks.useRealInput.current) return <actual.InputArea {...(props as any)} />;
      return shellMocks.useRealChat.current && typeof props.onCancelDraft === 'function' ? (
        <button
          type="button"
          data-oria-core-test-cancel-draft
          onClick={() => (props.onCancelDraft as () => void)()}
        >
          Cancel new conversation
        </button>
      ) : null;
    },
  };
});

vi.mock('../../src/modules/bot-shell/components/BotShell', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/modules/bot-shell/components/BotShell')>();
  return { ...actual, BotShell: vi.fn(actual.BotShell) };
});

vi.mock('../../src/widgets/codex-shell', async () => {
  // ChatShell.utils（证据 chip 回路 2026-08-27 接入）依赖 summary-panel-state 的
  // 模块级几何常量与工厂 —— 展开真值，仅覆写被渲染的组件。
  const sidebarState = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/useSidebarStore')
  >('../../src/widgets/codex-shell/model/useSidebarStore');
  const panelState = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/summary-panel-state')
  >('../../src/widgets/codex-shell/model/summary-panel-state');
  const tabController = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/workspace-tab-controller')
  >('../../src/widgets/codex-shell/model/workspace-tab-controller');
  const shellUtils = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/ui/shell.utils')
  >('../../src/widgets/codex-shell/ui/shell.utils');
  const accessibility = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/ui/workspaceAccessibility')
  >('../../src/widgets/codex-shell/ui/workspaceAccessibility');
  const menuState = await vi.importActual<
    typeof import('../../src/widgets/codex-shell/model/thread-title-menu-state')
  >('../../src/widgets/codex-shell/model/thread-title-menu-state');
  return {
    ...panelState,
    ...tabController,
    ...shellUtils,
    ...accessibility,
    resolveThreadTitleMoveMenuState: menuState.resolveThreadTitleMoveMenuState,
    CodexSidebarModeProvider: vi.fn(
      ({ children }: { children: import('react').ReactNode }) => children
    ),
    GatewayStatusDot: () => null,
    CodexSidePanelClosedGlyph: () => null,
    CodexSidePanelOpenGlyph: () => null,
    CodexSidePanelExpandGlyph: () => null,
    CodexSidePanelRestoreGlyph: () => null,
    ARTIFACT_CREATE_PRESET_PROMPTS: {},
    CodexRunLogModal: () => null,
    CodexProgressDock: () => null,
    CodexProgressPopover: () => null,
    ChatSearchPalette: (props: Record<string, unknown>) => {
      shellMocks.searchPaletteProps.current = props;
      return null;
    },
    SUMMARY_PANEL_FLOATING_TOP_INSET: 58,
    SUMMARY_PANEL_FLOATING_BOTTOM_INSET: 12,
    readSummaryPanelPinned: () => shellMocks.summaryPinned.current,
    reduceSummaryPanelToggle: (state: Record<string, boolean>) => state,
    resolveSummaryPanelContentInset: (
      displayMode: 'overlay' | 'shift' | 'gutter',
      isPinnedOpen: boolean
    ) => (isPinnedOpen && displayMode === 'shift' ? shellMocks.summaryContentInset.current : 0),
    writeSummaryPanelPinned: vi.fn(),
    useSidebarStore: sidebarState.useSidebarStore,
  };
});

vi.mock('../../src/modules/chat-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/chat-shell')>()),
  // barrel 化后 OriaCoreChatShell 经公共入口导入的补充面（跨 slice 边界修复）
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
  ChatShellHeaderLayer: (props: Record<string, unknown>) => {
    shellMocks.headerLayerProps.current = props;
    return null;
  },
  // Marker node so tests can assert the keyed overlay stays mounted.
  ChatShellSettingsOverlay: ({
    isOpen,
    initialSection,
  }: {
    isOpen: boolean;
    initialSection?: string;
  }) => (
    <McpProfileContext.Consumer>
      {(profile) => (
        <div
          data-chat-shell-settings-overlay-stub
          data-settings-open={isOpen}
          data-settings-section={initialSection}
          data-settings-mcp-profile={profile ?? 'default'}
        />
      )}
    </McpProfileContext.Consumer>
  ),
  ChatShellPrInboxOverlay: () => null,
  ChatShellSidebarPane: (props: Record<string, unknown>) => {
    shellMocks.sidebarProps.current = props;
    return null;
  },
  loadMessageList: shellMocks.loadMessageList,
  MIN_RIGHT_PANEL_WIDTH: 320,
  MIN_SIDEBAR_WIDTH: 240,
  PROGRESS_DOCK_GAP: 16,
  RIGHT_PANEL_CLOSE_THRESHOLD: 160,
  SHELL_SURFACE_EASING: 'ease',
  SHELL_SURFACE_TRANSITION_MS: 150,
  SIDEBAR_CLOSE_THRESHOLD: 120,
  useShellLayoutController: ({ isRightPanelOpen }: { isRightPanelOpen: boolean }) => ({
    shellRef: { current: null },
    workspaceStackRef: { current: null },
    isSidebarOpen: true,
    sidebarSurface: { isMounted: true, isExpanded: true, isAnimating: false },
    rightSurface: {
      isMounted:
        (isRightPanelOpen && shellMocks.rightPanelFits.current) ||
        shellMocks.retainedRightSurface.current,
      isExpanded:
        (isRightPanelOpen && shellMocks.rightPanelFits.current) ||
        shellMocks.retainedRightSurface.current,
      isAnimating: false,
    },
    rightPanelFits: shellMocks.rightPanelFits.current,
    makeRoomForRightPanel: vi.fn(),
    progressSurface: {
      isMounted: shellMocks.summaryPinned.current,
      isExpanded: shellMocks.summaryPinned.current,
      isAnimating: false,
    },
    summaryDisplayMode: shellMocks.summaryDisplayMode.current,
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
}));

vi.mock('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace', () => ({
  OriaCoreDesktopWorkspace: (props: object) => (
    <div data-workbench-workspace data-callbacks={props} />
  ),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreChat', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/modules/oria-shell/hooks/useOriaCoreChat')>();
  return {
    ...actual,
    useOriaCoreChat: () =>
      shellMocks.useRealChat.current ? actual.useOriaCoreChat() : shellMocks.chat,
  };
});

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreProjects', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/modules/oria-shell/hooks/useOriaCoreProjects')
  >()),
  oriaCoreProjectRef: (project: Record<string, any>) => ({
    id: project.oriaCoreProjectId ?? project.id,
    path: project.rootPath,
    profile: project.profile ?? null,
    isAuto: project.isAuto ?? false,
  }),
  useOriaCoreProjects: () => shellMocks.projectsController,
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreProfiles', () => ({
  useOriaCoreProfiles: () => ({
    activeProfile: 'work',
    loading: false,
    scope: { kind: 'all' },
    profiles: [
      { name: 'Default', profile: null },
      { name: 'Work', profile: 'work' },
    ],
    select: vi.fn(async () => true),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog', () => ({
  useOriaCoreModelCatalog: ({
    profile,
    sessionId,
  }: {
    profile: string | null;
    sessionId?: string | null;
  }) => ({
    catalog: shellMocks.modelCatalogReady.current
      ? {
          profile,
          current: { provider: 'anthropic', model: 'base-model' },
          sessionCurrent: sessionId ? { provider: 'anthropic', model: 'base-model' } : null,
          deferred: null,
          sessionReasoningEffort: shellMocks.modelCatalogReasoningEffort.current,
          refreshedAt: '2026-08-22T00:00:00.000Z',
          providers: [
            {
              slug: 'anthropic',
              name: 'Anthropic',
              configured: true,
              models: [
                {
                  provider: 'anthropic',
                  model: 'base-model',
                  name: 'Base',
                  supportsFast: true,
                  supportsReasoning: true,
                  reasoningEfforts: ['none', 'medium'],
                },
                {
                  provider: 'anthropic',
                  model: 'draft-model',
                  name: 'Draft',
                  supportsFast: true,
                  supportsReasoning: true,
                  reasoningEfforts: ['none', 'medium'],
                },
              ],
            },
          ],
        }
      : null,
    availableProviders: null,
    stale: shellMocks.modelCatalogStale.current,
    loading: false,
    mutation: { pending: false, error: null },
    error: null,
    refresh: vi.fn(),
    setModel: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreProfileHandoff', () => ({
  useOriaCoreProfileHandoff: () => ({
    preview: null,
    phase: 'idle',
    approvedAttachments: [],
    begin: vi.fn(async () => true),
    commit: vi.fn(),
    cancel: vi.fn(),
    reviseAttachments: vi.fn(),
    openRecoveryTarget: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs', () => ({
  useOriaCoreCapabilityHubs: () => ({
    open: false,
    lists: { cron: [] },
    refreshCronJobs: vi.fn(),
    openHub: vi.fn(),
    openCronJobDetail: vi.fn(),
    pauseCronJob: vi.fn(),
    resumeCronJob: vi.fn(),
    close: vi.fn(),
  }),
}));

const composerCatalogStub = {
  slashCommands: [] as never[],
  listWorkspaceFiles: vi.fn(async () => []),
};

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreComposerCatalog', () => ({
  useOriaCoreComposerCatalog: () => composerCatalogStub,
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreSemanticArchiveBatch', () => ({
  useOriaCoreSemanticArchiveBatch: () => ({}),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface', async () => {
  const { createDesktopSurfaceMock } = await import('./helpers/oria-core-desktop-surface-mock');
  const { useState } = await import('react');
  const topology = await import('../../src/modules/oria-shell/model/oria-core-workspace-topology');
  return {
    useOriaCoreDesktopSurface: ({ activeSessionId }: { activeSessionId: string | null }) => {
      const [, update] = useState(0);
      const current = activeSessionId
        ? (shellMocks.workspaceTopologies.current[activeSessionId] ??
          topology.createOriaCoreWorkspacePanelState())
        : topology.createOriaCoreWorkspacePanelState();
      const apply = (
        change: (state: OriaCoreWorkspacePanelState) => OriaCoreWorkspacePanelState
      ) => {
        if (!activeSessionId) return;
        shellMocks.workspaceTopologies.current[activeSessionId] = change(
          shellMocks.workspaceTopologies.current[activeSessionId] ??
            topology.createOriaCoreWorkspacePanelState()
        );
        update((version) => version + 1);
      };
      const ensure = (
        kind: 'files' | 'changes' | 'terminal' | 'preview' | 'side-chat',
        id: string = kind
      ) => apply((state) => topology.ensureOriaCoreWorkspaceSingletonTab(state, { kind, id }));
      return createDesktopSurfaceMock({
        tabs: current.tabs,
        activeTabId: current.activeTabId,
        selectView: (view) => {
          if (view === 'files' || view === 'changes' || view === 'terminal') ensure(view);
        },
        activateTab: (tabId) =>
          apply((state) => topology.activateOriaCoreWorkspaceTab(state, tabId)),
        closeTab: (tabId) => apply((state) => topology.closeOriaCoreWorkspaceTab(state, tabId)),
        ensurePreviewTab: () => ensure('preview'),
        ensureFilePreviewTab: () => ensure('preview', 'file-preview'),
        ensureSideChatTab: () => ensure('side-chat'),
        openPreview: async (path) => {
          await shellMocks.openPreview(path);
          ensure('preview');
        },
        openArtifactPreview: (artifactId) => {
          shellMocks.openArtifactPreview(artifactId);
          ensure('preview');
        },
      });
    },
  };
});

vi.mock('../../src/modules/oria-shell/hooks/usePreviewCloseChrome', () => ({
  usePreviewCloseChrome: vi.fn(),
}));

vi.mock('../../src/shared/hooks/useMenuRequestEvents', () => ({ useMenuRequestEvents: vi.fn() }));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue', () => ({
  acceptedOriaCoreTurnControl: () => true,
  projectAuthoritativeOriaCoreTurnQueueNavigationTargets: () => [],
  selectOriaCoreTurnQueueTargets: () => ({ activeTarget: null, navigationTargets: [] }),
  useOriaCoreTurnQueue: () => ({
    snapshot: null,
    snapshots: [],
    pendingAction: null,
    reportEvent: vi.fn(),
    enqueue: vi.fn(),
    edit: vi.fn(),
    move: vi.fn(),
    remove: vi.fn(),
    sendNow: vi.fn(),
    resume: vi.fn(),
    adoptSnapshot: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreGoal', () => ({
  isLikelyGoalIntent: () => false,
  useOriaCoreGoal: () => ({
    snapshot: null,
    pendingAction: null,
    draft: vi.fn(),
    set: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clear: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreManagedWorktreeTasks', () => ({
  consumeOriaCoreWorktreeReconcile: () => [],
  useOriaCoreManagedWorktreeTasks: () => ({
    pendingDelete: null,
    isCreating: () => false,
    createTask: vi.fn(),
    requestDelete: vi.fn(),
    confirmDelete: vi.fn(),
    cancelDelete: vi.fn(),
  }),
}));

vi.mock('../../src/modules/oria-shell/hooks/useOriaCorePermissionMode', () => ({
  useOriaCorePermissionMode: () => ({
    state: { currentModeId: 'accept_edits', executionPolicy: 'balanced', availableModes: [] },
    pending: false,
    setMode: vi.fn(),
  }),
}));

vi.mock(
  '../../src/modules/oria-shell/model/projectOriaCoreProductShell',
  async (importOriginal) => ({
    // Keep every real export the shell reaches for (e.g. isOriaCoreInterruptedTurnText)
    // and stub only the projections this suite pins.
    ...(await importOriginal<
      typeof import('../../src/modules/oria-shell/model/projectOriaCoreProductShell')
    >()),
    projectOriaCoreArchivedSessions: () => [],
    projectOriaCoreProductMessages: (messages: readonly unknown[]) => messages,
    projectOriaCoreProductSessions: () =>
      shellMocks.projection.sessions.map((session) => {
        if (session.sessionId === shellMocks.durableSession.id) return shellMocks.durableSession;
        return {
          ...shellMocks.durableSession,
          id: session.sessionId,
          storedSessionId: session.storedSessionId,
          title: session.title,
          oriaCoreProfile: session.profile,
          messages: [],
        };
      }),
    projectOriaCoreSemanticArchiveBatchRecord: (value: unknown) => value,
    projectOriaCoreSemanticArchiveOperation: () => null,
    projectOriaCoreTaskStatus: () => ({}),
    selectOriaCoreProjectSession: () => null,
  })
);

vi.mock('../../src/modules/oria-shell/model/oriaCoreAgentWorkspace', () => ({
  projectOriaCoreAgentWorkspace: (
    sessions: unknown[],
    projects: unknown[],
    _scope: unknown,
    workflows: unknown[]
  ) => ({ sessions, projects, workflows }),
}));

vi.mock('../../src/modules/oria-shell/model/oriaCoreActivityAdapter', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/modules/oria-shell/model/oriaCoreActivityAdapter')
  >()),
  buildOriaCoreActivitySnapshot: () => ({
    runBlocks: [],
    threadView: null,
    approvalPlacements: {},
    statusDigest: null,
    events: [],
    latestEvent: null,
  }),
}));

vi.mock('../../src/modules/oria-shell/model/oriaCoreTurnOutcomes', () => ({
  buildOriaCoreTurnOutcomeIndex: () => ({}),
}));

import { OriaCoreChatShell } from '../../src/modules/oria-shell/components/OriaCoreChatShell';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('Hermes renderer-only new conversation shell', () => {
  let renderer: RenderedTree | undefined;
  const defaultSessions = [...shellMocks.projection.sessions];

  beforeEach(() => {
    useAppStore.getState().setPendingLaunchTask(null);
    useAppStore
      .getState()
      .updateSettings({ defaultLandingMode: 'workbench', onboardingCoachmarkDismissed: true });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useSidebarStore.setState({ agentDisplayMode: 'all', chatSearchOpen: false });
    shellMocks.searchPaletteProps.current = null;
    shellMocks.inputAreaProps.current = null;
    shellMocks.sidebarProps.current = null;
    shellMocks.messageListProps.current = null;
    shellMocks.headerLayerProps.current = null;
    shellMocks.loadMessageList.mockClear();
    shellMocks.projection.activeSessionId = 'durable-1';
    shellMocks.projection.sessions = [...defaultSessions];
    shellMocks.projectsController.projectTerminalTarget = null;
    shellMocks.workspaceTopologies.current = {};
    localStorage.removeItem('new-cc:right-panel-open-by-session:v1');
    localStorage.removeItem('new-cc:right-panel-open:v1');
    shellMocks.durableSession.workspaceRoot = null;
    shellMocks.durableSession.parentSessionId = undefined;
    shellMocks.projection.status = {
      state: 'ready',
      version: '0.20.0',
    } as unknown as (typeof shellMocks.projection)['status'];
    shellMocks.chat.error = null;
    shellMocks.startResult.current = { status: 'committed', sessionId: 'runtime-new' };
    shellMocks.runtimeDraftAcceptance.current = null;
    shellMocks.retainedRightSurface.current = false;
    shellMocks.rightPanelFits.current = true;
    shellMocks.summaryPinned.current = false;
    shellMocks.summaryDisplayMode.current = 'overlay';
    shellMocks.summaryContentInset.current = 0;
    shellMocks.modelCatalogStale.current = false;
    shellMocks.modelCatalogReady.current = true;
    shellMocks.modelCatalogReasoningEffort.current = null;
    shellMocks.useRealChat.current = false;
    shellMocks.useRealInput.current = false;
    for (const mock of [
      shellMocks.chat.reportError,
      shellMocks.chat.enterNewConversationDraft,
      shellMocks.chat.beginSessionCreationIntent,
      shellMocks.chat.invalidateSessionCreationIntent,
      shellMocks.chat.startConversation,
      shellMocks.chat.submitPrompt,
      shellMocks.chat.createSession,
      shellMocks.chat.activateSession,
      shellMocks.chat.branchSession,
      shellMocks.chat.closeSession,
      shellMocks.chat.deleteSession,
      shellMocks.chat.reassignSessionWorkspace,
      shellMocks.projectsController.addPath,
      shellMocks.projectsController.selectProject,
      shellMocks.projectsController.clearProjectTerminalTarget,
      shellMocks.projectsController.recordWorkspaceSelection,
      shellMocks.projectsController.discardProjectBinding,
      shellMocks.projectsController.ensureProjectForProfile,
      shellMocks.selectWorkspace,
      shellMocks.upsertProjectPath,
    ]) {
      mock.mockClear();
    }
    shellMocks.projectsController.error = null;
    shellMocks.projectsController.addPath.mockResolvedValue(shellMocks.pickedProject);
    shellMocks.projectsController.ensureProjectForProfile.mockImplementation(
      async (_project, profile) => ({
        projectId: profile ? 'work-project' : 'launch-project',
        cwd: '/repo/app',
        profile,
        isAuto: true,
        created: false,
      })
    );
    shellMocks.selectWorkspace.mockResolvedValue('/repo/picked');
    vi.stubGlobal('window', {
      dispatchEvent: window.dispatchEvent.bind(window),
      innerWidth: 1440,
      clearTimeout: window.clearTimeout.bind(window),
      setTimeout: window.setTimeout.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {
        filesystem: { selectWorkspace: shellMocks.selectWorkspace },
        worktree: { oriaCore: { reconcile: vi.fn(async () => ({ bindings: [] })) } },
        oriaCore: {
          listProjects: vi.fn(async () => []),
          upsertProjectPath: shellMocks.upsertProjectPath,
          createSemanticArchive: vi.fn(),
          commitSemanticArchive: vi.fn(),
          cancelSemanticArchive: vi.fn(),
          retainSemanticArchiveSource: vi.fn(),
          purgeSemanticArchiveSource: vi.fn(),
          exportArchivedConversations: vi.fn(),
          searchSemanticArchives: vi.fn(),
        },
      },
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    cleanup();
    if (browserElectronApiDescriptor) {
      Object.defineProperty(browserWindow, 'electronAPI', browserElectronApiDescriptor);
    } else {
      Reflect.deleteProperty(browserWindow, 'electronAPI');
    }
    vi.unstubAllGlobals();
  });

  async function renderShell() {
    await act(async () => {
      renderer?.unmount();
      renderer = create(<OriaCoreChatShell />);
      await Promise.resolve();
    });
  }

  const inspectedSessionId = 'inspected-bot-session';
  function seedInspectionSession() {
    shellMocks.projection.sessions.push({
      ...shellMocks.projection.sessions[0],
      sessionId: inspectedSessionId,
      storedSessionId: 'bot-stored',
      profile: 'alpha',
      source: 'bot',
      title: 'Alpha task',
    });
  }
  async function switchMode(mode: 'bots' | 'workbench') {
    const provider = vi.mocked(CodexSidebarModeProvider).mock.lastCall![0];
    await act(async () => provider.modeToggle.props.onSelect(mode));
  }
  async function inspectBot(sessionId = inspectedSessionId) {
    const bot = vi.mocked(BotShell).mock.lastCall![0];
    await act(async () => bot.onInspectInWorkbench(sessionId));
  }

  it.each(['header', 'mode toggle'])(
    'returns from inspection to the empty Workbench via the %s',
    async (route) => {
      seedInspectionSession();
      shellMocks.projection.activeSessionId = null;
      await renderShell();
      await switchMode('bots');
      await inspectBot();
      expect(shellMocks.chat.activateSession).toHaveBeenCalledExactlyOnceWith(inspectedSessionId);
      expect(shellMocks.headerLayerProps.current?.title).toBe('Alpha task');
      expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeTypeOf('function');

      if (route === 'header') {
        await act(async () => shellMocks.headerLayerProps.current!.onReturnToBot());
      } else {
        await switchMode('bots');
      }
      expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
      await switchMode('workbench');
      expect(shellMocks.projection.activeSessionId).toBeNull();
      expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
      expect(renderer!.root.findAllByProps({ 'data-workbench-welcome': true })).toHaveLength(1);
    }
  );

  it.each(['one Bot', 'two Bots'])(
    'restores the original Workbench session after inspecting %s',
    async (inspections) => {
      const inspectAnother = inspections === 'two Bots';
      seedInspectionSession();
      shellMocks.projection.sessions.push({
        ...shellMocks.projection.sessions[1],
        sessionId: 'other-bot-session',
        storedSessionId: 'other-bot-stored',
      });
      await renderShell();
      await act(async () =>
        shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project)
      );
      expect(shellMocks.projectsController.projectTerminalTarget).not.toBeNull();
      await switchMode('bots');
      await inspectBot();
      expect(shellMocks.projectsController.projectTerminalTarget).toBeNull();
      if (inspectAnother) await inspectBot('other-bot-session');
      expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeTypeOf('function');

      await switchMode('bots');
      expect(shellMocks.chat.activateSession.mock.calls).toEqual([
        [inspectedSessionId],
        ...(inspectAnother ? [['other-bot-session']] : []),
        ['durable-1'],
      ]);
      expect(shellMocks.chat.enterNewConversationDraft).not.toHaveBeenCalled();
      await switchMode('workbench');
      expect(shellMocks.headerLayerProps.current?.threadId).toBe('durable-1');
      expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
    }
  );

  it.each(['deleted', 'bot-owned'])(
    'opens Welcome when the previous Workbench session is %s',
    async (reason) => {
      seedInspectionSession();
      await renderShell();
      await switchMode('bots');
      await inspectBot();
      const botSession = shellMocks.projection.sessions[1];
      shellMocks.projection.sessions =
        reason === 'deleted'
          ? [botSession]
          : [{ ...shellMocks.projection.sessions[0], source: 'bot' }, botSession];

      await switchMode('bots');
      expect(shellMocks.chat.activateSession).toHaveBeenCalledExactlyOnceWith(inspectedSessionId);
      expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
      await switchMode('workbench');
      expect(shellMocks.projection.activeSessionId).toBeNull();
      expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
    }
  );

  it('keeps the new Workbench selection when the user navigates away from inspection', async () => {
    seedInspectionSession();
    shellMocks.projection.sessions.push({
      ...shellMocks.projection.sessions[0],
      sessionId: 'durable-2',
      storedSessionId: 'stored-durable-2',
    });
    await renderShell();
    await switchMode('bots');
    await inspectBot();
    await act(async () => shellMocks.sidebarProps.current!.onSelect('durable-2'));
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
    await switchMode('bots');
    await switchMode('workbench');
    expect(shellMocks.chat.activateSession.mock.calls).toEqual([
      [inspectedSessionId],
      ['durable-2'],
    ]);
    expect(shellMocks.chat.enterNewConversationDraft).not.toHaveBeenCalled();
    expect(shellMocks.headerLayerProps.current?.threadId).toBe('durable-2');
  });

  it('keeps a new conversation opened from inspection when returning to Bots', async () => {
    seedInspectionSession();
    await renderShell();
    await switchMode('bots');
    await inspectBot();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    await switchMode('bots');
    await switchMode('workbench');
    expect(shellMocks.chat.activateSession).toHaveBeenCalledExactlyOnceWith(inspectedSessionId);
    expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
    expect(shellMocks.projection.activeSessionId).toBeNull();
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
  });

  it('unwinds inspection even before the active Bot session is projected', async () => {
    seedInspectionSession();
    shellMocks.projection.activeSessionId = null;
    const pending = deferred<{ status: 'success' }>();
    shellMocks.chat.activateSession.mockReturnValueOnce(pending.promise);
    await renderShell();
    await switchMode('bots');
    await inspectBot();
    expect(shellMocks.projection.activeSessionId).toBeNull();
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();

    await switchMode('bots');
    expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ status: 'success' }));
    await switchMode('workbench');
    expect(shellMocks.projection.activeSessionId).toBeNull();
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
  });

  function seedWorkspaceTab(sessionId = 'durable-1') {
    shellMocks.workspaceTopologies.current[sessionId] = ensureOriaCoreWorkspaceSingletonTab(
      createOriaCoreWorkspacePanelState(),
      { kind: 'files', id: 'files' }
    );
  }

  it('branches the clicked message at its persisted Hermes row rather than its UI id or the tail', async () => {
    const { projectOriaCoreProductMessages } = await vi.importActual<
      typeof import('../../src/modules/oria-shell/model/projectOriaCoreProductShell')
    >('../../src/modules/oria-shell/model/projectOriaCoreProductShell');
    const original = shellMocks.durableSession.messages;
    shellMocks.durableSession.messages = projectOriaCoreProductMessages(
      [
        {
          id: 'history-durable-1-row-42',
          rowId: 42,
          role: 'assistant',
          content: 'Earlier answer',
        },
        {
          id: 'history-durable-1-row-99',
          rowId: 99,
          role: 'assistant',
          content: 'Latest answer',
        },
      ],
      new Date(0)
    );
    try {
      await renderShell();
      await act(async () =>
        shellMocks.messageListProps.current!.onBranchToNewChat('history-durable-1-row-42')
      );
      expect(shellMocks.chat.branchSession).toHaveBeenCalledExactlyOnceWith('durable-1', 42);
    } finally {
      shellMocks.durableSession.messages = original;
    }
  });

  it.each([undefined, 0, -1, 1.5, Number.NaN])(
    'reports an unavailable branch anchor (%s) without creating a whole-thread copy',
    async (oriaCoreRowId) => {
      const original = shellMocks.durableSession.messages;
      shellMocks.durableSession.messages = [
        {
          id: 'unpersisted-answer',
          role: 'assistant',
          content: 'Latest answer',
          timestamp: new Date(0),
          oriaCoreRowId,
        },
      ];
      try {
        await renderShell();
        await act(async () =>
          shellMocks.messageListProps.current!.onBranchToNewChat('unpersisted-answer')
        );
        expect(shellMocks.chat.branchSession).not.toHaveBeenCalled();
        expect(shellMocks.chat.reportError).toHaveBeenCalledWith(
          expect.stringMatching(/saved|persisted/i)
        );
      } finally {
        shellMocks.durableSession.messages = original;
      }
    }
  );

  it('shows the loaded parent title and returns to that parent conversation from the lineage bar', async () => {
    shellMocks.durableSession.parentSessionId = 'parent-public';
    shellMocks.projection.sessions.push({
      ...shellMocks.projection.sessions[0],
      sessionId: 'parent-public',
      title: 'Original design',
    });
    try {
      await renderShell();
      await act(async () => {
        shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project);
      });
      const lineage = renderer!.root.findByProps({ 'data-oria-core-conversation-lineage': true });
      const button = lineage.findByType('button');
      expect(
        button
          .findAllByType('span')
          .map((node) => node.children.join(''))
          .join(' ')
      ).toContain('Branched from · Original design');
      await act(async () => button.props.onClick());
      expect(shellMocks.chat.activateSession).toHaveBeenCalledExactlyOnceWith('parent-public');
      expect(shellMocks.projectsController.projectTerminalTarget).toBeNull();

      await act(async () => renderer!.update(<OriaCoreChatShell />));
      await act(async () => {
        shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project);
      });
      await act(async () => shellMocks.headerLayerProps.current!.onNavigateBack());
      expect(shellMocks.chat.activateSession).toHaveBeenLastCalledWith('durable-1');
      expect(shellMocks.projectsController.projectTerminalTarget).toBeNull();
      await act(async () => renderer!.update(<OriaCoreChatShell />));
      await act(async () => shellMocks.headerLayerProps.current!.onNavigateForward());
      expect(shellMocks.chat.activateSession).toHaveBeenLastCalledWith('parent-public');
    } finally {
      shellMocks.projection.sessions.pop();
    }
  });

  it('keeps an unloaded parent reachable with a graceful lineage title', async () => {
    shellMocks.durableSession.parentSessionId = 'unloaded-parent';
    await renderShell();
    const lineage = renderer!.root.findByProps({ 'data-oria-core-conversation-lineage': true });
    const button = lineage.findByType('button');
    expect(
      button
        .findAllByType('span')
        .map((node) => node.children.join(''))
        .join(' ')
    ).toContain('Branched from · Parent conversation');
    await act(async () => button.props.onClick());
    expect(shellMocks.chat.activateSession).toHaveBeenCalledExactlyOnceWith('unloaded-parent');
  });

  it('hides the previous conversation lineage while composing a new root conversation', async () => {
    shellMocks.durableSession.parentSessionId = 'previous-parent';
    await renderShell();
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-conversation-lineage': true })
    ).toHaveLength(1);
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-conversation-lineage': true })
    ).toHaveLength(0);
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])(
    'opens the global search palette with the shell shortcut %o',
    async (modifier) => {
      await renderShell();
      expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
      expect(shellMocks.searchPaletteProps.current).toBeNull();
      await act(async () =>
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true, ...modifier })
        )
      );
      expect(shellMocks.searchPaletteProps.current?.isOpen).toBe(true);
      await act(async () => shellMocks.searchPaletteProps.current!.onClose());
      expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
      await act(async () => renderer!.unmount());
      renderer = undefined;
      await act(async () =>
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', bubbles: true, ...modifier })
        )
      );
      expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
    }
  );

  it('uses the sidebar project selection path from the global search palette', async () => {
    await renderShell();
    const summary = shellMocks.headerLayerProps.current!.headerActions.find(
      (action: { actionId: string }) => action.actionId === 'thread-summary-toggle'
    );
    expect(summary).toBeUndefined();
    await act(async () => useSidebarStore.getState().setChatSearchOpen(true));
    await act(async () =>
      shellMocks.searchPaletteProps.current!.onSelectProject(shellMocks.project)
    );
    expect(shellMocks.projectsController.selectProject).toHaveBeenCalledWith(shellMocks.project);
    expect(shellMocks.searchPaletteProps.current!.onSelectProject).toBe(
      shellMocks.sidebarProps.current!.onSelectProject
    );
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('opens history for the sidebar thread when both history readers are available', async () => {
    const getHistoryTimeline = vi.fn().mockResolvedValue({ entries: [], nextCursor: null });
    const getAnchoredHistory = vi.fn();
    expect(window.electronAPI.oriaCore.getHistoryTimeline).toBeUndefined();
    await renderShell();
    expect(shellMocks.sidebarProps.current!.onOpenThreadHistory).toBeUndefined();

    Object.assign(window.electronAPI.oriaCore, { getHistoryTimeline, getAnchoredHistory });
    await renderShell();
    expect(shellMocks.headerLayerProps.current!.headerActions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ actionId: 'thread-history' })])
    );
    await act(async () => shellMocks.sidebarProps.current!.onOpenThreadHistory('sidebar-thread'));
    await act(async () => vi.dynamicImportSettled());
    expect(getHistoryTimeline).toHaveBeenCalledWith({ sessionId: 'sidebar-thread', afterRowId: 0 });
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
  });

  it('hydrates saved reasoning after the session catalog arrives and preserves subsequent intent', async () => {
    shellMocks.modelCatalogReady.current = false;
    await renderShell();
    expect(
      shellMocks.inputAreaProps.current!.modelSelector.props.capabilitySelection.reasoningEffort
    ).toBeNull();
    shellMocks.modelCatalogReady.current = true;
    shellMocks.modelCatalogReasoningEffort.current = 'none';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(
      shellMocks.inputAreaProps.current!.modelSelector.props.capabilitySelection.reasoningEffort
    ).toBe('none');

    act(() =>
      shellMocks.inputAreaProps.current!.modelSelector.props.onCapabilitySelectionChange({
        fast: false,
        reasoningEffort: 'high',
        reasoningIntent: 'deep',
      })
    );
    shellMocks.modelCatalogReasoningEffort.current = 'medium';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(
      shellMocks.inputAreaProps.current!.modelSelector.props.capabilitySelection
    ).toMatchObject({
      reasoningEffort: 'high',
      reasoningIntent: 'deep',
    });
  });

  it('reuses the MessageList warmup started before mounting a new conversation', async () => {
    const { prepareWorkspaceCode } = await import('../../src/modules/oria-shell/model/appWarmup');
    shellMocks.projection.activeSessionId = null;
    await prepareWorkspaceCode();
    expect(shellMocks.loadMessageList).toHaveBeenCalledOnce();
    await renderShell();
    expect(shellMocks.loadMessageList).toHaveBeenCalledOnce();
  });

  it('reserves space inside the conversation when Overview is docked beside it', async () => {
    await renderShell();
    const headerContent = shellMocks.headerLayerProps.current!.sessionOverview;
    const overview = Children.toArray(headerContent.props.children).find(
      (child) => isValidElement(child) && child.type === SessionOverviewPopover
    );
    if (!isValidElement<React.ComponentProps<typeof SessionOverviewPopover>>(overview)) {
      throw new Error('Expected SessionOverviewPopover in the header slot');
    }

    await act(async () => overview.props.onDockedChange?.(true));

    const surface = renderer!.root.findByProps({ 'data-shell-main-surface': true });
    expect(surface.props['data-overview-docked']).toBe('true');
    expect(surface.props.style.paddingRight).toBeUndefined();
    expect(shellMocks.messageListProps.current?.contentRightInset).toBe(312);
    expect(shellMocks.inputAreaProps.current?.rightInset).toBe(312);

    await act(async () => overview.props.onOpenTool('files'));

    expect(surface.props['data-overview-docked']).toBeUndefined();
    expect(shellMocks.messageListProps.current?.contentRightInset).toBe(0);
    expect(shellMocks.inputAreaProps.current?.rightInset).toBe(0);
  });

  it('ignores persisted radar shift preferences and keeps the conversation at full width', async () => {
    shellMocks.summaryPinned.current = true;
    shellMocks.summaryDisplayMode.current = 'shift';
    shellMocks.summaryContentInset.current = 316;

    await renderShell();

    const column = renderer!.root.findByProps({ 'data-oria-core-conversation-column': true });
    expect(column.props.style?.paddingRight ?? 0).toBe(0);
    expect(column.findByProps({ 'data-oria-core-conversation-canvas': true })).toBeTruthy();
    expect(column.findByProps({ 'data-oria-core-composer': true })).toBeTruthy();
    expect(shellMocks.messageListProps.current?.contentRightInset).toBe(0);
    expect(shellMocks.inputAreaProps.current?.rightInset).toBe(0);
  });

  it('retired pinned summary: overlay/legacy claims never shift thread content', async () => {
    // 波 2 G6 勘误精神保留：legacy 浮层/置顶口径不得产生偏移——overlay 模式下
    // 即使 canned inset 残留非零也不让宽（真实 resolver：非 shift 恒 0）。
    shellMocks.summaryPinned.current = true;
    shellMocks.summaryDisplayMode.current = 'overlay';
    shellMocks.summaryContentInset.current = 316;

    await renderShell();

    expect(shellMocks.messageListProps.current?.contentRightInset).toBe(0);
    expect(shellMocks.inputAreaProps.current?.rightInset).toBe(0);
  });

  it('hides every right-panel entry and ignores toggles in a new conversation', async () => {
    seedWorkspaceTab();
    localStorage.setItem('new-cc:right-panel-open:v1', 'true');
    localStorage.setItem(
      'new-cc:right-panel-open-by-session:v1',
      JSON.stringify({ 'durable-1': true })
    );
    shellMocks.projection.activeSessionId = null;
    shellMocks.retainedRightSurface.current = true;
    await renderShell();

    expect(shellMocks.headerLayerProps.current!.capabilities.workspace).toBe(false);
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(
      shellMocks.headerLayerProps.current!.headerActions.map(
        (action: { actionId: string }) => action.actionId
      )
    ).not.toContain('thread-panel-toggles');
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(
      renderer!.root.findByProps({ 'data-shell-right-surface-row': true }).props.style
        .gridTemplateColumns
    ).toBe('100% 0px');

    shellMocks.projection.activeSessionId = 'durable-1';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
  });

  it('restores each session right-panel preference on switches and reloads', async () => {
    seedWorkspaceTab();
    seedWorkspaceTab('plain-chat');
    await renderShell();
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);

    shellMocks.projection.activeSessionId = 'plain-chat';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(
      JSON.parse(localStorage.getItem('new-cc:right-panel-open-by-session:v1')!)
    ).toMatchObject({ 'durable-1': true, 'plain-chat': false });

    shellMocks.projection.activeSessionId = 'durable-1';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
    await act(async () => renderer!.unmount());
    await renderShell();
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
    shellMocks.projection.activeSessionId = 'plain-chat';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
  });

  it('collapses a stale open preference on mount when the session has no tabs, but allows explicit toggle', async () => {
    localStorage.setItem(
      'new-cc:right-panel-open-by-session:v1',
      JSON.stringify({ 'durable-1': true })
    );
    await renderShell();
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(shellMocks.workspaceTopologies.current['durable-1']?.tabs ?? []).toEqual([]);
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
    expect(
      JSON.parse(localStorage.getItem('new-cc:right-panel-open-by-session:v1')!)
    ).toMatchObject({ 'durable-1': true });
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
  });

  it.each([
    ['changes', 'changes'],
    ['files', 'files'],
    ['terminal', 'terminal'],
    ['browser', 'preview'],
  ] as const)(
    'opens the first %s tab through the header Overview wiring and collapses after closing it',
    async (tool, kind) => {
      await renderShell();
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
      const headerContent = shellMocks.headerLayerProps.current!.sessionOverview;
      const overview = Children.toArray(headerContent.props.children).find(
        (child) => isValidElement(child) && child.type === SessionOverviewPopover
      );
      if (!isValidElement<React.ComponentProps<typeof SessionOverviewPopover>>(overview)) {
        throw new Error('Expected SessionOverviewPopover in the header slot');
      }
      expect(overview.props.sessionId).toBe('durable-1');
      await act(async () => overview.props.onOpenTool(tool));
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
      expect(
        shellMocks.workspaceTopologies.current['durable-1'].tabs.map((tab) => tab.kind)
      ).toEqual([kind]);
      const workspace = renderer!.root.findByProps({ 'data-workbench-workspace': true }).props[
        'data-callbacks'
      ];
      await act(async () => workspace.onCloseTab(kind));
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
      expect(shellMocks.workspaceTopologies.current['durable-1'].tabs).toEqual([]);
    }
  );

  it('resets full-width mode when the session panel is closed and reopened', async () => {
    seedWorkspaceTab();
    await renderShell();
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    const action = shellMocks.headerLayerProps.current!.headerActions.find(
      (item: { actionId: string }) => item.actionId === 'thread-right-panel-full-width-toggle'
    );
    await act(async () => action.render().props.onClick());
    expect(shellMocks.headerLayerProps.current!.isRightPanelFullWidth).toBe(true);
    const workspace = renderer!.root.findByProps({ 'data-workbench-workspace': true }).props[
      'data-callbacks'
    ];
    await act(async () => workspace.onRequestClose());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(shellMocks.headerLayerProps.current!.isRightPanelFullWidth).toBe(false);
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
    expect(shellMocks.headerLayerProps.current!.isRightPanelFullWidth).toBe(false);
  });

  it('keeps chat interactive when a full-width workspace no longer fits and restores it on resize', async () => {
    seedWorkspaceTab();
    await renderShell();
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    const fullWidth = shellMocks.headerLayerProps.current!.headerActions.find(
      (item: { actionId: string }) => item.actionId === 'thread-right-panel-full-width-toggle'
    );
    await act(async () => fullWidth.render().props.onClick());
    const grid = () => renderer!.root.findByProps({ 'data-shell-right-surface-row': true });
    const chat = () => renderer!.root.findByProps({ 'data-shell-main-surface': true }).parent!;
    const panel = () => renderer!.root.findByProps({ 'data-shell-right-surface-slot': true });
    expect(grid().props.style.gridTemplateColumns).toBe('0px 100%');
    expect(chat().props.inert).toBe(true);

    shellMocks.rightPanelFits.current = false;
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(grid().props.style.gridTemplateColumns).toBe('100% 0px');
    expect(chat().props.inert).toBe(false);
    expect(panel().props.inert).toBe(true);
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    expect(shellMocks.headerLayerProps.current!.isRightPanelFullWidth).toBe(false);
    expect(
      JSON.parse(localStorage.getItem('new-cc:right-panel-open-by-session:v1')!)
    ).toMatchObject({ 'durable-1': true });

    shellMocks.rightPanelFits.current = true;
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(grid().props.style.gridTemplateColumns).toBe('0px 100%');
    expect(chat().props.inert).toBe(true);
    expect(panel().props.inert).toBe(false);
  });

  it('opens a project terminal from welcome without changing a chat session preference', async () => {
    shellMocks.projection.activeSessionId = null;
    await renderShell();
    await act(async () => {
      shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project);
      renderer!.update(<OriaCoreChatShell />);
    });
    expect(shellMocks.headerLayerProps.current!.capabilities.workspace).toBe(true);
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
    expect(renderer!.root.findAllByProps({ 'data-workbench-workspace': true })).toHaveLength(1);

    shellMocks.projectsController.projectTerminalTarget = null;
    shellMocks.projection.activeSessionId = 'durable-1';
    await act(async () => renderer!.update(<OriaCoreChatShell />));
    expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
  });

  it.each(['launcher', 'existing tab'])(
    'opens the chat workspace when leaving a project terminal through %s',
    async (entry) => {
      if (entry === 'existing tab') seedWorkspaceTab();
      await renderShell();
      await act(async () => {
        shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project);
        renderer!.update(<OriaCoreChatShell />);
      });
      const workspace = renderer!.root.findByProps({ 'data-workbench-workspace': true }).props[
        'data-callbacks'
      ];
      await act(async () => {
        if (entry === 'launcher') workspace.onOpenNewTab('files');
        else workspace.onActivateTab('files');
        renderer!.update(<OriaCoreChatShell />);
      });
      expect(shellMocks.projectsController.projectTerminalTarget).toBeNull();
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
      expect(
        JSON.parse(localStorage.getItem('new-cc:right-panel-open-by-session:v1')!)
      ).toMatchObject({ 'durable-1': true });
    }
  );

  it.each(['file', 'artifact', 'preview'] as const)(
    'reveals the active session when opening a chat %s from a project terminal',
    async (kind) => {
      await renderShell();
      await act(async () => {
        shellMocks.sidebarProps.current!.onOpenProjectTerminal(shellMocks.project);
        renderer!.update(<OriaCoreChatShell />);
      });
      expect(shellMocks.projectsController.projectTerminalTarget).not.toBeNull();
      await act(async () => {
        if (kind === 'preview')
          shellMocks.messageListProps.current!.onOpenPreview('outputs/dashboard.html');
        else
          shellMocks.messageListProps.current!.onNavigateWorkspace(
            kind === 'file'
              ? { view: 'file', artifact: { type: 'file', path: 'work/report.md' } }
              : { view: 'artifact', artifact: { type: 'artifact', artifactId: 'report' } }
          );
        renderer!.update(<OriaCoreChatShell />);
      });
      expect(shellMocks.projectsController.projectTerminalTarget).toBeNull();
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
      expect(
        JSON.parse(localStorage.getItem('new-cc:right-panel-open-by-session:v1')!)
      ).toMatchObject({ 'durable-1': true });
      if (kind === 'artifact')
        expect(shellMocks.openArtifactPreview).toHaveBeenCalledWith('report');
      else
        expect(shellMocks.openPreview).toHaveBeenCalledWith(
          kind === 'file' ? 'work/report.md' : 'outputs/dashboard.html'
        );
    }
  );

  it('keeps right-panel navigation working when preference storage is unavailable', async () => {
    seedWorkspaceTab();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    try {
      await renderShell();
      await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(true);
      shellMocks.projection.activeSessionId = 'plain-chat';
      await act(async () => renderer!.update(<OriaCoreChatShell />));
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    } finally {
      write.mockRestore();
    }
  });

  it('keeps one reading width for messages and composer as the workspace takes grid space', async () => {
    seedWorkspaceTab();
    await renderShell();
    const mainSurface = () => renderer!.root.findByProps({ 'data-shell-main-surface': true });
    const grid = () => renderer!.root.findByProps({ 'data-shell-right-surface-row': true });
    const expectSharedWidth = () => {
      expect(mainSurface().props.style['--thread-content-max-width']).toBeUndefined();
      expect(shellMocks.messageListProps.current?.chatMaxWidth).toBe(
        'var(--thread-content-max-width)'
      );
      expect(shellMocks.inputAreaProps.current?.chatMaxWidth).toBe(
        'var(--thread-content-max-width)'
      );
    };
    expect(grid().props.style.gridTemplateColumns).toBe('100% 0px');
    expectSharedWidth();
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    const width = shellMocks.headerLayerProps.current!.rightWorkspaceWidth;
    expect(width).toBeGreaterThan(0);
    expect(grid().props.style.gridTemplateColumns).toBe(`calc(100% - ${width}px) ${width}px`);
    expectSharedWidth();
    await act(async () => shellMocks.headerLayerProps.current!.onToggleWorkspace());
    expect(grid().props.style.gridTemplateColumns).toBe('100% 0px');
    expectSharedWidth();
  });

  it.each(['null', '[]', '{broken', '{"durable-1":"true"}'])(
    'defaults to a closed panel for invalid persisted preferences: %s',
    async (stored) => {
      localStorage.setItem('new-cc:right-panel-open-by-session:v1', stored);
      await renderShell();
      expect(shellMocks.headerLayerProps.current!.isWorkspaceOpen).toBe(false);
    }
  );

  it('does not render the legacy thread fork button in the top-right header', async () => {
    const headerActionIds = () =>
      (shellMocks.headerLayerProps.current!.headerActions as Array<{ actionId: string }>).map(
        (def) => def.actionId
      );

    await renderShell();
    expect(headerActionIds()).not.toContain('thread-fork');

    await act(async () => shellMocks.sidebarProps.current!.onNew());
    expect(headerActionIds()).not.toContain('thread-fork');
  });

  function installRealOriaCoreApi() {
    const createPending = deferred<typeof realCreatedSession>();
    const submitPending = deferred<{ accepted: true }>();
    const authoritativeList = deferred<OriaCoreSessionView[]>();
    const listSessions = vi.fn(
      async (options: { archived?: 'exclude' | 'only'; profile?: string }) => {
        if (options.profile === 'work' && options.archived === 'exclude') {
          return authoritativeList.promise;
        }
        return options.archived === 'only' || options.profile ? [] : [realExistingSession];
      }
    );
    const createSession = vi.fn(() => createPending.promise);
    const activateSession = vi.fn(async (_sessionId: string) => undefined);
    const getHistory = vi.fn(async (_sessionId: string) => []);
    const submitPrompt = vi.fn(() => submitPending.promise);
    const closeSession = vi.fn(async () => undefined);
    const localStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };

    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('window', {
      dispatchEvent: window.dispatchEvent.bind(window),
      innerWidth: 1440,
      clearTimeout: window.clearTimeout.bind(window),
      setTimeout: window.setTimeout.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      location: { search: '' },
      localStorage,
      electronAPI: {
        filesystem: { selectWorkspace: shellMocks.selectWorkspace },
        worktree: { oriaCore: { reconcile: vi.fn(async () => ({ bindings: [] })) } },
        oriaCore: {
          listProfiles: vi.fn(async () => []),
          listSessions,
          listProfileHandoffWorkflows: vi.fn(async () => ({
            workflows: [],
            handoffs: [],
            tombstones: [],
          })),
          reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
          getStatus: vi.fn(async () => ({
            state: 'ready' as const,
            version: '0.20.0' as const,
            commit: 'fafbdd25ad0e81758df8d30ef34aceb1a8add647' as const,
          })),
          onEvent: vi.fn(() => vi.fn()),
          onStatus: vi.fn(() => vi.fn()),
          activateSession,
          getHistory,
          listApprovals: vi.fn(async () => []),
          activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: '/repo/app' })),
          createSession,
          submitPrompt,
          setPermissionMode: vi.fn(async ({ modeId, executionPolicy }) => ({
            currentModeId: modeId,
            executionPolicy,
            availableModes: [],
          })),
          closeSession,
          createSemanticArchive: vi.fn(),
          commitSemanticArchive: vi.fn(),
          cancelSemanticArchive: vi.fn(),
          retainSemanticArchiveSource: vi.fn(),
          purgeSemanticArchiveSource: vi.fn(),
          exportArchivedConversations: vi.fn(),
          searchSemanticArchives: vi.fn(),
        },
      },
    });

    return {
      createPending,
      submitPending,
      authoritativeList,
      listSessions,
      activateSession,
      getHistory,
      createSession,
      submitPrompt,
      closeSession,
    };
  }

  it('supersedes a pending runtime activation when returning from Bot inspection', async () => {
    shellMocks.useRealChat.current = true;
    const api = installRealOriaCoreApi();
    // On a current bridge, background previews and foreground history are distinct IPCs.
    const page = { messages: [], previousCursor: null };
    const getHistoryWindow = vi.fn(async () => page);
    Object.assign(window.electronAPI.oriaCore, {
      getHistoryWindow,
      prefetchHistoryWindow: vi.fn(async () => page),
    });
    api.listSessions.mockResolvedValue([
      { ...realExistingSession, sessionId: inspectedSessionId, profile: 'alpha', source: 'bot' },
    ]);
    const pending = deferred<undefined>();
    api.activateSession.mockReturnValueOnce(pending.promise);
    await renderShell();
    expect(renderer!.root.findAllByProps({ 'data-workbench-welcome': true })).toHaveLength(1);
    await switchMode('bots');
    await inspectBot();
    expect(api.activateSession).toHaveBeenCalledExactlyOnceWith(inspectedSessionId);
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeTypeOf('function');

    await switchMode('bots');
    await act(async () => pending.resolve(undefined));
    await switchMode('workbench');
    expect(getHistoryWindow).not.toHaveBeenCalledWith({ sessionId: inspectedSessionId });
    expect(api.getHistory).not.toHaveBeenCalledWith(inspectedSessionId);
    expect(shellMocks.headerLayerProps.current?.onReturnToBot).toBeUndefined();
    expect(renderer!.root.findAllByProps({ 'data-workbench-welcome': true })).toHaveLength(1);
  });

  it.each([
    ['global', () => shellMocks.sidebarProps.current!.onNew()],
    ['recent', () => shellMocks.sidebarProps.current!.onNewRecent()],
    ['project', () => shellMocks.sidebarProps.current!.onCreateProjectSession(shellMocks.project)],
  ])('%s New creates only a client draft', async (_origin, invoke) => {
    await renderShell();

    await act(async () => invoke());

    expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.closeSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.deleteSession).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.sessionId).toBe('oria-core-draft');
    expect(
      shellMocks.inputAreaProps.current!.identityControls.props.onSelectProfile
    ).toBeUndefined();
    expect(shellMocks.inputAreaProps.current!.modelSelector.props.profile).toBeNull();
    expect(shellMocks.sidebarProps.current!.sessions).toHaveLength(1);
  });

  it('consumes composer attachments when a draft is replaced or switched to durable', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    const beforeReplacement = shellMocks.inputAreaProps.current!.attachmentConsumeNonce ?? 0;

    await act(async () => shellMocks.sidebarProps.current!.onNewRecent());
    expect(shellMocks.inputAreaProps.current!.attachmentConsumeNonce).toBe(beforeReplacement + 1);
    const beforeSwitch = shellMocks.inputAreaProps.current!.attachmentConsumeNonce;

    await act(async () => shellMocks.sidebarProps.current!.onSelect('durable-1'));
    expect(shellMocks.inputAreaProps.current!.attachmentConsumeNonce).toBe(beforeSwitch + 1);
  });

  it('opens the original conversation by ID from the inbox and protects an unsent draft', async () => {
    const electronAPI = window.electronAPI;
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.projection.activeSessionId = null;
    shellMocks.projection.pendingPromptBuffer = {
      'durable-1': {
        sessionId: 'durable-1',
        kind: 'clarify',
        requestId: 'req-draft-text',
        payload: { question: 'Confirm release target?' },
      },
    };
    try {
      render(<OriaCoreChatShell />);
      await act(async () => shellMocks.sidebarProps.current!.onNew());
      await act(async () => shellMocks.inputAreaProps.current!.onInputChange('My original draft'));
      fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
      expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Keep draft' }));
      expect(shellMocks.inputAreaProps.current!.input).toBe('My original draft');
      fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Discard draft and open' }));
      expect(shellMocks.chat.activateSession).toHaveBeenCalledWith('durable-1');
    } finally {
      shellMocks.projection.pendingPromptBuffer = {};
    }
  });

  it('protects an attachment-only draft when opening from inbox, and keeps attachments when picking the first folder', async () => {
    const electronAPI = window.electronAPI;
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        ...electronAPI,
        filesystem: {
          ...electronAPI.filesystem,
          selectWorkspace: vi.fn(async () => '/repo/picked'),
        },
      },
    });
    shellMocks.projection.activeSessionId = null;
    shellMocks.projection.pendingPromptBuffer = {
      'durable-1': {
        sessionId: 'durable-1',
        kind: 'clarify',
        requestId: 'req-draft-att',
        payload: { question: 'Confirm attachment target?' },
      },
    };
    try {
      render(<OriaCoreChatShell />);
      await act(async () => shellMocks.inputAreaProps.current!.onDraftAttachmentsChange(true));
      fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
      expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Keep draft' }));
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Inbox' })).getByRole('button', {
          name: /Close|关闭/,
        })
      );
      const nonce = shellMocks.inputAreaProps.current!.attachmentConsumeNonce;
      await act(async () =>
        shellMocks.inputAreaProps.current!.identityControls.props.onAddProject()
      );
      expect(
        shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace.name.toLowerCase()
      ).toBe('picked');
      expect(shellMocks.inputAreaProps.current!.attachmentConsumeNonce).toBe(nonce);
    } finally {
      shellMocks.projection.pendingPromptBuffer = {};
    }
  });

  it.each([
    ['id', { projectId: 'work-project' }],
    ['path', { workspacePath: '/repo/app/' }],
    ['name', { workspaceName: 'App' }],
    ['inferred path', {}],
    ['inferred name', {}],
  ] as const)('uses the resolved spark %s only for an empty draft', async (kind, association) => {
    vi.stubGlobal('window', browserWindow);
    const existing = window.electronAPI;
    const oldProjects = shellMocks.projectsController.projects;
    const oldSettings = useAppStore.getState().settings;
    shellMocks.projectsController.projects = [shellMocks.project, shellMocks.pickedProject];
    try {
      shellMocks.projection.activeSessionId = null;
      useAppStore
        .getState()
        .updateSettings({ autoDreamEnabled: true, dreamConsolidationMode: 'light-model' });
      const title = kind === 'inferred name' ? 'Review App follow-up' : 'Review follow-up';
      const prompt =
        kind === 'inferred path' ? 'Investigate /repo/app next' : 'Investigate the next task';
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        value: {
          ...existing,
          memoryVault: {
            listSparks: async () => [
              {
                ...association,
                id: 'spark',
                qualityVersion: 1,
                insight: 'Examine the two recent notes.',
                linkedNodeIds: ['a', 'b'],
                createdAt: new Date().toISOString(),
                mode: 'light-model',
                title,
                actionPrompt: prompt,
              },
            ],
          },
        },
      });
      render(<OriaCoreChatShell />);
      await act(async () =>
        shellMocks.sidebarProps.current!.onCreateProjectSession(shellMocks.pickedProject)
      );
      const ideas = within(screen.getByRole('region', { name: 'Nightly inspirations' }));
      expect(await ideas.findByRole('heading', { name: title })).toBeVisible();
      expect(shellMocks.inputAreaProps.current!.input).toBe('');
      await act(async () => shellMocks.inputAreaProps.current!.onInputChange('My original draft'));
      fireEvent.click(ideas.getByRole('button', { name: 'Append to current draft' }));
      expect(shellMocks.inputAreaProps.current!.input).toBe('My original draft\n\n' + prompt);
      expect(shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace.name).toBe(
        'Picked'
      );

      await act(async () => shellMocks.inputAreaProps.current!.onInputChange(''));
      fireEvent.click(ideas.getByRole('button', { name: 'Insert request into message' }));
      expect(shellMocks.inputAreaProps.current!.input).toBe(prompt);
      expect(shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace.name).toBe(
        'App'
      );
      expect(shellMocks.chat.submitPrompt).not.toHaveBeenCalled();
    } finally {
      shellMocks.projectsController.projects = oldProjects;
      act(() => useAppStore.setState({ settings: oldSettings }));
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: existing });
    }
  });

  it('keeps a newly picked sidebar project as a client draft until it is submitted', async () => {
    await renderShell();

    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProject({ rootPath: '/repo/picked' })
    );

    expect(shellMocks.projectsController.addPath).not.toHaveBeenCalled();
    expect(shellMocks.upsertProjectPath).not.toHaveBeenCalled();
    expect(shellMocks.chat.enterNewConversationDraft).toHaveBeenCalledOnce();
    expect(shellMocks.projectsController.clearProjectTerminalTarget).toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.sessionId).toBe('oria-core-draft');
    expect(
      shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace
    ).toMatchObject({ key: shellMocks.pickedProject.logicalRootKey });
  });

  it('resolves a newly picked project only when its first draft message is submitted', async () => {
    await renderShell();
    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProject({ rootPath: '/repo/picked' })
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('create the project thread'));
    shellMocks.projectsController.ensureProjectForProfile.mockResolvedValueOnce({
      projectId: 'default-project',
      cwd: '/repo/picked',
      profile: null,
      isAuto: false,
    });

    let accepted!: boolean;
    await act(async () => {
      accepted = await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(accepted).toBe(true);
    expect(shellMocks.upsertProjectPath).not.toHaveBeenCalled();
    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledOnce();
    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        rootPath: '/repo/picked',
        name: 'picked',
        profile: null,
        bindings: [],
      }),
      null
    );
    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.startConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: {
          workspaceKind: 'project',
          projectId: 'default-project',
          cwd: '/repo/picked',
        },
      })
    );
  });

  it('discards a provisionally created project when the first conversation start fails', async () => {
    await renderShell();
    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProject({ rootPath: '/repo/picked' })
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('create the project thread'));
    const binding = {
      projectId: 'picked-project',
      cwd: '/repo/picked',
      profile: 'work',
      isAuto: false,
      created: true,
    };
    shellMocks.projectsController.ensureProjectForProfile.mockResolvedValueOnce(binding);
    shellMocks.startResult.current = { status: 'failed', error: 'Hermes start failed.' };

    let accepted!: boolean;
    await act(async () => {
      accepted = await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(accepted).toBe(false);
    expect(shellMocks.projectsController.discardProjectBinding).toHaveBeenCalledWith(binding);
  });

  it('ignores a stale Add project result after another draft starts', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    const picking = deferred<string>();
    shellMocks.selectWorkspace.mockReturnValueOnce(picking.promise);

    let adding!: Promise<void>;
    await act(async () => {
      adding = shellMocks.inputAreaProps.current!.identityControls.props.onAddProject();
      await Promise.resolve();
    });
    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProjectSession(shellMocks.project)
    );
    await act(async () => {
      picking.resolve(shellMocks.pickedProject.rootPath);
      await adding;
    });

    expect(shellMocks.projectsController.recordWorkspaceSelection).not.toHaveBeenCalled();
    expect(
      shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace
    ).toMatchObject({ key: shellMocks.project.logicalRootKey });
    expect(
      shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace
    ).not.toMatchObject({ key: shellMocks.pickedProject.logicalRootKey });
  });

  it('keeps composer Add project as an unbound draft until submission', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());

    let adding!: Promise<void>;
    await act(async () => {
      adding = shellMocks.inputAreaProps.current!.identityControls.props.onAddProject();
      await adding;
    });

    expect(shellMocks.projectsController.recordWorkspaceSelection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ rootPath: '/repo/picked', bindings: [] }),
      null
    );
    expect(shellMocks.projectsController.addPath).not.toHaveBeenCalled();
    expect(shellMocks.upsertProjectPath).not.toHaveBeenCalled();
    expect(
      shellMocks.inputAreaProps.current!.identityControls.props.selectedWorkspace
    ).toMatchObject({ key: shellMocks.pickedProject.logicalRootKey });

    act(() => shellMocks.inputAreaProps.current!.onInputChange('submit the picked folder'));
    shellMocks.projectsController.ensureProjectForProfile.mockResolvedValueOnce({
      projectId: 'launch-project',
      cwd: '/repo/picked',
      profile: null,
      isAuto: false,
    });
    let accepted!: boolean;
    await act(async () => {
      accepted = await shellMocks.inputAreaProps.current!.onSend();
    });

    expect(accepted).toBe(true);
    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        rootPath: '/repo/picked',
        name: 'picked',
        profile: null,
        bindings: [],
      }),
      null
    );
    expect(shellMocks.chat.startConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: expect.objectContaining({
          workspaceKind: 'project',
          projectId: 'launch-project',
          cwd: '/repo/picked',
        }),
      })
    );
  });

  it('does not start a runtime when binding finishes after the submitted draft was replaced', async () => {
    await renderShell();
    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProjectSession(shellMocks.project)
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('superseded submission'));
    const binding = deferred<{
      projectId: string;
      cwd: string;
      profile: string;
      isAuto: boolean;
    }>();
    shellMocks.projectsController.ensureProjectForProfile.mockReturnValueOnce(binding.promise);

    let sending!: Promise<boolean>;
    await act(async () => {
      sending = shellMocks.inputAreaProps.current!.onSend();
      await Promise.resolve();
    });
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    await act(async () => {
      binding.resolve({
        projectId: 'work-project',
        cwd: '/repo/app',
        profile: 'work',
        isAuto: true,
      });
      await expect(sending).resolves.toBe(false);
    });

    expect(shellMocks.chat.startConversation).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('keeps an accepted first turn stale after navigating to an empty project', async () => {
    const runtimeCreated = deferred<void>();
    const promptAccepted = deferred<void>();
    shellMocks.chat.startConversation.mockImplementationOnce(async (input) => {
      const invalidationsAtStart =
        shellMocks.chat.invalidateSessionCreationIntent.mock.calls.length;
      shellMocks.runtimeDraftAcceptance.current = input.onRuntimeCreated?.() ?? true;
      runtimeCreated.resolve(undefined);
      await promptAccepted.promise;
      if (
        shellMocks.chat.invalidateSessionCreationIntent.mock.calls.length > invalidationsAtStart
      ) {
        return { status: 'accepted-stale' as const };
      }
      shellMocks.projection.activeSessionId = 'runtime-stale';
      return { status: 'committed' as const, sessionId: 'runtime-stale' };
    });
    await renderShell();
    await act(async () =>
      shellMocks.sidebarProps.current!.onCreateProjectSession(shellMocks.project)
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('finish after navigation'));

    let sending!: Promise<boolean>;
    await act(async () => {
      sending = shellMocks.inputAreaProps.current!.onSend();
      await runtimeCreated.promise;
    });
    expect(shellMocks.runtimeDraftAcceptance.current).toBe(true);
    const invalidationsBeforeNavigation =
      shellMocks.chat.invalidateSessionCreationIntent.mock.calls.length;
    const attachmentNonceBeforeNavigation =
      shellMocks.inputAreaProps.current!.attachmentConsumeNonce;

    await act(async () =>
      shellMocks.sidebarProps.current!.onSelectProject(shellMocks.pickedProject)
    );
    await act(async () => {
      promptAccepted.resolve(undefined);
      await expect(sending).resolves.toBe(true);
    });

    expect(shellMocks.chat.invalidateSessionCreationIntent).toHaveBeenCalledTimes(
      invalidationsBeforeNavigation + 1
    );
    expect(shellMocks.inputAreaProps.current!.attachmentConsumeNonce).toBe(
      attachmentNonceBeforeNavigation + 1
    );
    expect(shellMocks.projection.activeSessionId).toBeNull();
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toBeUndefined();
    expect(shellMocks.inputAreaProps.current!.input).toBe('');
  });

  it('cancels or switches away from an unsubmitted draft without a runtime or Recent row', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('discard me'));

    await act(async () => shellMocks.inputAreaProps.current!.onCancelDraft());

    expect(shellMocks.chat.activateSession).toHaveBeenCalledWith('durable-1');
    expect(shellMocks.inputAreaProps.current!.input).toBe('');
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toBeUndefined();
    expect(shellMocks.sidebarProps.current!.sessions).toHaveLength(1);
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.closeSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.deleteSession).not.toHaveBeenCalled();

    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('discard on switch'));
    await act(async () => shellMocks.sidebarProps.current!.onSelect('durable-1'));
    expect(shellMocks.inputAreaProps.current!.input).toBe('');
    expect(shellMocks.chat.activateSession).toHaveBeenLastCalledWith('durable-1');
    expect(shellMocks.sidebarProps.current!.sessions).toHaveLength(1);
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.closeSession).not.toHaveBeenCalled();
  });

  it('records workspace MRU and starts once with the final exact draft snapshot', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() =>
      shellMocks.inputAreaProps.current!.identityControls.props.onSelectWorkspace({
        key: shellMocks.project.logicalRootKey,
      })
    );
    expect(shellMocks.projectsController.recordWorkspaceSelection).toHaveBeenCalledWith(
      shellMocks.project,
      null
    );
    act(() =>
      shellMocks.inputAreaProps.current!.modelSelector.props.onDraftModelChange({
        provider: 'anthropic',
        model: 'draft-model',
      })
    );
    act(() =>
      shellMocks.inputAreaProps.current!.modelSelector.props.onCapabilitySelectionChange({
        fast: true,
        reasoningEffort: 'none',
      })
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('  ship the draft  '));

    expect(shellMocks.chat.startConversation).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.closeSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.deleteSession).not.toHaveBeenCalled();

    let accepted!: boolean;
    await act(async () => {
      accepted = await shellMocks.inputAreaProps.current!.onSend(undefined, ['/repo/app/brief.md']);
    });

    expect(shellMocks.runtimeDraftAcceptance.current).toBe(true);
    expect(accepted).toBe(true);
    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledWith(
      shellMocks.project,
      null
    );
    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.startConversation).toHaveBeenCalledWith({
      workspace: {
        workspaceKind: 'project',
        projectId: 'launch-project',
        cwd: '/repo/app',
      },
      options: {
        fast: true,
        reasoningEffort: 'none',
        modelOverride: {
          catalog: expect.objectContaining({ profile: null }),
          identity: { provider: 'anthropic', model: 'draft-model' },
        },
      },
      text: 'ship the draft',
      attachmentPaths: ['/repo/app/brief.md'],
      intent: { generation: 11 },
      permissionMode: { modeId: 'accept_edits', executionPolicy: 'balanced' },
      onRuntimeCreated: expect.any(Function),
    });
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    // UX-1: committed start already activated in commitCreatedConversation — no second hydrate.
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
  });

  it('shows the submitted draft message immediately without publishing a sidebar session', async () => {
    const promptAccepted = deferred<void>();
    shellMocks.chat.startConversation.mockImplementationOnce(async (input) => {
      shellMocks.runtimeDraftAcceptance.current = input.onRuntimeCreated?.() ?? true;
      await promptAccepted.promise;
      return { status: 'committed' as const, sessionId: 'runtime-new' };
    });
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('explain this project'));
    expect(renderer!.root.findAllByProps({ 'data-workbench-welcome': true })).toHaveLength(1);
    const draftInset = shellMocks.inputAreaProps.current!.rightInset;
    expect(draftInset).toBe(0);

    let sending!: Promise<boolean>;
    await act(async () => {
      sending = shellMocks.inputAreaProps.current!.onSend();
      await vi.waitFor(() => expect(shellMocks.runtimeDraftAcceptance.current).toBe(true));
    });

    expect(renderer!.root.findAllByProps({ 'data-workbench-welcome': true })).toHaveLength(0);
    expect(shellMocks.inputAreaProps.current!.rightInset).toBe(draftInset);
    expect(shellMocks.sidebarProps.current!.sessions).toHaveLength(1);
    expect(shellMocks.messageListProps.current).toMatchObject({
      contentRightInset: draftInset,
      sessionId: 'oria-core-draft',
      isResponding: true,
      messages: [expect.objectContaining({ role: 'user', content: 'explain this project' })],
    });

    await act(async () => {
      promptAccepted.resolve(undefined);
      await expect(sending).resolves.toBe(true);
    });
  });

  it('consumes accepted-stale without surfacing a retryable draft failure', async () => {
    shellMocks.startResult.current = { status: 'accepted-stale' };
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNewRecent());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('accepted elsewhere'));

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toBeUndefined();
    expect(shellMocks.chat.reportError).not.toHaveBeenCalled();
  });

  it('consumes an authoritatively reconciled draft and never creates again on the next send', async () => {
    shellMocks.startResult.current = {
      status: 'accepted-reconciled',
      sessionId: 'runtime-reconciled',
    };
    shellMocks.chat.activateSession.mockImplementationOnce(async (sessionId) => {
      shellMocks.projection.sessions = [
        ...shellMocks.projection.sessions,
        { ...shellMocks.projection.sessions[0], sessionId, storedSessionId: 'stored-reconciled' },
      ];
      shellMocks.projection.activeSessionId = sessionId;
      return { status: 'success' as const };
    });
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('accepted despite lost reply'));

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.activateSession).toHaveBeenCalledWith('runtime-reconciled', {
      preserveInFlight: true,
    });
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toBeUndefined();

    act(() => shellMocks.inputAreaProps.current!.onInputChange('continue the same conversation'));
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(true);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.submitPrompt).toHaveBeenCalledOnce();
    expect(shellMocks.chat.submitPrompt).toHaveBeenCalledWith(
      'continue the same conversation',
      [],
      'runtime-reconciled'
    );
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('keeps an uncertain first submission locked and cancellable without a blind retry', async () => {
    shellMocks.startResult.current = {
      status: 'uncertain',
      error: 'Hermes may have accepted the first prompt. Retry is disabled.',
    };
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('do not duplicate this'));

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.inputAreaProps.current!.input).toBe('do not duplicate this');
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toEqual(expect.any(Function));
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('keeps real-hook uncertainty visible without Retry until the visible Cancel escape', async () => {
    shellMocks.useRealChat.current = true;
    const api = installRealOriaCoreApi();
    await renderShell();
    await vi.waitFor(() => expect(api.listSessions).toHaveBeenCalled());
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('/profile work'));
    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });
    act(() => shellMocks.inputAreaProps.current!.onInputChange('do not duplicate the real turn'));

    let sending!: Promise<boolean>;
    await act(async () => {
      sending = shellMocks.inputAreaProps.current!.onSend();
      await Promise.resolve();
      api.createPending.resolve(realCreatedSession);
      await Promise.resolve();
      api.submitPending.reject(new Error('submit acknowledgement lost'));
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(api.listSessions).toHaveBeenCalledWith({
        archived: 'exclude',
        profile: 'work',
      })
    );
    await act(async () => {
      api.authoritativeList.reject(new Error('authoritative catalogue unavailable'));
      await expect(sending).resolves.toBe(false);
    });

    const recovery = renderer!.root.findByProps({ 'data-oria-shell-error': true });
    expect(recovery.findByType('span').children.join('')).toBe(
      'Delivery is unconfirmed. Check the original conversation before sending again.'
    );
    expect(
      recovery.findAllByType('button').map((button) => button.children.join(''))
    ).not.toContain('Retry');
    expect(renderer!.root.findByProps({ 'data-oria-core-test-cancel-draft': true })).toBeDefined();

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });
    expect(api.createSession).toHaveBeenCalledOnce();
    expect(api.submitPrompt).toHaveBeenCalledOnce();
    expect(api.closeSession).not.toHaveBeenCalled();

    await act(async () => {
      renderer!.root.findByProps({ 'data-oria-core-test-cancel-draft': true }).props.onClick();
      await Promise.resolve();
    });
    expect(renderer!.root.findAllByProps({ 'data-oria-shell-error': true })).toHaveLength(0);
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toBeUndefined();
  });

  it('keeps a failed first submission editable and does not create a second runtime blindly', async () => {
    shellMocks.startResult.current = { status: 'failed', error: 'first submit failed' };
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('retry safely'));

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.inputAreaProps.current!.input).toBe('retry safely');
    expect(shellMocks.inputAreaProps.current!.onCancelDraft).toEqual(expect.any(Function));
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('does not silently replace a stale exact draft model with the Profile default', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() =>
      shellMocks.inputAreaProps.current!.modelSelector.props.onDraftModelChange({
        provider: 'anthropic',
        model: 'draft-model',
      })
    );
    act(() => shellMocks.inputAreaProps.current!.onInputChange('keep exact model'));
    shellMocks.modelCatalogStale.current = true;
    await act(async () => {
      renderer!.update(<OriaCoreChatShell />);
      await Promise.resolve();
    });

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });

    expect(shellMocks.chat.startConversation).not.toHaveBeenCalled();
    expect(shellMocks.inputAreaProps.current!.input).toBe('keep exact model');
    expect(shellMocks.chat.reportError).toHaveBeenCalledWith(
      'The selected model is no longer in the current Agent catalog.'
    );
  });

  it('does not retry an abandoned first submission', async () => {
    shellMocks.startResult.current = { status: 'abandoned' };
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('owned by one intent'));

    await act(async () => {
      await expect(shellMocks.inputAreaProps.current!.onSend()).resolves.toBe(false);
    });

    expect(shellMocks.chat.startConversation).toHaveBeenCalledOnce();
    expect(shellMocks.chat.activateSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
  });

  it('preserves attachments when a client draft Profile command sends no turn', async () => {
    await renderShell();
    await act(async () => shellMocks.sidebarProps.current!.onNew());
    act(() => shellMocks.inputAreaProps.current!.onInputChange('/profile default'));
    const attachmentConsumeNonce = shellMocks.inputAreaProps.current!.attachmentConsumeNonce;

    await act(async () => {
      await expect(
        shellMocks.inputAreaProps.current!.onSend(undefined, ['/repo/app/keep.pdf'])
      ).resolves.toBe(false);
    });

    expect(shellMocks.inputAreaProps.current!.contextChips).toContainEqual(
      expect.objectContaining({ id: 'oria-core-new-conversation-profile', title: 'Default' })
    );
    expect(shellMocks.inputAreaProps.current!.input).toBe('');
    expect(shellMocks.inputAreaProps.current!.attachmentConsumeNonce).toBe(attachmentConsumeNonce);
    expect(shellMocks.chat.startConversation).not.toHaveBeenCalled();
    expect(shellMocks.chat.createSession).not.toHaveBeenCalled();
    expect(shellMocks.chat.closeSession).not.toHaveBeenCalled();

    act(() => shellMocks.inputAreaProps.current!.onInputChange('send with the preserved file'));
    await act(async () => {
      await expect(
        shellMocks.inputAreaProps.current!.onSend(undefined, ['/repo/app/keep.pdf'])
      ).resolves.toBe(true);
    });
    expect(shellMocks.chat.startConversation).toHaveBeenCalledWith(
      expect.objectContaining({ attachmentPaths: ['/repo/app/keep.pdf'] })
    );
  });

  it('uses an exact Profile binding when reassigning an existing durable conversation', async () => {
    await renderShell();
    const namedProfileSession = { ...shellMocks.durableSession, oriaCoreProfile: 'work' };

    await act(async () => {
      await shellMocks.sidebarProps.current!.onReassignSessionWorkspace(
        namedProfileSession,
        shellMocks.project
      );
    });

    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledWith(
      shellMocks.project,
      'work'
    );
    expect(shellMocks.chat.reassignSessionWorkspace).toHaveBeenCalledWith({
      sessionId: 'durable-1',
      target: {
        workspaceKind: 'project',
        project: {
          id: 'work-project',
          path: '/repo/app',
          profile: 'work',
          isAuto: true,
        },
      },
    });
  });

  it('leaves an existing durable conversation in place when exact binding fails', async () => {
    shellMocks.projectsController.ensureProjectForProfile.mockResolvedValueOnce(null);
    await renderShell();
    const namedProfileSession = { ...shellMocks.durableSession, oriaCoreProfile: 'work' };

    await act(async () => {
      await shellMocks.sidebarProps.current!.onReassignSessionWorkspace(
        namedProfileSession,
        shellMocks.project
      );
    });

    expect(shellMocks.projectsController.ensureProjectForProfile).toHaveBeenCalledWith(
      shellMocks.project,
      'work'
    );
    expect(shellMocks.chat.reassignSessionWorkspace).not.toHaveBeenCalled();
  });

  it.each(['starting', 'restarting', 'stopping'])(
    'keeps the workspace mounted without a legacy startup screen while %s',
    async (state) => {
      shellMocks.projection.status = {
        state,
        version: '0.20.0',
      } as unknown as (typeof shellMocks.projection)['status'];

      await renderShell();

      expect(renderer!.root.findAllByProps({ 'data-oria-core-chat-shell': true })).toHaveLength(1);
      expect(renderer!.root.findAllByProps({ 'data-oria-shell-loading': true })).toHaveLength(0);
      expect(renderer!.root.findAllByProps({ 'data-oria-shell-restarting': true })).toHaveLength(0);
      expect(shellMocks.inputAreaProps.current!.agentStatus).toBe('preview');
      expect(
        renderer!.root.findAllByProps({ 'data-chat-shell-settings-overlay-stub': true })
      ).toHaveLength(1);
    }
  );

  it('opens the persisted cooling pool from the Workbench composer', async () => {
    const electronAPI = {
      ...window.electronAPI,
      contextEngine: {
        getCoolingPool: vi.fn().mockResolvedValue({
          ok: true,
          result: [{ id: 'demo', kind: 'skill', name: 'Demo skill', summary: 'A cooled skill' }],
        }),
      },
    };
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.useRealInput.current = true;
    render(<OriaCoreChatShell />);

    const pill = await screen.findByTestId('composer-hygiene-pill');
    expect(pill.textContent).toContain('Cooling 1');
    fireEvent.click(pill);
    expect(
      await screen.findByRole('dialog', { name: 'Context Hygiene · Cooling Pool' })
    ).toBeTruthy();
    expect(screen.getByText('Demo skill')).toBeTruthy();
  });

  it('opens the dictation settings destination from the Workbench microphone', async () => {
    const electronAPI = window.electronAPI;
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.useRealInput.current = true;
    const view = render(<OriaCoreChatShell />);
    await act(async () => Promise.resolve());
    const overlay = view.container.querySelector('[data-chat-shell-settings-overlay-stub]');
    expect(overlay?.getAttribute('data-settings-open')).toBe('false');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    });
    await act(() => vi.dynamicImportSettled());

    expect(overlay?.getAttribute('data-settings-open')).toBe('true');
    expect(overlay?.getAttribute('data-settings-section')).toBe('voice-dictation');
  });

  it('consumes the pre-mount Workbench routine once and prefills its full prompt', async () => {
    const electronAPI = window.electronAPI;
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.useRealInput.current = true;
    const prompt = oriaStarterRoutines[1].enPrompt;
    useAppStore
      .getState()
      .setPendingLaunchTask({ space: 'workbench', prompt, routineId: oriaStarterRoutines[1].id });
    expect(useAppStore.getState().consumePendingLaunchTask('bots')).toBeNull();

    render(<OriaCoreChatShell />);
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox')).value).toBe(prompt);
    expect(useAppStore.getState().pendingLaunchTask).toBeNull();
    expect(useAppStore.getState().consumePendingLaunchTask('workbench')).toBeNull();
  });

  it('preserves both surfaces and the shared settings overlay across a Bot round trip', async () => {
    const electronAPI = window.electronAPI;
    const listProfiles = vi.fn(async () => ['alpha']);
    const listSessions = vi.fn(async () => []);
    const listGroups = vi.fn(async () => ({ rooms: [], next_offset: null }));
    const listTasks = vi.fn(async () => []);
    const onSwitchMode = vi.fn<(listener: (space: 'bots' | 'workbench') => void) => () => void>(
      () => () => {}
    );
    Object.assign(electronAPI.oriaCore, { listProfiles, listSessions });
    Object.assign(electronAPI, {
      notifications: { onSwitchMode },
      oriaCoreRuntime: { listGroups },
      botTaskLedger: { list: listTasks },
    });
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.useRealInput.current = true;
    seedWorkspaceTab();
    localStorage.setItem(
      'new-cc:right-panel-open-by-session:v1',
      JSON.stringify({ 'durable-1': true })
    );
    const view = render(<OriaCoreChatShell />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    const workbench = input.closest('[aria-hidden="false"][class*="h-screen"]');
    const overlay = view.container.querySelector('[data-chat-shell-settings-overlay-stub]');
    const switchToBots = () => act(async () => onSwitchMode.mock.lastCall![0]('bots'));

    await act(() => vi.dynamicImportSettled());
    const preparedBots = view.container.querySelector('[data-shell-surface="bots"]');
    expect(preparedBots?.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
    expect(listTasks).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Preserved Workbench draft' } });
    await switchToBots();
    const bots = await screen.findByRole('region', { name: 'Bots' });
    expect(bots.closest('[data-shell-surface="bots"]')).toBe(preparedBots);
    await act(() => vi.dynamicImportSettled());
    const requests = { listProfiles, listSessions, listGroups, listTasks };
    const initialReads = Object.values(requests).map((request) => request.mock.calls.length);
    expect(initialReads.every((count) => count > 0)).toBe(true);
    expect(input.isConnected).toBe(true);
    expect(workbench?.hasAttribute('inert')).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: '1', metaKey: true })).toBe(true);
    expect(view.container.querySelector('[data-chat-shell-settings-overlay-stub]')).toBe(overlay);

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const search = screen.getByRole('dialog', { name: 'Search Bots & groups' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    });
    expect(bots.closest('[inert]')).toBeTruthy();
    expect(search.closest('[inert]')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Search Bots & groups' })).toBeNull();
    expect(screen.getByRole('textbox')).toBe(input);
    expect(fireEvent.keyDown(document.body, { key: '1', metaKey: true })).toBe(false);
    expect(input.value).toBe('Preserved Workbench draft');
    expect(view.container.querySelector('[data-chat-shell-settings-overlay-stub]')).toBe(overlay);

    const searchWasOpen = useSidebarStore.getState().chatSearchOpen;
    expect(fireEvent.keyDown(document.body, { key: 'k', metaKey: true })).toBe(false);
    expect(useSidebarStore.getState().chatSearchOpen).toBe(!searchWasOpen);
    expect(fireEvent.keyDown(document.body, { key: 'b', metaKey: true })).toBe(true);

    await switchToBots();
    expect(screen.getByRole('region', { name: 'Bots' })).toBe(bots);
    expect(screen.getByRole('dialog', { name: 'Search Bots & groups' })).toBe(search);
    expect(Object.values(requests).map((request) => request.mock.calls.length)).toEqual(
      initialReads
    );
  });

  it.each(['default', 'alpha'])(
    'opens connector cards for the requesting Bot and restores the %s composer scope on ordinary navigation',
    async (composerProfile) => {
      if (composerProfile === 'alpha') {
        seedInspectionSession();
        shellMocks.projection.activeSessionId = inspectedSessionId;
      }
      const electronAPI = window.electronAPI;
      vi.stubGlobal('window', browserWindow);
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
      const view = render(<OriaCoreChatShell />);
      await act(() => vi.dynamicImportSettled());
      const overlay = view.container.querySelector('[data-chat-shell-settings-overlay-stub]');
      const openCard = async (profile: string | null) => {
        await act(async () => {
          openConnectorInSettings('gmail', profile);
        });
        expect(overlay).toHaveAttribute('data-settings-open', 'true');
        expect(overlay).toHaveAttribute('data-settings-section', 'mcp');
        expect(overlay).toHaveAttribute('data-settings-mcp-profile', profile ?? 'default');
      };
      await openCard('alpha');
      await openCard('beta');
      expect(consumePendingConnectorInspect('alpha')).toBeNull();
      expect(consumePendingConnectorInspect('beta')).toBe('gmail');
      await openCard(null);
      await openCard('alpha');
      await act(async () => {
        window.dispatchEvent(new Event('oria:close-settings'));
      });
      expect(overlay).toHaveAttribute('data-settings-open', 'false');
      expect(consumePendingConnectorInspect('alpha')).toBeNull();
      await act(async () => {
        window.dispatchEvent(new CustomEvent('oria:open-settings', { detail: { view: 'mcp' } }));
      });
      expect(overlay).toHaveAttribute('data-settings-mcp-profile', composerProfile);
    }
  );

  it.each(['invalid', 'crashed'])(
    'gives the repair screen control on a Bots launch when %s',
    async (state) => {
      const electronAPI = window.electronAPI;
      vi.stubGlobal('window', browserWindow);
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
      useAppStore.getState().updateSettings({ defaultLandingMode: 'bots', language: 'en' });
      shellMocks.projection.status = {
        state,
        version: '0.20.0',
        commit: 'fixture',
        failure: { code: 'RECOVERY_REQUIRED', message: 'repair required' },
      } as unknown as (typeof shellMocks.projection)['status'];

      const view = render(<OriaCoreChatShell />);
      const openSettings = await screen.findByRole('button', { name: 'Open runtime settings' });
      expect(openSettings.closest('[data-oria-core-runtime-repair]')).toBeTruthy();
      expect(openSettings.closest('[inert], [aria-hidden="true"]')).toBeNull();
      await act(() => vi.dynamicImportSettled());
      expect(
        view.container.querySelector('[data-shell-surface="bots"]')?.hasAttribute('inert')
      ).toBe(true);
      expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
      await act(async () => {
        fireEvent.click(openSettings);
      });
      const overlay = view.container.querySelector('[data-chat-shell-settings-overlay-stub]');
      expect(overlay?.getAttribute('data-settings-open')).toBe('true');
      expect(overlay?.getAttribute('data-settings-section')).toBe('terminal-execution');
    }
  );

  it('preserves the composer draft while runtime transitions disable and restore actual input and submit controls', async () => {
    const electronAPI = window.electronAPI;
    vi.stubGlobal('window', browserWindow);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });
    shellMocks.useRealInput.current = true;
    const view = render(<OriaCoreChatShell />);
    await act(async () => Promise.resolve());
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Keep this draft through recovery' } });
    const submit = view.container.querySelector<HTMLButtonElement>(
      '[data-composer-action="send"]'
    )!;
    expect(input.matches(':disabled')).toBe(false);
    expect(submit.matches(':disabled')).toBe(false);

    const overlay = view.container.querySelector('[data-chat-shell-settings-overlay-stub]');
    for (const state of ['starting', 'restarting', 'stopping']) {
      shellMocks.projection.status = {
        state,
        version: '0.20.0',
      } as unknown as (typeof shellMocks.projection)['status'];
      view.rerender(<OriaCoreChatShell />);
      expect(screen.getByRole('textbox')).toBe(input);
      expect(input.value).toBe('Keep this draft through recovery');
      expect(input.matches(':disabled')).toBe(true);
      expect(submit.matches(':disabled')).toBe(true);
      expect(view.container.querySelector('[data-chat-shell-settings-overlay-stub]')).toBe(overlay);
      expect(view.container.textContent).not.toMatch(
        /Starting Hermes|正在启动 Hermes|Restarting Hermes automatically/
      );
    }

    shellMocks.projection.status = { state: 'ready', version: '0.20.0' };
    view.rerender(<OriaCoreChatShell />);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('Keep this draft through recovery');
    expect(input.matches(':disabled')).toBe(false);
    expect(submit.matches(':disabled')).toBe(false);

    shellMocks.projection.status = {
      state: 'crashed',
      version: '0.20.0',
      commit: 'fixture',
    } as unknown as (typeof shellMocks.projection)['status'];
    view.rerender(<OriaCoreChatShell />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(view.container.querySelector('[data-oria-core-runtime-repair]')).not.toBeNull();
  });

  it('shows the stopped gateway surface instead of a starting notice, with the settings overlay mounted', async () => {
    shellMocks.projection.status = {
      state: 'stopped',
      version: '0.20.0',
      commit: 'fixture',
      stopReason: 'restore-failed',
    } as unknown as (typeof shellMocks.projection)['status'];
    const startGateway = vi.fn(async () => ({ ok: true }));
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({ initialized: true, busy: false, backups: [] })),
        initialize: vi.fn(),
        setBackupPinned: vi.fn(),
        startGateway,
      },
    });
    try {
      await renderShell();

      const textOf = (node: HostNode): string => {
        let text = '';
        const visit = (instance: HostNode) => {
          for (const child of instance.children) {
            if (typeof child === 'string') text += child;
            else visit(child);
          }
        };
        visit(node);
        return text;
      };
      const text = textOf(renderer!.root);
      // A durable stop must never look like a start in progress…
      expect(renderer!.root.findAllByProps({ 'data-oria-shell-stopped': true })).toHaveLength(1);
      expect(renderer!.root.findAllByProps({ 'data-oria-shell-loading': true })).toHaveLength(0);
      expect(renderer!.root.findAllByProps({ 'data-oria-shell-restarting': true })).toHaveLength(0);
      expect(text).not.toContain('Starting Oria Core 0.20.0');
      expect(text).not.toContain('Restarting Oria Core automatically');
      // …and it shows the unified stopped status with the failed-restore
      // follow-through actions (English surface, no leftover CJK).
      expect(text).toContain('Oria Core gateway is stopped.');
      expect(text).toContain('Restore failed');
      expect(text).toContain('Start Oria Core');
      expect(text).toContain('Restore a different backup');
      expect(text).not.toMatch(/[぀-ヿ㐀-鿿]/);
      // The settings overlay stays outside the Workbench surface.
      const stopped = renderer!.root.findByProps({ 'data-oria-shell-stopped': true });
      const overlay = renderer!.root.findByProps({ 'data-chat-shell-settings-overlay-stub': true });
      const workbench = renderer!.root.findByProps({ 'aria-hidden': false, inert: false });
      expect(workbench.findByProps({ 'data-oria-shell-stopped': true })).toBe(stopped);
      expect(
        workbench.findAllByProps({ 'data-chat-shell-settings-overlay-stub': true })
      ).toHaveLength(0);
      expect(overlay).toBeTruthy();
      // Start flows through the gateway start IPC, never the REST sidecar restart.
      const start = renderer!.root.findByProps({ 'data-oria-core-start-gateway': true });
      await act(async () => {
        await start.props.onClick();
      });
      expect(startGateway).toHaveBeenCalledOnce();
    } finally {
      shellMocks.projection.status = {
        state: 'ready',
        version: '0.20.0',
      } as unknown as (typeof shellMocks.projection)['status'];
    }
  });
});
