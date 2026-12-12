import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChangeReviewStore } from '../../src/features/change-review';

type TrackerApi = NonNullable<NonNullable<Window['electronAPI']>['changeTracker']>;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createTrackerMock(): TrackerApi {
  return {
    getFileDiff: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      filePath: request.filePath,
      content: `diff --git a/${request.filePath} b/${request.filePath}\n@@ -1,1 +1,1 @@\n-a\n+b\n`,
      source: 'git' as const,
    })),
    openFile: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      ok: true,
      action: 'open' as const,
      filePath: request.filePath,
      message: 'File opened.',
    })),
    acceptFile: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      ok: true,
      action: 'accept' as const,
      filePath: request.filePath,
      message: 'Change accepted.',
    })),
    revertFile: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      ok: true,
      action: 'revert' as const,
      filePath: request.filePath,
      message: 'File change reverted.',
    })),
    acceptAll: vi.fn(async () => ({
      ok: true,
      action: 'accept-all' as const,
      message: 'Accepted 2 changes.',
      processed: 2,
      failed: 0,
    })),
    revertAll: vi.fn(async () => ({
      ok: true,
      action: 'revert-all' as const,
      message: 'Reverted 2 changes.',
      processed: 2,
      failed: 0,
    })),
    getChangesState: vi.fn(async () => ({
      ok: true,
      state: {
        version: '1.0',
        rootPath: '/repo',
        changes: {
          'src/a.ts': { status: 'accepted' as const, timestamp: '2026-06-03T00:00:00.000Z' },
          'src/b.ts': { status: 'pending' as const, timestamp: '2026-06-03T00:00:00.000Z' },
        },
        hunks: { 'src/a.ts': { 0: 'accepted' as const } },
        comments: {},
        updatedAt: '2026-06-03T00:00:00.000Z',
      },
    })),
    getChangeHistory: vi.fn(async () => ({ ok: true, history: [] })),
    parseHunks: vi.fn(async (request: { sessionId: string; filePath: string }) => [
      {
        filePath: request.filePath,
        hunkIndex: 0,
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        header: '@@ -1,1 +1,1 @@',
        status: 'pending' as const,
      },
    ]),
    acceptHunk: vi.fn(
      async (request: { sessionId: string; filePath: string; hunkIndex: number }) => ({
        ok: true,
        action: 'accept-hunk',
        filePath: request.filePath,
        hunkIndex: request.hunkIndex,
        patchContent: '',
        message: `Hunk ${request.hunkIndex} kept and marked reviewed.`,
      })
    ),
    revertHunk: vi.fn(
      async (request: { sessionId: string; filePath: string; hunkIndex: number }) => ({
        ok: true,
        action: 'revert-hunk',
        filePath: request.filePath,
        hunkIndex: request.hunkIndex,
        patchContent: 'patch',
        message: `Hunk ${request.hunkIndex} reverted.`,
      })
    ),
    stageFile: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      ok: true,
      action: 'stage' as const,
      filePath: request.filePath,
      message: 'File staged.',
    })),
    unstageFile: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      ok: true,
      action: 'unstage' as const,
      filePath: request.filePath,
      message: 'File unstaged.',
    })),
    getStageState: vi.fn(async (request: { sessionId: string; filePath: string }) => ({
      filePath: request.filePath,
      staged: true,
      unstaged: false,
      untracked: false,
    })),
    addComment: vi.fn(
      async (request: {
        sessionId: string;
        filePath: string;
        text: string;
        hunkIndex?: number;
        line?: number;
        author?: 'user' | 'ai';
      }) => ({
        ok: true,
        comment: {
          id: 'comment-1',
          filePath: request.filePath,
          hunkIndex: request.hunkIndex,
          line: request.line,
          text: request.text,
          author: request.author ?? ('user' as const),
          createdAt: '2026-06-03T00:00:00.000Z',
        },
      })
    ),
    listComments: vi.fn(async () => ({ ok: true, comments: [] })),
    resolveComment: vi.fn(async () => ({ ok: true })),
    deleteComment: vi.fn(async () => ({ ok: true })),
  } as unknown as TrackerApi;
}

describe('changeReviewStore', () => {
  let tracker: TrackerApi;

  beforeEach(() => {
    tracker = createTrackerMock();
    (globalThis as { window?: unknown }).window = Object.assign(
      (globalThis as { window?: Window }).window ?? {},
      { electronAPI: { changeTracker: tracker } }
    );
    useChangeReviewStore.getState().setScope(null, null);
    useChangeReviewStore.getState().setScope('task-1', '/repo');
  });

  it('scopes change tracker requests to the active task session', async () => {
    const store = useChangeReviewStore.getState() as typeof useChangeReviewStore extends {
      getState: () => infer State;
    }
      ? State & { setScope: (sessionId: string | null, rootPath: string | null) => void }
      : never;

    store.setScope('task-1', '/repo');
    await useChangeReviewStore.getState().acceptFile('src/a.ts');

    expect(tracker.acceptFile).toHaveBeenCalledWith({
      sessionId: 'task-1',
      filePath: 'src/a.ts',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('switching rootPath resets all cached review state', async () => {
    await useChangeReviewStore.getState().refreshStatuses();
    expect(useChangeReviewStore.getState().fileStatuses['src/a.ts']).toBe('accepted');

    useChangeReviewStore.getState().setScope('task-2', '/another');
    const state = useChangeReviewStore.getState();
    expect(state.fileStatuses).toEqual({});
    expect(state.diffPreviews).toEqual({});
    expect(state.actionStatus).toBeNull();
  });

  it('ignores a stale status response after switching away and back to the same root', async () => {
    const deferred = createDeferred<Awaited<ReturnType<TrackerApi['getChangesState']>>>();
    vi.mocked(tracker.getChangesState).mockReturnValueOnce(deferred.promise);

    const refresh = useChangeReviewStore.getState().refreshStatuses();
    useChangeReviewStore.getState().setScope('task-2', '/another');
    useChangeReviewStore.getState().setScope('task-1', '/repo');
    deferred.resolve({
      ok: true,
      state: {
        version: '1.0',
        rootPath: '/repo',
        changes: {
          'secret-from-old-workspace.ts': {
            status: 'accepted',
            timestamp: '2026-06-03T00:00:00.000Z',
          },
        },
        hunks: {},
        comments: {},
        updatedAt: '2026-06-03T00:00:00.000Z',
      },
    });
    await refresh;

    expect(useChangeReviewStore.getState().rootPath).toBe('/repo');
    expect(useChangeReviewStore.getState().fileStatuses).toEqual({});
  });

  it('ignores a diff response from the previous workspace', async () => {
    const deferred = createDeferred<Awaited<ReturnType<TrackerApi['getFileDiff']>>>();
    vi.mocked(tracker.getFileDiff).mockReturnValueOnce(deferred.promise);

    const load = useChangeReviewStore.getState().loadFileDiff('src/secret.ts');
    useChangeReviewStore.getState().setScope('task-2', '/another');
    deferred.resolve({
      filePath: 'src/secret.ts',
      content: 'diff --git a/src/secret.ts b/src/secret.ts\n',
      source: 'git',
    });
    await load;

    const state = useChangeReviewStore.getState();
    expect(state.diffPreviews).toEqual({});
    expect(state.hunkStatuses).toEqual({});
  });

  it('ignores a comments response from the previous workspace', async () => {
    const deferred = createDeferred<Awaited<ReturnType<TrackerApi['listComments']>>>();
    vi.mocked(tracker.listComments).mockReturnValueOnce(deferred.promise);

    const refresh = useChangeReviewStore.getState().refreshComments('src/secret.ts');
    useChangeReviewStore.getState().setScope('task-2', '/another');
    deferred.resolve({
      ok: true,
      comments: [
        {
          id: 'old-workspace-comment',
          filePath: 'src/secret.ts',
          text: 'private review note',
          author: 'user',
          createdAt: '2026-06-03T00:00:00.000Z',
        },
      ],
    });
    await refresh;

    expect(useChangeReviewStore.getState().comments).toEqual({});
  });

  it('ignores a stage response from the previous workspace', async () => {
    const deferred = createDeferred<Awaited<ReturnType<TrackerApi['getStageState']>>>();
    vi.mocked(tracker.getStageState).mockReturnValueOnce(deferred.promise);

    const refresh = useChangeReviewStore.getState().refreshStageState('src/secret.ts');
    useChangeReviewStore.getState().setScope('task-2', '/another');
    deferred.resolve({
      filePath: 'src/secret.ts',
      staged: true,
      unstaged: false,
      untracked: false,
    });
    await refresh;

    expect(useChangeReviewStore.getState().stageStates).toEqual({});
  });

  it('refreshStatuses pulls file + hunk statuses from the tracker', async () => {
    await useChangeReviewStore.getState().refreshStatuses();
    const state = useChangeReviewStore.getState();
    expect(state.fileStatuses).toEqual({ 'src/a.ts': 'accepted', 'src/b.ts': 'pending' });
    expect(state.hunkStatuses['src/a.ts']).toEqual({ 0: 'accepted' });
  });

  it('keeps the last status snapshot and exposes a stale read error', async () => {
    await useChangeReviewStore.getState().refreshStatuses();
    vi.mocked(tracker.getChangesState).mockRejectedValueOnce(new Error('tracker offline'));

    await useChangeReviewStore.getState().refreshStatuses();

    const state = useChangeReviewStore.getState();
    expect(state.fileStatuses).toEqual({ 'src/a.ts': 'accepted', 'src/b.ts': 'pending' });
    expect(state.statusRead).toEqual({
      loading: false,
      hasLoaded: true,
      stale: true,
      error: 'tracker offline',
    });
  });

  // ─── R12-D04: missing persisted review state is an empty success ────────

  it('treats a missing persisted review state as empty success, not a load failure (R12-D04)', async () => {
    vi.mocked(tracker.getChangesState).mockResolvedValueOnce({ ok: true, state: null });

    await useChangeReviewStore.getState().refreshStatuses();

    const state = useChangeReviewStore.getState();
    expect(state.statusRead).toEqual({
      loading: false,
      hasLoaded: true,
      stale: false,
      error: null,
    });
    expect(state.statusRead.error).not.toBe('Failed to load change review status.');
    expect(state.fileStatuses).toEqual({});
    expect(state.hunkStatuses).toEqual({});
  });

  it('treats an ok response without a state field the same empty way (R12-D04)', async () => {
    vi.mocked(tracker.getChangesState).mockResolvedValueOnce({ ok: true });

    await useChangeReviewStore.getState().refreshStatuses();

    const state = useChangeReviewStore.getState();
    expect(state.statusRead).toEqual({
      loading: false,
      hasLoaded: true,
      stale: false,
      error: null,
    });
  });

  it('keeps statusRead failed for a genuine ok:false like "Session was not found." (R12-D04)', async () => {
    vi.mocked(tracker.getChangesState).mockResolvedValueOnce({
      ok: false,
      error: 'Session was not found.',
    });

    await useChangeReviewStore.getState().refreshStatuses();

    const state = useChangeReviewStore.getState();
    expect(state.statusRead.error).toBe('Failed to load change review status.');
    expect(state.statusRead).toMatchObject({ loading: false, hasLoaded: false });
  });

  it('keeps statusRead failed for an unauthorized ok:false (R12-D04)', async () => {
    vi.mocked(tracker.getChangesState).mockResolvedValueOnce({
      ok: false,
      error: 'Unauthorized session access.',
    });

    await useChangeReviewStore.getState().refreshStatuses();

    expect(useChangeReviewStore.getState().statusRead.error).toBe(
      'Failed to load change review status.'
    );
  });

  it('surfaces a first-load rejection as a failed statusRead (R12-D04)', async () => {
    vi.mocked(tracker.getChangesState).mockRejectedValueOnce(new Error('tracker offline'));

    await useChangeReviewStore.getState().refreshStatuses();

    expect(useChangeReviewStore.getState().statusRead).toEqual({
      loading: false,
      hasLoaded: false,
      stale: false,
      error: 'tracker offline',
    });
  });

  it('loadFileDiff caches the preview and hunk statuses per file', async () => {
    await useChangeReviewStore.getState().loadFileDiff('src/a.ts');
    const state = useChangeReviewStore.getState();
    expect(state.diffPreviews['src/a.ts']?.source).toBe('git');
    expect(state.hunkStatuses['src/a.ts']).toEqual({ 0: 'pending' });
  });

  it('keeps the last diff preview and exposes a per-file retryable error', async () => {
    await useChangeReviewStore.getState().loadFileDiff('src/a.ts');
    vi.mocked(tracker.getFileDiff).mockRejectedValueOnce(new Error('diff unavailable'));

    await useChangeReviewStore.getState().loadFileDiff('src/a.ts', { showLoading: true });

    const state = useChangeReviewStore.getState();
    expect(state.diffPreviews['src/a.ts']?.source).toBe('git');
    expect(state.diffReads['src/a.ts']).toEqual({
      loading: false,
      hasLoaded: true,
      stale: true,
      error: 'diff unavailable',
    });
  });

  it('acceptFile optimistically marks the file and refreshes from tracker', async () => {
    await useChangeReviewStore.getState().acceptFile('src/b.ts');
    expect(tracker.acceptFile).toHaveBeenCalledWith({ sessionId: 'task-1', filePath: 'src/b.ts' });
    expect(useChangeReviewStore.getState().actionStatus?.tone).toBe('info');
    // refreshStatuses overwrote the optimistic write with tracker truth.
    expect(tracker.getChangesState).toHaveBeenCalled();
  });

  it('revertFile drops the cached diff preview', async () => {
    await useChangeReviewStore.getState().loadFileDiff('src/a.ts');
    expect(useChangeReviewStore.getState().diffPreviews['src/a.ts']).toBeTruthy();
    await useChangeReviewStore.getState().revertFile('src/a.ts');
    expect(useChangeReviewStore.getState().diffPreviews['src/a.ts']).toBeUndefined();
  });

  it('revertHunk re-loads the diff because the file changed on disk', async () => {
    await useChangeReviewStore.getState().revertHunk('src/a.ts', 0);
    expect(tracker.revertHunk).toHaveBeenCalled();
    expect(tracker.getFileDiff).toHaveBeenCalledWith({
      sessionId: 'task-1',
      filePath: 'src/a.ts',
    });
    expect(useChangeReviewStore.getState().hunkStatuses['src/a.ts']?.[0]).toBe('pending');
  });

  it('acceptHunk records the decision without touching the diff', async () => {
    await useChangeReviewStore.getState().acceptHunk('src/a.ts', 1);
    expect(useChangeReviewStore.getState().hunkStatuses['src/a.ts']?.[1]).toBe('accepted');
    expect(tracker.getFileDiff).not.toHaveBeenCalled();
  });

  it('stageFile refreshes the staging snapshot', async () => {
    await useChangeReviewStore.getState().stageFile('src/a.ts');
    expect(tracker.stageFile).toHaveBeenCalled();
    expect(useChangeReviewStore.getState().stageStates['src/a.ts']).toEqual({
      staged: true,
      unstaged: false,
      untracked: false,
    });
  });

  it('addComment appends to the per-file comment timeline', async () => {
    await useChangeReviewStore.getState().addComment({
      filePath: 'src/a.ts',
      text: 'Looks good',
      hunkIndex: 0,
    });
    const comments = useChangeReviewStore.getState().comments['src/a.ts'];
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ text: 'Looks good', hunkIndex: 0, author: 'user' });
  });

  it('resolveComment toggles resolved in place', async () => {
    await useChangeReviewStore.getState().addComment({ filePath: 'src/a.ts', text: 'fix this' });
    await useChangeReviewStore.getState().resolveComment('comment-1', true);
    expect(useChangeReviewStore.getState().comments['src/a.ts'][0].resolved).toBe(true);
  });

  it('returns unavailable when the tracker API is missing', async () => {
    (globalThis as { window?: { electronAPI?: unknown } }).window!.electronAPI = undefined;
    const result = await useChangeReviewStore.getState().acceptFile('src/a.ts');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('unavailable');
  });
});
