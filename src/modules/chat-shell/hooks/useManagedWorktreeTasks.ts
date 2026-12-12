import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatSession, ProjectItem } from '../../../entities/session';
import { tLang } from '../../../shared/i18n';
import { generateId } from '../../../shared/utils';
import { useAppStore } from '../../../stores/useAppStore';

export type ManagedWorktreeTaskFailure =
  | 'api-unavailable'
  | 'busy'
  | 'create-failed'
  | 'persist-failed'
  | 'finalize-failed'
  | 'cleanup-failed'
  | 'invalid-session'
  | 'reconcile-failed'
  | 'project-missing'
  | 'claim-missing'
  | 'session-missing'
  | 'session-mismatch'
  | 'binding-missing'
  | 'binding-not-ready'
  | 'task-active'
  | 'remove-failed'
  | 'partial-cleanup'
  | 'cleanup-receipt-missing'
  | 'removal-incomplete'
  | 'delete-failed';

export interface ManagedWorktreeTaskResult {
  ok: boolean;
  reason?: ManagedWorktreeTaskFailure;
  error?: string;
  creationId?: string;
  sessionId?: string;
  binding?: ManagedWorktreeBindingSnapshot;
  bindings?: ManagedWorktreeBindingSnapshot[];
  worktreeRemoved?: boolean;
}

export interface ManagedWorktreeBindingSnapshot {
  id: string;
  worktreeRoot: string;
  branch: string;
  state: 'ready' | 'dirty' | 'missing' | 'orphaned' | 'removing';
}

export interface ManagedWorktreeRendererApi {
  beginCreate: (request: {
    projectId: string;
    baseRef: string;
    branchName: string;
  }) => Promise<ManagedWorktreeTaskResult>;
  finalizeCreate: (request: {
    creationId: string;
    sessionId: string;
  }) => Promise<ManagedWorktreeTaskResult>;
  abortCreate: (creationId: string) => Promise<ManagedWorktreeTaskResult>;
  deleteTask: (sessionId: string) => Promise<ManagedWorktreeTaskResult>;
  retryTaskRecordCleanup: (sessionId: string) => Promise<ManagedWorktreeTaskResult>;
  reconcileTasks: () => Promise<ManagedWorktreeTaskResult>;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function joinErrors(
  primary: string | undefined,
  secondary: string | undefined
): string | undefined {
  return [primary, secondary].filter(Boolean).join('; ') || undefined;
}

/** 兜底错误摘要文案（Oria 自有，无 Codex 对应键；见 locales/zh.ts·en.ts oriaCore.worktree.*）。 */
export interface ManagedWorktreeTaskFallbacks {
  createFailed: string;
  createNoClaim: string;
  persistFailed: string;
  cleanupFailed: string;
  finalizeFailed: string;
  deleteFailed: string;
}

const DEFAULT_TASK_FALLBACKS: ManagedWorktreeTaskFallbacks = {
  createFailed: 'Managed worktree creation failed.',
  createNoClaim: 'Managed worktree creation returned no pending claim.',
  persistFailed: 'Task persistence failed.',
  cleanupFailed: 'Managed worktree cleanup failed.',
  finalizeFailed: 'Managed worktree task finalization failed.',
  deleteFailed: 'Managed worktree task deletion failed.',
};

function resolveTaskFallbacks(
  fallbacks: Partial<ManagedWorktreeTaskFallbacks> | undefined
): ManagedWorktreeTaskFallbacks {
  return { ...DEFAULT_TASK_FALLBACKS, ...fallbacks };
}

export function buildManagedWorktreeBranchName(seed: string): string {
  const suffix =
    seed
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 8) || 'task';
  // Codex git-settings 分支前缀（设置页真实绑定；空串回落 oria/）。
  const prefix = useAppStore.getState().settings.gitBranchPrefix?.trim() || 'oria/';
  return `${prefix}task-${suffix}`;
}

export async function createManagedWorktreeTask(input: {
  project: ProjectItem;
  api?: ManagedWorktreeRendererApi;
  createSession: (workspace: {
    projectId: string;
    workspaceRoot: string;
    workspaceKind: 'project';
    worktreeBindingId: string;
  }) => Promise<string>;
  operationId: string;
  inFlightProjectIds: Set<string>;
  /** 本地化兜底错误摘要（Oria 自有：oriaCore.worktree.*）；缺省用英文默认。 */
  fallbacks?: Partial<ManagedWorktreeTaskFallbacks>;
}): Promise<ManagedWorktreeTaskResult> {
  const { api, createSession, inFlightProjectIds, operationId, project } = input;
  const fb = resolveTaskFallbacks(input.fallbacks);
  if (!api) return { ok: false, reason: 'api-unavailable' };
  if (inFlightProjectIds.has(project.id)) return { ok: false, reason: 'busy' };

  inFlightProjectIds.add(project.id);
  try {
    let begun: ManagedWorktreeTaskResult;
    try {
      begun = await api.beginCreate({
        projectId: project.id,
        baseRef: 'HEAD',
        branchName: buildManagedWorktreeBranchName(operationId),
      });
    } catch (error) {
      return {
        ok: false,
        reason: 'create-failed',
        error: errorMessage(error, fb.createFailed),
      };
    }

    if (!begun.ok || !begun.creationId || !begun.binding) {
      return {
        ok: false,
        reason: begun.reason === 'cleanup-failed' ? 'cleanup-failed' : 'create-failed',
        error: begun.error || fb.createNoClaim,
      };
    }

    let sessionId = '';
    let persistenceError: string | undefined;
    try {
      sessionId = await createSession({
        projectId: project.id,
        workspaceRoot: begun.binding.worktreeRoot,
        workspaceKind: 'project',
        worktreeBindingId: begun.binding.id,
      });
    } catch (error) {
      persistenceError = errorMessage(error, fb.persistFailed);
    }

    if (!sessionId) {
      try {
        const cleanup = await api.abortCreate(begun.creationId);
        if (!cleanup.ok) {
          const cleanupError = joinErrors(
            persistenceError,
            cleanup.error || cleanup.reason || fb.cleanupFailed
          );
          return {
            ok: false,
            reason: 'cleanup-failed',
            ...(cleanupError ? { error: cleanupError } : {}),
          };
        }
      } catch (error) {
        return {
          ok: false,
          reason: 'cleanup-failed',
          error: joinErrors(persistenceError, errorMessage(error, fb.cleanupFailed)),
        };
      }

      return {
        ok: false,
        reason: 'persist-failed',
        ...(persistenceError ? { error: persistenceError } : {}),
      };
    }

    let finalized: ManagedWorktreeTaskResult;
    try {
      finalized = await api.finalizeCreate({ creationId: begun.creationId, sessionId });
    } catch (error) {
      return {
        ok: false,
        reason: 'finalize-failed',
        sessionId,
        error: errorMessage(error, fb.finalizeFailed),
      };
    }
    if (!finalized.ok) {
      return {
        ok: false,
        reason: 'finalize-failed',
        sessionId,
        ...(finalized.error || finalized.reason
          ? { error: finalized.error || finalized.reason }
          : {}),
      };
    }

    return { ok: true, sessionId };
  } finally {
    inFlightProjectIds.delete(project.id);
  }
}

export async function deleteManagedWorktreeTask(input: {
  session: ChatSession;
  api?: ManagedWorktreeRendererApi;
  retryRecordCleanup: boolean;
  inFlightSessionIds: Set<string>;
  /** 本地化兜底错误摘要（Oria 自有：oriaCore.worktree.*）；缺省用英文默认。 */
  fallbacks?: Partial<ManagedWorktreeTaskFallbacks>;
}): Promise<ManagedWorktreeTaskResult> {
  const { api, inFlightSessionIds, retryRecordCleanup, session } = input;
  const fb = resolveTaskFallbacks(input.fallbacks);
  if (!session.worktreeBindingId || !session.workspaceRoot) {
    return { ok: false, reason: 'invalid-session' };
  }
  if (!api) return { ok: false, reason: 'api-unavailable' };
  if (inFlightSessionIds.has(session.id)) return { ok: false, reason: 'busy' };

  inFlightSessionIds.add(session.id);
  try {
    let result: ManagedWorktreeTaskResult;
    try {
      result = retryRecordCleanup
        ? await api.retryTaskRecordCleanup(session.id)
        : await api.deleteTask(session.id);
    } catch (error) {
      return {
        ok: false,
        reason: 'delete-failed',
        error: errorMessage(error, fb.deleteFailed),
      };
    }

    if (!result.ok) {
      return {
        ok: false,
        reason: result.reason || 'delete-failed',
        ...(result.error ? { error: result.error } : {}),
        ...(result.worktreeRemoved !== undefined
          ? { worktreeRemoved: result.worktreeRemoved }
          : {}),
      };
    }

    return {
      ok: true,
      sessionId: result.sessionId || session.id,
      ...(result.worktreeRemoved !== undefined ? { worktreeRemoved: result.worktreeRemoved } : {}),
    };
  } finally {
    inFlightSessionIds.delete(session.id);
  }
}

export interface ManagedWorktreeNotice {
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
}

interface UseManagedWorktreeTasksOptions {
  sessions: readonly ChatSession[];
  archivedSessions: readonly ChatSession[];
  language: 'zh' | 'en' | string;
  createSession: (workspace: {
    projectId: string;
    workspaceRoot: string;
    workspaceKind: 'project';
    worktreeBindingId: string;
  }) => Promise<string>;
  deleteSession: (sessionId: string) => Promise<boolean>;
  removeSessionLocally: (sessionId: string) => void;
  onCreated?: (project: ProjectItem, sessionId: string) => void;
}

const worktreeTaskCopy = {
  zh: {
    createSuccess: '已在新 Worktree 中创建任务。',
    deleteSuccess: '已删除 Worktree 目录和任务，分支仍保留。',
    confirmDelete: (title: string) =>
      `删除“${title}”及其受管 Worktree 目录？分支会保留。有未提交更改或正在运行的任务时不会删除。`,
    confirmRecordCleanup: (title: string) =>
      `“${title}”的 Worktree 已在本次运行中确认删除。仅重试删除任务记录？`,
    unavailable: '当前桌面运行时不支持受管 Worktree。',
    busy: '该 Worktree 操作正在进行，请稍后重试。',
    createFailed: '创建 Worktree 失败。',
    persistFailed: '任务保存失败，已回收新建的 Worktree。',
    finalizeFailed: '任务已保存，但 Worktree 绑定尚待恢复完成。',
    cleanupFailed: '任务保存失败，且 Worktree 未能自动回收；已保留现场供处理。',
    invalidSession: '该任务缺少有效的 Worktree 绑定，已保留数据。',
    reconcileFailed: '无法确认 Worktree 当前状态，已保留任务和目录。',
    bindingMissing: 'Worktree 绑定不存在或路径不匹配，已保留任务。',
    dirty: 'Worktree 仍有未提交更改，已保留任务和目录。',
    missing: 'Worktree 目录已缺失，已保留任务和绑定供恢复。',
    orphaned: 'Worktree 目录与绑定不一致，已保留现场供处理。',
    removing: 'Worktree 正在删除，请稍后重试。',
    taskActive: '该任务仍有 Agent、子 Agent 或终端活动，已保留 Worktree。',
    removeFailed: '删除 Worktree 失败，已保留任务和目录。',
    deleteFailed: 'Worktree 已删除，但任务记录删除失败；请重试或检查数据库。',
    partialCleanup: 'Worktree 已确认删除，但任务记录仍保留。可再次删除以仅重试清理记录。',
  },
  en: {
    createSuccess: 'Created a task in a new worktree.',
    deleteSuccess: 'Deleted the worktree directory and task; the branch was preserved.',
    confirmDelete: (title: string) =>
      `Delete "${title}" and its managed worktree directory? The branch will be preserved. Nothing is deleted while changes or tasks are active.`,
    confirmRecordCleanup: (title: string) =>
      `The worktree for "${title}" was confirmed removed during this app run. Retry deleting only the task record?`,
    unavailable: 'Managed worktrees are unavailable in the current desktop runtime.',
    busy: 'That worktree operation is already in progress. Try again shortly.',
    createFailed: 'Failed to create the worktree.',
    persistFailed: 'Task persistence failed; the new worktree was cleaned up.',
    finalizeFailed:
      'The task was saved, but its worktree binding is still pending recovery finalization.',
    cleanupFailed:
      'Task persistence failed and the worktree could not be cleaned up; it was preserved for recovery.',
    invalidSession: 'This task has no valid worktree binding, so its data was preserved.',
    reconcileFailed:
      'The current worktree state could not be verified, so the task and directory were preserved.',
    bindingMissing: 'The worktree binding is missing or mismatched, so the task was preserved.',
    dirty: 'The worktree has uncommitted changes, so the task and directory were preserved.',
    missing: 'The worktree directory is missing; the task and binding were preserved for recovery.',
    orphaned:
      'The worktree directory no longer matches its binding and was preserved for recovery.',
    removing: 'The worktree is already being removed. Try again shortly.',
    taskActive: 'The task still has agent, sub-agent, or terminal activity, so it was preserved.',
    removeFailed: 'Worktree removal failed, so the task and directory were preserved.',
    deleteFailed:
      'The worktree was removed but the task record could not be deleted. Retry or inspect the database.',
    partialCleanup:
      'The worktree was confirmed removed, but the task record remains. Delete again to retry only the record cleanup.',
  },
} as const;

function resultNotice(
  result: ManagedWorktreeTaskResult,
  operation: 'create' | 'delete',
  language: string
): ManagedWorktreeNotice {
  const copy = worktreeTaskCopy[language === 'zh' ? 'zh' : 'en'];
  if (result.ok) {
    return {
      type: 'success',
      message: operation === 'create' ? copy.createSuccess : copy.deleteSuccess,
    };
  }

  const detail = result.error && result.reason !== 'binding-not-ready' ? ` ${result.error}` : '';
  switch (result.reason) {
    case 'api-unavailable':
      return { type: 'error', message: copy.unavailable };
    case 'busy':
      return { type: 'warning', message: copy.busy };
    case 'create-failed':
      return { type: 'error', message: `${copy.createFailed}${detail}` };
    case 'persist-failed':
      return { type: 'error', message: `${copy.persistFailed}${detail}` };
    case 'finalize-failed':
      return { type: 'warning', message: `${copy.finalizeFailed}${detail}` };
    case 'cleanup-failed':
      return { type: 'error', message: `${copy.cleanupFailed}${detail}` };
    case 'invalid-session':
      return { type: 'error', message: copy.invalidSession };
    case 'reconcile-failed':
      return { type: 'error', message: `${copy.reconcileFailed}${detail}` };
    case 'project-missing':
      return { type: 'error', message: `${copy.createFailed}${detail}` };
    case 'claim-missing':
    case 'session-missing':
    case 'session-mismatch':
    case 'cleanup-receipt-missing':
    case 'binding-missing':
      return { type: 'error', message: copy.bindingMissing };
    case 'binding-not-ready':
      return {
        type: 'warning',
        message:
          result.error === 'dirty'
            ? copy.dirty
            : result.error === 'missing'
              ? copy.missing
              : result.error === 'orphaned'
                ? copy.orphaned
                : copy.removing,
      };
    case 'task-active':
      return { type: 'warning', message: copy.taskActive };
    case 'remove-failed':
    case 'removal-incomplete':
      return { type: 'error', message: `${copy.removeFailed}${detail}` };
    case 'delete-failed':
      return { type: 'error', message: `${copy.deleteFailed}${detail}` };
    case 'partial-cleanup':
      return { type: 'error', message: `${copy.partialCleanup}${detail}` };
    default:
      return {
        type: 'error',
        message: operation === 'create' ? copy.createFailed : copy.removeFailed,
      };
  }
}

export function useManagedWorktreeTasks(options: UseManagedWorktreeTasksOptions) {
  const {
    archivedSessions,
    createSession,
    deleteSession,
    language,
    onCreated,
    removeSessionLocally,
    sessions,
  } = options;
  const [pendingDeleteSession, setPendingDeleteSession] = useState<ChatSession | null>(null);
  const [notice, setNotice] = useState<ManagedWorktreeNotice | null>(null);
  const [creatingProjectIds, setCreatingProjectIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const inFlightProjectIdsRef = useRef(new Set<string>());
  const inFlightSessionIdsRef = useRef(new Set<string>());
  const recordCleanupSessionIdsRef = useRef(new Set<string>());

  // Oria 自有：oriaCore.worktree.* 双包键（无 Codex 对应键）
  const taskFallbacks = useMemo<ManagedWorktreeTaskFallbacks>(
    () => ({
      createFailed: tLang(language, 'oriaCore.worktree.errorCreateFailed'),
      createNoClaim: tLang(language, 'oriaCore.worktree.errorCreateNoClaim'),
      persistFailed: tLang(language, 'oriaCore.worktree.errorPersistFailed'),
      cleanupFailed: tLang(language, 'oriaCore.worktree.errorCleanupFailed'),
      finalizeFailed: tLang(language, 'oriaCore.worktree.errorFinalizeFailed'),
      deleteFailed: tLang(language, 'oriaCore.worktree.errorDeleteFailed'),
    }),
    [language]
  );

  useEffect(() => {
    const api = window.electronAPI?.worktree;
    if (!api) return;
    void api.reconcileTasks().catch(() => undefined);
  }, []);

  const createTaskInWorktree = useCallback(
    async (project: ProjectItem) => {
      if (inFlightProjectIdsRef.current.has(project.id)) {
        const result = { ok: false, reason: 'busy' } satisfies ManagedWorktreeTaskResult;
        setNotice(resultNotice(result, 'create', language));
        return result;
      }

      setCreatingProjectIds((current) => new Set([...current, project.id]));
      const result = await createManagedWorktreeTask({
        project,
        api: window.electronAPI?.worktree,
        createSession,
        operationId: generateId(),
        inFlightProjectIds: inFlightProjectIdsRef.current,
        fallbacks: taskFallbacks,
      });
      setCreatingProjectIds((current) => {
        const next = new Set(current);
        next.delete(project.id);
        return next;
      });
      setNotice(resultNotice(result, 'create', language));
      if (result.sessionId) onCreated?.(project, result.sessionId);
      return result;
    },
    [createSession, language, onCreated, taskFallbacks]
  );

  const requestDeleteSession = useCallback(
    (sessionId: string) => {
      const session = [...sessions, ...archivedSessions].find((item) => item.id === sessionId);
      if (!session?.worktreeBindingId) {
        void deleteSession(sessionId);
        return;
      }
      setPendingDeleteSession(session);
    },
    [archivedSessions, deleteSession, sessions]
  );

  const confirmDeleteSession = useCallback(async () => {
    const session = pendingDeleteSession;
    if (!session?.worktreeBindingId) return { ok: false, reason: 'invalid-session' } as const;
    if (inFlightSessionIdsRef.current.has(session.id)) {
      const result = { ok: false, reason: 'busy' } satisfies ManagedWorktreeTaskResult;
      setNotice(resultNotice(result, 'delete', language));
      return result;
    }

    const result = await deleteManagedWorktreeTask({
      session,
      api: window.electronAPI?.worktree,
      retryRecordCleanup: recordCleanupSessionIdsRef.current.has(session.id),
      inFlightSessionIds: inFlightSessionIdsRef.current,
      fallbacks: taskFallbacks,
    });
    if (result.ok) {
      recordCleanupSessionIdsRef.current.delete(session.id);
      removeSessionLocally(result.sessionId || session.id);
    } else if (result.reason === 'partial-cleanup' && result.worktreeRemoved) {
      recordCleanupSessionIdsRef.current.add(session.id);
    }
    setPendingDeleteSession(null);
    setNotice(resultNotice(result, 'delete', language));
    return result;
  }, [language, pendingDeleteSession, removeSessionLocally, taskFallbacks]);

  const copy = worktreeTaskCopy[language === 'zh' ? 'zh' : 'en'];
  return {
    createTaskInWorktree,
    requestDeleteSession,
    confirmDeleteSession,
    cancelDeleteSession: () => setPendingDeleteSession(null),
    pendingDeleteSession,
    deleteConfirmationMessage: pendingDeleteSession
      ? recordCleanupSessionIdsRef.current.has(pendingDeleteSession.id)
        ? copy.confirmRecordCleanup(pendingDeleteSession.title)
        : copy.confirmDelete(pendingDeleteSession.title)
      : '',
    isRecordOnlyDelete: Boolean(
      pendingDeleteSession && recordCleanupSessionIdsRef.current.has(pendingDeleteSession.id)
    ),
    isCreatingProject: (projectId: string) => creatingProjectIds.has(projectId),
    notice,
    dismissNotice: () => setNotice(null),
  };
}
