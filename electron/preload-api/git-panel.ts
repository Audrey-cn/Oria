import type { IpcRenderer } from 'electron';
import type { GitStashListResult } from '../modules/git-panel/service';
import type { HunkPatchAction } from '../modules/git-panel/hunk-patch';
import { INVOKE_CHANNELS } from '../shared/ipc-channels';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type GitActionResult = { ok: boolean; message?: string; error?: string };

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

const BOUNDARY_FAILURE_CODES = new Set([
  'git_panel_access_denied',
  'git_panel_invalid_request',
  'git_panel_operation_failed',
]);

function unwrapBoundaryFailure<T>(result: T): T {
  if (result && typeof result === 'object') {
    const failure = result as { ok?: unknown; code?: unknown; error?: unknown };
    if (
      failure.ok === false &&
      typeof failure.code === 'string' &&
      BOUNDARY_FAILURE_CODES.has(failure.code)
    ) {
      throw new Error(typeof failure.error === 'string' ? failure.error : 'Git request failed.');
    }
  }
  return result;
}

export function createGitPanelApi(ipcRenderer: IpcRenderer) {
  return {
    getSummary: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:get-summary') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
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
      }>,
    getStatus: (request: { sessionId: string; includeRecent?: boolean }) =>
      ipcRenderer
        .invoke(ch('git-panel:get-status') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    commit: (request: { sessionId: string; message: string; amend?: boolean }) =>
      ipcRenderer
        .invoke(ch('git-panel:commit') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<GitActionResult>,
    push: (request: { sessionId: string; remote?: string; branch?: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:push') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        message?: string;
        error?: string;
      }>,
    pull: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:pull') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<GitActionResult>,
    fetch: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:fetch') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<GitActionResult>,
    stashPush: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:stash-push') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<GitActionResult>,
    stashPop: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:stash-pop') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<GitActionResult>,
    stashList: (request: { sessionId: string }): Promise<GitStashListResult> =>
      ipcRenderer.invoke(ch('git-panel:stash-list'), request),
    stashDrop: (request: {
      sessionId: string;
      ref?: string;
    }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(ch('git-panel:stash-drop'), request),
    stage: (request: { sessionId: string; filePaths?: string[] }) =>
      ipcRenderer
        .invoke(ch('git-panel:stage') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        message?: string;
        error?: string;
      }>,
    unstage: (request: { sessionId: string; filePaths?: string[] }) =>
      ipcRenderer
        .invoke(ch('git-panel:unstage') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        message?: string;
        error?: string;
      }>,
    applyHunkPatch: (request: { sessionId: string; patch: string; action: HunkPatchAction }) =>
      ipcRenderer
        .invoke(ch('git-panel:apply-hunk-patch') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{ ok: boolean; error?: string }>,
    getDiff: (request: {
      sessionId: string;
      staged?: boolean;
      filePath?: string;
      patch?: boolean;
    }) =>
      ipcRenderer
        .invoke(ch('git-panel:get-diff') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        diff?: string;
        error?: string;
      }>,
    listBranches: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:list-branches') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        branches?: Array<{ name: string; current: boolean }>;
        error?: string;
      }>,
    createBranch: (request: { sessionId: string; branchName: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:create-branch') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    switchBranch: (request: { sessionId: string; branchName: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:switch-branch') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    getDefaultBranch: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:get-default-branch') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        branch?: string;
        error?: string;
      }>,
    listWorktrees: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:list-worktrees') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    listBaseBranches: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:list-base-branches') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    scanRepos: (request: {
      sessionId: string;
      roots?: string[];
      options?: { maxDepth?: number; enabled?: boolean; excludePaths?: string[] };
    }) =>
      ipcRenderer
        .invoke(ch('git-panel:scan-repos') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure),
    revert: (request: { sessionId: string; filePath?: string | null }) =>
      ipcRenderer
        .invoke(ch('git-panel:revert') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    revParse: (request: { sessionId: string; ref?: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:rev-parse') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<string | null>,
    shipInfo: (request: { sessionId: string }) =>
      ipcRenderer
        .invoke(ch('git-panel:ship-info') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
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
      }>,
    prList: (request: { sessionId: string; branches?: string[]; numbers?: number[] }) =>
      ipcRenderer
        .invoke(ch('git-panel:pr-list') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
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
      }>,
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
    }) =>
      ipcRenderer
        .invoke(ch('git-panel:pr-inbox') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        status: 'ready' | 'partial' | 'error' | 'missing' | 'unavailable';
        login: string | null;
        sections: Partial<
          Record<
            'userReviewRequested' | 'teamReviewRequested' | 'reviewed' | 'authored' | 'results',
            Array<{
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
            }>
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
      }>,
    createPr: (request: { sessionId: string; title?: string; body?: string; draft?: boolean }) =>
      ipcRenderer
        .invoke(ch('git-panel:create-pr') satisfies InvokeChannelName, request)
        .then(unwrapBoundaryFailure) as Promise<{
        ok: boolean;
        url?: string;
        error?: string;
      }>,
  };
}
