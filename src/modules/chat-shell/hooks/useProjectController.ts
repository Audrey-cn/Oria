import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ChatSession,
  ProjectItem,
  SidebarProjectRestoreTarget,
} from '../../../entities/session';
import { generateId } from '../../../shared/utils';
import { useDatabase } from '../../../hooks/useDatabase';
import { ACTIVE_PROJECT_ID_KEY } from '../components/ChatShell.utils';

type DatabaseController = ReturnType<typeof useDatabase>;

interface ProjectSessionAssignment {
  projectId?: string;
  workspaceRoot?: string;
  workspaceKind?: 'project' | 'projectless';
}

interface UseProjectControllerOptions {
  db: DatabaseController;
  sessions: ChatSession[];
  createSession: (workspace?: ProjectSessionAssignment) => Promise<unknown> | unknown;
  onSessionChange: (sessionId: string) => void;
  onProjectCreated?: (project: ProjectItem) => void;
}

export function useProjectController({
  db,
  sessions,
  createSession,
  onSessionChange,
  onProjectCreated,
}: UseProjectControllerOptions) {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');

  const selectedProject = useMemo(
    () => projects.find((item) => item.id === selectedProjectId),
    [projects, selectedProjectId]
  );

  const refreshProjects = useCallback(async () => {
    const items = await db.getProjects();
    setProjects(items);
    return items;
  }, [db]);

  useEffect(() => {
    let disposed = false;

    const loadProjects = async () => {
      const items = await db.getProjects();
      const storedProjectId = localStorage.getItem(ACTIVE_PROJECT_ID_KEY);
      if (disposed) return;

      setProjects(items);
      setSelectedProjectId((current) => {
        if (current && items.some((item) => item.id === current)) return current;
        if (storedProjectId && items.some((item) => item.id === storedProjectId)) {
          return storedProjectId;
        }
        return '';
      });
    };

    void loadProjects();

    return () => {
      disposed = true;
    };
  }, [db]);

  useEffect(() => {
    if (selectedProjectId) {
      localStorage.setItem(ACTIVE_PROJECT_ID_KEY, selectedProjectId);
      return;
    }
    localStorage.removeItem(ACTIVE_PROJECT_ID_KEY);
  }, [selectedProjectId]);

  const selectProjectForSession = useCallback(
    (sessionId: string) => {
      const session = sessions.find((item) => item.id === sessionId);
      const projectStillExists = Boolean(
        session?.projectId && projects.some((project) => project.id === session.projectId)
      );
      setSelectedProjectId(
        session?.workspaceKind === 'project' && projectStillExists ? (session.projectId ?? '') : ''
      );
    },
    [projects, sessions]
  );

  const createProjectAtPath = useCallback(
    async (selectedPath: string, createConversation: boolean) => {
      const projectName = selectedPath.split(/[\\/]/).filter(Boolean).pop() || 'Workspace';

      const created = await db.createProject({
        id: generateId(),
        name: projectName,
        rootPath: selectedPath,
        description: 'Workspace folder',
      });

      if (!created) return;

      await refreshProjects();
      setSelectedProjectId(created.id);
      if (createConversation) {
        await createSession({
          projectId: created.id,
          workspaceRoot: created.rootPath,
          workspaceKind: 'project',
        });
      }
      onProjectCreated?.(created);
    },
    [createSession, db, onProjectCreated, refreshProjects]
  );

  const handleCreateProject = useCallback(
    async (target?: SidebarProjectRestoreTarget) => {
      if (target) {
        await createProjectAtPath(target.rootPath, false);
        return;
      }
      const selectWorkspace = window.electronAPI?.filesystem?.selectWorkspace;
      if (!selectWorkspace) return;
      const selectedPath = await selectWorkspace();
      if (!selectedPath) return;
      await createProjectAtPath(selectedPath, true);
    },
    [createProjectAtPath]
  );

  const handleSelectProject = useCallback(
    async (project: ProjectItem) => {
      await db.touchProject(project.id);
      await refreshProjects();
      setSelectedProjectId(project.id);
      const projectSession = [...sessions]
        .filter(
          (session) => session.workspaceKind === 'project' && session.projectId === project.id
        )
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
      if (projectSession) {
        onSessionChange(projectSession.id);
      } else {
        await createSession({
          projectId: project.id,
          workspaceRoot: project.rootPath,
          workspaceKind: 'project',
        });
      }
    },
    [createSession, db, onSessionChange, refreshProjects, sessions]
  );

  const handleDeleteProject = useCallback(
    async (project: ProjectItem) => {
      await db.deleteProject(project.id);
      const items = await db.getProjects();
      setProjects(items);
      setSelectedProjectId((current) => (current === project.id ? '' : current));
    },
    [db]
  );

  const handleCreateProjectSession = useCallback(
    async (project: ProjectItem) => {
      await db.touchProject(project.id);
      await refreshProjects();
      setSelectedProjectId(project.id);
      await createSession({
        projectId: project.id,
        workspaceRoot: project.rootPath,
        workspaceKind: 'project',
      });
    },
    [createSession, db, refreshProjects]
  );

  return {
    projects,
    selectedProject,
    selectedProjectId,
    setSelectedProjectId,
    refreshProjects,
    selectProjectForSession,
    handleCreateProject,
    handleSelectProject,
    handleDeleteProject,
    handleCreateProjectSession,
  };
}
