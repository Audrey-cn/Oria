// Auto-extracted from vite-env.d.ts — domain-specific ElectronAPI declarations.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.

import type { BrowserAssistanceRequest, BrowserAssistanceTarget } from '../../electron/shared/browser-assistance';
import type {
  ContextCoolingAsset,
  ContextHygieneApplyRequest,
  ContextHygieneApplyResult,
  ContextHygieneIpcResult,
  ContextHygieneSummary,
  ContextHygieneSummaryInput,
} from '../../electron/modules/context-engine/hygiene-types';

export type { ContextCoolingAsset };

/** Renderer-facing code-review start request (contract shared with the main process). */
export interface CodeReviewStartRequest {
  rootPath: string;
  scope: 'staged' | 'current-changes' | 'last-7-days' | 'last-30-days' | 'all';
  modelId?: string;
  sessionTitle?: string;
  /** Dry run: resolve the review snapshot without invoking the reviewer model. */
  previewOnly?: boolean;
  /** Re-run the request against a previously previewed snapshot. */
  snapshotId?: string;
  /** Workspace session that owns the reviewed checkout. */
  workspaceSessionId?: string;
}

/** Snapshot returned by `previewOnly: true`, then echoed on the confirmed call. */
export interface CodeReviewPreview {
  snapshotId: string;
  files: string[];
  omitted: string[];
  recipient: string;
  partial: boolean;
}

export interface CodeReviewStartResponse {
  outcome?: 'no-issues' | 'unparsed' | 'partial' | 'findings';
  ok: boolean;
  session?: { id: string; title?: string; status: string; totalFindings: number };
  /** Present on preview runs and on confirmations that resolved their snapshot. */
  preview?: CodeReviewPreview;
  error?: string;
}

declare global {
  interface BrowserReadinessReport {
    playwrightAvailable: boolean;
    chromiumAvailable: boolean;
    cuaDriverHealthy: boolean;
    summary: string;
  }

  interface BrowserAgentActivityEvent {
    id: string;
    tool: string;
    phase: 'running' | 'complete' | 'error' | 'control';
    timestamp: number;
    url?: string;
    scopeId?: string;
    controlOwner: 'agent' | 'user';
    error?: string;
  }

  interface BrowserViewPageMetaEvent {
    scopeId: string;
    url: string;
    title: string;
    faviconUrl?: string;
    isLoading: boolean;
  }

  interface BrowserViewDownloadEvent {
    downloadId: string;
    scopeId: string;
    filename: string;
    url: string;
    savePath: string;
    receivedBytes: number;
    totalBytes: number;
    state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
    paused: boolean;
    done?: boolean;
    canResume?: boolean;
  }

  interface ManagedWorktreeBinding {
    id: string;
    repoRoot: string;
    gitCommonDir: string;
    worktreeRoot: string;
    branch: string;
    baseRef: string;
    baseHead: string;
    head: string;
    state: 'ready' | 'dirty' | 'missing' | 'orphaned' | 'removing';
    createdAt: string;
    updatedAt: string;
  }

  interface WorktreeTaskBindingSnapshot extends ManagedWorktreeBinding {
    ownerSessionId?: string;
    recovery?: 'unowned';
  }

  interface WorktreeTaskResult {
    ok: boolean;
    reason?:
      | 'project-missing'
      | 'create-failed'
      | 'cleanup-failed'
      | 'claim-missing'
      | 'session-missing'
      | 'session-mismatch'
      | 'binding-missing'
      | 'binding-not-ready'
      | 'task-active'
      | 'remove-failed'
      | 'partial-cleanup'
      | 'cleanup-receipt-missing'
      | 'removal-incomplete';
    error?: string;
    creationId?: string;
    sessionId?: string;
    binding?: ManagedWorktreeBinding;
    bindings?: WorktreeTaskBindingSnapshot[];
    worktreeRemoved?: boolean;
  }

  interface PrInboxRow {
    number: number;
    title: string;
    url: string;
    state: 'OPEN' | 'MERGED' | 'CLOSED';
    isDraft: boolean;
    checkState?: 'success' | 'failure' | 'pending';
    isCrossRepository: boolean;
    author: { login: string; avatarUrl: string | null };
    repository: { owner: string; name: string };
    headRefName: string;
    updatedAt: string;
    additions: number;
    deletions: number;
    mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
    reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  }

  interface ElectronAPI {
    changeTracker?: {
      createCheckpoint: (request: { sessionId: string; name: string }) => Promise<unknown>;
      listCheckpoints: (request: { sessionId: string }) => Promise<unknown>;
      restoreCheckpoint: (request: {
        sessionId: string;
        id: string;
        deleteAdded?: boolean;
      }) => Promise<unknown>;
      deleteCheckpoint: (request: { sessionId: string; id: string }) => Promise<unknown>;
      getFileDiff: (request: { sessionId: string; filePath: string }) => Promise<{
        filePath: string;
        content: string;
        source: 'git' | 'computed' | 'preview' | 'unavailable';
      }>;
      openFile: (request: { sessionId: string; filePath: string }) => Promise<{
        ok: boolean;
        action: 'open' | 'accept' | 'revert';
        filePath: string;
        message?: string;
        error?: string;
      }>;
      acceptFile: (request: { sessionId: string; filePath: string }) => Promise<{
        ok: boolean;
        action: 'open' | 'accept' | 'revert';
        filePath: string;
        message?: string;
        error?: string;
      }>;
      revertFile: (request: { sessionId: string; filePath: string }) => Promise<{
        ok: boolean;
        action: 'open' | 'accept' | 'revert';
        filePath: string;
        message?: string;
        error?: string;
      }>;
      acceptAll: (request: { sessionId: string; filePaths?: string[] }) => Promise<{
        ok: boolean;
        action: 'accept-all' | 'revert-all';
        message?: string;
        processed?: number;
        failed?: number;
        errors?: string[];
        error?: string;
      }>;
      revertAll: (request: { sessionId: string; filePaths?: string[] }) => Promise<{
        ok: boolean;
        action: 'accept-all' | 'revert-all';
        message?: string;
        processed?: number;
        failed?: number;
        errors?: string[];
        error?: string;
      }>;
      getChangesState: (request: { sessionId: string }) => Promise<{
        ok: boolean;
        /** null/absent when no review decision is persisted yet (R12-D04). */
        state?: ChangesState | null;
        error?: string;
      }>;
      getChangeHistory: (request: { sessionId: string }) => Promise<{
        ok: boolean;
        history?: Array<{ timestamp: string; summary: string; fileCount: number }>;
        error?: string;
      }>;
      parseHunks: (request: { sessionId: string; filePath: string }) => Promise<
        Array<{
          filePath: string;
          hunkIndex: number;
          oldStart: number;
          oldLines: number;
          newStart: number;
          newLines: number;
          header: string;
          status: 'accepted' | 'reverted' | 'pending';
        }>
      >;
      acceptHunk: (request: { sessionId: string; filePath: string; hunkIndex: number }) => Promise<{
        ok: boolean;
        action: string;
        filePath: string;
        hunkIndex: number;
        patchContent: string;
        message?: string;
        error?: string;
      }>;
      revertHunk: (request: { sessionId: string; filePath: string; hunkIndex: number }) => Promise<{
        ok: boolean;
        action: string;
        filePath: string;
        hunkIndex: number;
        patchContent: string;
        message?: string;
        error?: string;
      }>;
      stageFile: (request: { sessionId: string; filePath: string }) => Promise<{
        ok: boolean;
        action: 'stage' | 'unstage';
        filePath: string;
        message?: string;
        error?: string;
      }>;
      unstageFile: (request: { sessionId: string; filePath: string }) => Promise<{
        ok: boolean;
        action: 'stage' | 'unstage';
        filePath: string;
        message?: string;
        error?: string;
      }>;
      getStageState: (request: {
        sessionId: string;
        filePath: string;
      }) => Promise<FileStageState | null>;
      addComment: (request: {
        sessionId: string;
        filePath: string;
        text: string;
        hunkIndex?: number;
        line?: number;
        author?: 'user' | 'ai';
      }) => Promise<{ ok: boolean; comment?: ChangeComment; error?: string }>;
      listComments: (request: {
        sessionId: string;
        filePath?: string;
      }) => Promise<{ ok: boolean; comments: ChangeComment[]; error?: string }>;
      resolveComment: (request: {
        sessionId: string;
        commentId: string;
        resolved: boolean;
      }) => Promise<{ ok: boolean; error?: string }>;
      deleteComment: (request: {
        sessionId: string;
        commentId: string;
      }) => Promise<{ ok: boolean; error?: string }>;
    };
    codeParser?: {
      parseFile: (filePath: string) => Promise<{
        ok: boolean;
        definitions: Array<{
          name: string;
          filePath: string;
          startLine: number;
          endLine: number;
          type: string;
        }>;
        error?: string;
      }>;
      parseDirectory: (
        dirPath: string,
        maxFiles?: number
      ) => Promise<{
        ok: boolean;
        results: Array<{
          filePath: string;
          definitions: Array<{
            name: string;
            filePath: string;
            startLine: number;
            endLine: number;
            type: string;
          }>;
        }>;
        error?: string;
      }>;
      getSupportedExtensions: () => Promise<{
        ok: boolean;
        extensions: string[];
        error?: string;
      }>;
      listDirectory: (dirPath: string) => Promise<
        Array<{
          name: string;
          path: string;
          type: 'file' | 'directory';
        }>
      >;
    };
    contextEngine?: {
      /** Desktop capabilities; older/preview bridges may omit hygiene support. */
      getCoolingPool?: () => Promise<ContextHygieneIpcResult<ContextCoolingAsset[]>>;
      getHygieneSummary?: (
        input: ContextHygieneSummaryInput
      ) => Promise<ContextHygieneIpcResult<ContextHygieneSummary>>;
      applyHygienePlan?: (
        request: ContextHygieneApplyRequest
      ) => Promise<ContextHygieneIpcResult<ContextHygieneApplyResult>>;
      compactSession: (request: {
        sessionId: string;
        reason?: 'manual' | 'history-window' | 'warning-threshold' | 'force-threshold';
        keepRecentMessages?: number;
        strategy?: 'extractive' | 'llm' | 'hybrid';
      }) => Promise<{
        status: 'created' | 'existing' | 'skipped' | 'error';
        reason:
          | 'manual'
          | 'history-window'
          | 'warning-threshold'
          | 'force-threshold'
          | 'not-needed'
          | 'error';
        sessionId: string;
        summaryId?: string;
        rangeStartMessageId?: string;
        rangeEndMessageId?: string;
        compressedMessageCount: number;
        tokensBefore?: number;
        tokensAfter?: number;
        decisionsCount?: number;
        todosCount?: number;
        filesCount?: number;
        openQuestionsCount?: number;
        decisions?: string[];
        todos?: string[];
        files?: string[];
        openQuestions?: string[];
        error?: string;
      }>;
      recordToolDigest: (request: {
        sessionId: string;
        runId?: string;
        stepId?: string;
        toolName: string;
        status: 'complete' | 'error';
        input?: unknown;
        rawResult?: unknown;
        error?: string;
      }) => Promise<unknown>;
    };
    filesystem?: {
      activateSessionWorkspace: (sessionId: string) => Promise<{
        ok: boolean;
        workspaceKind?: 'project' | 'projectless';
        error?: string;
      }>;
      selectWorkspace: () => Promise<string | null>;
      selectFiles: () => Promise<
        Array<{ id: string; filename: string; previewDataUrl?: string; mimeType?: string }>
      >;
      saveClipboardFile?: (
        fileName: string,
        base64Data: string
      ) => Promise<{
        success: boolean;
        filePath?: string;
        attachmentId?: string;
        error?: string;
      }>;
      readDirectory: (
        dirPath: string,
        sessionId?: string
      ) => Promise<Array<{ name: string; path: string; isDirectory: boolean }>>;
      readFile: (
        filePath: string
      ) => Promise<{ success: boolean; content: string; error?: string }>;
      writeFile: (
        filePath: string,
        content: string,
        sessionId?: string,
        options?: { createOnly?: boolean }
      ) => Promise<{ success: boolean; error?: string }>;
      deleteFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;
      renamePath?: (
        targetPath: string,
        newName: string
      ) => Promise<{ success: boolean; path?: string; error?: string }>;
      trashPath?: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
      createDirectory: (dirPath: string) => Promise<{ success: boolean; error?: string }>;
      saveFile: (
        defaultPath: string,
        content: string
      ) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>;
      readFileDataUrl?: (
        filePath: string,
        sessionId?: string
      ) => Promise<BinaryReadDataUrlResponse>;
      readFileDataUrlForAttach?: (
        filePath: string,
        sessionId?: string
      ) => Promise<BinaryReadDataUrlResponse>;
      dataUrlReadMax?: {
        get: () => Promise<DataUrlReadMaxResponse>;
        set: (maxMb: number) => Promise<DataUrlReadMaxResponse>;
      };
      gitRoot?: (startPath: string) => Promise<string | null>;
      searchWorkspaceFiles?: (
        rootPath: string,
        query: string,
        limit?: number,
        sessionId?: string
      ) => Promise<{
        ok: boolean;
        files?: Array<{ relativePath: string; isDirectory: false }>;
        error?: string;
      }>;
      openInEditor?: (
        targetPath: string,
        editor?: 'auto' | 'vscode' | 'cursor' | 'antigravity' | 'zed',
        sessionId?: string
      ) => Promise<{ ok: boolean; editor?: string; error?: string }>;
    };
    gitPanel?: {
      getSummary: (request: { sessionId: string }) => Promise<{
        isRepository: boolean;
        branch: string;
        defaultBranch: string;
        originUrl: string | null;
        compareUrl: string | null;
        fileCount: number;
        stagedFileCount: number;
        additions: number;
        deletions: number;
        ahead: number;
        behind: number;
        hasUpstream: boolean;
      }>;
      getStatus: (request: { sessionId: string; includeRecent?: boolean }) => Promise<{
        recentCommits?: Array<{ subject: string; files: string[] }>;
        branch: string;
        changedFiles: Array<{ status: string; filePath: string }>;
        stagedFiles: Array<{ status: string; filePath: string }>;
      }>;
      commit: (request: {
        sessionId: string;
        message: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      push: (request: {
        sessionId: string;
        remote?: string;
        branch?: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      pull: (request: {
        sessionId: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      fetch: (request: {
        sessionId: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      stashPush: (request: {
        sessionId: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      stashPop: (request: {
        sessionId: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      stage: (request: {
        sessionId: string;
        filePaths?: string[];
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      unstage: (request: {
        sessionId: string;
        filePaths?: string[];
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      applyHunkPatch: (request: {
        sessionId: string;
        patch: string;
        action: 'stage' | 'revert';
      }) => Promise<{ ok: boolean; error?: string }>;
      getDiff: (request: {
        sessionId: string;
        staged?: boolean;
        filePath?: string;
        patch?: boolean;
      }) => Promise<{
        ok: boolean;
        diff?: string;
        error?: string;
      }>;
      listBranches: (request: { sessionId: string }) => Promise<{
        ok: boolean;
        branches?: Array<{ name: string; current: boolean }>;
        error?: string;
      }>;
      createBranch: (request: {
        sessionId: string;
        branchName: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      switchBranch: (request: {
        sessionId: string;
        branchName: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      getDefaultBranch: (request: { sessionId: string }) => Promise<{
        ok: boolean;
        branch?: string;
        error?: string;
      }>;
      listWorktrees: (request: { sessionId: string }) => Promise<
        Array<{
          path: string;
          branch: string | null;
          isMain: boolean;
          detached: boolean;
          locked: boolean;
        }>
      >;
      listBaseBranches: (request: {
        sessionId: string;
      }) => Promise<Array<{ name: string; isRemote: boolean; isDefault: boolean }>>;
      scanRepos: (request: {
        sessionId: string;
        roots?: string[];
        options?: { maxDepth?: number; enabled?: boolean; excludePaths?: string[] };
      }) => Promise<Array<{ root: string; label: string }>>;
      revert: (request: {
        sessionId: string;
        filePath?: string | null;
      }) => Promise<{ ok: boolean; error?: string }>;
      revParse: (request: { sessionId: string; ref?: string }) => Promise<string | null>;
      shipInfo: (request: { sessionId: string }) => Promise<{
        ghReady: boolean;
        pr: {
          url: string;
          state: string;
          number: number;
          checks: Array<{
            name: string;
            workflow?: string;
            status: 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'unknown';
            detailsUrl?: string;
          }> | null;
          mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
          commentCount: number;
          comments: Array<{ id: string; author: string; body: string; url?: string }>;
        } | null;
      }>;
      prList: (request: { sessionId: string; branches?: string[]; numbers?: number[] }) => Promise<{
        ghReady: boolean;
        prs: Array<{
          branch: string;
          draft: boolean;
          checkState?: 'success' | 'failure' | 'pending';
          number: number;
          state: string;
          title: string;
          url: string;
        }>;
      }>;
      prInbox: (request: {
        // sessionId is optional: pr-inbox is a user-wide GitHub query, not
        // workspace-bound. Main windows are always authorized regardless.
        sessionId?: string;
        view: 'all' | 'reviewing' | 'authored';
        state?: 'ALL' | 'OPEN' | 'MERGED' | 'CLOSED';
        repo?: string;
        query?: string;
        after?: Partial<
          Record<
            'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results',
            string
          >
        >;
      }) => Promise<{
        status: 'ready' | 'partial' | 'error' | 'missing' | 'unavailable';
        login: string | null;
        sections: Partial<
          Record<
            'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results',
            PrInboxRow[]
          >
        >;
        pageInfo?: Partial<
          Record<
            'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results',
            { hasNextPage: boolean; endCursor: string | null }
          >
        >;
        unavailableSections?: Array<
          'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results'
        >;
        error?: string;
      }>;
      createPr: (request: {
        sessionId: string;
        title?: string;
        body?: string;
        draft?: boolean;
      }) => Promise<{ ok: boolean; url?: string; error?: string }>;
    };
    worktree?: {
      beginCreate: (request: {
        projectId: string;
        baseRef: string;
        branchName: string;
      }) => Promise<WorktreeTaskResult>;
      finalizeCreate: (request: {
        creationId: string;
        sessionId: string;
      }) => Promise<WorktreeTaskResult>;
      abortCreate: (creationId: string) => Promise<WorktreeTaskResult>;
      deleteTask: (sessionId: string) => Promise<WorktreeTaskResult>;
      retryTaskRecordCleanup: (sessionId: string) => Promise<WorktreeTaskResult>;
      reconcileTasks: () => Promise<WorktreeTaskResult>;
    };
    browser?: {
      getPlaywrightAutoDownload: () => Promise<boolean>;
      setPlaywrightAutoDownload: (enabled: boolean) => Promise<boolean>;
      initialize: () => Promise<{ ok: boolean; available: boolean; error?: string }>;
      checkReadiness: () => Promise<BrowserReadinessReport>;
      takeOver: (input: { scopeId: string }) => Promise<{
        ok: boolean;
        controlOwner?: 'agent' | 'user';
        error?: string;
      }>;
      handBack: (input: { scopeId: string }) => Promise<{
        ok: boolean;
        controlOwner?: 'agent' | 'user';
        error?: string;
      }>;
      onAgentActivity: (callback: (event: BrowserAgentActivityEvent) => void) => () => void;
      getState?: () => Promise<{
        ok: boolean;
        state?: { controlOwner: 'agent' | 'user'; controlScopeId?: string };
        error?: string;
      }>;
      close: () => Promise<{ ok: boolean; error?: string }>;
      listCapabilities: () => Promise<BrowserCapabilitiesResponse>;
      captureScreenshot: (request: {
        scopeId?: string;
        purpose?: 'thumbnail' | 'export';
        url: string;
        title?: string;
        viewport?: {
          id: 'desktop' | 'tablet' | 'mobile';
          width: number;
          height: number;
        };
        clip?: {
          x: number;
          y: number;
          width: number;
          height: number;
        };
      }) => Promise<{
        ok: boolean;
        url: string;
        title?: string;
        capturedAt: string;
        imageDataUrl?: string;
        imagePath?: string;
        source: 'desktop-window' | 'browser-mock' | 'renderer-preview' | 'unavailable';
        error?: string;
      }>;
      listPageAssets: (request: { url: string; title?: string; scopeId?: string }) => Promise<{
        ok: boolean;
        url: string;
        title?: string;
        source: 'browser-mock' | 'desktop-shell' | 'renderer-preview' | 'unavailable';
        message?: string;
        assets: Array<{
          type: 'document' | 'script' | 'style' | 'image' | 'font' | 'other';
          url: string;
          label?: string;
        }>;
        error?: string;
      }>;
      setViewport: (request: {
        id: 'desktop' | 'tablet' | 'mobile';
        width: number;
        height: number;
        url?: string;
      }) => Promise<{
        ok: boolean;
        id: string;
        width: number;
        height: number;
        source: BrowserRuntimeSource;
      }>;
      setVisibility: (
        visible: boolean
      ) => Promise<{ ok: boolean; visible: boolean; source: BrowserRuntimeSource }>;
      click: (selector: string, timeoutMs?: number) => Promise<{ ok: boolean; error?: string }>;
      fill: (
        selector: string,
        value: string,
        timeoutMs?: number
      ) => Promise<{ ok: boolean; error?: string }>;
      evaluate: (script: string) => Promise<{ ok: boolean; value?: unknown; error?: string }>;
      isAvailable: () => Promise<{ ok: boolean; available: boolean }>;
      cdpConsoleLogs: () => Promise<{
        ok: boolean;
        logs: Array<{ type: string; text: string; timestamp: number; stack?: string }>;
        error?: string;
      }>;
      cdpPageInfo: () => Promise<{
        ok: boolean;
        url?: string;
        title?: string;
        documentSize?: { width: number; height: number };
        resourceCount?: number;
        error?: string;
      }>;
      showBrowserWindow?: () => Promise<{ ok: boolean; error?: string }>;
    };
    browserView?: {
      assist: (input: BrowserAssistanceRequest) => Promise<{ok:boolean;value?:string;error?:string}>;
      cancelAssist: (input: BrowserAssistanceTarget) => Promise<{ok:boolean}>;
      open: (input: { scopeId: string; url: string }) => Promise<{ ok: boolean; error?: string }>;
      close: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      navigate: (input: {
        scopeId: string;
        url: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      getUrl: (input: {
        scopeId: string;
      }) => Promise<{ ok: boolean; url: string | null; error?: string }>;
      goBack: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      goForward: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      reload: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      stop: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      openDevTools: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
      findInPage: (input: {
        scopeId: string;
        text: string;
        options?: { forward?: boolean; findNext?: boolean; matchCase?: boolean };
      }) => Promise<{ ok: boolean; error?: string }>;
      downloadAction: (input: {
        scopeId: string;
        downloadId: string;
        action: 'pause' | 'resume' | 'cancel' | 'open' | 'show-in-folder';
      }) => Promise<{ ok: boolean; error?: string }>;
      onPageMeta: (callback: (event: BrowserViewPageMetaEvent) => void) => () => void;
      onDownloadUpdated: (callback: (event: BrowserViewDownloadEvent) => void) => () => void;
      listDownloads: (input: { scopeId: string }) => Promise<{
        ok: boolean;
        downloads?: BrowserViewDownloadEvent[];
        error?: string;
      }>;
      onFindRequested: (callback: (event: { scopeId: string }) => void) => () => void;
      getNavigationState: (input: { scopeId: string }) => Promise<{
        ok: boolean;
        state?: {
          url: string;
          canGoBack: boolean;
          canGoForward: boolean;
          isLoading: boolean;
          title?: string;
          faviconUrl?: string;
        };
        error?: string;
      }>;
      onNavigationStateChanged: (
        callback: (event: {
          scopeId: string;
          url: string;
          canGoBack: boolean;
          canGoForward: boolean;
          isLoading: boolean;
          title?: string;
          faviconUrl?: string;
        }) => void
      ) => () => void;
      setBounds: (input: {
        scopeId: string;
        bounds: { x: number; y: number; width: number; height: number } | null;
        viewport?: { width: number; height: number; offsetX: number; offsetY: number };
      }) => Promise<{ ok: boolean; error?: string }>;
      read: (input: {
        scopeId: string;
        start?: number;
        count?: number;
        manualCopy?: true;
      }) => Promise<{
        ok: boolean;
        value?: {
          kind: 'url';
          requested_url: string;
          current_url: string;
          url: string;
          title: string;
          text: string;
          start: number;
          end: number;
          total_chars: number;
        };
        error?: string;
      }>;
      getAudioMuted: (input: {
        scopeId: string;
      }) => Promise<{ ok: boolean; audioMuted?: boolean; error?: string }>;
      setAudioMuted: (input: {
        scopeId: string;
        muted: boolean;
      }) => Promise<{ ok: boolean; audioMuted?: boolean; error?: string }>;
      setZoom: (input: {
        scopeId: string;
        zoomFactor: number;
      }) => Promise<{ ok: boolean; error?: string }>;
      getZoom: (input: {
        scopeId: string;
      }) => Promise<{ ok: boolean; zoomFactor: number | null; error?: string }>;
      setInteractive: (input: {
        scopeId: string;
        interactive: boolean;
      }) => Promise<{ ok: boolean; error?: string }>;
      hitTest: (input: { scopeId: string; x: number; y: number }) => Promise<{
        ok: boolean;
        hit?: { tagName: string; selector: string; text: string } | null;
        error?: string;
      }>;
      onUrlChanged: (callback: (event: { scopeId: string; url: string }) => void) => () => void;
      onConsoleMessage: (
        callback: (event: {
          scopeId: string;
          level: number;
          message: string;
          line: number;
          sourceId: string;
        }) => void
      ) => () => void;
    };
    review?: {
      startReview: (
        request: import('./electron-api-workspace').CodeReviewStartRequest
      ) => Promise<import('./electron-api-workspace').CodeReviewStartResponse>;
      listSessions: () => Promise<
        Array<{
          id: string;
          title?: string;
          scopeDescription?: string;
          status: string;
          totalFindings: number;
          fixedFindings: number;
          createdAt: string;
        }>
      >;
      getFindings: (sessionId: string) => Promise<
        Array<{
          id: string;
          sessionId: string;
          filePath: string;
          lineStart?: number;
          lineEnd?: number;
          severity: string;
          checker: string;
          title: string;
          description: string;
          suggestion?: string;
          status: string;
          fixedAt?: string;
        }>
      >;
      updateFinding: (
        findingId: string,
        status: string
      ) => Promise<{
        ok: boolean;
        error?: string;
      }>;
    };
  }
}

export {};
