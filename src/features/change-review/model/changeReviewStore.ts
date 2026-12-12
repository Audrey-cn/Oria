import { create } from 'zustand';

/**
 * Single source of truth for the review lifecycle of workspace changes
 * (docs/49 §4.4 G4). The Changes tab, the main-output patch blocks and any
 * future view read file/hunk review state from here; accept/revert actions
 * flow store action → change-tracker IPC → store write-back, so every view
 * updates together instead of each one re-pulling over IPC.
 */

export type ReviewStatus = 'pending' | 'accepted' | 'reverted';

export interface ReviewActionStatus {
  tone: 'success' | 'error' | 'info';
  text: string;
}

export interface DiffPreviewEntry {
  filePath: string;
  content: string;
  source: 'git' | 'computed' | 'preview' | 'unavailable';
}

export interface ReviewComment {
  id: string;
  filePath: string;
  hunkIndex?: number;
  line?: number;
  text: string;
  author: 'user' | 'ai';
  createdAt: string;
  resolved?: boolean;
}

export interface FileStageInfo {
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface ReviewReadState {
  loading: boolean;
  hasLoaded: boolean;
  stale: boolean;
  error: string | null;
}

interface ActionResultLike {
  ok: boolean;
  message?: string;
  error?: string;
}

export interface ChangeReviewState {
  sessionId: string | null;
  rootPath: string | null;
  /** Per-file review decision, keyed by workspace-relative path. */
  fileStatuses: Record<string, ReviewStatus>;
  /** Per-hunk review decision: filePath → hunkIndex → status. */
  hunkStatuses: Record<string, Record<number, ReviewStatus>>;
  /** Cached unified-diff previews keyed by filePath. */
  diffPreviews: Record<string, DiffPreviewEntry>;
  /** Review comments (user + AI findings persisted by the tracker). */
  comments: Record<string, ReviewComment[]>;
  /** Git staging snapshot for files we have looked at (git backend only). */
  stageStates: Record<string, FileStageInfo>;
  loadingDiffPath: string | null;
  actionStatus: ReviewActionStatus | null;
  statusRead: ReviewReadState;
  commentsRead: ReviewReadState;
  diffReads: Record<string, ReviewReadState>;
  stageReads: Record<string, ReviewReadState>;

  setScope: (sessionId: string | null, rootPath: string | null) => void;
  setActionStatus: (status: ReviewActionStatus | null) => void;
  /** Reload all per-file review decisions from the tracker. */
  refreshStatuses: () => Promise<void>;
  /** Load (or reload) the diff + hunk statuses for one file. */
  loadFileDiff: (filePath: string, options?: { showLoading?: boolean }) => Promise<void>;
  refreshComments: (filePath?: string) => Promise<void>;
  refreshStageState: (filePath: string) => Promise<void>;

  openFile: (filePath: string) => Promise<ActionResultLike>;
  acceptFile: (filePath: string) => Promise<ActionResultLike>;
  revertFile: (filePath: string) => Promise<ActionResultLike>;
  acceptAll: (filePaths: string[]) => Promise<ActionResultLike>;
  revertAll: (filePaths: string[]) => Promise<ActionResultLike>;
  acceptHunk: (filePath: string, hunkIndex: number) => Promise<ActionResultLike>;
  revertHunk: (filePath: string, hunkIndex: number) => Promise<ActionResultLike>;
  stageFile: (filePath: string) => Promise<ActionResultLike>;
  unstageFile: (filePath: string) => Promise<ActionResultLike>;
  addComment: (input: {
    filePath: string;
    text: string;
    hunkIndex?: number;
    line?: number;
  }) => Promise<ActionResultLike>;
  resolveComment: (commentId: string, resolved: boolean) => Promise<ActionResultLike>;
}

const UNAVAILABLE: ActionResultLike = { ok: false, error: 'unavailable' };
const EMPTY_READ_STATE: ReviewReadState = {
  loading: false,
  hasLoaded: false,
  stale: false,
  error: null,
};

function beginRead(previous: ReviewReadState | undefined): ReviewReadState {
  return { ...(previous ?? EMPTY_READ_STATE), loading: true, error: null };
}

function completeRead(): ReviewReadState {
  return { loading: false, hasLoaded: true, stale: false, error: null };
}

function failRead(previous: ReviewReadState | undefined, error: unknown): ReviewReadState {
  const hasLoaded = previous?.hasLoaded ?? false;
  return {
    loading: false,
    hasLoaded,
    stale: hasLoaded,
    error: error instanceof Error ? error.message : String(error),
  };
}

function trackerApi() {
  return typeof window === 'undefined' ? undefined : window.electronAPI?.changeTracker;
}

let scopeGeneration = 0;

function isCurrentScope(
  get: () => ChangeReviewState,
  sessionId: string,
  rootPath: string,
  generation: number
) {
  const state = get();
  return (
    state.sessionId === sessionId && state.rootPath === rootPath && scopeGeneration === generation
  );
}

export const useChangeReviewStore = create<ChangeReviewState>()((set, get) => ({
  sessionId: null,
  rootPath: null,
  fileStatuses: {},
  hunkStatuses: {},
  diffPreviews: {},
  comments: {},
  stageStates: {},
  loadingDiffPath: null,
  actionStatus: null,
  statusRead: EMPTY_READ_STATE,
  commentsRead: EMPTY_READ_STATE,
  diffReads: {},
  stageReads: {},

  setScope: (sessionId, rootPath) => {
    if (get().sessionId === sessionId && get().rootPath === rootPath) return;
    scopeGeneration += 1;
    set({
      sessionId,
      rootPath,
      fileStatuses: {},
      hunkStatuses: {},
      diffPreviews: {},
      comments: {},
      stageStates: {},
      loadingDiffPath: null,
      actionStatus: null,
      statusRead: EMPTY_READ_STATE,
      commentsRead: EMPTY_READ_STATE,
      diffReads: {},
      stageReads: {},
    });
  },

  setActionStatus: (actionStatus) => set({ actionStatus }),

  refreshStatuses: async () => {
    const { sessionId, rootPath } = get();
    const generation = scopeGeneration;
    const api = trackerApi();
    if (!sessionId || !rootPath) return;
    if (!api?.getChangesState) {
      set((state) => ({
        statusRead: failRead(state.statusRead, new Error('Change tracker unavailable.')),
      }));
      return;
    }
    set((state) => ({ statusRead: beginRead(state.statusRead) }));
    try {
      const response = await api.getChangesState({ sessionId });
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      // Genuine failures arrive as ok:false (or a rejection) and must surface.
      if (!response?.ok) throw new Error('Failed to load change review status.');
      // R12-D04: a missing persisted review state on an authorized workspace is
      // an EMPTY review state, not a failure — viewing a live git diff does not
      // require any file/hunk/comment decision to have been saved yet, and
      // PersistenceManager.load() correctly returns null in that case.
      const state = response.state ?? null;
      const changes = state?.changes ?? {};
      const hunks = state?.hunks ?? {};
      const comments = state?.comments ?? {};
      // getChangesState.hunks carries only *decided* hunks (a subset), so layer
      // the persisted decisions onto each file's existing/loaded hunk map instead
      // of replacing the whole entry — otherwise pending hunks from loadFileDiff
      // and just-applied optimistic decisions get wiped on every refresh.
      const mergedHunks = { ...get().hunkStatuses };
      for (const [filePath, hunkMap] of Object.entries(hunks)) {
        mergedHunks[filePath] = { ...mergedHunks[filePath], ...hunkMap };
      }
      set({
        fileStatuses: Object.fromEntries(
          Object.entries(changes).map(([filePath, state]) => [filePath, state.status])
        ),
        hunkStatuses: mergedHunks,
        comments: { ...get().comments, ...comments },
        statusRead: completeRead(),
      });
    } catch (error) {
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => ({ statusRead: failRead(state.statusRead, error) }));
    }
  },

  loadFileDiff: async (filePath, options = {}) => {
    const { sessionId, rootPath } = get();
    const generation = scopeGeneration;
    const api = trackerApi();
    if (!sessionId || !rootPath || !filePath) return;
    if (!api?.getFileDiff) {
      set((state) => ({
        diffReads: {
          ...state.diffReads,
          [filePath]: failRead(state.diffReads[filePath], new Error('Diff reader unavailable.')),
        },
      }));
      return;
    }
    set((state) => ({
      ...(options.showLoading ? { loadingDiffPath: filePath } : {}),
      diffReads: { ...state.diffReads, [filePath]: beginRead(state.diffReads[filePath]) },
    }));
    try {
      const preview = await api.getFileDiff({ sessionId, filePath });
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      const hunks = await api.parseHunks?.({ sessionId, filePath });
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => ({
        diffPreviews: preview ? { ...state.diffPreviews, [filePath]: preview } : state.diffPreviews,
        hunkStatuses: {
          ...state.hunkStatuses,
          [filePath]: hunks
            ? Object.fromEntries(hunks.map((h) => [h.hunkIndex, h.status as ReviewStatus]))
            : {},
        },
        diffReads: { ...state.diffReads, [filePath]: completeRead() },
      }));
    } catch (error) {
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => ({
        diffReads: {
          ...state.diffReads,
          [filePath]: failRead(state.diffReads[filePath], error),
        },
      }));
    } finally {
      if (options.showLoading && isCurrentScope(get, sessionId, rootPath, generation)) {
        set((state) => (state.loadingDiffPath === filePath ? { loadingDiffPath: null } : {}));
      }
    }
  },

  refreshComments: async (filePath) => {
    const { sessionId, rootPath } = get();
    const generation = scopeGeneration;
    const api = trackerApi();
    if (!sessionId || !rootPath) return;
    if (!api?.listComments) {
      set((state) => ({
        commentsRead: failRead(state.commentsRead, new Error('Review comments unavailable.')),
      }));
      return;
    }
    set((state) => ({ commentsRead: beginRead(state.commentsRead) }));
    try {
      const response = await api.listComments({ sessionId, filePath });
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      if (!response?.ok) throw new Error(response?.error || 'Failed to load review comments.');
      set((state) => {
        if (filePath) {
          return {
            comments: { ...state.comments, [filePath]: response.comments },
            commentsRead: completeRead(),
          };
        }
        const grouped: Record<string, ReviewComment[]> = {};
        for (const comment of response.comments) {
          (grouped[comment.filePath] ??= []).push(comment);
        }
        return { comments: grouped, commentsRead: completeRead() };
      });
    } catch (error) {
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => ({ commentsRead: failRead(state.commentsRead, error) }));
    }
  },

  refreshStageState: async (filePath) => {
    const { sessionId, rootPath } = get();
    const generation = scopeGeneration;
    const api = trackerApi();
    if (!sessionId || !rootPath || !filePath) return;
    if (!api?.getStageState) {
      set((state) => ({
        stageReads: {
          ...state.stageReads,
          [filePath]: failRead(
            state.stageReads[filePath],
            new Error('Git stage state unavailable.')
          ),
        },
      }));
      return;
    }
    set((state) => ({
      stageReads: { ...state.stageReads, [filePath]: beginRead(state.stageReads[filePath]) },
    }));
    try {
      const stage = await api.getStageState({ sessionId, filePath });
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => {
        const next = { ...state.stageStates };
        if (stage) {
          next[filePath] = {
            staged: stage.staged,
            unstaged: stage.unstaged,
            untracked: stage.untracked,
          };
        } else {
          delete next[filePath];
        }
        return {
          stageStates: next,
          stageReads: { ...state.stageReads, [filePath]: completeRead() },
        };
      });
    } catch (error) {
      if (!isCurrentScope(get, sessionId, rootPath, generation)) return;
      set((state) => ({
        stageReads: {
          ...state.stageReads,
          [filePath]: failRead(state.stageReads[filePath], error),
        },
      }));
    }
  },

  openFile: async (filePath) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.openFile) return UNAVAILABLE;
    const result = await api.openFile({ sessionId, filePath });
    set({
      actionStatus: {
        tone: result.ok ? 'info' : 'error',
        text: result.message || result.error || '',
      },
    });
    return result;
  },

  acceptFile: async (filePath) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.acceptFile) return UNAVAILABLE;
    const result = await api.acceptFile({ sessionId, filePath });
    if (result.ok) {
      set((state) => ({
        fileStatuses: { ...state.fileStatuses, [filePath]: 'accepted' },
      }));
    }
    set({
      actionStatus: {
        tone: result.ok ? 'info' : 'error',
        text: result.message || result.error || '',
      },
    });
    await get().refreshStatuses();
    return result;
  },

  revertFile: async (filePath) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.revertFile) return UNAVAILABLE;
    const result = await api.revertFile({ sessionId, filePath });
    if (result.ok) {
      set((state) => {
        const diffPreviews = { ...state.diffPreviews };
        delete diffPreviews[filePath];
        return {
          fileStatuses: { ...state.fileStatuses, [filePath]: 'reverted' },
          diffPreviews,
        };
      });
    }
    set({
      actionStatus: {
        tone: result.ok ? 'success' : 'error',
        text: result.message || result.error || '',
      },
    });
    await get().refreshStatuses();
    return result;
  },

  acceptAll: async (filePaths) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.acceptAll) return UNAVAILABLE;
    const result = await api.acceptAll({ sessionId, filePaths });
    if (result.ok) {
      set((state) => ({
        fileStatuses: {
          ...state.fileStatuses,
          ...Object.fromEntries(filePaths.map((filePath) => [filePath, 'accepted' as const])),
        },
      }));
    }
    set({
      actionStatus: {
        tone: result.ok ? 'success' : 'error',
        text: result.message || result.error || '',
      },
    });
    await get().refreshStatuses();
    return result;
  },

  revertAll: async (filePaths) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.revertAll) return UNAVAILABLE;
    const result = await api.revertAll({ sessionId, filePaths });
    if (result.ok) {
      set((state) => {
        const diffPreviews = { ...state.diffPreviews };
        for (const filePath of filePaths) delete diffPreviews[filePath];
        return {
          fileStatuses: {
            ...state.fileStatuses,
            ...Object.fromEntries(filePaths.map((filePath) => [filePath, 'reverted' as const])),
          },
          diffPreviews,
        };
      });
    }
    set({
      actionStatus: {
        tone: result.ok ? 'success' : 'error',
        text: result.message || result.error || '',
      },
    });
    await get().refreshStatuses();
    return result;
  },

  acceptHunk: async (filePath, hunkIndex) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.acceptHunk) return UNAVAILABLE;
    const result = await api.acceptHunk({ sessionId, filePath, hunkIndex });
    if (result?.ok) {
      set((state) => ({
        hunkStatuses: {
          ...state.hunkStatuses,
          [filePath]: { ...state.hunkStatuses[filePath], [hunkIndex]: 'accepted' },
        },
        actionStatus: { tone: 'info', text: result.message || '' },
      }));
      await get().refreshStatuses();
    } else {
      set({ actionStatus: { tone: 'error', text: result?.error || '' } });
    }
    return result ?? UNAVAILABLE;
  },

  revertHunk: async (filePath, hunkIndex) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.revertHunk) return UNAVAILABLE;
    const result = await api.revertHunk({ sessionId, filePath, hunkIndex });
    if (result?.ok) {
      set((state) => ({
        hunkStatuses: {
          ...state.hunkStatuses,
          [filePath]: { ...state.hunkStatuses[filePath], [hunkIndex]: 'reverted' },
        },
        actionStatus: { tone: 'success', text: result.message || '' },
      }));
      // Reverting a hunk rewrites the file on disk. Pull persisted statuses
      // first, then re-parse the diff last so the freshly-parsed hunks of the
      // just-changed file are authoritative (not clobbered by stale state).
      await get().refreshStatuses();
      await get().loadFileDiff(filePath);
    } else {
      set({ actionStatus: { tone: 'error', text: result?.error || '' } });
    }
    return result ?? UNAVAILABLE;
  },

  stageFile: async (filePath) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.stageFile) return UNAVAILABLE;
    const result = await api.stageFile({ sessionId, filePath });
    set({
      actionStatus: {
        tone: result.ok ? 'info' : 'error',
        text: result.message || result.error || '',
      },
    });
    if (result.ok) await get().refreshStageState(filePath);
    return result;
  },

  unstageFile: async (filePath) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.unstageFile) return UNAVAILABLE;
    const result = await api.unstageFile({ sessionId, filePath });
    set({
      actionStatus: {
        tone: result.ok ? 'info' : 'error',
        text: result.message || result.error || '',
      },
    });
    if (result.ok) await get().refreshStageState(filePath);
    return result;
  },

  addComment: async ({ filePath, text, hunkIndex, line }) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.addComment) return UNAVAILABLE;
    const result = await api.addComment({ sessionId, filePath, text, hunkIndex, line });
    if (result.ok && result.comment) {
      const stored = result.comment;
      set((state) => ({
        comments: {
          ...state.comments,
          [filePath]: [...(state.comments[filePath] ?? []), stored],
        },
      }));
    } else if (!result.ok) {
      set({ actionStatus: { tone: 'error', text: result.error || '' } });
    }
    return result;
  },

  resolveComment: async (commentId, resolved) => {
    const { sessionId } = get();
    const api = trackerApi();
    if (!sessionId || !api?.resolveComment) return UNAVAILABLE;
    const result = await api.resolveComment({ sessionId, commentId, resolved });
    if (result.ok) {
      set((state) => ({
        comments: Object.fromEntries(
          Object.entries(state.comments).map(([filePath, list]) => [
            filePath,
            list.map((item) => (item.id === commentId ? { ...item, resolved } : item)),
          ])
        ),
      }));
    }
    return result;
  },
}));
