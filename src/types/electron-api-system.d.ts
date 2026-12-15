// Auto-extracted from vite-env.d.ts — domain-specific ElectronAPI declarations.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.
import type {
  CompanionEndpoint,
  CompanionHost,
  CompanionHostWithStatus,
  CompanionScreenOptions,
  CompanionScreenStatus,
} from '../../electron/shared/companion-screen';
import type {
  SharedDesktopStartOptions,
  SharedDesktopStatus,
} from '../../electron/shared/shared-desktop';

import type {
  ComputerWindowMode,
  ComputerWindowOpenOptions,
  ComputerWindowState,
  ComputerWindowStatus,
} from '../../electron/shared/computer-window';

interface RemoteDirectoryEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink';
  size: number;
  mtimeMs: number;
}

interface RemoteFileSnippet {
  content: string;
  truncated: boolean;
}

interface RemoteGitDiffSummary {
  fileCount: number;
  additions: number;
  deletions: number;
  hasChanges: boolean;
  files: Array<{
    path: string;
    kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
    previousPath?: string;
    additions?: number;
    deletions?: number;
    binary?: boolean;
  }>;
}

interface RemoteHealthState {
  readonly status: 'connected' | 'reconnecting' | 'disconnected';
  readonly rttMs: number | null;
  readonly health: 'healthy' | 'degraded' | 'poor' | 'offline';
}

declare global {
  type DaemonOriginChannel =
    'desktop' | 'feishu' | 'telegram' | 'wechat' | 'dingtalk' | 'cron' | 'cli';
  interface DaemonSyncEvent {
    seq: number;
    ts: number;
    kind:
      | 'session.created'
      | 'session.updated'
      | 'message.appended'
      | 'turn.started'
      | 'turn.completed'
      | 'turn.interrupted'
      | 'approval.requested'
      | 'approval.resolved'
      | 'artifact.created'
      | 'cron.completed';
    sessionId: string;
    originChannel: DaemonOriginChannel;
    externalThreadId: string | null;
    payload: unknown;
  }
  interface ElectronProposalRecordInput {
    sessionId: string;
    runId?: string;
    stepId?: string;
    kernelId?: string;
    kind: 'memory' | 'skill' | 'plan' | 'deliverable';
    scope?: 'user' | 'project' | 'kernel';
    name?: string;
    content: string;
    reason?: string;
    title?: string;
    summary?: string;
    format?: 'markdown' | 'html';
    artifactPath?: string;
    authorBot?: string;
    reviewerBot?: string;
    options?: Array<{
      id: string;
      label: string;
      summary?: string;
      format?: 'markdown' | 'html';
      content?: string;
      artifactPath?: string;
    }>;
    selectedOptionId?: string;
    comments?: string;
  }
  interface ElectronProposalLedgerItem extends ElectronProposalRecordInput {
    id: string;
    status: 'pending' | 'approved' | 'rejected' | 'archived' | 'applied';
    createdAt: string;
    updatedAt: string;
    decidedAt?: string;
    appliedAt?: string;
    appliedTarget?: string;
  }
  interface ElectronAPI {
    daemonSync?: {
      catchUp(request: { sinceSeq: number; limit?: number }): Promise<{
        events: DaemonSyncEvent[];
        latestSeq: number;
        truncated: boolean;
        unreadBySession: Record<string, number>;
      }>;
      markRead(request: { sessionId: string }): Promise<{ ok: true }>;
      setAutoStart?(enabled: boolean): Promise<{ ok: true }>;
      status(): Promise<{
        latestSeq: number;
        mode: 'attach' | 'drain-and-restart' | 'embedded-fallback';
        unreadTotal: number;
        autoStartEnabled?: boolean;
        autoStartSupported?: boolean;
        launcherAvailable?: boolean;
      }>;
    };
    logger?: {
      getRecentLogs: (lines?: number) => Promise<string>;
      getLogFilePath?: () => Promise<string>;
      getLogDir: () => Promise<string>;
      openLogFile: () => Promise<void>;
      writeLog: (level: string, module: string, message: string, data?: unknown) => Promise<void>;
    };
    notifications?: {
      show: (options: {
        title: string;
        body: string;
        type?: 'info' | 'success' | 'warning' | 'error' | 'task-complete' | 'approval-request';
        silent?: boolean;
        icon?: string;
        sessionId?: string;
      }) => Promise<{ success: boolean; supported: boolean; error?: string }>;
      isSupported: () => Promise<boolean>;
      onNavigate?: (
        listener: (navigation: { kind: 'open-session'; sessionId: string }) => void
      ) => () => void;
      onSwitchMode?: (listener: (mode: 'workbench' | 'bots') => void) => () => void;
      setBotTaskViewing?: (viewing: {
        sessionId?: string | null;
        groupId?: string | null;
      }) => void;
      onOpenTaskInbox?: (
        listener: (navigation: { kind: 'open-task-inbox'; taskId?: string }) => void
      ) => () => void;
    };
    usageTracker?: {
      getRecords: (
        sessionId?: string,
        limit?: number
      ) => Promise<
        Array<{
          id: string;
          sessionId: string;
          runId: string | null;
          providerId: string;
          modelId: string;
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens: number;
          cacheWriteTokens: number;
          costUsd: number | null;
          latencyMs: number;
          status: 'success' | 'error' | 'timeout';
          error: string | null;
          createdAt: string;
        }>
      >;
      getSummary: (period?: 'today' | 'week' | 'month' | 'all') => Promise<
        Array<{
          providerId: string;
          modelId: string;
          totalInputTokens: number;
          totalOutputTokens: number;
          totalCostUsd: number;
          requestCount: number;
          errorCount: number;
          avgLatencyMs: number;
          period: 'today' | 'week' | 'month' | 'all';
        }>
      >;
      getTotalCost: (period?: 'today' | 'week' | 'month' | 'all') => Promise<number>;
    };
    sandbox?: {
      validateCommand: (command: string) => Promise<{
        allowed: boolean;
        reason?: string;
        sandboxed: boolean;
        level: 'off' | 'process' | 'container';
      }>;
      validateFilePath: (
        filePath: string,
        workingDir: string
      ) => Promise<{
        allowed: boolean;
        reason?: string;
        sandboxed: boolean;
        level: 'off' | 'process' | 'container';
      }>;
      getConfig: () => Promise<{
        level: 'off' | 'process' | 'container';
        maxExecutionTimeMs: number;
        maxMemoryMb: number;
      }>;
      setConfig: (config: Record<string, unknown>) => Promise<{
        level: 'off' | 'process' | 'container';
        maxExecutionTimeMs: number;
        maxMemoryMb: number;
      }>;
      dockerAvailable: () => Promise<boolean>;
      companionHosts: () => Promise<CompanionHost[]>;
      companionProbeHost?: (
        endpoint: CompanionEndpoint
      ) => Promise<Pick<CompanionHostWithStatus, 'reachable' | 'resolvedAddress'>>;
      companionProbeHosts: () => Promise<CompanionHostWithStatus[]>;
      computerWindowOpen?: (options: ComputerWindowOpenOptions) => Promise<ComputerWindowStatus>;
      computerWindowClose: () => Promise<ComputerWindowStatus>;
      computerWindowStatus: () => Promise<ComputerWindowStatus>;
      computerWindowSetMode: (mode: ComputerWindowMode) => Promise<ComputerWindowStatus>;
      computerWindowSetConnection?: (connected: boolean) => Promise<void>;
      onComputerWindowState: (callback: (state: ComputerWindowState) => void) => () => void;
      onComputerWindowMode: (callback: (mode: ComputerWindowMode) => void) => () => void;
      companionScreenStatus: () => Promise<CompanionScreenStatus>;
      companionScreenConnect: (options: CompanionScreenOptions) => Promise<CompanionScreenStatus>;
      bootstrapRemoteVnc: (endpoint: CompanionEndpoint) => Promise<CompanionScreenStatus>;
      companionScreenDisconnect: (expected?: CompanionEndpoint) => Promise<CompanionScreenStatus>;
      companionScreenSaveCredential?: (
        input: CompanionEndpoint & { password: string; remember: boolean }
      ) => Promise<boolean>;
      companionScreenClearCredential?: (endpoint: CompanionEndpoint) => Promise<boolean>;
      desktopStatus: () => Promise<SharedDesktopStatus>;
      desktopStart: (options?: SharedDesktopStartOptions) => Promise<SharedDesktopStatus>;
      desktopStop: () => Promise<SharedDesktopStatus>;
      dockerRun: (options: {
        image: string;
        command: string[];
        workDir?: string;
        timeoutMs?: number;
        memoryMb?: number;
        networkDisabled?: boolean;
      }) => Promise<{
        ok: boolean;
        stdout: string;
        stderr: string;
        exitCode: number | null;
        error?: string;
      }>;
    };
    sandboxMode?: {
      getMode: () => Promise<{ mode: 'strict' | 'compat' }>;
      setMode: (mode: 'strict' | 'compat') => Promise<{
        mode: 'strict' | 'compat';
        restartRequired: boolean;
        error?: string;
      }>;
      getWebPreferences: () => Promise<{
        mode: 'strict' | 'compat';
        preferences: {
          sandbox: boolean;
          contextIsolation: boolean;
          nodeIntegration: boolean;
          webviewTag: boolean;
        };
        restartRequired: boolean;
      }>;
    };
    autoUpdater?: {
      checkForUpdates: () => Promise<{
        available: boolean;
        version?: string;
        status?: 'available' | 'current' | 'error' | 'downloading' | 'ready' | 'unavailable';
        canInstall?: boolean;
        percent?: number;
      }>;
      downloadUpdate: () => Promise<boolean>;
      quitAndInstall: () => Promise<boolean>;
      isEnabled: () => Promise<boolean>;
      onUpdateAvailable: (
        callback: (info: { version: string; canInstall?: boolean; releaseNotes?: string }) => void
      ) => () => void;
      onUpdateNotAvailable: (callback: () => void) => () => void;
      onDownloadProgress: (
        callback: (progress: {
          percent: number;
          bytesPerSecond: number;
          transferred: number;
          total: number;
        }) => void
      ) => () => void;
      onUpdateDownloaded: (callback: () => void) => () => void;
      onError: (callback: (error: { message: string }) => void) => () => void;
    };
    featureFlags?: {
      getAll: () => Promise<Record<string, boolean | string | number>>;
      get: (name: string) => Promise<boolean | string | number | undefined>;
      isEnabled: (name: string) => Promise<boolean>;
      set: (name: 'enableComputerUse' | 'enableSSH', value: boolean) => Promise<boolean>;
    };
    appServer?: {
      start: (customConfig?: {
        port?: number;
        host?: string;
        authToken?: string | null;
        corsOrigins?: string[];
      }) => Promise<boolean>;
      stop: () => Promise<boolean>;
      status: () => Promise<boolean>;
      getConfig: () => Promise<{
        port: number;
        host: string;
        authToken: string | null;
        corsOrigins: string[];
      }>;
      updateConfig: (updates: {
        port?: number;
        host?: string;
        authToken?: string | null;
        corsOrigins?: string[];
      }) => Promise<{
        port: number;
        host: string;
        authToken: string | null;
        corsOrigins: string[];
      }>;
    };
    computerUse?: {
      start: (action: string) => Promise<{ ok: boolean; error?: string }>;
      stop: () => Promise<{ ok: boolean; error?: string }>;
      getState: () => Promise<{
        isActive: boolean;
        startedAt: number | null;
        screenshotUrl: string | null;
        action: string | null;
      }>;
      updateScreenshot: (dataUrl: string) => Promise<{ ok: boolean; error?: string }>;
      onStateChanged: (
        callback: (state: {
          isActive: boolean;
          startedAt: number | null;
          screenshotUrl: string | null;
          action: string | null;
        }) => void
      ) => () => void;
    };
    platformDetect?: {
      getInfo: () => Promise<{
        os: 'windows' | 'macos' | 'linux';
        arch: 'x64' | 'arm64' | 'ia32';
        distro?: string;
        version?: string;
        isWSL: boolean;
        hasDocker: boolean;
        hasGit: boolean;
        hasNode: boolean;
        hasPython: boolean;
      }>;
      checkDependency: (name: string) => Promise<{ installed: boolean; version?: string }>;
      suggestInstallations: (
        missing: string[]
      ) => Promise<Array<{ name: string; command: string; url: string }>>;
    };
    deviceKey?: {
      get: () => Promise<{
        deviceId: string;
        createdAt: number;
        lastUsedAt: number | null;
      } | null>;
      generate: () => Promise<{
        deviceId: string;
        createdAt: number;
        lastUsedAt: number | null;
      }>;
      rotate: () => Promise<{
        deviceId: string;
        createdAt: number;
        lastUsedAt: number | null;
      }>;
      sign: (payload: string) => Promise<string>;
    };
    settingsMaintenance?: {
      exportData: () => Promise<{
        ok: boolean;
        filePath: string;
        cancelled?: boolean;
        error?: string;
      }>;
      clearCache: () => Promise<{
        ok: boolean;
        removedPaths: string[];
        error?: string;
      }>;
      clearBrowsingHistory: () => Promise<{ ok: boolean; error?: string }>;
      clearCookies: () => Promise<{ ok: boolean; error?: string }>;
      clearSiteData: () => Promise<{ ok: boolean; error?: string }>;
      clearDownloads: () => Promise<{ ok: boolean; error?: string }>;
    };
    proposalLedger?: {
      list: (filter?: {
        status?: 'pending' | 'approved' | 'rejected' | 'archived' | 'applied';
        kind?: 'memory' | 'skill' | 'plan' | 'deliverable';
        sessionId?: string;
      }) => Promise<ElectronProposalLedgerItem[]>;
      record: (input: ElectronProposalRecordInput) => Promise<ElectronProposalLedgerItem>;
      decide: (
        id: string,
        decision: 'approved' | 'rejected' | 'archived',
        details?: { selectedOptionId?: string; comments?: string }
      ) => Promise<ElectronProposalLedgerItem>;
      apply: (
        id: string,
        options?: { workspaceRoot?: string }
      ) => Promise<ElectronProposalLedgerItem>;
    };
    latex?: {
      compile: (
        source: string,
        outputDir?: string
      ) => Promise<{
        success: boolean;
        pdfPath: string | null;
        log: string;
        errors: Array<{ line: number; message: string }>;
        warnings: Array<{ line: number; message: string }>;
      }>;
      checkAvailable: () => Promise<boolean>;
      getTemplate: (name: string) => Promise<string>;
    };
    inbox?: {
      list: () => Promise<
        Array<{
          id: string;
          type: 'automation-complete' | 'automation-error' | 'approval-needed' | 'update-available';
          title: string;
          description: string;
          timestamp: number;
          read: boolean;
          actionUrl?: string;
          status: 'todo' | 'in-progress' | 'needs-review' | 'done';
        }>
      >;
      add: (
        item: Omit<
          {
            id: string;
            type:
              'automation-complete' | 'automation-error' | 'approval-needed' | 'update-available';
            title: string;
            description: string;
            timestamp: number;
            read: boolean;
            actionUrl?: string;
            status: 'todo' | 'in-progress' | 'needs-review' | 'done';
          },
          'id' | 'timestamp' | 'read' | 'status'
        >
      ) => Promise<{ ok: boolean; id?: string }>;
      dismiss: (id: string) => Promise<{ ok: boolean }>;
      clear: () => Promise<{ ok: boolean }>;
      markRead: (id: string) => Promise<{ ok: boolean }>;
      setStatus: (
        id: string,
        status: 'todo' | 'in-progress' | 'needs-review' | 'done'
      ) => Promise<{ ok: boolean; error?: string }>;
      advanceStatus: (id: string) => Promise<{ ok: boolean; error?: string }>;
      unreadCount: () => Promise<number>;
      onUnreadUpdated: (callback: (count: number) => void) => () => void;
    };
    voiceInput?: {
      start: () => Promise<{ ok: boolean; transcript?: string; error?: string }>;
      startWithPreview?: (
        requestId: string
      ) => Promise<{ ok: boolean; transcript?: string; error?: string }>;
      onPreview?: (callback: (update: { requestId: string; text: string }) => void) => () => void;
      cancel: () => Promise<void>;
      stop?: () => Promise<void>;
      isAvailable: () => Promise<boolean>;
      transcribe: (input: {
        audioBase64: string;
        endpoint: string;
        model: string;
        apiKey?: string;
        partial?: boolean;
      }) => Promise<{ ok: boolean; transcript?: string; error?: string }>;
      testEndpoint: (input: {
        endpoint: string;
        apiKey?: string;
      }) => Promise<{ ok: boolean; models?: string[]; error?: string }>;
    };
    ssh?: {
      discoverLocalHosts?: () => Promise<
        import('../../electron/modules/ssh/types').DiscoveredSshHost[]
      >;
      openTerminal?: (
        target: import('../../electron/shared/ssh-terminal').SshTerminalTarget
      ) => Promise<import('../../electron/shared/ssh-terminal').SshTerminalLaunch>;
      onDiscoveryAvailabilityChanged?: (listener: (enabled: boolean) => void) => () => void;
      list: () => Promise<{
        connections: Array<{
          id: string;
          name: string;
          host: string;
          port: number;
          username: string;
          authMethod: 'password' | 'key' | 'agent';
          keyPath?: string;
          remoteDirectory?: string;
          status: 'disconnected' | 'connecting' | 'connected' | 'error';
          lastConnectedAt?: string;
          errorMessage?: string;
          errorClass?:
            | 'unreachable'
            | 'auth-failed'
            | 'host-key-unknown'
            | 'host-key-changed'
            | 'workspace-unavailable'
            | 'timeout'
            | 'unknown';
          createdAt: string;
          updatedAt: string;
        }>;
      }>;
      add: (conn: {
        name: string;
        host: string;
        port?: number;
        username: string;
        authMethod: 'password' | 'key' | 'agent';
        keyPath?: string;
        remoteDirectory?: string;
      }) => Promise<unknown>;
      update: (request: {
        id: string;
        name?: string;
        host?: string;
        port?: number;
        username?: string;
        authMethod?: 'password' | 'key' | 'agent';
        keyPath?: string;
        remoteDirectory?: string;
      }) => Promise<unknown>;
      remove: (id: string) => Promise<unknown>;
      connect: (id: string) => Promise<unknown>;
      test: (conn: {
        name: string;
        host: string;
        port?: number;
        username: string;
        authMethod: 'password' | 'key' | 'agent';
        keyPath?: string;
        remoteDirectory?: string;
        useSshConfig?: boolean;
      }) => Promise<
        | { ok: true; hostKeyWarning?: boolean }
        | {
            ok: false;
            errorClass: string;
            message: string;
            hostKey?: {
              host: string;
              port: number;
              hostKeyAlias?: string;
              keyType: string;
              fingerprint: string;
              keys: Array<{ keyType: string; fingerprint: string }>;
            };
          }
      >;
      trustHostKey: (request: {
        host: string;
        port: number;
        hostKeyAlias?: string;
        fingerprints: string[];
      }) => Promise<
        { ok: true } | { ok: false; reason: 'unavailable' | 'changed' | 'invalid' | 'failed' }
      >;
      runWorkspaceCommand: (
        id: string,
        command: string
      ) => Promise<{
        output: string;
        exitCode: number;
        outcome: 'exited' | 'timeout' | 'output-limit';
      }>;
      updateWorkspaceText: (
        id: string,
        name: string,
        original: string,
        text: string
      ) => Promise<void>;
      createWorkspaceText: (id: string, name: string, text: string) => Promise<void>;
      readWorkspaceText: (id: string, name: string) => Promise<string>;
      listWorkspace: (id: string) => Promise<{
        directory: string;
        entries: string[];
        truncated: boolean;
      }>;
      listRemoteDirectory: (id: string, remoteDir?: string) => Promise<RemoteDirectoryEntry[]>;
      readRemoteFileSnippet: (
        id: string,
        remotePath: string,
        maxBytes?: number
      ) => Promise<RemoteFileSnippet>;
      getRemoteGitDiffSummary: (id: string) => Promise<RemoteGitDiffSummary>;
      getHealthStatus: (id: string) => Promise<RemoteHealthState>;
      disconnect: (id: string) => Promise<unknown>;
      onStatusChanged: (
        callback: (data: { id: string; status: string; errorMessage?: string }) => void
      ) => () => void;
    };
  }
}

export {};
