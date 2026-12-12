import type { ChatSession, ProjectItem } from '../../../entities/session';
import type { TaskStatus } from './sidebar-types';

export const SESSION_PROJECT_DRAG_TYPE = 'application/x-new-cc-session';

/**
 * Oria Core 复合项目标识（与 projectOriaCoreProductSessions 构造的会话侧 id 同式；
 * `oria-core-project:{profile ?? 'launch'}:{encodeURIComponent(projectId)}`）。
 * 会话归属判断必须以该形式比对——raw id / logical key 均与复合 id 永不相等，
 * 曾导致 ⋯ 菜单「移至项目/从项目移除」与侧栏拖放的自项目排除全部失效（勘误批）。
 */
function wrappedOriaCoreProjectId(profile: string | null, projectId: string): string {
  return `oria-core-project:${profile ?? 'launch'}:${encodeURIComponent(projectId)}`;
}

function projectOriaCoreBindings(
  project: ProjectItem
): readonly { profile: string | null; projectId: string }[] | null {
  const bindings = (
    project as { bindings?: readonly { profile: string | null; projectId: string }[] }
  ).bindings;
  return Array.isArray(bindings) ? bindings : null;
}

/**
 * 会话是否归属于项目（与 sidebar-partitions resolvePersistedProject 同判据）：
 * hermes 逻辑项目按复合 id 逐绑定匹配（profile 编码在复合 id 内）；
 * 无 bindings 的 legacy 项目按 raw id / oriaCoreProjectId 相等。
 */
export function sessionOwnedByProject(session: ChatSession, project: ProjectItem): boolean {
  if (!session.projectId) return false;
  const bindings = projectOriaCoreBindings(project);
  if (bindings && bindings.length > 0) {
    return bindings.some(
      (binding) =>
        wrappedOriaCoreProjectId(binding.profile, binding.projectId) === session.projectId
    );
  }
  return project.id === session.projectId || project.oriaCoreProjectId === session.projectId;
}

export function canReassignSessionWorkspace(session: ChatSession, taskStatus: TaskStatus): boolean {
  return (
    (session.workspaceKind === 'projectless' || session.workspaceKind === 'project') &&
    !session.pinned &&
    session.kind !== 'subagent' &&
    !session.id.startsWith('subagent-') &&
    !session.worktreeBindingId &&
    (taskStatus === 'idle' || taskStatus === 'completed' || taskStatus === 'failed')
  );
}

export function isSessionProjectDropTarget(
  project: ProjectItem | undefined
): project is ProjectItem {
  return Boolean(project?.id && project.rootPath.trim());
}

export function canAssignSessionToProject(session: ChatSession, project: ProjectItem): boolean {
  // 排除会话当前归属项目（Codex 移至项目候选语义：`i.projectId === d` 跳过当前项目）
  return isSessionProjectDropTarget(project) && !sessionOwnedByProject(session, project);
}

export function canAssignSessionToRecent(session: ChatSession): boolean {
  return session.workspaceKind === 'project';
}
