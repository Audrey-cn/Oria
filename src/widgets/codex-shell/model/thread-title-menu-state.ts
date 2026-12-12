// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// ⋯ 菜单「移至项目/从项目移除」状态解析（Codex thread-overflow-menu move 钩子 oe 镜像）。
// 门控与侧栏删除路径同源：canReassignSessionWorkspace(taskStatus) + canAssignSessionToProject/Recent，
// 不新造语义；会话项目 = 线程自身 project（Codex：非侧栏选中项）。
// 勘误批：会话侧 projectId 为复合 id（`oria-core-project:{profile}:{encodedId}`，projectOriaCoreProductSessions
// 构造），归属匹配必须经 sessionOwnedByProject 的复合比对（与 sidebar-partitions 同判据）——
// 旧实现直比 raw/logical id 永不相等 → 两项菜单项在 Hermes 会话上全部隐身。
import type { ChatSession, ProjectItem } from '../../../entities/session';
import {
  canAssignSessionToProject,
  canAssignSessionToRecent,
  canReassignSessionWorkspace,
  sessionOwnedByProject,
} from './session-project-move';
import type { TaskStatus } from './sidebar-types';

export interface ThreadTitleMoveMenuState<TProject extends ProjectItem> {
  /** 线程所属项目（复合 id 逐绑定 / legacy raw 均经 sessionOwnedByProject 匹配） */
  sessionProject: TProject | undefined;
  /** 「移至项目 ▸」子项候选（已排除线程当前项目、非 drop target） */
  moveCandidates: TProject[];
  /** 「从 {projectName} 中移除」可用性（线程当前位于项目中且可重指派） */
  canRemoveFromProject: boolean;
}

export function resolveThreadTitleMoveMenuState<TProject extends ProjectItem>(
  session: ChatSession | undefined,
  projects: TProject[],
  taskStatusBySessionId: Record<string, TaskStatus> | undefined
): ThreadTitleMoveMenuState<TProject> {
  const sessionProject = session
    ? projects.find((project) => sessionOwnedByProject(session, project))
    : undefined;

  const moveEligible = Boolean(
    session && canReassignSessionWorkspace(session, taskStatusBySessionId?.[session.id] ?? 'idle')
  );

  return {
    sessionProject,
    moveCandidates:
      moveEligible && session
        ? projects.filter((project) => canAssignSessionToProject(session, project))
        : [],
    // 移除项 label 需要项目名：无 sessionProject（项目已不存在）时不可渲染 → 一并 false
    canRemoveFromProject: Boolean(
      sessionProject && moveEligible && session && canAssignSessionToRecent(session)
    ),
  };
}
