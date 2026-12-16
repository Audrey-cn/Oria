/**
 * Browser runtime mock — IPC handler implementations (createMockApi).
 * Dev-only module; not included in production builds.
 */

import type {
  AgentPlanApi,
  BrowserViewWorkspaceApi,
  GitPanelWorkspaceApi,
  RsiReviewSnapshot,
  TerminalWorkspaceApi,
  WorkspaceFilesystemApi,
  WorkspaceFsChange,
} from '../../types/electron-api-features';
import type {
  BrowserRuntimeState,
  ElectronApi,
  StreamStartEvent,
  StreamDeltaEvent,
  StreamFinishEvent,
  StreamErrorEvent,
  StreamTextEvent,
  StreamEndEvent,
  ToolApprovalEvent,
  TerminalDataEvent,
  TerminalExitEvent,
  MockContextItem,
  AgentRunEvent,
  MockOriaCoreHostEvent,
  MockManagedWorktree,
  MockSshConnection,
  AutomationItem,
  DatabaseMessage,
  DatabaseProject,
  DatabaseSession,
  MarketplaceSourceItem,
} from './state';
import {
  MOCK_WORKSPACE,
  TERMINAL_DONE_MARKER,
  TERMINAL_DONE_MARKER_PATTERN,
  now,
  delay,
  resolveBrowserMockAuthority,
  previewHistoryMessages,
  resolveBrowserPreviewHistory,
  resolveBrowserSidebarProjectMode,
  saveState,
} from './state';
import {
  pickDesktopPreferences,
  type DesktopPreferences,
} from '../../../electron/shared/desktop-preferences';
import { skillsForState } from './defaults';
import {
  chunkText,
  directoryEntries,
  upsertDirectoryEntry,
  makeUnsubscribe,
  emit,
  classifyRiskFromCommand,
  makeBrowserPreviewImageDataUrl,
} from './handlers-browser';
import { createProfileMockHandlers } from './handlers-profiles';
import { createVaultMock } from './handlers-vault';

export {
  chunkText,
  directoryEntries,
  upsertDirectoryEntry,
  makeUnsubscribe,
  emit,
  classifyRiskFromCommand,
  makeBrowserPreviewImageDataUrl,
} from './handlers-browser';

/**
 * `?mockGit=ready` turns the gitPanel mock into a pretend healthy GitHub CLI
 * environment (ghReady + successful createPr) so the create-PR dialog's form
 * and success states are reachable in the browser preview. Without the param
 * the mocks keep their honest "no gh in a browser" behavior.
 */
function mockGitReady(): boolean {
  return new URLSearchParams(window.location.search).get('mockGit') === 'ready';
}

/**
 * In-memory capability flags for the browser dev surface. The defaults match
 * the main process and the Settings toggle can change them during previews.
 */
const mockFeatureFlags = new Map<string, boolean | string | number>([
  ['experimentalskillinjection', false],
  ['experimentalmcp', false],
  ['autocompactenabled', true],
  ['browserannotationenabled', true],
  ['threaddetaillevelui', true],
  ['sidebardefaultopen', false],
  ['enablecomputeruse', true],
  ['enablebrowser', true],
  ['enablessh', true],
]);

type MockElectronApi = Omit<ElectronApi, 'agent' | 'browserView' | 'terminal' | 'gitPanel'> & {
  agent: AgentPlanApi;
  browserView: BrowserViewWorkspaceApi;
  terminal: TerminalWorkspaceApi;
  gitPanel: GitPanelWorkspaceApi;
  filesystem: Omit<NonNullable<ElectronApi['filesystem']>, keyof WorkspaceFilesystemApi> &
    WorkspaceFilesystemApi;
};

export function createMockApi(state: BrowserRuntimeState): MockElectronApi {
  const preferenceListeners = new Set<(patch: DesktopPreferences) => void>();
  type ThreadTodos = Awaited<ReturnType<NonNullable<AgentPlanApi['replaceThreadTodos']>>>;
  const threadTodos = new Map<string, ThreadTodos>();
  const threadTodosListeners = new Set<Parameters<AgentPlanApi['onThreadTodosChanged']>[0]>();
  let playwrightAutoDownload = false;
  let browserControlScope: string | null = null;
  const browserActivityListeners = new Set<(event: BrowserAgentActivityEvent) => void>();
  const publishBrowserControl = (scopeId: string, controlOwner: 'agent' | 'user') => {
    const event: BrowserAgentActivityEvent = {
      id: `mock-browser-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      tool: controlOwner === 'user' ? 'take-over' : 'hand-back',
      phase: 'control',
      timestamp: Date.now(),
      scopeId,
      controlOwner,
    };
    browserActivityListeners.forEach((listener) => listener(event));
  };
  type WorkspaceValues = Awaited<
    ReturnType<ElectronApi['oriaCore']['getWorkspaceConfig']>
  >['values'];
  const companionConfigs = new Map<string | null, WorkspaceValues>();
  const terminalRoutes = new Map<string | null, string>();
  const mockWorkspaceValues = (profile: string | null): WorkspaceValues =>
    companionConfigs.get(profile) ?? {
      terminalCwd: '.',
      dockerImage: null,
      sshHost: '',
      sshUser: '',
      sshPort: 22,
      sshKey: '',
      deviceAlias: '',
      remoteVncPort: 5900,
      repoScanEnabled: true,
      repoScanRoots: [],
      repoScanExcludePaths: [],
      codeExecutionMode: 'project',
      persistentShell: true,
      envPassthrough: [],
      fileReadMaxChars: 100_000,
    };
  const fallbackModels = new Map<string | null, Array<{ provider: string; model: string }>>();
  const auxiliaryModels = new Map<
    string | null,
    Map<string, { provider: string; model: string; baseUrl: string }>
  >();
  const streamStartListeners = new Set<(event: StreamStartEvent) => void>();
  const streamDeltaListeners = new Set<(event: StreamDeltaEvent) => void>();
  const streamFinishListeners = new Set<(event: StreamFinishEvent) => void>();
  const streamModernErrorListeners = new Set<(event: StreamErrorEvent) => void>();
  const streamTextListeners = new Set<(event: StreamTextEvent) => void>();
  const streamEndListeners = new Set<(event: StreamEndEvent) => void>();
  const streamErrorListeners = new Set<(event: { sessionId: string; error: string }) => void>();
  const runEventListeners = new Set<(event: AgentRunEvent) => void>();
  // Oria Core host events (message.delta/tool.start/…) — the app's oriaCore.onEvent
  // subscription feeds the projection, so this set is what makes browser-preview
  // runs observable (matters for the summary popover output section + create menu).
  const hostEventListeners = new Set<(event: MockOriaCoreHostEvent) => void>();
  const profilesChangedListeners = new Set<
    Parameters<ElectronApi['oriaCore']['onProfilesChanged']>[0]
  >();
  const approvalListeners = new Set<(event: ToolApprovalEvent) => void>();
  const terminalDataListeners = new Set<(event: TerminalDataEvent) => void>();
  const terminalExitListeners = new Set<(event: TerminalExitEvent) => void>();
  const terminalSessions = new Map<
    string,
    { cwd: string; status: 'starting' | 'running' | 'exited' | 'error'; output: string }
  >();
  const terminalEventSequences = new Map<string, number>();
  let mockRunSequence = 0;
  const mockExecutionPolicies = new Map<string, 'strict' | 'balanced' | 'trusted' | 'full-auto'>();
  const mockPermissionModes = new Map<string, 'default' | 'accept_edits' | 'dont_ask'>();
  const mockPermissionState = (
    sessionId: string
  ): Awaited<ReturnType<ElectronApi['oriaCore']['getPermissionMode']>> => ({
    currentModeId: mockPermissionModes.get(sessionId) ?? 'default',
    executionPolicy: mockExecutionPolicies.get(sessionId),
    availableModes: [
      { id: 'default', name: 'Strict', description: 'Ask before edits.' },
      { id: 'accept_edits', name: 'Standard', description: 'Smart approvals.' },
      { id: 'dont_ask', name: 'Full access', description: 'Allow this session.' },
    ],
  });
  const mockPendingApprovals = new Map<
    string,
    {
      id: string;
      settle(choice: 'once' | 'session' | 'always' | 'deny' | 'stop'): void;
    }
  >();
  let mockChatConfigValues: Awaited<
    ReturnType<ElectronApi['oriaCore']['getChatConfig']>
  >['values'] = {
    personality: '',
    timezone: '',
    showReasoning: true,
    imageInputMode: 'auto',
  };
  const isOriaCoreVisualMock = () =>
    resolveBrowserMockAuthority(window.location.search) === 'oriaCore';
  const nextTerminalEventSequence = (sessionId: string) => {
    const sequence = (terminalEventSequences.get(sessionId) ?? 0) + 1;
    terminalEventSequences.set(sessionId, sequence);
    return sequence;
  };
  const emitTerminalData = (sessionId: string, data: string) => {
    const session = terminalSessions.get(sessionId);
    if (session?.status !== 'running') return;
    session.output = (session.output + data).slice(-256_000);
    emit(terminalDataListeners, {
      sessionId,
      data,
      timestamp: now(),
      kind: 'data',
      sequence: nextTerminalEventSequence(sessionId),
    });
  };
  const mockChangedFiles = [
    { path: 'src/app.ts', kind: 'modified' as const, additions: 12, deletions: 3 },
    {
      path: 'src/components/AgentTimeline.tsx',
      kind: 'added' as const,
      additions: 48,
      deletions: 0,
    },
  ];
  const mockChangeStatuses = new Map<string, 'pending' | 'accepted' | 'reverted'>();
  const activeKernelId = 'newcc-native';
  const mockKernelOverrides = new Map<
    string,
    {
      status?: 'ready' | 'not-configured' | 'missing' | 'invalid';
    }
  >();
  const mockKernelCapabilities = {
    streaming: true,
    structuredToolUse: true,
    nativeApproval: false,
    diff: true,
    terminal: true,
    browser: false,
    mcp: false,
    plan: true,
    resume: false,
    subAgent: false,
    usage: false,
    artifacts: true,
    memoryProposals: false,
    skillProposals: false,
  };
  const mockWorkspaceContract = {
    projectRoot: MOCK_WORKSPACE,
    instructionsFile: 'AGENTS.md' as const,
    readablePaths: [MOCK_WORKSPACE],
    writablePaths: [MOCK_WORKSPACE],
    blockedPaths: [
      `${MOCK_WORKSPACE}/.git`,
      `${MOCK_WORKSPACE}/node_modules`,
      `${MOCK_WORKSPACE}/dist`,
      `${MOCK_WORKSPACE}/.log`,
    ],
    allowedTools: [
      'filesystem.read',
      'filesystem.write',
      'shell.run',
      'git.diff',
      'git.status',
      'read_files',
      'search_codebase',
      'run_commands',
      'fetch_web_content',
      'editor',
      'browser_*',
    ],
    memoryPolicy: 'proposal' as const,
    writePolicy: 'diff-review' as const,
  };
  const kernelDescriptors = () =>
    [
      {
        id: 'newcc-native',
        displayName: 'Oria Native',
        description: 'Native runtime · sole orchestrator',
        connectionKind: 'sdk' as const,
        status: 'ready' as const,
        active: activeKernelId === 'newcc-native',
        capabilities: { ...mockKernelCapabilities, browser: true, mcp: true, usage: true },
      },
    ].map((kernel) => ({ ...kernel, ...mockKernelOverrides.get(kernel.id) }));

  const mockManagedWorktrees = new Map(
    (state.oriaCoreWorktrees ?? []).map((binding) => [binding.id, binding])
  );
  const createMockWorktree = (
    id: string,
    repoRoot: string,
    branch: string,
    baseRef: string
  ): MockManagedWorktree => {
    const timestamp = now();
    const separator = repoRoot.includes('\\') ? '\\' : '/';
    const root = repoRoot.replace(/[\\/]+$/, '');
    return {
      id,
      repoRoot,
      gitCommonDir: [root, '.git'].join(separator),
      worktreeRoot: [root, '.oria-worktrees', id].join(separator),
      branch,
      baseRef,
      baseHead: '0'.repeat(40),
      head: '0'.repeat(40),
      state: 'ready',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  };
  const ownedMockWorktree = (sessionId: string, bindingId: string) => {
    const binding = mockManagedWorktrees.get(bindingId);
    return binding?.owner?.storedSessionId === sessionId ? binding : undefined;
  };

  const mockRsiProposals = state.rsiReview?.proposals ?? [];
  const mockRsiArchive = state.rsiReview?.archive ?? [];
  const mockRsiSnapshot = (): RsiReviewSnapshot => ({
    proposals: mockRsiProposals.map((proposal) => ({ ...proposal })),
    archive: mockRsiArchive.map((entry) => ({ ...entry })),
    archiveCount: mockRsiArchive.length,
  });

  type SshApi = NonNullable<ElectronApi['ssh']>;
  const mockSshConnections = new Map(
    (state.sshConnections ?? []).map((connection) => [connection.id, connection])
  );
  const sshAvailabilityListeners = new Set<(enabled: boolean) => void>();
  const sshStatusListeners = new Set<Parameters<SshApi['onStatusChanged']>[0]>();
  const setMockSshStatus = (id: string, status: MockSshConnection['status']) => {
    const connection = mockSshConnections.get(id);
    if (!connection) throw new Error('SSH host not found.');
    mockSshConnections.set(id, { ...connection, status, updatedAt: now() });
    persist();
    emit(sshStatusListeners, { id, status });
    return { ok: true };
  };
  const sshDesktopOnly = async () => {
    throw new Error('Remote workspace access requires the desktop app.');
  };
  const mockWorktreeClaims = new Map<
    string,
    { bindingId: string; projectId: string; worktreeRoot: string }
  >();

  const persist = () => {
    state.oriaCoreWorktrees = [...mockManagedWorktrees.values()].filter((binding) => binding.owner);
    state.rsiReview = mockRsiSnapshot();
    state.sshConnections = [...mockSshConnections.values()];
    saveState(state);
  };

  const emitRunEvent = (event: Omit<AgentRunEvent, 'id' | 'timestamp'>) => {
    emit(runEventListeners, {
      ...event,
      id: `mock-run-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      timestamp: now(),
    });
  };

  const mockTurnQueueSnapshot = (sessionId: string) => ({
    profile: null,
    storedSessionId: sessionId,
    state: 'active' as const,
    revision: 0,
    pauseReason: null,
    items: [],
  });

  let rpeWorkflowEnabled = true;
  const rpeWorkflowStatus = () => ({
    enabled: rpeWorkflowEnabled,
    available: false,
    reason: 'RPE Host is unavailable in browser preview.',
    bundledOriaCoreVersion: 'browser-preview',
    rpeHostVersion: null,
    // Sample metadata only; browser preview still cannot connect to or execute a Host.
    capabilities: {
      schemaVersion: 'rpe.host/v1',
      version: 'browser-preview',
      methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile', 'handoff'],
      contracts: [
        'tabular.deduplicate',
        'json.normalize',
        'xlsx.inspect',
        'tabular.filter',
        'json.patch',
        'env.patch',
        'sqlite.query_export',
      ],
      sandboxBackend: 'macos-sandbox-exec',
      mcpStdio: true,
      automaticConfirmation: false,
      automaticExecution: false,
      trustedConfirmationRequired: true,
    },
  });
  const unavailableRpeTask = async (): Promise<never> => {
    throw new Error('RPE Host is unavailable in browser preview.');
  };

  const unavailableBotTask = async (): Promise<never> => {
    throw new Error('Bot tasks require the desktop app and are unavailable in browser preview.');
  };

  const unavailableGroupCall = async (): Promise<never> => {
    throw new Error('Hosted groups are unavailable in browser mock mode');
  };
  const unavailableCliRouting = async (): Promise<never> => {
    throw new Error('CLI engine settings require the desktop app.');
  };

  const mockDirectories = new Set<string>([MOCK_WORKSPACE]);
  const fsListeners = new Set<(event: WorkspaceFsChange) => void>();
  const fsWatches = new Map<
    string,
    { rootPath: string; paths: Set<string>; timer?: ReturnType<typeof setTimeout> }
  >();
  const mockPath = (target: string) => {
    const normalized = target.replace(/\//g, '\\').replace(/\\+$/, '');
    if (normalized.split('\\').includes('..')) return null;
    return normalized === MOCK_WORKSPACE || normalized.startsWith(`${MOCK_WORKSPACE}\\`)
      ? normalized
      : null;
  };
  const isMockDirectory = (target: string) =>
    mockDirectories.has(target) || directoryEntries(state, target).length > 0;
  const publishFsChange = (...paths: string[]) => {
    for (const [watchId, watch] of fsWatches) {
      for (const changed of paths) {
        if (changed.startsWith(`${watch.rootPath}\\`) && watch.paths.size < 50) {
          watch.paths.add(changed);
        }
      }
      if (!watch.paths.size || watch.timer) continue;
      watch.timer = setTimeout(() => {
        watch.timer = undefined;
        const paths = [...watch.paths];
        watch.paths.clear();
        emit(fsListeners, { watchId, rootPath: watch.rootPath, paths });
      }, 250);
    }
  };
  const relocateMockPath = (source: string, destination: string) => {
    if (
      Object.hasOwn(state.files, destination) ||
      isMockDirectory(destination) ||
      destination.startsWith(`${source}\\`)
    )
      return false;
    const files = Object.keys(state.files).filter(
      (key) => key === source || key.startsWith(`${source}\\`)
    );
    const dirs = [...mockDirectories].filter(
      (key) => key === source || key.startsWith(`${source}\\`)
    );
    if (!files.length && !dirs.length) return false;
    for (const key of files) {
      state.files[destination + key.slice(source.length)] = state.files[key];
      delete state.files[key];
    }
    for (const key of dirs) {
      mockDirectories.delete(key);
      mockDirectories.add(destination + key.slice(source.length));
    }
    persist();
    publishFsChange(source, destination);
    return true;
  };

  const api: Omit<MockElectronApi, 'oriaCoreRuntime'> = {
    ping: async () => 'pong',
    cliAgentBot: {
      getRoutingPolicy: unavailableCliRouting,
      saveRoutingPolicy: unavailableCliRouting,
      testEngine: async () => ({ ok: false, latencyMs: 0, error: 'Desktop app required.' }),
      detect: async () => [
        { engine: 'codex-cli', available: false },
        { engine: 'claude-code', available: false },
      ],
      run: async () => ({
        ok: false,
        error: 'CLI agent bots require the desktop app and are unavailable in browser preview.',
      }),
      cancel: async () => ({ ok: false }),
      onEvent: () => () => undefined,
    },
    botTaskLedger: (() => {
      const mockTasks = new Map<
        string,
        import('../../../electron/modules/bot-task-ledger/types').BotTaskRecord
      >();
      const mockListeners = new Set<
        (
          change: import('../../../electron/modules/bot-task-ledger/types').BotTaskLedgerChange
        ) => void
      >();
      let taskSeq = 0;
      const emitChange = (
        type: import('../../../electron/modules/bot-task-ledger/types').BotTaskEventType,
        task: import('../../../electron/modules/bot-task-ledger/types').BotTaskRecord,
        data?: Record<string, unknown>
      ) => {
        const at = Date.now();
        const next: import('../../../electron/modules/bot-task-ledger/types').BotTaskRecord = {
          ...task,
          eventSeq: task.eventSeq + 1,
          updatedAt: at,
        };
        mockTasks.set(next.id, next);
        const event: import('../../../electron/modules/bot-task-ledger/types').BotTaskEvent = {
          seq: next.eventSeq,
          taskId: next.id,
          type,
          at,
          status: next.status,
          ...(data ? { data } : {}),
        };
        mockListeners.forEach((listener) => listener({ event, task: next }));
        return next;
      };
      return {
        create: async (input) => {
          const now = Date.now();
          const id = `mock-task-${++taskSeq}`;
          const tier = input.tier ?? (input.overnight ? 'overnight' : 'long-running');
          const isZhPrompt = /[\u4e00-\u9fff]/.test(input.prompt);
          const task: import('../../../electron/modules/bot-task-ledger/types').BotTaskRecord = {
            id,
            botId: input.botId,
            ...(input.groupId ? { groupId: input.groupId } : {}),
            sessionId: input.sessionId || 'mock-session-custody',
            cwd: input.cwd || '/Users/dev/Oria',
            title: input.title?.trim() || input.prompt.trim().split('\n')[0].slice(0, 80),
            prompt: input.prompt,
            tier,
            backend: input.backend,
            status: 'running',
            budget: {
              maxDurationMs:
                input.budget?.maxDurationMs ??
                (tier === 'overnight' ? 12 * 3600_000 : 6 * 3600_000),
              maxRetries: input.budget?.maxRetries ?? (tier === 'overnight' ? 8 : 5),
              checkpointIntervalMs: input.budget?.checkpointIntervalMs ?? 300_000,
            },
            createdAt: now,
            startedAt: now,
            updatedAt: now,
            retryCount: 0,
            checkpoint: {
              phase: 1,
              summary: isZhPrompt
                ? '正在分析目标上下文并规划执行步骤'
                : 'Analyzing target context and planning execution steps',
              attemptedPaths: [],
              updatedAt: now,
            },
            approvals: [],
            tokenUsage: { input: 0, output: 0, total: 0 },
            eventSeq: 0,
            ...(input.metadata ? { metadata: input.metadata } : {}),
          };
          return emitChange('task.created', task);
        },
        overview: async () => ({ tasks: [...mockTasks.values()], recoveryBackupPath: null }),
        list: async () => [...mockTasks.values()],
        get: async (taskId) => mockTasks.get(taskId),
        events: async () => [],
        pause: async (taskId, reason) => {
          const current = mockTasks.get(taskId);
          if (!current) throw new Error('Task not found');
          return emitChange(
            'task.transitioned',
            { ...current, status: 'paused', resumeReason: 'user_paused' },
            { reason }
          );
        },
        resume: async (taskId) => {
          const current = mockTasks.get(taskId);
          if (!current) throw new Error('Task not found');
          return emitChange('task.transitioned', { ...current, status: 'running' });
        },
        steer: async (taskId, text) => {
          const current = mockTasks.get(taskId);
          if (!current) throw new Error('Task not found');
          const resumeHint = current.resumeHint ? `${current.resumeHint}\n${text}` : text;
          const updated = emitChange('task.steered', { ...current, resumeHint }, { text });
          return { task: updated, deliveredLive: current.status === 'running' };
        },
        cancel: async (taskId, reason) => {
          const current = mockTasks.get(taskId);
          if (!current) throw new Error('Task not found');
          const finishedAt = Date.now();
          const baseDir = (current.cwd || '/Users/dev/Oria').replace(/\/+$/, '');
          const isZhTask = /[\u4e00-\u9fff]/.test(current.prompt);
          return emitChange(
            'task.delivered',
            {
              ...current,
              status: reason === '__mock_complete__' ? 'completed' : 'cancelled',
              finishedAt,
              delivery: {
                summary:
                  reason === '__mock_complete__'
                    ? isZhTask
                      ? '已完成全部接口测试排查与回归修复。\n\n- 修复了鉴权刷新竞态与空会话重连逻辑\n- 全量 68 条回归测试全部通过，零告警'
                      : 'Completed auth refactoring and regression verification.\n\n- Fixed token refresh race condition and empty-session reconnect handling\n- All 68 regression tests passed with zero warnings'
                    : isZhTask
                      ? '任务已按你的指令提前停止，当前改动已保存在工作区。'
                      : 'Task stopped on request. Current workspace changes remain saved.',
                artifacts:
                  reason === '__mock_complete__'
                    ? [
                        `${baseDir}/src/auth/tokenRefresh.ts`,
                        `${baseDir}/tests/unit/auth-refresh.test.ts`,
                      ]
                    : [],
                pendingApprovals: [],
                durationMs: Math.max(1000, finishedAt - (current.startedAt ?? current.createdAt)),
                tokenUsage: { input: 1240, output: 860, total: 2100 },
                deliveredAt: finishedAt,
                acknowledgedAt: null,
                ...(reason === '__mock_complete__'
                  ? {
                      oracleCheck: {
                        state: 'checked' as const,
                        attempts: 1,
                      },
                      oracleReceipt: {
                        operationId: 'op-auth-verify',
                        proposalId: null,
                        runId: 'run-auth-1',
                        digest: null,
                        status: 'succeeded' as const,
                        summary: isZhTask
                          ? '所有回归测试与构建校验均已通过'
                          : 'All regression tests and build checks passed',
                        artifact: `${baseDir}/src/auth/tokenRefresh.ts`,
                        verifiedAt: finishedAt,
                      },
                    }
                  : {}),
              },
            },
            { reason }
          );
        },
        resolveApproval: async (taskId) => {
          const current = mockTasks.get(taskId);
          if (!current) throw new Error('Task not found');
          return current;
        },
        acknowledge: async (taskId) => {
          const current = mockTasks.get(taskId);
          if (!current || !current.delivery) throw new Error('Task delivery not found');
          return emitChange('task.acknowledged', {
            ...current,
            delivery: { ...current.delivery, acknowledgedAt: Date.now() },
          });
        },
        onChanged: (callback) => {
          mockListeners.add(callback);
          return () => mockListeners.delete(callback);
        },
      };
    })(),
    botGoals: {
      list: async () => [],
      save: unavailableBotTask,
      remove: unavailableBotTask,
    },
    rpeWorkflow: {
      getStatus: async () => rpeWorkflowStatus(),
      setEnabled: async ({ enabled }) => {
        rpeWorkflowEnabled = enabled;
        return rpeWorkflowStatus();
      },
      listTasks: async () => [],
      startTask: unavailableRpeTask,
      showTask: unavailableRpeTask,
      confirmTask: unavailableRpeTask,
      cancelTask: unavailableRpeTask,
      reconcileTask: unavailableRpeTask,
    },
    oriaCoreInitialization: {
      status: async () => ({ initialized: true, busy: false, sourceAvailable: false }),
      initialize: async () => ({ ok: true }),
      cancel: async () => ({ ok: true, cancelled: false }),
      setBackupPinned: async () => ({ ok: true }),
      startGateway: async () => ({ ok: true }),
      onProgress: () => () => undefined,
    },
    oriaCore: {
      getGroupCapabilities: async () => ({
        protocol_version: 2,
        driver: false,
        persistent_process: false,
        authority_gateway_id: 'browser-mock',
        room_link: { enabled: false, reason: 'browser_mock' },
        features: [],
        methods: [],
        max_log_limit: 500,
        seatable_profiles: [],
      }),
      listGroups: async () => ({ rooms: [], next_offset: null }),
      createGroup: unavailableGroupCall,
      getGroupState: unavailableGroupCall,
      getGroupLog: unavailableGroupCall,
      renameGroup: unavailableGroupCall,
      updateGroupMembers: unavailableGroupCall,
      updateGroupContext: unavailableGroupCall,
      disbandGroup: unavailableGroupCall,
      sendGroupMessage: unavailableGroupCall,
      stopGroup: unavailableGroupCall,
      retryGroupTask: unavailableGroupCall,
      discardGroupTask: unavailableGroupCall,
      approveGroupTask: unavailableGroupCall,
      uploadGroupAttachment: unavailableGroupCall,
      downloadGroupAttachment: unavailableGroupCall,
      getAuthority: async () => resolveBrowserMockAuthority(window.location.search),
      getStatus: async () => ({
        state: 'ready',
        version: '0.20.5',
        commit: 'local-dev',
      }),
      revalidateConnection: async () => ({ ok: true, rebuilt: false }),
      getCrashForensics: async () => [],
      rewriteComposerPrompt: async () => ({ suggestion: null }),
      cancelComposerRewrite: async () => undefined,
      listModelOptions: async ({ profile }) => ({
        profile,
        current: { provider: 'deepseek', model: 'deepseek-v4-flash' },
        sessionCurrent: null,
        deferred: null,
        providers: [
          {
            slug: 'deepseek',
            name: 'DeepSeek',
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
                provider: 'deepseek',
                model: 'deepseek-v4-flash',
                name: 'DeepSeek V4 Flash',
                featured: false,
                supportsFast: false,
                supportsReasoning: true,
                reasoningEfforts: ['none', 'low', 'medium', 'high', 'max'],
                contextWindow: null,
                inputPrice: null,
                outputPrice: null,
                warning: null,
              },
              {
                provider: 'deepseek',
                model: 'deepseek-v4',
                name: 'DeepSeek V4',
                featured: false,
                supportsFast: false,
                supportsReasoning: true,
                contextWindow: null,
                inputPrice: null,
                outputPrice: null,
                warning: null,
              },
            ],
          },
          {
            slug: 'custom:mimo',
            name: 'MiMo',
            source: 'custom',
            configured: true,
            authenticated: true,
            available: true,
            current: false,
            userDefined: true,
            authKind: 'api_key',
            warning: null,
            models: [
              {
                provider: 'custom:mimo',
                model: 'mimo-v2.6-pro',
                name: 'MiMo V2.6 Pro',
                featured: false,
                supportsFast: false,
                supportsReasoning: true,
                reasoningEfforts: ['none', 'medium'],
                contextWindow: null,
                inputPrice: null,
                outputPrice: null,
                warning: null,
              },
            ],
          },
        ],
        refreshedAt: new Date().toISOString(),
      }),
      listAdvancedModelSettings: async ({ profile }) => ({
        profile,
        auxiliary: {
          main: { provider: 'deepseek', model: 'deepseek-v4-flash' },
          tasks: [...(auxiliaryModels.get(profile) ?? new Map())].map(([task, route]) => ({
            task,
            ...route,
          })),
        },
        moa: {
          defaultPreset: 'default',
          activePreset: '',
          presetCount: 1,
          enabledPresetCount: 0,
          defaultPresetComplete: true,
          enabled: false,
          aggregator: { provider: 'deepseek', model: 'deepseek-v4-flash' },
          referenceModelCount: 0,
        },
      }),
      setModel: async ({ provider, model, scope }) => ({
        provider,
        model,
        scope,
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      }),
      getFallbackModels: async ({ profile }) =>
        (fallbackModels.get(profile) ?? []).map((route) => ({ ...route })),
      setFallbackModels: async ({ profile, models }) => {
        if (models.length > 3) throw new Error('At most three fallback models are supported');
        fallbackModels.set(
          profile,
          models.map(({ provider, model }) => ({ provider, model }))
        );
      },
      setAuxiliaryModel: async ({ profile, task, provider, model }) => {
        const tasks = auxiliaryModels.get(profile) ?? new Map();
        tasks.set(task, { provider: provider ?? 'auto', model: model ?? '', baseUrl: '' });
        auxiliaryModels.set(profile, tasks);
      },
      setSessionModelCapability: async (input) => input,
      saveModelProviderKey: async () => undefined,
      disconnectModelProvider: async () => undefined,
      startModelProviderAuth: async () => ({
        attemptId: 'browser-mock-auth',
        kind: 'browser',
        authorizationUrl: 'https://example.invalid/authorize',
        userCode: null,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }),
      getModelProviderAuthStatus: async ({ attemptId }) => ({
        attemptId,
        status: 'pending',
      }),
      completeModelProviderAuth: async ({ attemptId }) => ({
        attemptId,
        status: 'connected',
      }),
      cancelModelProviderAuth: async () => undefined,
      testModelProvider: async ({ provider }) => ({
        provider,
        ok: false,
        reachable: false,
        authenticated: false,
        message: 'Configured provider tests require the Oria desktop app.',
        checkedAt: new Date().toISOString(),
      }),
      testCustomModelProvider: async ({ models }) => ({
        ok: false,
        reachable: false,
        models,
      }),
      upsertCustomModelProvider: async ({ provider, name, models }) => ({
        slug: provider ?? 'browser-custom',
        name,
        source: 'custom',
        configured: true,
        authenticated: false,
        available: false,
        current: false,
        userDefined: true,
        authKind: 'api_key',
        warning: 'Custom model providers require the Oria desktop app.',
        models: models.map((model) => ({
          provider: provider ?? 'browser-custom',
          model,
          name: model,
          featured: false,
          supportsFast: false,
          supportsReasoning: false,
          contextWindow: null,
          inputPrice: null,
          outputPrice: null,
          warning: null,
        })),
      }),
      preflightDeleteCustomModelProvider: async ({ provider }) => ({
        provider,
        profileDefault: false,
        sessionCount: 0,
        automationCount: 0,
        fallbackCount: 0,
        auxiliaryCount: 0,
        requiresConfirmation: false,
        revision: 'browser-mock-revision',
      }),
      deleteCustomModelProvider: async () => undefined,
      ...createProfileMockHandlers(() =>
        emit(profilesChangedListeners, {
          reason: 'mutation',
          timestamp: Date.now(),
        })
      ),
      listProjects: async (profile) => {
        const projectMode = resolveBrowserSidebarProjectMode(window.location.search);
        if (projectMode === 'loading') return new Promise(() => undefined);
        if (projectMode === 'error') throw new Error('Project fixture unavailable');
        return state.projects
          .filter(() => profile === null)
          .map((project) => ({
            id: project.id,
            path: project.root_path,
            profile: null,
            isAuto: false,
            name: project.name,
            sessionCount: state.sessions.filter(
              (session) =>
                !session.archived_at &&
                session.workspace_kind === 'project' &&
                session.workspace_root === project.root_path
            ).length,
            lastActive: project.last_opened_at ?? project.updated_at,
          }));
      },
      upsertProjectPath: async ({ path, profile }) => {
        if (profile === null && !state.projects.some((project) => project.root_path === path)) {
          const project: DatabaseProject = {
            id: path,
            name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
            root_path: path,
            description: '',
            created_at: now(),
            updated_at: now(),
            last_opened_at: now(),
          };
          state.projects = [...state.projects, project];
          persist();
        }
        return { id: path, path, profile, isAuto: false };
      },
      renameProject: async ({ id, path, profile, isAuto }) => ({ id, path, profile, isAuto }),
      removeProject: async ({ id }) => {
        const before = state.projects.length;
        state.projects = state.projects.filter((project) => project.id !== id);
        if (state.projects.length !== before) persist();
        return undefined;
      },
      resolveProject: async ({ id, path, profile, isAuto }) => ({
        profile,
        isAuto,
        projectId: id,
        root: path,
      }),
      reassignSessionWorkspace: async ({ sessionId, target }) => ({
        sessionId,
        storedSessionId: sessionId,
        profile: target.workspaceKind === 'project' ? target.project.profile : null,
        ...(target.workspaceKind === 'project'
          ? {
              workspaceKind: 'project' as const,
              projectId: target.project.id,
              cwd: target.project.path,
            }
          : {
              workspaceKind: 'projectless' as const,
              projectId: null,
              cwd: '/mock/projectless',
            }),
      }),
      openProjectFolder: async () => ({
        ok: false,
        error: 'Opening project folders requires the desktop app.',
      }),
      createSession: async (input) => ({
        sessionId: 'browser-oria-core-session',
        storedSessionId: 'browser-oria-core-session',
        ...(input.workspaceKind === 'project'
          ? {
              workspaceKind: 'project' as const,
              projectId: input.projectId,
              cwd: input.cwd,
            }
          : { workspaceKind: 'projectless' as const, projectId: null, cwd: null }),
        profile: input.profile ?? null,
      }),
      branchSession: async () => ({
        sessionId: 'browser-oria-core-branch',
        storedSessionId: 'browser-oria-core-branch',
        workspaceKind: 'projectless' as const,
        projectId: null,
        cwd: null,
        profile: null,
      }),
      activateSession: async () => undefined,
      activateWorkspace: async () => ({ ok: true, cwd: '/browser-mock-workspace' }),
      resolvePreviewTarget: async ({ target, preferBrowser }) =>
        preferBrowser && !/^https?:\/\//i.test(target)
          ? null
          : { kind: 'url', source: target, label: target, url: target },
      readWorkspaceChanges: async () => ({
        rootPath: '/browser-mock-workspace',
        backend: 'filesystem',
        changedFiles: [],
        summaryText: 'No file changes detected.',
      }),
      readWorkspaceFileDiff: async ({ filePath }) => ({
        filePath,
        content: 'Diff preview is unavailable in browser mock mode.',
        source: 'unavailable',
      }),
      getHistory: async (sessionId) =>
        resolveBrowserPreviewHistory(window.location.search, sessionId)
          ? previewHistoryMessages()
          : [],
      prefetchHistoryWindow: async ({ sessionId }) => {
        const history = resolveBrowserPreviewHistory(window.location.search, sessionId)
          ? previewHistoryMessages()
          : [];
        const messages = history.slice(-100);
        return {
          messages,
          previousCursor: history.length > messages.length ? (messages[0]?.rowId ?? null) : null,
        };
      },
      submitPrompt: async ({ sessionId, text }) => {
        if (!sessionId) return { accepted: true };
        const trimmed = (text ?? '').trim();
        if (!trimmed) return { accepted: true };
        // 每次提交唯一 tool_id：运行态快照按 step key 闭锁（previous complete →
        // 后续同 key 事件保持 complete），复用 id 会让第二条运行的竞态守卫失效。
        const stepId = `mock-file-write-${sessionId}-${++mockRunSequence}`;
        const filePath = `${MOCK_WORKSPACE}\\README.md`;
        const emitEvent = (type: string, payload: unknown) =>
          emit(hostEventListeners, {
            ownerId: 0,
            session_id: sessionId,
            receivedAt: Date.now(),
            type,
            payload,
          });
        emitEvent('message.delta', { text: `已收到请求，正在处理：${trimmed}` });
        emitEvent('tool.start', {
          tool_id: stepId,
          name: 'file.write',
          context: '创建请求的文件',
          args: { path: filePath },
        });
        if (new URLSearchParams(window.location.search).get('mockApproval') === '1') {
          const approvalId = `preview-approval-${stepId}`;
          const choice = await new Promise<'once' | 'session' | 'always' | 'deny' | 'stop'>(
            (settle) => {
              mockPendingApprovals.set(sessionId, { id: approvalId, settle });
              emitEvent('approval.request', {
                approval_id: approvalId,
                command: 'Preview file write',
                description: '模拟写入文件，供预览审批界面',
                tool_id: stepId,
                choices: ['once', 'deny'],
                created_at: Date.now(),
                expires_at: Date.now() + 300_000,
              });
            }
          );
          mockPendingApprovals.delete(sessionId);
          emitEvent('approval.resolved', {
            approval_id: approvalId,
            status: choice === 'stop' ? 'cancelled' : choice === 'deny' ? 'denied' : 'approved',
          });
          if (choice === 'stop' || choice === 'deny') {
            emitEvent('message.complete', { text: '', status: 'interrupted' });
            return { accepted: true };
          }
        } else {
          await delay(3000);
        }
        emitEvent('tool.complete', {
          tool_id: stepId,
          name: 'file.write',
          result: {
            turn_item: {
              itemId: stepId,
              type: 'artifact',
              phase: 'complete',
              title: '创建了文件',
              summary: 'README.md',
              target: { type: 'file', value: filePath, title: 'README.md' },
            },
          },
        });
        emitEvent('message.complete', {
          text: `已创建文件 README.md（浏览器 mock 输出）。`,
          status: 'complete',
        });
        return { accepted: true };
      },
      getGoalStatus: async ({ sessionId }) => ({
        goal: null,
        notice: `No goal is active for ${sessionId}.`,
      }),
      setGoal: async ({ sessionId, objective }) => ({
        goal: {
          sessionId,
          objective,
          status: 'active',
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal set',
        kickoffPrompt: objective,
      }),
      draftGoal: async ({ sessionId, objective }) => ({
        goal: {
          sessionId,
          objective,
          status: 'active',
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal drafted',
        kickoffPrompt: objective,
      }),
      pauseGoal: async ({ sessionId }) => ({
        goal: {
          sessionId,
          objective: 'Mock goal',
          status: 'paused',
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: 'user-paused',
        },
        notice: 'Goal pause',
      }),
      resumeGoal: async ({ sessionId }) => ({
        goal: {
          sessionId,
          objective: 'Mock goal',
          status: 'active',
          turnsUsed: 0,
          maxTurns: 20,
          pausedReason: null,
        },
        notice: 'Goal resume',
      }),
      clearGoal: async () => ({ goal: null, notice: 'Goal clear' }),
      getPermissionMode: async ({ sessionId }) => mockPermissionState(sessionId),
      setPermissionMode: async ({ sessionId, modeId, executionPolicy }) => {
        mockExecutionPolicies.set(
          sessionId,
          executionPolicy ??
            ({ default: 'strict', accept_edits: 'balanced', dont_ask: 'trusted' } as const)[modeId]
        );
        mockPermissionModes.set(sessionId, modeId);
        return mockPermissionState(sessionId);
      },
      listTurnQueue: async (sessionId) => ({ ok: true, value: mockTurnQueueSnapshot(sessionId) }),
      enqueueTurn: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      editQueuedTurn: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      moveQueuedTurn: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      removeQueuedTurn: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      sendQueuedTurnNow: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      pauseTurnQueue: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      resumeTurnQueue: async ({ sessionId }) => ({
        ok: true,
        value: mockTurnQueueSnapshot(sessionId),
      }),
      interrupt: async (sessionId) => {
        mockPendingApprovals.get(sessionId)?.settle('stop');
        return { accepted: true, status: 'interrupted' };
      },
      steer: async () => ({ accepted: true, status: 'queued' }),
      respond: async () => undefined,
      listApprovals: async () => [],
      respondApproval: async ({ sessionId, approvalId, choice }) => {
        const pending = mockPendingApprovals.get(sessionId);
        if (pending?.id === approvalId) pending.settle(choice);
        return { resolved: pending?.id === approvalId ? 1 : 0, approvalId, choice };
      },
      respondDesktopRead: async () => undefined,
      readWindowBelow: async () => null,
      closeSession: async () => undefined,
      setSessionArchived: async () => undefined,
      updateSessionMetadata: async (sessionId, patch) => {
        const session = state.sessions.find((item) => item.id === sessionId);
        if (!session) throw new Error('Preview session not found.');
        if (patch.title !== undefined) session.title = patch.title;
        if (patch.pinned !== undefined) session.pinned = patch.pinned ? 1 : 0;
        persist();
      },
      listSessions: async ({ archived = 'exclude', profile = null } = {}) =>
        state.sessions
          .filter((session) => {
            const binding = mockManagedWorktrees.get(session.worktree_binding_id ?? '');
            if ((binding?.owner?.profile ?? null) !== profile) return false;
            return archived === 'only' ? Boolean(session.archived_at) : !session.archived_at;
          })
          .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
          .map((session) => ({
            sessionId: session.id,
            storedSessionId: session.id,
            parentSessionId: session.parent_session_id ?? null,
            title: session.title,
            ...(session.workspace_kind === 'project' && session.project_id && session.workspace_root
              ? {
                  workspaceKind: 'project' as const,
                  projectId: session.project_id,
                  cwd: session.workspace_root,
                }
              : { workspaceKind: 'projectless' as const, projectId: null, cwd: null }),
            profile:
              mockManagedWorktrees.get(session.worktree_binding_id ?? '')?.owner?.profile ?? null,
            updatedAt: session.updated_at,
            pinned: session.pinned === 1,
            source: null,
            archived: Boolean(session.archived_at),
            semanticArchive: null,
          })),
      exportSession: async () => ({ cancelled: true, filePath: null }),
      searchSemanticArchives: async () => ({ matchedSessionIds: [], failed: [] }),
      exportArchivedConversations: async () => ({
        cancelled: true,
        filePath: null,
        succeededIds: [],
        failed: [],
      }),
      deleteSession: async () => undefined,
      createSemanticArchive: async () => {
        throw new Error('Semantic archives require the Oria desktop app.');
      },
      getSemanticArchive: async () => {
        throw new Error('Semantic archives require the Oria desktop app.');
      },
      commitSemanticArchive: async () => {
        throw new Error('Semantic archives require the Oria desktop app.');
      },
      cancelSemanticArchive: async () => undefined,
      retainSemanticArchiveSource: async () => {
        throw new Error('Semantic archives require the Oria desktop app.');
      },
      purgeSemanticArchiveSource: async () => ({}),
      purgeDueSemanticArchives: async () => ({}),
      exportSemanticArchiveSource: async () => ({ cancelled: true, filePath: null }),
      continueFromSemanticArchive: async () => {
        throw new Error('Semantic archives require the Oria desktop app.');
      },
      listHubSkills: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getHubSkillDetail: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      listHubCronJobs: async () => {
        if (!isOriaCoreVisualMock()) {
          throw new Error('Capability hubs require the Oria desktop app.');
        }
        return state.automations.map((automation) => ({
          id: automation.id,
          name: automation.name,
          prompt: automation.agentPrompt ?? automation.command ?? null,
          schedule: {
            kind: automation.cronExpression ? 'cron' : automation.schedule,
            expr: automation.cronExpression ?? null,
            display: automation.cronExpression ?? automation.schedule,
          },
          scheduleDisplay: automation.cronExpression ?? automation.schedule,
          enabled: automation.enabled,
          deliver: null,
          model: null,
          provider: null,
          workdir: null,
          lastRunAt: automation.lastRunAt ?? null,
          lastError:
            automation.status === 'error' ? (automation.lastOutput ?? 'Automation failed') : null,
          nextRunAt: null,
          state: automation.status,
        }));
      },
      getHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getHubMcpCatalog: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getHubMemoryStatus: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getHubMemoryProviderConfig: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      listWebhooks: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getWebhookDetail: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getKanbanBoard: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      listKanbanBoards: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      getKanbanStats: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      getAchievements: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      getAchievementScanStatus: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      getAchievementRecentUnlocks: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      rescanAchievements: async () => {
        throw new Error('Dashboard plugins require the Oria desktop app.');
      },
      listEnvVars: async () => {
        throw new Error('Environment variables require the Oria desktop app.');
      },
      setEnvVar: async () => {
        throw new Error('Environment variables require the Oria desktop app.');
      },
      deleteEnvVar: async () => {
        throw new Error('Environment variables require the Oria desktop app.');
      },
      revealEnvVar: async () => {
        throw new Error('Environment variables require the Oria desktop app.');
      },
      startHubOp: async () => {
        throw new Error('Runtime operations require the Oria desktop app.');
      },
      getHubOpStatus: async () => {
        throw new Error('Runtime operations require the Oria desktop app.');
      },
      getHubUsageAnalytics: async ({ days }: { profile: string | null; days: number }) => {
        // 确定性样例：工作日密集/周末稀疏/偶发高峰（种子固定，快照可回归）
        const period = Math.max(1, Math.min(days || 180, 365));
        let seed = 20260828;
        const rand = () => {
          seed = (seed * 1664525 + 1013904223) % 4294967296;
          return seed / 4294967296;
        };
        const daily: Array<{
          day: string;
          sessions: number;
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens: number;
          reasoningTokens: number;
          apiCalls: number;
          estimatedCost: number;
          actualCost: number;
        }> = [];
        const today = new Date();
        for (let i = period - 1; i >= 0; i--) {
          const date = new Date(today);
          date.setDate(date.getDate() - i);
          const day = date.toISOString().slice(0, 10);
          const dow = (date.getDay() + 6) % 7;
          let base = dow >= 5 ? rand() * 0.25 : 0.25 + rand() * 0.6;
          if (rand() < 0.08) base = Math.min(1, base + 0.45);
          if (rand() < 0.1) base *= 0.15;
          const total = Math.round(base * 42_000_000 + rand() * 3_000_000);
          daily.push({
            day,
            sessions: Math.max(base > 0.02 ? 1 : 0, Math.round(base * 14 + rand() * 2)),
            inputTokens: Math.round(total * 0.72),
            outputTokens: Math.round(total * 0.08),
            cacheReadTokens: Math.round(total * 0.2),
            reasoningTokens: Math.round(total * 0.02),
            apiCalls: Math.max(1, Math.round(base * 60 + rand() * 8)),
            estimatedCost: +((total / 1e6) * 2.7).toFixed(2),
            actualCost: 0,
          });
        }
        const totals = daily.reduce(
          (acc, entry) => ({
            totalSessions: acc.totalSessions + entry.sessions,
            totalInput: acc.totalInput + entry.inputTokens,
            totalOutput: acc.totalOutput + entry.outputTokens,
            totalCacheRead: acc.totalCacheRead + entry.cacheReadTokens,
            totalReasoning: acc.totalReasoning + entry.reasoningTokens,
            totalApiCalls: acc.totalApiCalls + entry.apiCalls,
            totalEstimatedCost: acc.totalEstimatedCost + entry.estimatedCost,
            totalActualCost: acc.totalActualCost + entry.actualCost,
          }),
          {
            totalSessions: 0,
            totalInput: 0,
            totalOutput: 0,
            totalCacheRead: 0,
            totalReasoning: 0,
            totalApiCalls: 0,
            totalEstimatedCost: 0,
            totalActualCost: 0,
          }
        );
        const byModel = [
          { model: 'claude-sonnet-4-5', share: 0.58 },
          { model: 'deepseek-v4-flash', share: 0.24 },
          { model: 'mimo-v2.5', share: 0.12 },
          { model: 'qwen3-max', share: 0.06 },
        ].map((entry) => ({
          model: entry.model,
          sessions: Math.round(totals.totalSessions * entry.share),
          inputTokens: Math.round((totals.totalInput ?? 0) * entry.share),
          outputTokens: Math.round((totals.totalOutput ?? 0) * entry.share),
          apiCalls: Math.round(totals.totalApiCalls * entry.share),
          estimatedCost: +(totals.totalEstimatedCost * entry.share).toFixed(2),
        }));
        return { periodDays: period, totals, daily, byModel };
      },
      listSlashCommands: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      listWorkspaceFiles: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      toggleHubSkill: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      deleteLocalSkill: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      localizeSkillDescriptions: async ({ entries }) =>
        Object.fromEntries(entries.map((entry) => [entry.name, entry.description])),
      listHubSkillSources: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      searchSkillsHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      previewSkillHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      scanSkillHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      installSkillFromHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      uninstallSkillFromHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      updateSkillsFromHub: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getCronDeliveryTargets: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      createHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      updateHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      pauseHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      resumeHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      triggerHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      runOncePausedHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      redeliverHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      deleteHubCronJob: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getAutomationBlueprints: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      instantiateAutomationBlueprint: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      addHubMcpServer: async () => {
        throw new Error('MCP configuration requires the desktop runtime.');
      },
      removeHubMcpServer: async () => {
        throw new Error('MCP configuration requires the desktop runtime.');
      },
      testMcpServer: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      setMcpServerEnabled: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      installHubMcpEntry: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      authMcpServer: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getMcpOAuthFlow: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      resetHubMemory: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      startMemoryProviderOAuth: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getMemoryProviderOAuthStatus: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      enableHubWebhooks: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      createHubWebhook: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      deleteHubWebhook: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      setHubWebhookEnabled: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getCuratorStatus: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      setCuratorPaused: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      runCurator: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      getHubActionStatus: async () => {
        throw new Error('Capability hubs require the Oria desktop app.');
      },
      restartOriaCoreGateway: async () => {
        throw new Error('Restarting the gateway requires the Oria desktop app.');
      },
      getTerminalBackends: async ({ profile }) => {
        const active = terminalRoutes.get(profile) ?? 'local';
        return {
          active,
          backends: ['local', 'ssh'].map((name) => ({
            name,
            label: name === 'local' ? 'Local' : 'SSH',
            description: '',
            detail: '',
            active: active === name,
            status:
              name === 'local' || mockWorkspaceValues(profile).sshHost
                ? ('ready' as const)
                : ('needs_setup' as const),
          })),
        };
      },
      selectTerminalBackend: async ({ profile, backend }) => {
        if (backend !== 'local' && backend !== 'ssh') return { ok: false, backend };
        terminalRoutes.set(profile, backend);
        return { ok: true, backend };
      },
      listToolsets: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      setToolsetEnabled: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      getToolsetConfig: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      selectToolsetProvider: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      getToolsetModels: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      selectToolsetModel: async () => {
        throw new Error('Toolsets require the Oria desktop app.');
      },
      getWorkspaceConfig: async ({ profile }) => ({
        profile,
        values: mockWorkspaceValues(profile),
      }),
      saveWorkspaceConfig: async ({ profile, patch }) => {
        const values = { ...mockWorkspaceValues(profile), ...patch };
        companionConfigs.set(profile, values);
        return { ok: true, values };
      },
      getChatConfig: async ({ profile }) => {
        if (!isOriaCoreVisualMock()) {
          throw new Error('Chat settings require the Oria desktop app.');
        }
        return { profile, values: { ...mockChatConfigValues } };
      },
      saveChatConfig: async ({ patch }) => {
        if (!isOriaCoreVisualMock()) {
          throw new Error('Chat settings require the Oria desktop app.');
        }
        mockChatConfigValues = { ...mockChatConfigValues, ...patch };
        return { ok: true, values: { ...mockChatConfigValues } };
      },
      getSafetyConfig: async () => {
        throw new Error('Safety settings require the Oria desktop app.');
      },
      saveSafetyConfig: async () => {
        throw new Error('Safety settings requires the Oria desktop app.');
      },
      getMemoryConfig: async () => {
        throw new Error('Memory settings require the Oria desktop app.');
      },
      saveMemoryConfig: async () => {
        throw new Error('Memory settings requires the Oria desktop app.');
      },
      getAdvancedConfig: async () => {
        throw new Error('Advanced settings require the Oria desktop app.');
      },
      saveAdvancedConfig: async () => {
        throw new Error('Advanced settings require the Oria desktop app.');
      },
      getStarmapGraph: async () => {
        throw new Error('The learning graph requires the Oria desktop app.');
      },
      onEvent: (callback) => makeUnsubscribe(hostEventListeners, callback),
      onStatus: () => () => undefined,
      onStatusChanged: () => () => undefined,
      onProfilesChanged: (callback) => makeUnsubscribe(profilesChangedListeners, callback),
    },
    getAppVersion: async () => '1.0.0-browser-test',
    openDataDirectory: async () => ({ ok: true, path: 'browser://oria/mock-data' }),
    openThreadWindow: async (sessionId) => {
      const targetUrl = new URL(window.location.href);
      targetUrl.searchParams.set('sessionId', sessionId);
      window.dispatchEvent(
        new CustomEvent('new-cc:browser-runtime-action', {
          detail: { action: 'openThreadWindow', sessionId, url: targetUrl.toString() },
        })
      );
      window.open(targetUrl.toString(), '_blank', 'noopener,noreferrer');
      return { ok: true };
    },
    toggleQuickWindow: () => {
      window.dispatchEvent(
        new CustomEvent('new-cc:browser-runtime-action', {
          detail: { action: 'toggleQuickWindow' },
        })
      );
    },

    sendQuickMessage: async (message) => ({
      id: `quick-${Date.now()}`,
      role: 'assistant',
      content: `Browser test runtime received quick message: ${message}`,
      createdAt: now(),
      source: 'browser-preview',
    }),
    agent: {
      getThreadTodos: async (sessionId) =>
        threadTodos.get(sessionId) ?? { items: [], updatedAt: '' },
      replaceThreadTodos: async (sessionId, items) => {
        const todos = { items: items.map((item) => ({ ...item })), updatedAt: now() };
        threadTodos.set(sessionId, todos);
        emit(threadTodosListeners, { sessionId, todos });
        return todos;
      },
      onThreadTodosChanged: (listener) => makeUnsubscribe(threadTodosListeners, listener),
      configure: async () => ({ configured: true, reason: 'Browser test runtime is connected.' }),
      listKernels: async () => ({
        activeKernelId,
        kernels: kernelDescriptors(),
      }),
      listAdvisers: async () => ({
        advisers: [
          {
            agentId: 'codex' as const,
            displayName: 'Codex CLI',
            health: 'not-found' as const,
            checkedAt: now(),
            acknowledged: false,
            authCommand: 'codex login' as const,
            candidates: [],
            desktopOnly: true,
            message: 'CLI discovery is available in the desktop app.',
          },
          {
            agentId: 'claude-code' as const,
            displayName: 'Claude CLI',
            health: 'not-found' as const,
            checkedAt: now(),
            acknowledged: false,
            authCommand: 'claude' as const,
            candidates: [],
            desktopOnly: true,
            message: 'CLI discovery is available in the desktop app.',
          },
        ],
      }),
      connectAdviser: async () => ({
        ok: false,
        code: 'DESKTOP_ONLY' as const,
        error: 'CLI connection is available in the desktop app.',
      }),
      chooseAdviserPath: async () => ({
        ok: false,
        code: 'DESKTOP_ONLY' as const,
        error: 'CLI connection is available in the desktop app.',
      }),
      acknowledgeAdviser: async () => ({
        ok: false,
        code: 'DESKTOP_ONLY' as const,
        error: 'CLI connection is available in the desktop app.',
      }),
      getKernelDiagnostics: async () => ({
        activeKernelId,
        activeKernel: kernelDescriptors().find((kernel) => kernel.id === activeKernelId),
        workspaceMode: 'guided' as const,
        workspaceContract: mockWorkspaceContract,
      }),
      setWorkspaceMode: async () => ({
        activeKernelId,
        activeKernel: kernelDescriptors().find((kernel) => kernel.id === activeKernelId),
        workspaceMode: 'guided' as const,
        workspaceContract: mockWorkspaceContract,
      }),
      sendMessage: async (request) => {
        const sessionId = request.sessionId;
        const runId = `mock-run-${sessionId}`;
        const prompt = request.message.trim();
        mockChangeStatuses.clear();
        const response =
          `Browser test runtime processed${request.mode === 'side-chat' ? ' side chat' : ''}: ${prompt || 'empty request'}\n\n` +
          (request.mode === 'side-chat'
            ? `Parent thread: ${request.parentTitle ?? request.parentSessionId ?? 'unknown'}\n`
            : '') +
          `Project: ${request.projectContext?.name ?? 'Projectless chat'}\n` +
          `Model mode: ${request.modelPreferences?.thinking ?? 'auto'}.`;

        emit(streamStartListeners, { sessionId, runId, source: 'fallback' });
        emitRunEvent({
          sessionId,
          eventType: 'run:start',
          runId,
          kind: 'agent',
          title: 'Browser runtime started',
          detail: 'Simulating AgentBridge, tools, and streaming.',
          status: 'running',
        });

        await delay(120);
        const previewToolInput = { project: request.projectContext?.rootPath ?? MOCK_WORKSPACE };
        emitRunEvent({
          sessionId,
          eventType: 'run:step:start',
          runId,
          stepId: 'tool-preview-context',
          order: 1,
          kind: 'tool',
          title: 'Reading preview context',
          toolName: 'preview.read_context',
          toolUseId: 'tool-preview-context',
          detail: 'Using mock filesystem data.',
          input: previewToolInput,
          status: 'running',
        });

        await delay(160);
        emitRunEvent({
          sessionId,
          eventType: 'run:step:complete',
          runId,
          stepId: 'tool-preview-context',
          order: 1,
          kind: 'tool',
          title: 'Reading preview context',
          toolName: 'preview.read_context',
          toolUseId: 'tool-preview-context',
          detail: 'Loaded mock workspace context.',
          summary: [
            'Tool: preview.read_context',
            'Status: complete',
            `Target: ${request.projectContext?.rootPath ?? MOCK_WORKSPACE}`,
            'Result: Loaded mock workspace context.',
          ].join('\n'),
          input: previewToolInput,
          result: 'Loaded mock workspace context.',
          status: 'complete',
        });
        const contextControls = request.contextControls ?? {};
        const pinnedContextIds = new Set(contextControls.pinnedItemIds ?? []);
        const excludedContextIds = new Set(contextControls.excludedItemIds ?? []);
        const baseContextItems: MockContextItem[] = [
          {
            id: 'system:context-policy',
            kind: 'system',
            title: 'Context policy',
            source: 'browser-runtime',
            estimatedTokens: 100,
          },
          ...(request.mode === 'side-chat'
            ? [
                {
                  id: 'system:side-chat-boundary',
                  kind: 'system',
                  title: 'Side conversation boundary',
                  source: `parent-session:${request.parentSessionId ?? sessionId}`,
                  target: {
                    type: 'session' as const,
                    sessionId: request.parentSessionId ?? sessionId,
                  },
                  estimatedTokens: 120,
                },
              ]
            : []),
          {
            id: 'project:workspace',
            kind: 'project',
            title: 'Workspace',
            source: request.projectContext?.rootPath ?? MOCK_WORKSPACE,
            target: {
              type: 'workspace' as const,
              rootPath: request.projectContext?.rootPath ?? MOCK_WORKSPACE,
            },
            estimatedTokens: 180,
          },
          {
            id: 'history:recent',
            kind: 'history',
            title: 'Recent conversation',
            source: `session:${sessionId}`,
            target: { type: 'session' as const, sessionId },
            estimatedTokens: 520,
          },
          {
            id: 'tool-digest:preview',
            kind: 'tool-digest',
            title: 'preview.read_context digest',
            source: `tool:${sessionId}:preview`,
            target: {
              type: 'tool' as const,
              sessionId,
              toolDigestId: 'preview',
              stepId: 'tool-preview-context',
            },
            estimatedTokens: 160,
          },
          {
            id: 'active:user-request',
            kind: 'active-request',
            title: 'Active user request',
            source: 'current-turn',
            target: { type: 'current-turn' as const, sessionId },
            estimatedTokens: 650,
          },
        ];
        const contextItems = baseContextItems.flatMap((item) => {
          const locked = item.kind === 'system' || item.kind === 'active-request';
          const pinned = pinnedContextIds.has(item.id);
          const excluded = excludedContextIds.has(item.id);
          if (excluded && !locked) return [];
          if (!locked && !pinned && !excluded) return [item];
          const reason =
            locked && excluded ? 'locked-system-item' : pinned ? 'user-pinned' : undefined;
          return [
            {
              ...item,
              control: {
                pinned,
                locked,
                ...(reason ? { reason } : {}),
              },
            },
          ];
        });
        const contextEstimatedTokens = contextItems.reduce(
          (total, item) => total + item.estimatedTokens,
          0
        );
        const contextByKind = contextItems.reduce(
          (acc, item) => {
            acc[item.kind] = (acc[item.kind] ?? 0) + item.estimatedTokens;
            return acc;
          },
          {} as Record<string, number>
        );
        const contextSummary = `Loaded ${contextItems.length} context item(s), ~${contextEstimatedTokens}/24000 tokens.`;
        emitRunEvent({
          sessionId,
          eventType: 'run:step:complete',
          runId,
          stepId: 'context-loaded',
          order: 2,
          kind: 'thinking',
          title: 'Context loaded',
          detail: contextSummary,
          summary: `${contextItems.length} item(s), ~${contextEstimatedTokens} tokens`,
          contextPack: {
            version: 1,
            createdAt: now(),
            summary: contextSummary,
            budget: {
              budgetTokens: 24000,
              estimatedTokens: contextEstimatedTokens,
              remainingTokens: 24000 - contextEstimatedTokens,
              usageRatio: contextEstimatedTokens / 24000,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: contextItems.length,
              truncatedItemCount: 0,
              byKind: contextByKind,
              byBucket: {
                systemRules: {
                  label: 'System rules / safety',
                  budgetTokens: 2400,
                  usedTokens: contextByKind.system ?? 0,
                  ratio: (contextByKind.system ?? 0) / 2400,
                  overBudget: false,
                },
                projectInstructions: {
                  label: 'Project rules / memory',
                  budgetTokens: 3600,
                  usedTokens: contextByKind.project ?? 0,
                  ratio: (contextByKind.project ?? 0) / 3600,
                  overBudget: false,
                },
                recentMessages: {
                  label: 'Recent conversation',
                  budgetTokens: 7200,
                  usedTokens: (contextByKind.history ?? 0) + (contextByKind['active-request'] ?? 0),
                  ratio:
                    ((contextByKind.history ?? 0) + (contextByKind['active-request'] ?? 0)) / 7200,
                  overBudget: false,
                },
                compactSummaries: {
                  label: 'Compact summaries',
                  budgetTokens: 4800,
                  usedTokens: 0,
                  ratio: 0,
                  overBudget: false,
                },
                filesAndTools: {
                  label: 'Files / diff / tool digests',
                  budgetTokens: 4800,
                  usedTokens: contextByKind['tool-digest'] ?? 0,
                  ratio: (contextByKind['tool-digest'] ?? 0) / 4800,
                  overBudget: false,
                },
                reserved: {
                  label: 'Reserved headroom',
                  budgetTokens: 1200,
                  usedTokens: 0,
                  ratio: 0,
                  overBudget: false,
                },
              },
            },
            items: contextItems,
          },
          status: 'complete',
        });

        let accumulated = '';
        for (const part of chunkText(response)) {
          await delay(35);
          accumulated += part;
          emit(streamDeltaListeners, { sessionId, delta: part, accumulated });
          emit(streamTextListeners, { sessionId, text: part, accumulated });
        }

        const visibleChangedFiles = mockChangedFiles.filter(
          (file) => mockChangeStatuses.get(file.path) !== 'reverted'
        );
        emitRunEvent({
          sessionId,
          eventType: 'run:diff',
          runId,
          stepId: 'mock-diff-summary',
          order: 3,
          kind: 'diff',
          title: visibleChangedFiles.length > 0 ? 'File changes' : 'No file changes',
          detail:
            visibleChangedFiles.length > 0
              ? [
                  `${visibleChangedFiles.length} file change(s): mock browser runtime`,
                  ...visibleChangedFiles.map(
                    (file) =>
                      `${file.kind}: ${file.path} (+${file.additions ?? 0}/-${file.deletions ?? 0})`
                  ),
                ].join('\n')
              : 'No file changes detected.',
          summary:
            visibleChangedFiles.length > 0
              ? `${visibleChangedFiles.length} changed file(s)`
              : 'No file changes detected',
          diffSummary: {
            rootPath: request.projectContext?.rootPath ?? MOCK_WORKSPACE,
            backend: 'git',
            fileCount: visibleChangedFiles.length,
            additions: visibleChangedFiles.reduce((sum, file) => sum + (file.additions ?? 0), 0),
            deletions: visibleChangedFiles.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
            hasChanges: visibleChangedFiles.length > 0,
            files: visibleChangedFiles,
          },
          status: 'complete',
        });

        emit(streamFinishListeners, { sessionId, content: accumulated, source: 'fallback' });
        emit(streamEndListeners, {
          requestId: `mock-request-${runId}`,
          sessionId,
          runId,
          content: accumulated,
          source: 'fallback',
        });
        emitRunEvent({
          sessionId,
          eventType: 'run:complete',
          runId,
          kind: 'agent',
          title: 'Browser runtime complete',
          summary: 'Mock response streamed successfully.',
          status: 'complete',
        });

        return {
          id: `mock-response-${Date.now()}`,
          role: 'assistant',
          content: accumulated,
          createdAt: now(),
          source: 'browser-preview',
        };
      },
      onStart: (callback) => makeUnsubscribe(streamStartListeners, callback),
      onDelta: (callback) => makeUnsubscribe(streamDeltaListeners, callback),
      onFinish: (callback) => makeUnsubscribe(streamFinishListeners, callback),
      onError: (callback) => makeUnsubscribe(streamModernErrorListeners, callback),
      onStreamText: (callback) => makeUnsubscribe(streamTextListeners, callback),
      onStreamEnd: (callback) => makeUnsubscribe(streamEndListeners, callback),
      onStreamError: (callback) => makeUnsubscribe(streamErrorListeners, callback),
      onRunEvent: (callback) => makeUnsubscribe(runEventListeners, callback),
      createSubTask: async (role, description, prompt, parentTaskId, projectContext) => ({
        id: `mock-sub-task-${Date.now()}`,
        role,
        description,
        prompt,
        status: 'pending',
        parentTaskId,
        projectContext,
      }),
      startSubTask: async (taskId) => ({
        id: taskId,
        role: 'worker',
        description: 'Mock sub-task',
        prompt: '',
        status: 'complete',
        result: `Mock sub-task ${taskId} completed`,
      }),
      cancelSubTask: async () => ({ cancelled: true }),
      getSubTasks: async () => [],
      getSessionSubTasks: async () => [],
      getActiveSubTasks: async () => [],
    },
    contextEngine: {
      compactSession: async (request) => ({
        status: 'skipped',
        reason: 'not-needed',
        sessionId: request.sessionId,
        compressedMessageCount: 0,
      }),
      recordToolDigest: async () => ({
        ok: true,
      }),
    },
    modelSettings: {
      get: async () => ({ ...state.modelSettings, providers: state.providers }),
      set: async (updates) => {
        state.modelSettings = { ...state.modelSettings, ...(updates as Record<string, unknown>) };
        persist();
        return state.modelSettings;
      },
      getProviderConfig: async (providerId) =>
        state.providers[providerId] ?? {
          providerId,
          providerType: providerId,
          apiKeyConfigured: false,
        },
      getModelContext: async (providerId, modelId) => {
        const provider = state.providers[providerId];
        const model = provider?.models?.find((candidate) => candidate.id === modelId);
        const contextWindowTokens =
          provider?.contextWindowOverride ?? model?.contextWindowTokens ?? 32_000;
        return {
          providerId,
          modelId,
          contextWindowTokens,
          budgetTokens: Math.max(8_000, Math.round(contextWindowTokens * 0.95)),
          contextWindowSource: provider?.contextWindowOverride
            ? ('manual-override' as const)
            : (model?.contextWindowSource ?? ('fallback' as const)),
          ...(model?.maxOutputTokens ? { maxOutputTokens: model.maxOutputTokens } : {}),
        };
      },
      setProviderConfig: async (update) => {
        const { contextWindowOverride, temperature, maxTokens, ...persistedUpdate } = update;
        const existing = state.providers[update.providerId] ?? {
          providerId: update.providerId,
          providerType: update.providerType ?? update.providerId,
          apiKeyConfigured: false,
        };
        const next = {
          ...existing,
          ...persistedUpdate,
          ...(typeof contextWindowOverride === 'number' ? { contextWindowOverride } : {}),
          ...(typeof temperature === 'number' ? { temperature } : {}),
          ...(typeof maxTokens === 'number' ? { maxTokens } : {}),
          apiKeyConfigured: update.clearApiKey
            ? false
            : Boolean(update.apiKey || existing.apiKeyConfigured),
          updatedAt: now(),
        };
        if (contextWindowOverride === null) delete next.contextWindowOverride;
        if (temperature === null) delete next.temperature;
        if (maxTokens === null) delete next.maxTokens;
        state.providers[update.providerId] = next;
        persist();
        return next;
      },
      deleteProviderConfig: async (providerId) => {
        delete state.providers[providerId];
        persist();
        return { ok: true };
      },
      listProviderModels: async (providerId) =>
        state.providers[providerId] ?? {
          providerId,
          providerType: providerId,
          apiKeyConfigured: false,
          models: [],
        },
      pingProvider: async () => ({ ok: true, latencyMs: 24 }),
      diagnoseProvider: async (providerId) => {
        const provider = state.providers[providerId];
        return {
          ok: Boolean(provider),
          providerId,
          providerType: provider?.providerType,
          baseUrl: provider?.baseUrl,
          attemptedEndpoints: provider?.providerType === 'ollama' ? ['api/tags'] : ['models'],
          modelCount: provider?.models?.length ?? 0,
          latencyMs: 24,
          checkedAt: now(),
          error: provider ? undefined : 'Provider not configured.',
        };
      },
      diagnoseProviderDraft: async (update) => {
        const models = state.providers[update.providerId]?.models ?? [];
        return {
          ok: Boolean(update.baseUrl),
          providerId: update.providerId,
          providerType: update.providerType,
          baseUrl: update.baseUrl,
          attemptedEndpoints: update.providerType === 'ollama' ? ['api/tags'] : ['models'],
          modelCount: models.length,
          models,
          latencyMs: 24,
          checkedAt: now(),
          error: update.baseUrl ? undefined : 'No base URL available.',
        };
      },
      refreshProviderModels: async (providerId) => state.providers[providerId]?.models ?? [],
    },
    store: {
      getSessions: async () => state.sessions,
      saveSession: async (session) => {
        const item = session as DatabaseSession;
        state.sessions = state.sessions.some((existing) => existing.id === item.id)
          ? state.sessions.map((existing) => (existing.id === item.id ? item : existing))
          : [item, ...state.sessions];
        persist();
        return { saved: true };
      },
      deleteSession: async (id) => {
        state.sessions = state.sessions.filter((session) => session.id !== id);
        state.messages = state.messages.filter((message) => message.session_id !== id);
        state.runEvents = state.runEvents.filter((event) => event.session_id !== id);
        persist();
        return { deleted: true };
      },
      onSettingsChanged: (callback) => makeUnsubscribe(preferenceListeners, callback),
      syncPreferences: async (patch, initialize) => {
        const existing = pickDesktopPreferences(state.modelSettings);
        const settings = initialize ? { ...patch, ...existing } : { ...existing, ...patch };
        state.modelSettings = { ...state.modelSettings, ...settings };
        persist();
        emit(preferenceListeners, settings);
        return { ok: true, settings };
      },
      getSettings: async () => state.modelSettings,
      saveSettings: async (settings) => {
        state.modelSettings = { ...state.modelSettings, ...(settings as Record<string, unknown>) };
        persist();
        return state.modelSettings;
      },
      updateMessage: async () => ({ ok: true }),
      resumeSession: async (id) => {
        const session = state.sessions.find((s) => s.id === id);
        if (!session) return { ok: false, error: `Session "${id}" not found.` };
        return { ok: true, data: { sessionId: session.id, lastMessage: null, messageCount: 0 } };
      },
      forkSession: async (id) => {
        const session = state.sessions.find((s) => s.id === id);
        if (!session) return { ok: false, error: `Session "${id}" not found.` };
        return {
          ok: true,
          data: {
            id: `fork-${Date.now()}`,
            title: `${session.title} (fork)`,
            description: '',
            updatedAt: new Date().toISOString(),
            messages: [],
          },
        };
      },
      exportSession: async (id) => {
        const session = state.sessions.find((s) => s.id === id);
        if (!session) return { ok: false, error: `Session "${id}" not found.` };
        return { ok: true, data: JSON.stringify(session, null, 2) };
      },
    },
    tool: {
      onRequestApproval: (callback) => makeUnsubscribe(approvalListeners, callback),
      resolve: async () => ({ resolved: true }),
      setRunMode: async (runMode) => {
        state.modelSettings = { ...state.modelSettings, runMode };
        persist();
        return { runMode, policyVersion: 'newcc-permission-v1' };
      },
      getRunMode: async () => ({
        runMode:
          state.modelSettings.runMode === 'strict' ||
          state.modelSettings.runMode === 'free' ||
          state.modelSettings.runMode === 'full-auto'
            ? state.modelSettings.runMode
            : ('standard' as const),
        policyVersion: 'newcc-permission-v1',
      }),
      listPermissionGrants: async () => [],
      revokePermissionGrant: async () => ({ ok: false, error: 'Permission grant not found.' }),
      getCapabilities: async () => [
        {
          id: 'preview-files.read_file',
          name: 'read_file',
          kind: 'tool',
          source: 'plugin',
          enabled: true,
          permissions: ['filesystem:read'],
          pluginId: 'preview-files',
          pluginName: 'Preview Files',
          manifestVersion: '0.1.0',
        },
        {
          id: 'core.terminal',
          name: 'terminal',
          kind: 'tool',
          source: 'core',
          enabled: true,
          permissions: ['shell'],
        },
      ],
      classifyRisk: async (toolName, input) => {
        const command =
          typeof input === 'object' && input && 'command' in input
            ? String((input as { command?: unknown }).command ?? '')
            : toolName;
        return classifyRiskFromCommand(command);
      },
      executePlugin: async (payload) =>
        `Browser test runtime executed ${payload.pluginId}.${payload.toolName}.`,
      getCapabilitiesRegistry: async () => [
        {
          id: 'preview-files.read_file',
          name: 'read_file',
          description: 'Read a file from the mock workspace.',
          pluginId: 'preview-files',
          fields: ['path'],
        },
      ],
      getCapabilityHandle: async (payload) => ({
        name: payload.name,
        action: payload.action,
        value: payload.value,
        preview: true,
      }),
    },
    terminal: {
      create: async (request) => {
        const task = state.sessions.find((session) => session.id === request.sessionId);
        const cwd =
          task?.workspace_kind === 'project'
            ? task.workspace_root
            : task && isOriaCoreVisualMock()
              ? '/mock/projectless'
              : undefined;
        if (!cwd) throw new Error('Session has no authorized workspace root.');
        const sessionId = `mock-terminal-${Date.now()}`;
        terminalSessions.set(sessionId, { cwd, status: 'running', output: '' });
        window.setTimeout(() => {
          emitTerminalData(sessionId, `Browser test terminal ready at ${cwd}\n`);
        }, 80);
        return { sessionId, cwd, shell: 'browser-preview', status: 'running' };
      },
      reconnect: async (_request) => ({ sessions: [] }),
      createProject: async (request) => {
        const sessionId = `mock-terminal-${Date.now()}`;
        const cwd = request.project.path;
        terminalSessions.set(sessionId, { cwd, status: 'running', output: '' });
        return { sessionId, cwd, shell: 'browser-preview', status: 'running' };
      },
      reconnectProject: async (_request) => ({ sessions: [] }),
      write: async (sessionId, data) => {
        const session = terminalSessions.get(sessionId);
        if (!session) return { ok: false, error: 'Terminal session not found.' };
        const markerId = data.match(TERMINAL_DONE_MARKER_PATTERN)?.[1];
        if (!markerId) emitTerminalData(sessionId, `> ${data}`);
        window.setTimeout(() => {
          emitTerminalData(
            sessionId,
            'Browser test runtime does not execute real shell commands.\n'
          );
          if (markerId) {
            emitTerminalData(sessionId, `${TERMINAL_DONE_MARKER}:${markerId}:0\n`);
          }
        }, 120);
        return { ok: true };
      },
      resize: async (sessionId) => ({
        ok: terminalSessions.has(sessionId),
        ...(terminalSessions.has(sessionId) ? {} : { error: 'Terminal session not found.' }),
      }),
      kill: async (sessionId) => {
        const session = terminalSessions.get(sessionId);
        if (!session) return { ok: false, error: 'Terminal session not found.' };
        terminalSessions.set(sessionId, { ...session, status: 'exited' });
        emit(terminalExitListeners, {
          sessionId,
          code: 0,
          signal: null,
          timestamp: now(),
          kind: 'exit',
          sequence: nextTerminalEventSequence(sessionId),
        });
        return { ok: true };
      },
      onData: (callback) => makeUnsubscribe(terminalDataListeners, callback),
      onExit: (callback) => makeUnsubscribe(terminalExitListeners, callback),
      onDevServerDetected: () => () => undefined,
      readBuffer: async (sessionId, maxChars) => {
        const session = terminalSessions.get(sessionId);
        if (!session || session.status === 'exited') {
          return { ok: false, output: '', error: 'Terminal session not found.' };
        }
        if (maxChars !== undefined && (!Number.isSafeInteger(maxChars) || maxChars < 0)) {
          return { ok: false, output: '', error: 'Invalid terminal buffer request.' };
        }
        const { output } = session;
        return {
          ok: true,
          output: output.slice(Math.max(0, output.length - (maxChars ?? output.length))),
        };
      },

      rename: async (_sessionId, _name) => ({ ok: true }),
    },
    automations: {
      list: async () => ({ automations: state.automations }),
      previewUnattended: async (request) => ({
        previewId: `mock-preview-${Date.now()}`,
        automationId: request.automationId,
        sessionId: request.sessionId,
        projectId: 'mock-project',
        workspaceRoot: '/mock-workspace',
        capability: request.capability,
        surfaces: request.capability === 'shell' ? ['shell'] : ['subagent'],
        ruleKey: 'mock.preview',
        targetKeys: [`resource:automation:${request.automationId}`],
        networkOrigins: [],
        policyVersion: 'mock-policy-v1',
        policyFingerprint: 'mock-policy-fingerprint',
        definitionFingerprint: 'mock-definition-fingerprint',
        previewFingerprint: 'mock-preview-fingerprint',
        expiresAt: request.expiresAt,
        previewExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      }),
      add: async (request) => {
        const createdAt = now();
        const item: AutomationItem = {
          id: `mock-automation-${Date.now()}`,
          name: request.name,
          description: request.description ?? '',
          command: request.command,
          agentPrompt: request.agentPrompt,
          enabled: request.enabled ?? true,
          schedule: request.schedule ?? 'manual',
          intervalMinutes: request.intervalMinutes,
          cronExpression: request.cronExpression,
          createdAt,
          updatedAt: createdAt,
          status: 'pending',
          runHistory: [],
        };
        state.automations = [item, ...state.automations];
        persist();
        return item;
      },
      update: async (request) => {
        const existing = state.automations.find((item) => item.id === request.id);
        if (!existing) throw new Error('Automation not found.');
        const next = { ...existing, ...request, updatedAt: now() };
        state.automations = state.automations.map((item) => (item.id === request.id ? next : item));
        persist();
        return next;
      },
      setEnabled: async (id, enabled) => {
        const existing = state.automations.find((item) => item.id === id);
        if (!existing) throw new Error('Automation not found.');
        const next = { ...existing, enabled, updatedAt: now() };
        state.automations = state.automations.map((item) => (item.id === id ? next : item));
        persist();
        return next;
      },
      remove: async (id) => {
        state.automations = state.automations.filter((item) => item.id !== id);
        persist();
        return { ok: true };
      },
      runNow: async (id) => {
        const existing = state.automations.find((item) => item.id === id);
        if (!existing) throw new Error('Automation not found.');
        const startedAt = now();
        const history = [
          ...(existing.runHistory ?? []),
          {
            id: `mock-automation-run-${Date.now()}`,
            startedAt,
            finishedAt: startedAt,
            status: 'success' as const,
            output: 'Browser test runtime completed this automation.',
          },
        ];
        const next = {
          ...existing,
          status: 'success' as const,
          lastRunAt: startedAt,
          lastOutput: 'Browser test runtime completed this automation.',
          runHistory: history,
          updatedAt: startedAt,
        };
        state.automations = state.automations.map((item) => (item.id === id ? next : item));
        persist();
        return next;
      },
      listUnattendedGrants: async () => [],
      grantUnattended: async () => {
        throw new Error('Unattended automation grants require the desktop app.');
      },
      revokeUnattended: async () => {
        throw new Error('Unattended automation grants require the desktop app.');
      },
      readMemory: async () => '',
      writeMemory: async () => ({ ok: true }),
      checkHealth: async () => 'healthy' as const,
    },
    plugins: {
      list: async () => ({ plugins: state.plugins, marketplaceSources: state.marketplaceSources }),
      setEnabled: async (pluginId, enabled) => {
        state.plugins = state.plugins.map((plugin) =>
          plugin.id === pluginId
            ? { ...plugin, enabled, status: enabled ? 'available' : 'disabled', updatedAt: now() }
            : plugin
        );
        persist();
        return { ok: true };
      },
      addLocal: async (request) => {
        void request;
        throw new Error('Plugin installation requires the desktop app.');
      },
      selectLocalPackage: async () => {
        throw new Error('Plugin installation requires the desktop app.');
      },
      installLocalPackage: async (request) => {
        void request;
        throw new Error('Plugin installation requires the desktop app.');
      },
      remove: async (pluginId) => {
        state.plugins = state.plugins.filter((plugin) => plugin.id !== pluginId);
        persist();
        return { ok: true };
      },
      getPluginDetails: async () => null,
      listMarketplace: async () => {
        return [];
      },
      listMarketplaceSources: async () => state.marketplaceSources,
      addMarketplaceSource: async (request) => {
        const source = request.source.trim();
        if (!source) throw new Error('Marketplace source is required.');
        const name =
          source
            .replace(/^https?:\/\//, '')
            .replace(/\.git$/, '')
            .split(/[/:]/)
            .filter(Boolean)
            .slice(-2)
            .join('/') || source;
        const id = `custom-${source
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, '-')
          .replace(/^-+|-+$/g, '')}`;
        const nextSource: MarketplaceSourceItem = {
          id,
          name,
          kind:
            source.startsWith('http') || source.startsWith('git@') || source.endsWith('.git')
              ? 'git'
              : 'local',
          pluginCount: 0,
          canUpgrade: false,
          canRemove: true,
          addedAt: now(),
        };
        state.marketplaceSources = [
          ...state.marketplaceSources.filter((item) => item.id !== id),
          nextSource,
        ];
        persist();
        return state.marketplaceSources;
      },
      refreshMarketplaceSource: async (sourceId) => {
        state.marketplaceSources = state.marketplaceSources.map((source) =>
          source.id === sourceId
            ? {
                ...source,
                pluginCount: source.pluginCount || (source.canRemove ? 1 : source.pluginCount),
                canUpgrade: false,
                lastRefreshAt: now(),
                error: undefined,
              }
            : source
        );
        persist();
        return state.marketplaceSources;
      },
      removeMarketplaceSource: async (sourceId) => {
        state.marketplaceSources = state.marketplaceSources.filter(
          (source) => source.id !== sourceId || !source.canRemove
        );
        persist();
        return state.marketplaceSources;
      },
      installFromMarketplace: async (pluginId) => {
        void pluginId;
        throw new Error('Plugin installation requires the desktop app.');
      },
    },
    connectors: {
      getSnapshot: async () => ({ epoch: 'bootstrap', revision: 0, entries: [] }),
      grantHookConsent: async () => {
        throw new Error('Connector Hook consent requires the desktop app.');
      },
      revokeHookConsent: async () => ({ revoked: false }),
      getHookAudit: async () => ({ records: [] }),
      onSnapshotChanged: () => () => undefined,
    },
    skill: {
      list: async () => skillsForState(state),
      getContent: async (skillId) => {
        const skill = skillsForState(state).find(
          (item) => item.id === skillId || item.name === skillId
        );
        return skill
          ? `---\nname: ${skill.name}\ntriggers: ${skill.tags.join(', ')}\n---\n\nUse this preview skill to verify the Oria Skills page.`
          : null;
      },
      match: async (message) => {
        const lower = message.toLowerCase();
        return skillsForState(state)
          .filter((skill) => skill.tags.some((tag) => lower.includes(tag)))
          .map((skill) => ({ id: skill.id, name: skill.name, tags: skill.tags }));
      },
      buildInjection: async (message) => {
        const lower = message.toLowerCase();
        const matches = skillsForState(state).filter((skill) =>
          skill.tags.some((tag) => lower.includes(tag))
        );
        if (!matches.length) return '';
        return matches.map((skill) => `## Skill: ${skill.name}`).join('\n\n');
      },
      rescan: async () => skillsForState(state),
      listMarketplace: async () => {
        return {
          skills: [],
          total: 0,
          sources: [],
        };
      },
      getMarketplaceDetail: async () => {
        throw new Error('SkillHub is only available in the desktop app.');
      },
      listMarketplaceSources: async () => [],
      listInstalledRecords: async () => state.installedSkillRecords,
      installFromMarketplace: async () => {
        throw new Error('Skill installation requires the desktop app.');
      },
      selectLocalPackage: async () => null,
      installFromLocalPath: async () => {
        throw new Error('Local skill installation requires the desktop app.');
      },
      uninstall: async (slug) => {
        state.installedSkillRecords = state.installedSkillRecords.filter(
          (record) => record.slug !== slug
        );
        persist();
        return { ok: true };
      },
    },
    changeTracker: {
      createCheckpoint: async () => ({ ok: true }),
      listCheckpoints: async () => ({ ok: true, checkpoints: [] }),
      restoreCheckpoint: async () => ({ ok: true }),
      deleteCheckpoint: async () => ({ ok: true }),
      getFileDiff: async (request) => ({
        filePath: request.filePath,
        content: `diff --git a/${request.filePath} b/${request.filePath}\n+ Browser test runtime preview diff.\n`,
        source: 'preview',
      }),
      openFile: async (request) => ({
        ok: true,
        action: 'open',
        filePath: request.filePath,
        message: 'Preview open-file action recorded.',
      }),
      acceptFile: async (request) => {
        mockChangeStatuses.set(request.filePath, 'accepted');
        return {
          ok: true,
          action: 'accept',
          filePath: request.filePath,
          message: 'Preview accept action recorded.',
        };
      },
      revertFile: async (request) => {
        mockChangeStatuses.set(request.filePath, 'reverted');
        return {
          ok: true,
          action: 'revert',
          filePath: request.filePath,
          message: 'Preview revert action recorded.',
        };
      },
      acceptAll: async (request) => {
        const filePaths = request.filePaths?.length
          ? request.filePaths
          : mockChangedFiles.map((file) => file.path);
        filePaths.forEach((filePath) => mockChangeStatuses.set(filePath, 'accepted'));
        return {
          ok: true,
          action: 'accept-all',
          message: `Preview accepted ${filePaths.length} change(s).`,
          processed: filePaths.length,
          failed: 0,
        };
      },
      revertAll: async (request) => {
        const filePaths = request.filePaths?.length
          ? request.filePaths
          : mockChangedFiles.map((file) => file.path);
        filePaths.forEach((filePath) => mockChangeStatuses.set(filePath, 'reverted'));
        return {
          ok: true,
          action: 'revert-all',
          message: `Preview reverted ${filePaths.length} change(s).`,
          processed: filePaths.length,
          failed: 0,
        };
      },
      getChangesState: async () => ({
        ok: true,
        state: {
          version: '1',
          rootPath: MOCK_WORKSPACE,
          updatedAt: now(),
          changes: Object.fromEntries(
            Array.from(mockChangeStatuses.entries()).map(([filePath, status]) => [
              filePath,
              { status, timestamp: now() },
            ])
          ),
        },
      }),
      getChangeHistory: async () => ({ ok: true, history: [] }),

      parseHunks: async (_request) => [],

      acceptHunk: async (_request) => ({
        ok: true,
        action: 'accept-hunk',
        filePath: '',
        hunkIndex: 0,
        patchContent: '',
        message: 'Mock hunk accepted.',
      }),

      revertHunk: async (_request) => ({
        ok: true,
        action: 'revert-hunk',
        filePath: '',
        hunkIndex: 0,
        patchContent: '',
        message: 'Mock hunk reverted.',
      }),
      stageFile: async (request) => ({
        ok: true,
        action: 'stage',
        filePath: request.filePath,
        message: 'Preview stage action recorded.',
      }),
      unstageFile: async (request) => ({
        ok: true,
        action: 'unstage',
        filePath: request.filePath,
        message: 'Preview unstage action recorded.',
      }),
      getStageState: async (request) => ({
        filePath: request.filePath,
        staged: false,
        unstaged: true,
        untracked: false,
      }),
      addComment: async (request) => ({
        ok: true,
        comment: {
          id: `mock-comment-${Date.now()}`,
          filePath: request.filePath,
          hunkIndex: request.hunkIndex,
          line: request.line,
          text: request.text,
          author: request.author ?? 'user',
          createdAt: now(),
        },
      }),
      listComments: async () => ({ ok: true, comments: [] }),
      resolveComment: async () => ({ ok: true }),
      deleteComment: async () => ({ ok: true }),
    },
    codeParser: {
      parseFile: async () => ({
        ok: true,
        definitions: [
          {
            name: 'mockFunction',
            filePath: `${MOCK_WORKSPACE}\\src\\app.ts`,
            startLine: 1,
            endLine: 5,
            type: 'function',
          },
        ],
      }),
      parseDirectory: async () => ({
        ok: true,
        results: [
          {
            filePath: `${MOCK_WORKSPACE}\\src\\app.ts`,
            definitions: [
              {
                name: 'mockFunction',
                filePath: `${MOCK_WORKSPACE}\\src\\app.ts`,
                startLine: 1,
                endLine: 5,
                type: 'function',
              },
            ],
          },
        ],
      }),
      getSupportedExtensions: async () => ({
        ok: true,
        extensions: [
          '.js',
          '.jsx',
          '.ts',
          '.tsx',
          '.py',
          '.rs',
          '.go',
          '.c',
          '.cpp',
          '.hpp',
          '.h',
          '.cs',
          '.rb',
          '.java',
          '.php',
          '.swift',
          '.kt',
        ],
      }),
      listDirectory: async (dirPath: string) => {
        return directoryEntries(state, dirPath).map((entry) => ({
          name: entry.name,
          path: entry.path,
          type: entry.isDirectory ? ('directory' as const) : ('file' as const),
        }));
      },
    },
    rsiListProposals: async () => mockRsiSnapshot(),
    rsiScanProposals: async () => {
      if (mockRsiProposals.length === 0) {
        mockRsiProposals.push({
          id: 'rsi-00000000000000000000000000000001',
          kind: 'workflow-rule',
          slot: 'coding',
          rationale: 'Check the preview before continuing dependent steps.',
          evidence: {
            samples: 5,
            occurrences: 3,
            memoryIndexSummary: { noteCount: 0, tokenEstimate: 0 },
          },
          verifierGate: 'workflow-review',
          status: 'pending',
        });
        persist();
      }
      return mockRsiSnapshot();
    },
    rsiResolveProposal: async (id, action) => {
      const proposal = mockRsiProposals.find((item) => item.id === id);
      if (!proposal || (action === 'rollback' && proposal.kind === 'skill-patch'))
        return { ok: false };
      const status = { accept: 'accepted', dismiss: 'dismissed', rollback: 'pending' } as const;
      if (proposal.status === status[action]) return { ok: true };
      if (proposal.status !== (action === 'rollback' ? 'accepted' : 'pending'))
        return { ok: false };
      proposal.status = status[action];
      if (action !== 'dismiss') {
        const parent = mockRsiArchive.findLast((entry) => entry.proposalId === id);
        mockRsiArchive.push({
          id: crypto.randomUUID(),
          parentId: parent?.id,
          proposalId: id,
          action,
          timestamp: now(),
          samples:
            proposal.kind === 'routing-tune'
              ? proposal.evidence.recommended.samples
              : proposal.evidence.samples,
        });
      }
      persist();
      return { ok: true };
    },
    ssh: {
      discoverLocalHosts: async () =>
        mockFeatureFlags.get('enablessh') === true
          ? [
              {
                source: 'ssh-config',
                alias: 'preview.local',
                name: 'Preview SSH host',
                host: 'preview.local',
                username: 'preview',
                port: 22,
              },
            ]
          : [],
      openTerminal: async (target) => {
        const host =
          target.source === 'saved' ? mockSshConnections.get(target.id)?.host : target.host;
        if (!host) throw new Error('SSH host not found.');
        const sessionId = `mock-ssh-terminal-${crypto.randomUUID()}`;
        terminalSessions.set(sessionId, { cwd: '~', status: 'running', output: '' });
        window.setTimeout(() => {
          emitTerminalData(sessionId, `Browser preview SSH terminal for ${host}\r\n`);
        }, 80);
        return { sessionId, exited: false };
      },
      onDiscoveryAvailabilityChanged: (listener) =>
        makeUnsubscribe(sshAvailabilityListeners, listener),
      list: async () => ({ connections: [...mockSshConnections.values()] }),
      add: async (input) => {
        const id = crypto.randomUUID();
        const timestamp = now();
        const connection: MockSshConnection = {
          ...input,
          id,
          port: input.port ?? 22,
          status: 'disconnected',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        mockSshConnections.set(id, connection);
        persist();
        emit(sshStatusListeners, { id, status: connection.status });
        return connection;
      },
      update: async ({ id, ...changes }) => {
        const connection = mockSshConnections.get(id);
        if (!connection) throw new Error('SSH host not found.');
        const updated = { ...connection, ...changes, updatedAt: now() };
        mockSshConnections.set(id, updated);
        persist();
        emit(sshStatusListeners, { id, status: updated.status });
        return updated;
      },
      test: async ({ host, username, useSshConfig }) =>
        host.trim() && (useSshConfig || username.trim())
          ? { ok: true }
          : { ok: false, errorClass: 'unknown', message: 'Host and username are required.' },
      remove: async (id) => {
        if (!mockSshConnections.delete(id)) return { ok: false, error: 'SSH host not found.' };
        persist();
        emit(sshStatusListeners, { id, status: 'disconnected' });
        return { ok: true };
      },
      connect: async (id) => setMockSshStatus(id, 'connected'),
      disconnect: async (id) => setMockSshStatus(id, 'disconnected'),
      trustHostKey: async () => ({ ok: true as const }),
      onStatusChanged: (listener) => makeUnsubscribe(sshStatusListeners, listener),
      listWorkspace: sshDesktopOnly,
      listRemoteDirectory: sshDesktopOnly,
      readRemoteFileSnippet: sshDesktopOnly,
      getRemoteGitDiffSummary: sshDesktopOnly,
      getHealthStatus: sshDesktopOnly,
      readWorkspaceText: sshDesktopOnly,
      createWorkspaceText: sshDesktopOnly,
      updateWorkspaceText: sshDesktopOnly,
      runWorkspaceCommand: sshDesktopOnly,
    },
    worktree: {
      oriaCore: {
        listAll: async () => ({ ok: true, bindings: [...mockManagedWorktrees.values()] }),
        prune: async ({ sessionId }) =>
          state.sessions.some((session) => session.id === sessionId && session.workspace_root)
            ? { ok: true, pruned: 0 }
            : { ok: false, pruned: 0, error: 'Session has no authorized repository root.' },
        reconcile: async () => ({
          ok: true,
          bindings: [...mockManagedWorktrees.values()].filter((binding) => binding.owner),
        }),
        create: async (project) => {
          if (!project.id || !project.path) return { ok: false, reason: 'project-missing' };
          const bindingId = crypto.randomUUID();
          const publicSessionId = `browser-worktree-${bindingId}`;
          const binding = createMockWorktree(
            bindingId,
            project.path,
            `oria/task-${bindingId.slice(0, 8)}`,
            'main'
          );
          binding.owner = { profile: project.profile, storedSessionId: publicSessionId };
          binding.project = { profile: project.profile, projectId: project.id };
          mockManagedWorktrees.set(binding.id, binding);
          state.sessions = [
            {
              id: publicSessionId,
              title: 'New worktree task',
              mode: 'work',
              workspace_kind: 'project',
              project_id: project.id,
              workspace_root: binding.worktreeRoot,
              worktree_binding_id: binding.id,
              updated_at: binding.updatedAt,
            },
            ...state.sessions,
          ];
          persist();
          return { ok: true, publicSessionId, owner: binding.owner, binding };
        },
        merge: async ({ sessionId, bindingId }) => {
          const binding = ownedMockWorktree(sessionId, bindingId);
          if (!binding) return { ok: false, error: 'Worktree binding does not match the session.' };
          binding.baseHead = binding.head;
          binding.updatedAt = now();
          persist();
          return { ok: true };
        },
        delete: async ({ sessionId, bindingId }) => {
          if (!ownedMockWorktree(sessionId, bindingId))
            return { ok: false, reason: 'session-mismatch' };
          return api.worktree!.deleteTask(sessionId);
        },
        retryCleanup: async (request) => {
          if (
            !mockManagedWorktrees.has(request.bindingId) &&
            !state.sessions.some(({ id }) => id === request.sessionId)
          ) {
            return { ok: true, worktreeRemoved: true };
          }
          return api.worktree!.oriaCore!.delete(request);
        },
      },
      beginCreate: async (request) => {
        const project = state.projects.find((item) => item.id === request.projectId);
        if (!project) return { ok: false, reason: 'project-missing' as const };
        const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const bindingId = `00000000-0000-4000-8000-${suffix
          .replace(/[^0-9a-f]/gi, '')
          .slice(-12)
          .padStart(12, '0')}`;
        const creationId = `10000000-0000-4000-8000-${suffix
          .replace(/[^0-9a-f]/gi, '')
          .slice(-12)
          .padStart(12, '0')}`;
        const binding = createMockWorktree(
          bindingId,
          project.root_path,
          request.branchName,
          request.baseRef
        );
        mockManagedWorktrees.set(bindingId, binding);
        mockWorktreeClaims.set(creationId, {
          bindingId,
          projectId: request.projectId,
          worktreeRoot: binding.worktreeRoot,
        });
        return { ok: true, creationId, binding };
      },
      finalizeCreate: async ({ creationId, sessionId }) => {
        const claim = mockWorktreeClaims.get(creationId);
        const session = state.sessions.find((item) => item.id === sessionId);
        if (!claim) return { ok: false, reason: 'claim-missing' as const };
        if (!session) return { ok: false, reason: 'session-missing' as const };
        if (
          session.project_id !== claim.projectId ||
          session.worktree_binding_id !== claim.bindingId ||
          session.workspace_root !== claim.worktreeRoot
        ) {
          return { ok: false, reason: 'session-mismatch' as const };
        }
        mockWorktreeClaims.delete(creationId);
        return { ok: true, sessionId };
      },
      abortCreate: async (creationId) => {
        const claim = mockWorktreeClaims.get(creationId);
        if (!claim) return { ok: false, reason: 'claim-missing' as const };
        if (state.sessions.some((item) => item.worktree_binding_id === claim.bindingId)) {
          return { ok: false, reason: 'session-mismatch' as const };
        }
        mockWorktreeClaims.delete(creationId);
        mockManagedWorktrees.delete(claim.bindingId);
        return { ok: true, worktreeRemoved: true };
      },
      deleteTask: async (sessionId) => {
        const session = state.sessions.find((item) => item.id === sessionId);
        if (!session?.worktree_binding_id) {
          return { ok: false, reason: 'session-missing' as const };
        }
        mockManagedWorktrees.delete(session.worktree_binding_id);
        state.sessions = state.sessions.filter((item) => item.id !== sessionId);
        state.messages = state.messages.filter((message) => message.session_id !== sessionId);
        state.runEvents = state.runEvents.filter((event) => event.session_id !== sessionId);
        persist();
        return { ok: true, sessionId, worktreeRemoved: true };
      },
      retryTaskRecordCleanup: async (sessionId) => {
        const session = state.sessions.find((item) => item.id === sessionId);
        if (!session) return { ok: true, sessionId, worktreeRemoved: true };
        return api.worktree!.deleteTask(sessionId);
      },
      reconcileTasks: async () => ({
        ok: true,
        bindings: [...mockManagedWorktrees.values()].map((binding) => {
          const owner = state.sessions.find(
            (session) => session.worktree_binding_id === binding.id
          );
          return owner
            ? { ...binding, ownerSessionId: owner.id }
            : { ...binding, state: 'orphaned' as const, recovery: 'unowned' as const };
        }),
      }),
    },
    database: {
      getAllSessions: async () =>
        [...state.sessions]
          .filter((session) => !session.archived_at)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      getArchivedSessions: async () =>
        [...state.sessions]
          .filter((session) => Boolean(session.archived_at))
          .sort((a, b) =>
            (b.archived_at ?? b.updated_at).localeCompare(a.archived_at ?? a.updated_at)
          ),
      getSessionById: async (sessionId) =>
        state.sessions.find((session) => session.id === sessionId),
      createSession: async (session) => {
        const updatedAt = now();
        const sessionKind =
          session.kind ?? (session.id.startsWith('subagent-') ? 'subagent' : 'root');
        const worktreeBindingId =
          sessionKind === 'subagent' ? null : (session.worktreeBindingId ?? null);
        const worktreeClaim = worktreeBindingId
          ? [...mockWorktreeClaims.values()].find(
              (claim) =>
                claim.bindingId === worktreeBindingId &&
                claim.projectId === session.projectId &&
                claim.worktreeRoot === session.workspaceRoot
            )
          : undefined;
        if (worktreeBindingId && !worktreeClaim) return false;
        if (
          worktreeBindingId &&
          state.sessions.some(
            (item) => item.id !== session.id && item.worktree_binding_id === worktreeBindingId
          )
        ) {
          return false;
        }
        const next: DatabaseSession = {
          id: session.id,
          title: session.title,
          description: session.description,
          mode: session.mode,
          updated_at: updatedAt,
          project_id: session.projectId ?? null,
          workspace_root: session.workspaceRoot ?? null,
          workspace_kind: session.workspaceKind ?? 'projectless',
          worktree_binding_id: worktreeBindingId,
          session_kind: sessionKind,
          parent_session_id: session.parentSessionId ?? null,
          archived_at: null,
        };
        state.sessions = state.sessions.some((item) => item.id === session.id)
          ? state.sessions.map((item) => (item.id === session.id ? next : item))
          : [next, ...state.sessions];
        persist();
        return true;
      },
      updateSession: async (sessionId, updates) => {
        state.sessions = state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                title: updates.title ?? session.title,
                description: updates.description ?? session.description,
                mode: updates.mode ?? session.mode,
                project_id:
                  updates.projectId !== undefined ? updates.projectId : session.project_id,
                workspace_root:
                  updates.workspaceRoot !== undefined
                    ? updates.workspaceRoot
                    : session.workspace_root,
                workspace_kind: updates.workspaceKind ?? session.workspace_kind ?? 'projectless',
                archived_at:
                  updates.archivedAt !== undefined ? updates.archivedAt : session.archived_at,
                updated_at: now(),
              }
            : session
        );
        persist();
        return true;
      },
      archiveSession: async (sessionId) => {
        const archivedAt = now();
        state.sessions = state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                archived_at: archivedAt,
                updated_at: archivedAt,
              }
            : session
        );
        persist();
        return true;
      },
      unarchiveSession: async (sessionId) => {
        const updatedAt = now();
        state.sessions = state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                archived_at: null,
                updated_at: updatedAt,
              }
            : session
        );
        persist();
        return true;
      },
      deleteSession: async (sessionId) => {
        state.sessions = state.sessions.filter((session) => session.id !== sessionId);
        state.messages = state.messages.filter((message) => message.session_id !== sessionId);
        state.runEvents = state.runEvents.filter((event) => event.session_id !== sessionId);
        persist();
        return true;
      },
      getMessages: async (sessionId) =>
        state.messages
          .filter((message) => message.session_id === sessionId)
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
      getMessagesPage: async ({
        sessionId,
        limit = 100,
        before,
      }: {
        sessionId: string;
        limit?: number;
        before?: string;
      }) => {
        const safeLimit = Math.max(1, Math.min(200, limit));
        const all = state.messages
          .filter((message) => message.session_id === sessionId)
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        const filtered = before ? all.filter((m) => m.timestamp < before) : all;
        const messages = filtered.slice(-safeLimit);
        const hasMore = filtered.length > safeLimit;
        return { messages, hasMore };
      },
      createMessage: async (message) => {
        const next: DatabaseMessage = {
          ...message,
          timestamp: now(),
        };
        state.messages = state.messages.some((item) => item.id === message.id)
          ? state.messages.map((item) => (item.id === message.id ? next : item))
          : [...state.messages, next];
        persist();
        return true;
      },
      deleteMessage: async (messageId) => {
        state.messages = state.messages.filter((message) => message.id !== messageId);
        persist();
        return true;
      },
      updateMessage: async (messageId, content) => {
        state.messages = state.messages.map((message) =>
          message.id === messageId ? { ...message, content, timestamp: now() } : message
        );
        persist();
        return true;
      },
      updateMessagePlanSteps: async (messageId, planSteps) => {
        state.messages = state.messages.map((message) =>
          message.id === messageId
            ? { ...message, plan_steps: planSteps, timestamp: now() }
            : message
        );
        persist();
        return true;
      },
      getRunEvents: async (sessionId, limit = 80) =>
        state.runEvents
          .filter((event) => event.session_id === sessionId)
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
          .slice(-limit),
      replaceRunEvents: async (sessionId, events) => {
        const records = events.slice(-80).map((event) => ({
          ...event,
          session_id: sessionId,
          created_at: event.created_at ?? now(),
        }));
        state.runEvents = [
          ...state.runEvents.filter((event) => event.session_id !== sessionId),
          ...records,
        ];
        persist();
        return true;
      },
      appendRunEvents: async (sessionId, events) => {
        const byId = new Map(
          state.runEvents
            .filter((event) => event.session_id === sessionId)
            .map((event) => [event.id, event])
        );
        for (const event of events) {
          byId.delete(event.id);
          byId.set(event.id, {
            ...event,
            session_id: sessionId,
            created_at: event.created_at ?? now(),
          });
        }
        state.runEvents = [
          ...state.runEvents.filter((event) => event.session_id !== sessionId),
          ...Array.from(byId.values()).slice(-80),
        ];
        persist();
        return true;
      },
      hasSessions: async () => state.sessions.length > 0,
      getProjects: async () => state.projects,
      createProject: async (project) => {
        const timestamp = now();
        const next: DatabaseProject = {
          id: project.id,
          name: project.name,
          root_path: project.rootPath,
          description: project.description,
          created_at: timestamp,
          updated_at: timestamp,
          last_opened_at: timestamp,
        };
        state.projects = state.projects.some((item) => item.id === project.id)
          ? state.projects.map((item) => (item.id === project.id ? next : item))
          : [next, ...state.projects];
        persist();
        return next;
      },
      touchProject: async (projectId) => {
        state.projects = state.projects.map((project) =>
          project.id === projectId ? { ...project, last_opened_at: now() } : project
        );
        persist();
        return true;
      },
      deleteProject: async (projectId) => {
        state.projects = state.projects.filter((project) => project.id !== projectId);
        persist();
        return true;
      },
    },
    filesystem: {
      activateSessionWorkspace: async () => ({ ok: true, workspaceKind: 'project' as const }),
      selectWorkspace: async () => MOCK_WORKSPACE,
      selectFiles: async () => [{ id: `sha256:${'a'.repeat(64)}`, filename: 'README.md' }],
      readDirectory: async (dirPath, _sessionId?: string) => {
        const entries = directoryEntries(state, dirPath);
        for (const dir of mockDirectories) {
          const split = dir.lastIndexOf('\\');
          if (dir.slice(0, split) === dirPath && !entries.some((entry) => entry.path === dir)) {
            entries.push({ path: dir, name: dir.slice(split + 1), isDirectory: true });
          }
        }
        return entries;
      },
      readFile: async (filePath, _sessionId?: string) => {
        const normalized = upsertDirectoryEntry(state, filePath);
        const content = state.files[normalized];
        return content === undefined
          ? { success: false, content: '', error: 'Mock file not found.' }
          : { success: true, content };
      },
      writeFile: async (filePath, content, _sessionId, options) => {
        const normalized = upsertDirectoryEntry(state, filePath);
        if (options?.createOnly && Object.hasOwn(state.files, normalized)) {
          return { success: false, error: 'Mock file already exists.' };
        }
        state.files[normalized] = content;
        persist();
        publishFsChange(normalized);
        return { success: true };
      },
      deleteFile: async (filePath, _sessionId?: string) => {
        const normalized = upsertDirectoryEntry(state, filePath);
        delete state.files[normalized];
        persist();
        publishFsChange(normalized);
        return { success: true };
      },
      createDirectory: async (dirPath, _sessionId?: string) => {
        const target = mockPath(dirPath);
        if (!target || Object.hasOwn(state.files, target)) return { success: false };
        for (let dir = target; dir !== MOCK_WORKSPACE; dir = dir.slice(0, dir.lastIndexOf('\\'))) {
          mockDirectories.add(dir);
        }
        publishFsChange(target);
        return { success: true };
      },
      renamePath: async (targetPath, newName, _sessionId?: string) => {
        const source = mockPath(targetPath);
        const name = newName.trim();
        if (
          !source ||
          source === MOCK_WORKSPACE ||
          !name ||
          name === '.' ||
          name === '..' ||
          /[\\/]/.test(name)
        )
          return { success: false };
        const destination = source.slice(0, source.lastIndexOf('\\') + 1) + name;
        return relocateMockPath(source, destination)
          ? { success: true, path: destination }
          : { success: false };
      },
      trashPath: async (targetPath, _sessionId?: string) => {
        const target = mockPath(targetPath);
        if (!target || target === MOCK_WORKSPACE) return { success: false };
        for (const key of Object.keys(state.files)) {
          if (key === target || key.startsWith(`${target}\\`)) delete state.files[key];
        }
        for (const key of mockDirectories) {
          if (key === target || key.startsWith(`${target}\\`)) mockDirectories.delete(key);
        }
        persist();
        publishFsChange(target);
        return { success: true };
      },
      movePath: async (sourcePath, destinationDir, _sessionId) => {
        const source = mockPath(sourcePath);
        const directory = mockPath(destinationDir);
        if (!source || source === MOCK_WORKSPACE || !directory || !isMockDirectory(directory)) {
          return { ok: false, error: 'Invalid mock move paths.' };
        }
        const destination = directory + source.slice(source.lastIndexOf('\\'));
        return relocateMockPath(source, destination)
          ? { ok: true, newPath: destination }
          : { ok: false, error: 'Mock move failed.' };
      },
      searchContent: async (rootPath, query, options, sessionId) => {
        const root = mockPath(rootPath);
        const matches: Awaited<ReturnType<WorkspaceFilesystemApi['searchContent']>>['matches'] = [];
        if (
          !root ||
          !isMockDirectory(root) ||
          (sessionId !== undefined &&
            options?.sessionId !== undefined &&
            sessionId !== options.sessionId)
        ) {
          return { ok: false, matches, truncated: false };
        }
        if (!query) return { ok: true, matches, truncated: false };
        const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 150)));
        let pattern: RegExp;
        try {
          const source = options?.regex ? query : query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
          pattern = new RegExp(source, options?.caseSensitive ? 'gu' : 'giu');
        } catch {
          return { ok: false, matches, truncated: false, error: 'Invalid search pattern.' };
        }
        for (const [filePath, content] of Object.entries(state.files)) {
          if (!filePath.startsWith(`${root}\\`) || content.length > 1_048_576) continue;
          const relative = filePath.slice(root.length + 1).split('\\');
          if (relative.some((segment) => ['.git', 'node_modules', 'dist', 'out'].includes(segment)))
            continue;
          for (const [index, text] of content.split(/\r?\n/).entries()) {
            if (text.length > 240) continue;
            for (const match of text.matchAll(pattern)) {
              if (matches.length === limit) return { ok: true, matches, truncated: true };
              matches.push({
                path: filePath,
                relativePath: relative.join('/'),
                line: index + 1,
                column: match.index + 1,
                text,
              });
            }
          }
        }
        return { ok: true, matches, truncated: false };
      },
      watchWorkspace: async (rootPath, _sessionId) => {
        const root = mockPath(rootPath);
        if (!root || !isMockDirectory(root)) return { ok: false, error: 'Unknown mock workspace.' };
        const watchId = crypto.randomUUID();
        fsWatches.set(watchId, { rootPath: root, paths: new Set() });
        return { ok: true, watchId };
      },
      unwatchWorkspace: async (watchId) => {
        clearTimeout(fsWatches.get(watchId)?.timer);
        return { ok: fsWatches.delete(watchId) };
      },
      onWorkspaceFsChanged: (callback) => makeUnsubscribe(fsListeners, callback),
      saveFile: async (defaultPath, content) => {
        const filePath = `C:\\Users\\Preview\\Downloads\\${defaultPath}`;
        state.files[filePath] = content;
        persist();
        return { success: true, filePath };
      },
    },
    browser: {
      getPlaywrightAutoDownload: async () => playwrightAutoDownload,
      setPlaywrightAutoDownload: async (enabled) => (playwrightAutoDownload = enabled),
      initialize: async () => ({ ok: true, available: true }),
      checkReadiness: async () => ({
        playwrightAvailable: false,
        chromiumAvailable: false,
        cuaDriverHealthy: false,
        summary: 'Browser preview mock: native Playwright and CUA are unavailable.',
      }),
      takeOver: async ({ scopeId }) => {
        const { url } = await api.browserView!.getUrl({ scopeId });
        if (!url) return { ok: false, error: 'Browser view not found.' };
        if (browserControlScope && browserControlScope !== scopeId)
          return { ok: false, error: 'Another browser view has control.' };
        browserControlScope = scopeId;
        publishBrowserControl(scopeId, 'user');
        return { ok: true, controlOwner: 'user' as const };
      },
      handBack: async ({ scopeId }) => {
        if (browserControlScope !== scopeId)
          return { ok: false, error: 'This browser view does not have control.' };
        browserControlScope = null;
        publishBrowserControl(scopeId, 'agent');
        return { ok: true, controlOwner: 'agent' as const };
      },
      onAgentActivity: (callback) => {
        browserActivityListeners.add(callback);
        return () => {
          browserActivityListeners.delete(callback);
        };
      },
      getState: async () => ({
        ok: true,
        state: {
          controlOwner: browserControlScope ? ('user' as const) : ('agent' as const),
          ...(browserControlScope ? { controlScopeId: browserControlScope } : {}),
        },
      }),
      close: async () => ({ ok: true }),
      click: async (selector) => {
        const target = document.querySelector(selector);
        if (!(target instanceof HTMLElement)) {
          return { ok: false, error: `Mock browser element not found: ${selector}` };
        }
        target.click();
        return { ok: true };
      },
      fill: async (selector, value) => {
        const target = document.querySelector(selector);
        if (!(
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement
        )) {
          return { ok: false, error: `Mock browser field not found: ${selector}` };
        }
        target.value = value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      },
      evaluate: async (script) => {
        try {
          const value = Function(`"use strict"; return (${script});`)();
          return { ok: true, value };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      listCapabilities: async () => ({
        ok: true,
        source: 'browser-mock',
        browser: [
          {
            id: 'viewport',
            description: 'Mock browser viewport override control.',
            scope: 'browser',
            status: 'mock',
            source: 'browser-mock',
          },
          {
            id: 'visibility',
            description: 'Mock browser panel visibility control.',
            scope: 'browser',
            status: 'mock',
            source: 'browser-mock',
          },
        ],
        tab: [
          {
            id: 'pageAssets',
            description: 'Mock page asset inventory.',
            scope: 'tab',
            status: 'mock',
            source: 'browser-mock',
          },
        ],
      }),
      captureScreenshot: async (request) => {
        const capturedAt = now();
        const imageDataUrl = makeBrowserPreviewImageDataUrl(request.url, request.title);
        if (request.purpose === 'thumbnail') {
          return { ok: true, capturedAt, url: request.url, imageDataUrl, source: 'browser-mock' };
        }
        const imagePath = `${MOCK_WORKSPACE}\\browser-evidence\\${Date.now()}-preview.png`;
        state.files[imagePath] = imageDataUrl;
        persist();
        return {
          ok: true,
          url: request.url,
          title: request.title,
          capturedAt,
          imageDataUrl,
          imagePath,
          source: 'browser-mock',
        };
      },
      listPageAssets: async (request) => ({
        ok: true,
        url: request.url,
        title: request.title,
        source: 'browser-mock',
        message: 'Browser test runtime returned representative page assets.',
        assets: [
          { type: 'document', url: request.url, label: 'document' },
          {
            type: 'script',
            url: `${request.url.replace(/\/$/, '')}/src/main.tsx`,
            label: 'main bundle',
          },
          {
            type: 'style',
            url: `${request.url.replace(/\/$/, '')}/src/index.css`,
            label: 'stylesheet',
          },
        ],
      }),
      setViewport: async (request) => {
        window.dispatchEvent(
          new CustomEvent('new-cc:browser-runtime-viewport', { detail: request })
        );
        return {
          ok: true,
          id: request.id,
          width: request.width,
          height: request.height,
          source: 'browser-mock',
        };
      },
      setVisibility: async (visible) => {
        window.dispatchEvent(
          new CustomEvent('new-cc:browser-runtime-visibility', { detail: { visible } })
        );
        return { ok: true, visible, source: 'browser-mock' };
      },
      isAvailable: async () => ({ ok: true, available: true }),
      cdpConsoleLogs: async () => ({ ok: true, logs: [] }),
      cdpPageInfo: async () => ({
        ok: true,
        url: 'http://localhost:4188',
        title: 'Oria Development Preview',
        documentSize: { width: 1280, height: 720 },
        resourceCount: 12,
      }),
    },
    mcp: {
      addServer: async () => ({ ok: true, id: `mock-mcp-${Date.now()}` }),
      updateServer: async () => ({ ok: true, id: `mock-mcp-${Date.now()}` }),
      removeServer: async () => ({ ok: true }),
      restartServer: async () => ({ ok: true }),
      toggleServerDisabled: async () => ({ ok: true }),
      toggleToolAutoApprove: async () => ({ ok: true }),
      callTool: async (_serverName: string, toolName: string) => ({
        ok: true,
        result: {
          content: [{ type: 'text', text: `Browser test runtime executed MCP tool: ${toolName}` }],
        },
      }),
      getConnections: async () => ({ revision: 0, connections: [] }),
      getTools: async () => [],
      discoverTools: async () => [],
      initiateOAuth: async () => ({ ok: true }),
      cancelOAuth: async () => ({ ok: true }),
      clearOAuth: async () => ({ ok: true, localDeleted: true, remoteRevoked: false }),
      importFromClaudeCode: async () => ({ ok: true, imported: 0, skipped: 0 }),
      discoverAgentCapabilities: async () => ({ ok: true, inventory: [] }),
      importFromAgent: async () => ({
        ok: true,
        imported: 0,
        skipped: 0,
        incompatible: 0,
      }),
      onConnectionsChanged: () => () => undefined,
    },
    notifications: {
      show: async (options) => {
        window.dispatchEvent(
          new CustomEvent('new-cc:browser-runtime-notification', { detail: options })
        );
        return { success: true, supported: true };
      },
      isSupported: async () => true,
    },
    logger: {
      getRecentLogs: async () => '',
      getLogDir: async () => 'browser://oria/mock-logs',
      openLogFile: async () => {},
      writeLog: async () => {},
    },
    gitPanel: {
      getSummary: async () => ({
        isRepository: true,
        branch: 'mock-branch',
        defaultBranch: 'main',
        originUrl: 'https://github.com/example/oria.git',
        compareUrl: 'https://github.com/example/oria/compare/main...mock-branch',
        fileCount: 2,
        stagedFileCount: 0,
        additions: 0,
        deletions: 0,
        ahead: 1,
        behind: 0,
        hasUpstream: true,
      }),
      getStatus: async () => ({
        branch: 'mock-branch',
        changedFiles: [
          { status: 'modified', filePath: 'src/app.ts' },
          { status: 'added', filePath: 'src/utils.ts' },
        ],
        stagedFiles: [],
      }),
      commit: async (request) => ({
        ok: true,
        message: request.message || 'Browser test runtime mock commit.',
      }),
      push: async () => ({ ok: true, message: 'Push mock.' }),
      pull: async () => ({ ok: true }),
      fetch: async () => ({ ok: true }),
      stashPush: async () => ({ ok: true }),
      stashPop: async () => ({ ok: true }),
      stashList: async () => ({ ok: true, entries: [] }),
      stashDrop: async ({ ref }) =>
        ref === undefined || /^stash@\{\d+\}$/.test(ref)
          ? { ok: true }
          : { ok: false, error: 'Invalid stash ref. Expected stash@{N}.' },
      stage: async () => ({ ok: true, message: 'Stage mock.' }),
      unstage: async () => ({ ok: true, message: 'Unstage mock.' }),
      applyHunkPatch: async () => ({ ok: true }),
      getDiff: async () => ({ ok: true, diff: '' }),
      listBranches: async () => ({
        ok: true,
        branches: [{ name: 'mock-branch', current: true }],
      }),
      createBranch: async () => ({ ok: true }),
      switchBranch: async () => ({ ok: true }),
      getDefaultBranch: async () => ({ ok: true, branch: 'main' }),
      listWorktrees: async () => [
        {
          path: '/mock/repo',
          branch: 'mock-branch',
          isMain: true,
          detached: false,
          locked: false,
        },
      ],
      listBaseBranches: async () => [{ name: 'main', isRemote: false, isDefault: true }],
      scanRepos: async () => [],
      revert: async () => ({ ok: true }),
      revParse: async () => 'mock-sha',
      shipInfo: async () =>
        mockGitReady()
          ? {
              ghReady: true,
              pr: {
                url: 'https://github.com/preview/oria/pull/42',
                state: 'OPEN',
                number: 42,
                checks: [
                  {
                    name: 'build',
                    workflow: 'CI',
                    status: 'success' as const,
                    detailsUrl: 'https://github.com/preview/oria/actions/runs/1',
                  },
                  {
                    name: 'lint',
                    status: 'failure' as const,
                    detailsUrl: 'https://github.com/preview/oria/actions/runs/2',
                  },
                  { name: 'deploy', status: 'pending' as const },
                ],
                mergeable: 'CONFLICTING' as const,
                commentCount: 1,
                comments: [
                  { id: 'c1', author: 'octocat', body: 'Looks good to me!', url: undefined },
                ],
              },
            }
          : { ghReady: false, pr: null },
      prList: async () => ({ ghReady: false, prs: [] }),
      prInbox: async (request: { after?: Partial<Record<string, string>> } = {}) => {
        if (!mockGitReady()) {
          return { status: 'unavailable' as const, login: null, sections: {} };
        }
        const page = request.after ? 2 : 1;
        return {
          status: 'ready' as const,
          login: 'preview',
          sections: {
            userReviewRequested: [
              {
                number: page,
                title: 'Mock pull request awaiting review',
                url: 'https://github.com/example/oria/pull/1',
                state: 'OPEN' as const,
                isDraft: false,
                isCrossRepository: false,
                author: { login: 'octocat', avatarUrl: null },
                repository: { owner: 'example', name: 'oria' },
                headRefName: 'feat/mock',
                updatedAt: new Date().toISOString(),
                additions: 12,
                deletions: 3,
                mergeable: 'MERGEABLE' as const,
                reviewDecision: null,
              },
            ],
          },
          pageInfo: {
            userReviewRequested: {
              hasNextPage: request.after ? false : true,
              endCursor: 'mock-cursor-1',
            },
          },
        };
      },
      createPr: async () =>
        mockGitReady()
          ? { ok: true, url: 'https://github.com/example/oria/pull/1' }
          : { ok: false, error: 'gh CLI not available in browser preview.' },
    },
    voiceInput: {
      start: async () => ({ ok: false, error: 'Voice input not available in browser preview.' }),
      cancel: async () => undefined,
      isAvailable: async () => false,
      transcribe: async () => ({
        ok: false,
        error: 'Voice transcription not available in browser preview.',
      }),
      testEndpoint: async () => ({ ok: false, error: 'No endpoint in browser preview.' }),
    },
    sandbox: {
      validateCommand: async (command: string) => {
        const risk = classifyRiskFromCommand(command);
        return {
          allowed: risk.risk !== 'dangerous',
          sandboxed: true,
          level: 'process' as const,
        };
      },
      validateFilePath: async (_filePath: string) => ({
        allowed: true,
        sandboxed: true,
        level: 'process' as const,
      }),
      getConfig: async () => ({
        level: 'process' as const,
        maxExecutionTimeMs: 60_000,
        maxMemoryMb: 512,
      }),
      setConfig: async (config: Record<string, unknown>) => {
        const level =
          config.level === 'off' || config.level === 'container'
            ? config.level
            : ('process' as const);
        const maxExecutionTimeMs =
          typeof config.maxExecutionTimeMs === 'number' ? config.maxExecutionTimeMs : 60_000;
        const maxMemoryMb = typeof config.maxMemoryMb === 'number' ? config.maxMemoryMb : 512;
        return { level, maxExecutionTimeMs, maxMemoryMb };
      },
      dockerAvailable: async () => false,
      companionHosts: async () => [],
      companionProbeHosts: async () => [],
      computerWindowClose: async () => ({ open: false, takeover: false }),
      computerWindowStatus: async () => ({ open: false, takeover: false }),
      computerWindowSetMode: async () => ({ open: false, takeover: false }),
      onComputerWindowState: () => () => {},
      onComputerWindowMode: () => () => {},
      companionScreenStatus: async () => ({ state: 'disconnected' as const }),
      companionScreenConnect: async ({ host, user, port, keyPath, remoteVncPort }) => ({
        host,
        user,
        port,
        keyPath,
        remoteVncPort,
        state: 'error' as const,
        message: 'Open Oria Desktop to connect over SSH.',
      }),
      bootstrapRemoteVnc: async () => ({ state: 'disconnected' as const }),
      companionScreenDisconnect: async () => ({ state: 'disconnected' as const }),
      desktopStatus: async () => ({ state: 'unavailable' as const }),
      desktopStart: async () => ({ state: 'unavailable' as const }),
      desktopStop: async () => ({ state: 'unavailable' as const }),
      dockerRun: async () => ({
        ok: false,
        stdout: '',
        stderr: 'Docker is not available in browser preview mode.',
        exitCode: null,
        error: 'Docker not available in browser preview.',
      }),
    },
    providerRegistry: {
      list: async () => [],
      validate: async () => ({ ok: false, latencyMs: 0, error: 'Not available in browser' }),
      listModels: async () => [],
      chatCompletion: async () => ({ content: '', inputTokens: 0, outputTokens: 0, model: '' }),
      resolve: async (providerId: string) => ({ providerId, kind: 'openai-compatible' }),
    },
    usageTracker: {
      getRecords: async () => [],
      getSummary: async () => [],
      getTotalCost: async () => 0,
    },
    autoUpdater: {
      checkForUpdates: async () => ({ available: false }),
      downloadUpdate: async () => false,
      quitAndInstall: async () => false,
      isEnabled: async () => false,
      onUpdateAvailable: () => () => {},
      onUpdateNotAvailable: () => () => {},
      onDownloadProgress: () => () => {},
      onUpdateDownloaded: () => () => {},
      onError: () => () => {},
    },
    featureFlags: {
      getAll: async () => Object.fromEntries(mockFeatureFlags),
      get: async (name) => mockFeatureFlags.get(String(name).toLowerCase()),
      isEnabled: async (name) => mockFeatureFlags.get(String(name).toLowerCase()) === true,
      set: async (name, value) => {
        const key = String(name).toLowerCase();
        const wasEnabled = mockFeatureFlags.get(key) === true;
        mockFeatureFlags.set(key, value);
        if (key === 'enablessh' && wasEnabled !== (value === true)) {
          emit(sshAvailabilityListeners, value === true);
        }
        return true;
      },
    },
    computerUse: {
      start: async () => ({ ok: true }),
      stop: async () => ({ ok: true }),
      getState: async () => ({
        isActive: false,
        startedAt: null,
        screenshotUrl: null,
        action: null,
      }),
      updateScreenshot: async () => ({ ok: true }),
      onStateChanged: () => () => {},
    },
    browserView: ((): BrowserViewWorkspaceApi => {
      type Scope = { scopeId: string };
      type NavigationState = {
        url: string;
        canGoBack: boolean;
        canGoForward: boolean;
        isLoading: boolean;
      };
      type PageMeta = NavigationState & Scope & { title: string; faviconUrl?: string };
      type Preview = { history: string[]; index: number; requestedUrl: string; zoomFactor: number };
      const previews = new Map<string, Preview>();
      const navigationListeners = new Set<(event: NavigationState & Scope) => void>();
      const urlListeners = new Set<(event: Scope & { url: string }) => void>();
      const metaListeners = new Set<(event: PageMeta) => void>();
      const missing = () => ({ ok: false, error: 'Browser view not found.' });
      const stateFor = (preview: Preview, isLoading = false): NavigationState => ({
        url: preview.history[preview.index],
        canGoBack: preview.index > 0,
        canGoForward: preview.index < preview.history.length - 1,
        isLoading,
      });
      const publish = (scopeId: string, preview: Preview, isLoading = false) => {
        const state = stateFor(preview, isLoading);
        navigationListeners.forEach((listener) => listener({ scopeId, ...state }));
        metaListeners.forEach((listener) => listener({ scopeId, ...state, title: state.url }));
        if (!isLoading) urlListeners.forEach((listener) => listener({ scopeId, url: state.url }));
        return state;
      };
      const navigate = async ({ scopeId, url }: Scope & { url: string }) => {
        const preview = previews.get(scopeId);
        if (!preview) return missing();
        publish(scopeId, preview, true);
        preview.history.splice(preview.index + 1);
        preview.history.push(url);
        preview.index = preview.history.length - 1;
        preview.requestedUrl = url;
        publish(scopeId, preview);
        return { ok: true };
      };
      const move = async ({ scopeId }: Scope, offset: number) => {
        const preview = previews.get(scopeId);
        if (!preview) return missing();
        const nextIndex = preview.index + offset;
        if (nextIndex < 0 || nextIndex >= preview.history.length)
          return { ok: false, error: 'No browser history entry.' };
        preview.index = nextIndex;
        preview.requestedUrl = preview.history[nextIndex];
        return { ok: true, state: publish(scopeId, preview) };
      };
      return {
        assist: async () => ({ ok: false }),
        cancelAssist: async () => ({ ok: false }),
        open: async ({ scopeId, url }: Scope & { url: string }) => {
          const prior = previews.get(scopeId);
          if (prior) return prior.requestedUrl === url ? { ok: true } : navigate({ scopeId, url });
          const preview = { history: [url], index: 0, requestedUrl: url, zoomFactor: 1 };
          previews.set(scopeId, preview);
          publish(scopeId, preview);
          return { ok: true };
        },
        close: async ({ scopeId }: Scope) => {
          previews.delete(scopeId);
          if (browserControlScope === scopeId) {
            browserControlScope = null;
            publishBrowserControl(scopeId, 'agent');
          }
          return { ok: true };
        },
        navigate,
        goBack: (input: Scope) => move(input, -1),
        goForward: (input: Scope) => move(input, 1),
        reload: async ({ scopeId }: Scope) => {
          const preview = previews.get(scopeId);
          if (!preview) return missing();
          publish(scopeId, preview, true);
          return { ok: true, state: publish(scopeId, preview) };
        },
        clearSiteData: async ({ scopeId, origin }) => {
          if (scopeId === undefined && previews.size > 1) {
            return { ok: false, error: 'A browser view scope is required.' };
          }
          const preview =
            scopeId === undefined ? previews.values().next().value : previews.get(scopeId);
          if (!preview) return missing();
          const url = URL.parse(origin ?? preview.history[preview.index]);
          if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
            return { ok: false, error: 'An HTTP or HTTPS origin is required.' };
          }
          return { ok: true, origin: url.origin };
        },
        stop: async ({ scopeId }: Scope) => {
          const preview = previews.get(scopeId);
          if (!preview) return missing();
          publish(scopeId, preview);
          return { ok: true };
        },
        openDevTools: async () => ({
          ok: false,
          error: 'Native DevTools are unavailable in the browser preview mock.',
        }),
        toggleDevTools: async () => ({ ok: false, opened: false }),
        findInPage: async () => ({
          ok: false,
          error: 'Native find-in-page is unavailable in the browser preview mock.',
        }),
        downloadAction: async () => ({ ok: false, error: 'Tracked download not found.' }),
        onDownloadUpdated: () => () => {},
        listDownloads: async () => ({ ok: true, downloads: [] }),
        onFindRequested: () => () => {},
        onPageMeta: (callback: (event: PageMeta) => void) => {
          metaListeners.add(callback);
          return () => {
            metaListeners.delete(callback);
          };
        },
        getNavigationState: async ({ scopeId }: Scope) => {
          const preview = previews.get(scopeId);
          return preview ? { ok: true, state: stateFor(preview) } : missing();
        },
        getUrl: async ({ scopeId }: Scope) => {
          const preview = previews.get(scopeId);
          return { ok: true, url: preview ? preview.history[preview.index] : null };
        },
        setBounds: async () => ({ ok: true }),
        setZoom: async ({ scopeId, zoomFactor }: Scope & { zoomFactor: number }) => {
          const preview = previews.get(scopeId);
          if (!preview) return missing();
          if (!Number.isFinite(zoomFactor))
            return { ok: false, error: 'Invalid browser view request.' };
          preview.zoomFactor = Math.min(2, Math.max(0.5, zoomFactor));
          return { ok: true };
        },
        getZoom: async ({ scopeId }: Scope) => ({
          ok: previews.has(scopeId),
          zoomFactor: previews.get(scopeId)?.zoomFactor ?? null,
        }),
        getAudioMuted: async () => ({ ok: true, audioMuted: false }),
        setAudioMuted: async ({ muted }: Scope & { muted: boolean }) => ({
          ok: true,
          audioMuted: muted,
        }),
        setInteractive: async () => ({ ok: true }),
        hitTest: async () => ({ ok: true, hit: null }),
        read: async ({ scopeId }: Scope) => {
          const preview = previews.get(scopeId);
          return {
            ok: true,
            value: preview
              ? {
                  kind: 'url' as const,
                  requested_url: preview.requestedUrl,
                  current_url: preview.history[preview.index],
                  url: preview.history[preview.index],
                  title: '',
                  text: '',
                  start: 0,
                  end: 0,
                  total_chars: 0,
                }
              : undefined,
          };
        },
        onNavigationStateChanged: (callback: (event: NavigationState & Scope) => void) => {
          navigationListeners.add(callback);
          return () => {
            navigationListeners.delete(callback);
          };
        },
        onUrlChanged: (callback: (event: Scope & { url: string }) => void) => {
          urlListeners.add(callback);
          return () => {
            urlListeners.delete(callback);
          };
        },
        onConsoleMessage: () => () => {},
      };
    })(),
    appServer: {
      start: async () => true,
      stop: async () => true,
      status: async () => false,
      getConfig: async () => ({
        port: 4193,
        host: '127.0.0.1',
        authToken: null,
        corsOrigins: ['http://localhost:*'],
      }),
      updateConfig: async () => ({
        port: 4193,
        host: '127.0.0.1',
        authToken: null,
        corsOrigins: ['http://localhost:*'],
      }),
    },
    platformDetect: {
      getInfo: async () => ({
        os: 'macos' as const,
        arch: 'arm64' as const,
        distro: undefined,
        version: undefined,
        isWSL: false,
        hasDocker: false,
        hasGit: true,
        hasNode: true,
        hasPython: true,
      }),
      checkDependency: async (name: string) => {
        const known = ['git', 'node', 'python', 'docker'];
        return { installed: known.includes(name), version: name === 'node' ? '20.0.0' : undefined };
      },
      suggestInstallations: async () => [],
    },
    vault: createVaultMock(),
    memoryVault: {
      scanAgents: async () => ({ vaultPath: '/mock/memory-vault', sources: [] }),
      importAgents: async () => ({ imported: 0, duplicates: 0 }),
      list: async () => ({ vaultPath: '/mock/memory-vault', notes: [], nodes: [], edges: [] }),
      runDream: async () => ({
        ok: true,
        scannedNotes: 0,
        newLinksAdded: 0,
        indexTokenEstimate: 0,
        sparksGenerated: 0,
        sparks: [],
        ranAt: new Date().toISOString(),
      }),
      listSparks: async () => [],
      dismissSpark: async () => ({ ok: false }),
      save: async () => {
        throw new Error('Saving vault notes requires the Oria desktop app.');
      },
      delete: async () => ({ ok: false }),
      openFolder: async () => ({ ok: false, vaultPath: '/mock/memory-vault' }),
      setPath: async () => {
        throw new Error('Changing the vault path requires the Oria desktop app.');
      },
    },
    deviceKey: {
      get: async () => null,
      generate: async () => ({
        deviceId: 'mock-device-id',
        createdAt: Date.now(),
        lastUsedAt: null,
      }),
      rotate: async () => ({
        deviceId: 'mock-device-id-rotated',
        createdAt: Date.now(),
        lastUsedAt: null,
      }),
      sign: async () => 'mock-signature',
    },
    inbox: {
      list: async () => [],
      add: async (_item) => ({ ok: true, id: `mock-inbox-${Date.now()}` }),
      dismiss: async (_id) => ({ ok: true }),
      clear: async () => ({ ok: true }),
      markRead: async (_id) => ({ ok: true }),
      setStatus: async (_id, _status) => ({ ok: true }),
      advanceStatus: async (_id) => ({ ok: true }),
      unreadCount: async () => 0,
      onUnreadUpdated: () => () => {},
    },
    latex: {
      compile: async () => ({
        success: false,
        pdfPath: null,
        log: 'LaTeX not available in browser preview.',
        errors: [],
        warnings: [],
      }),
      checkAvailable: async () => false,
      getTemplate: async (name: string) =>
        `\\documentclass{article}\n\\begin{document}\n% Template: ${name}\n\\end{document}`,
    },
    review: {
      startReview: async () => ({
        ok: true,
        session: {
          id: `mock-review-${Date.now()}`,
          title: 'Browser test runtime mock review',
          status: 'complete',
          totalFindings: 0,
        },
      }),
      listSessions: async () => [],
      getFindings: async () => [],
      updateFinding: async () => ({ ok: true }),
    },
  };

  // Bridge for `browserHttpAgentClient`: when the browser preview is connected to
  // a real DevAgentServer, it forwards SSE events via `agent.emit(channel, payload)`.
  // The real preload has no `emit` (main → renderer is one-way IPC), so this lives
  // on the mock only — it fans a forwarded event out to the matching listener set.
  const agentEventChannels = {
    'agent:start': streamStartListeners,
    'agent:delta': streamDeltaListeners,
    'agent:finish': streamFinishListeners,
    'agent:error': streamModernErrorListeners,
    'agent:stream-text': streamTextListeners,
    'agent:stream-end': streamEndListeners,
    'agent:stream-error': streamErrorListeners,
    'agent:run-event': runEventListeners,
    'agent:thread-todos-changed': threadTodosListeners,
  } as const;
  (api.agent as unknown as { emit: (channel: string, payload: unknown) => void }).emit = (
    channel,
    payload
  ) => {
    const set = (agentEventChannels as Record<string, Set<(event: unknown) => void>>)[channel];
    if (set) emit(set, payload);
  };

  return { ...api, oriaCoreRuntime: api.oriaCore };
}
