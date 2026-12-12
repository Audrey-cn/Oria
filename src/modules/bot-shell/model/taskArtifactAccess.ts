import { previewKindForPath } from '../../../shared/lib/artifactPreviewKind';
import type { BotBackendMode } from '../../../../electron/modules/bot-task-ledger/types';

/** Why an inbox delivery artifact may not be opened through the current session. */
export type TaskArtifactAccessIssue =
  'no-session' | 'session-mismatch' | 'no-workspace' | 'unsafe-artifact' | 'not-absolute';

export type TaskArtifactAccess =
  | { state: 'ready'; path: string; sessionId?: string }
  | { state: 'blocked'; issue: TaskArtifactAccessIssue; original: string };

/** Backends whose artifacts the native preview path can resolve inside the session. */
const PREVIEWABLE_BACKENDS: ReadonlySet<BotBackendMode> = new Set([
  'oriaCore',
  'codex-cli',
  'claude-code',
]);

function isPlainLocalPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  // Any scheme (file:, http:, mailto:, custom protocol) or embedded URL is
  // never treated as a local artifact.
  if (!/^[a-z]:[\\/]/i.test(trimmed) && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  if (trimmed.includes('://')) return false;
  if (/[<>"]/.test(trimmed)) return false;
  return true;
}

/**
 * Binds a delivered artifact to the task's own session and workspace. Only a
 * trusted original session (the one the task was admitted into, opened by an
 * inbox card) may authorize a read; anything unknown is refused rather
 * than silently falling back to the currently open conversation.
 */
export function classifyTaskArtifactAccess(
  task: { sessionId?: string; cwd?: string; backend: BotBackendMode },
  artifact: string,
  context?: { sessionId?: string; workspace?: string | null }
): TaskArtifactAccess {
  const original = artifact;
  if (!isPlainLocalPath(artifact)) return { state: 'blocked', issue: 'unsafe-artifact', original };
  const path = artifact.trim();
  // Absolute paths only: app:open-file-path fails closed for relative paths,
  // and resolving them against the current window workspace would be a guess.
  if (!path.startsWith('/') && !/^[a-z]:[\\/]/i.test(path)) {
    return { state: 'blocked', issue: 'not-absolute', original };
  }
  if (previewKindForPath(path) === 'unsupported' || !PREVIEWABLE_BACKENDS.has(task.backend)) {
    return { state: 'blocked', issue: 'unsafe-artifact', original };
  }
  const taskSession = task.sessionId?.trim();
  if (!taskSession) return { state: 'blocked', issue: 'no-session', original };
  // A session id alone is not enough: the preview IPC resolves the path under
  // the session's bound workspace, so a task without a project directory can
  // never be proven to own an arbitrary file path.
  if (!task.cwd?.trim()) return { state: 'blocked', issue: 'no-workspace', original };
  if (context?.sessionId && context.sessionId !== taskSession) {
    return { state: 'blocked', issue: 'session-mismatch', original };
  }
  return { state: 'ready', path, sessionId: taskSession };
}

export function taskArtifactAccessReason(
  issue: TaskArtifactAccessIssue,
  language: 'zh' | 'en'
): string {
  const zh: Record<TaskArtifactAccessIssue, string> = {
    'no-session': '任务未记录原会话，无法确认文件权属；请回到该任务所在的 Bot 会话重新定位',
    'session-mismatch': '任务原会话与当前会话不一致，已拦截；请回到原会话重新定位',
    'no-workspace': '任务没有绑定项目目录，无法授权读取此文件；请回到原会话重新定位',
    'unsafe-artifact': '这个链接、文件类型或来源无法预览。请回到原会话查看。',
    'not-absolute': '产物不是绝对路径，无法确认权属；请回到原会话重新定位',
  };
  const en: Record<TaskArtifactAccessIssue, string> = {
    'no-session':
      'This task has no recorded session, so ownership cannot be proven. Go back to the Bot conversation that ran it to relocate the file.',
    'session-mismatch':
      'The task’s original session differs from the open one. Go back to the original conversation to relocate the file.',
    'no-workspace':
      'This task is not bound to a project directory, so the file cannot be authorized. Go back to the original conversation to relocate it.',
    'unsafe-artifact':
      'The artifact is a link or comes from an unsupported backend, so it was blocked. Open the original conversation to inspect it.',
    'not-absolute':
      'The artifact is not an absolute path, so its ownership cannot be proven. Open the original conversation to relocate it.',
  };
  return (language === 'zh' ? zh : en)[issue];
}
