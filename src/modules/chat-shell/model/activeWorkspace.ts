import type { ChatSession, ProjectItem } from '../../../entities/session';

export interface ActiveWorkspaceProjection {
  sessionId: string;
  projectId?: string;
  workspaceRoot?: string;
  worktreeBindingId?: string;
  project?: ProjectItem;
}

function workspaceName(rootPath: string): string {
  return rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath;
}

/**
 * Projects remain the sidebar/repository identity. The open root is a property
 * of the active conversation and may point at a managed worktree for that same
 * project.
 */
export function resolveActiveWorkspace({
  session,
  selectedProject,
}: {
  session: ChatSession;
  selectedProject?: ProjectItem;
}): ActiveWorkspaceProjection {
  if (session.workspaceKind === 'projectless') {
    return { sessionId: session.id };
  }

  const matchingProject =
    selectedProject && (!session.projectId || selectedProject.id === session.projectId)
      ? selectedProject
      : undefined;
  const workspaceRoot = session.workspaceRoot?.trim() || matchingProject?.rootPath;
  const projectId = session.projectId ?? matchingProject?.id;
  if (!workspaceRoot) {
    return {
      sessionId: session.id,
      ...(projectId ? { projectId } : {}),
      ...(session.worktreeBindingId ? { worktreeBindingId: session.worktreeBindingId } : {}),
    };
  }

  const now = session.updatedAt;
  const project: ProjectItem = matchingProject
    ? { ...matchingProject, rootPath: workspaceRoot }
    : {
        id: projectId ?? `workspace:${session.id}`,
        name: workspaceName(workspaceRoot),
        rootPath: workspaceRoot,
        description: '',
        createdAt: now,
        updatedAt: now,
      };

  return {
    sessionId: session.id,
    projectId,
    workspaceRoot,
    ...(session.worktreeBindingId ? { worktreeBindingId: session.worktreeBindingId } : {}),
    project,
  };
}
