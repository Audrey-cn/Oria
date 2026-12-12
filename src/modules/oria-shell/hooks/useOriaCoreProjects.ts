import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ProjectItem, SidebarProjectRestoreTarget } from '../../../entities/session';
import { listOriaCoreProfileScopes } from '../model/oriaCoreProfileCatalog';
import {
  canonicalOriaCoreWorkspaceRoot,
  projectCachedOriaCoreLogicalProjects,
  projectOriaCoreLogicalProjects,
  resolveOriaCoreProjectBinding,
  type OriaCoreLogicalProject,
} from '../model/oriaCoreLogicalProjects';
import {
  orderOriaCoreLogicalProjectsByRecent,
  readOriaCoreRecentWorkspaces,
  recordOriaCoreRecentWorkspace,
} from '../model/oriaCoreRecentWorkspaces';
import {
  readOriaCoreSidebarBootstrap,
  writeOriaCoreSidebarProjects,
} from '../model/oriaCoreSidebarBootstrapCache';

export interface OriaCoreProjectRefView {
  id: string;
  path: string;
  profile: string | null;
  isAuto: boolean;
}

export interface OriaCoreProjectTerminalTarget {
  uiId: string;
  project: OriaCoreProjectRefView;
}

export type OriaCoreProjectsLoadState = 'loading' | 'ready' | 'error';

interface UseOriaCoreProjectsOptions {
  reportError(message: string | null): void;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isAbsoluteProjectRoot(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:\//.test(value) || value.startsWith('//');
}

export function oriaCoreProjectRef(project: ProjectItem): OriaCoreProjectRefView {
  return {
    id: project.oriaCoreProjectId ?? project.id,
    path: project.rootPath,
    profile: project.profile ?? null,
    isAuto: project.isAuto ?? false,
  };
}

export function oriaCoreProjectRefs(project: OriaCoreLogicalProject): OriaCoreProjectRefView[] {
  return project.bindings.map((binding) => ({
    id: binding.projectId,
    path: binding.rootPath,
    profile: binding.profile,
    isAuto: binding.isAuto,
  }));
}

function projectMutationRefs(project: ProjectItem): OriaCoreProjectRefView[] {
  return 'bindings' in project && Array.isArray(project.bindings)
    ? oriaCoreProjectRefs(project as OriaCoreLogicalProject)
    : [oriaCoreProjectRef(project)];
}

export function oriaCoreProjectTerminalWorkspace(target: OriaCoreProjectTerminalTarget) {
  return {
    key: `project:${target.uiId}`,
    cwd: target.project.path,
    terminalScope: { kind: 'project' as const, project: target.project },
  };
}

export function useOriaCoreProjects({ reportError }: UseOriaCoreProjectsOptions) {
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  const reportedErrorRef = useRef(false);
  const [projects, setProjects] = useState<OriaCoreLogicalProject[]>(() =>
    orderOriaCoreLogicalProjectsByRecent(
      projectCachedOriaCoreLogicalProjects(readOriaCoreSidebarBootstrap()?.projects ?? []),
      readOriaCoreRecentWorkspaces()
    )
  );
  const [selectedProjectId, setSelectedProjectId] = useState<string>();
  const [projectTerminalTarget, setProjectTerminalTarget] =
    useState<OriaCoreProjectTerminalTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<OriaCoreProjectsLoadState>('loading');
  const loadStateRef = useRef<OriaCoreProjectsLoadState>('loading');
  loadStateRef.current = loadState;
  const refreshVersionRef = useRef(0);
  const ensureVersionRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshVersionRef.current += 1;
      ensureVersionRef.current += 1;
    };
  }, []);

  const fail = useCallback((cause: unknown) => {
    const value = message(cause);
    setError(value);
    reportedErrorRef.current = true;
    reportErrorRef.current(value);
    return false;
  }, []);

  const clearError = useCallback(() => {
    setError(null);
    if (reportedErrorRef.current) {
      reportedErrorRef.current = false;
      reportErrorRef.current(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    const refreshVersion = refreshVersionRef.current + 1;
    refreshVersionRef.current = refreshVersion;
    if (mountedRef.current) setLoadState('loading');
    try {
      const api = window.electronAPI.oriaCore;
      const profiles = [
        ...new Set(
          (await listOriaCoreProfileScopes()).map((profile) =>
            profile === 'default' ? null : profile
          )
        ),
      ];
      // A large profile catalog must not fill the gateway queue ahead of the
      // conversation list. Retain the original binding order across batches.
      const listedByProfile: Awaited<ReturnType<typeof api.listProjects>>[] = [];
      for (let offset = 0; offset < profiles.length; offset += 4) {
        if (
          !mountedRef.current ||
          window.electronAPI.oriaCore !== api ||
          (offset > 0 && refreshVersionRef.current !== refreshVersion)
        )
          return null;
        const batch = await Promise.all(
          profiles.slice(offset, offset + 4).map((profile) => api.listProjects(profile))
        );
        listedByProfile.push(...batch);
      }
      if (
        !mountedRef.current ||
        window.electronAPI.oriaCore !== api ||
        refreshVersionRef.current !== refreshVersion
      )
        return null;
      const listed = [
        ...new Map(
          listedByProfile
            .flat()
            .map((project) => [
              `${project.profile ?? 'launch'}\0${project.id}\0${project.path}`,
              project,
            ])
        ).values(),
      ];
      const projected = orderOriaCoreLogicalProjectsByRecent(
        projectOriaCoreLogicalProjects(listed),
        readOriaCoreRecentWorkspaces()
      );
      writeOriaCoreSidebarProjects(projected);
      setProjects(projected);
      clearError();
      setLoadState('ready');
      return projected;
    } catch (cause) {
      if (!mountedRef.current || refreshVersionRef.current !== refreshVersion) return null;
      fail(cause);
      setLoadState('error');
      return null;
    }
  }, [clearError, fail]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onStatus = window.electronAPI?.oriaCore?.onStatus;
    if (typeof onStatus !== 'function') return;
    return onStatus((status) => {
      if (status?.state === 'ready' && loadStateRef.current !== 'ready') {
        void refresh();
      }
    });
  }, [refresh]);

  const recordWorkspaceSelection = useCallback(
    (project: OriaCoreLogicalProject, profile: string | null) => {
      const recent = recordOriaCoreRecentWorkspace({
        rootPath: project.rootPath,
        profile,
        logicalProjectId: project.bindings.length ? project.id : null,
      });
      setProjects((current) => orderOriaCoreLogicalProjectsByRecent(current, recent));
    },
    []
  );

  const addPath = useCallback(
    async (target?: SidebarProjectRestoreTarget): Promise<OriaCoreLogicalProject | null> => {
      const path = target?.rootPath ?? (await window.electronAPI.filesystem?.selectWorkspace());
      if (!path) return null;
      const profile = target?.profile ?? null;
      const canonicalRoot = canonicalOriaCoreWorkspaceRoot(path);
      if (!isAbsoluteProjectRoot(canonicalRoot)) return null;

      clearError();
      try {
        const acknowledged = await window.electronAPI.oriaCore.upsertProjectPath({ path, profile });
        if (
          acknowledged.profile !== profile ||
          canonicalOriaCoreWorkspaceRoot(acknowledged.path) !== canonicalRoot
        ) {
          throw new Error('Oria Core returned a mismatched project acknowledgement.');
        }
        const refreshed = await refresh();
        if (!refreshed) return null;
        const selected = refreshed.find(
          (project) => canonicalOriaCoreWorkspaceRoot(project.rootPath) === canonicalRoot
        );
        const binding = selected ? resolveOriaCoreProjectBinding(selected, profile) : null;
        if (!selected || !binding || binding.projectId !== acknowledged.id) {
          throw new Error('Oria Core project refresh did not include the acknowledged target.');
        }
        recordWorkspaceSelection(selected, profile);
        return selected;
      } catch (cause) {
        fail(cause);
        return null;
      }
    },
    [clearError, fail, recordWorkspaceSelection, refresh]
  );

  const mutateBindings = useCallback(
    async (
      project: ProjectItem,
      operationName: 'rename' | 'remove',
      operation: (ref: OriaCoreProjectRefView) => Promise<unknown>
    ) => {
      clearError();
      const refs = projectMutationRefs(project);
      const results = await Promise.allSettled(
        refs.map((ref) => Promise.resolve().then(() => operation(ref)))
      );
      const refreshed = await refresh();
      const failures = results.flatMap((result, index) =>
        result.status === 'rejected' ? [{ ref: refs[index]!, cause: result.reason }] : []
      );
      if (failures.length > 0) {
        const details = failures
          .map(
            ({ ref, cause }) => `${ref.id} (Profile ${ref.profile ?? 'launch'}): ${message(cause)}`
          )
          .join('; ');
        fail(`Failed to ${operationName} Oria Core project bindings: ${details}`);
        return false;
      }
      return refreshed !== null;
    },
    [clearError, fail, refresh]
  );

  const rename = useCallback(
    (project: ProjectItem, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return Promise.resolve(false);
      return mutateBindings(project, 'rename', (ref) =>
        window.electronAPI.oriaCore.renameProject({ ...ref, name: trimmed })
      );
    },
    [mutateBindings]
  );

  const remove = useCallback(
    async (project: ProjectItem) => {
      const removed = await mutateBindings(project, 'remove', (ref) =>
        window.electronAPI.oriaCore.removeProject(ref)
      );
      if (removed) {
        setSelectedProjectId((current) => (current === project.id ? undefined : current));
        setProjectTerminalTarget((current) => (current?.uiId === project.id ? null : current));
      }
      return removed;
    },
    [mutateBindings]
  );

  const openFolder = useCallback(
    async (project: ProjectItem) => {
      clearError();
      try {
        const result = await window.electronAPI.oriaCore.openProjectFolder(
          oriaCoreProjectRef(project)
        );
        if (!result.ok) return fail(result.error || 'Failed to open project folder.');
        clearError();
        return true;
      } catch (cause) {
        return fail(cause);
      }
    },
    [clearError, fail]
  );

  const selectProject = useCallback((project: ProjectItem | null) => {
    setSelectedProjectId(project?.id);
    if (!project) setProjectTerminalTarget(null);
  }, []);

  const openTerminal = useCallback((project: ProjectItem) => {
    const ref = oriaCoreProjectRef(project);
    setSelectedProjectId(project.id);
    setProjectTerminalTarget({ uiId: project.id, project: ref });
  }, []);

  const ensureProjectForProfile = useCallback(
    async (
      project:
        | Pick<OriaCoreLogicalProject, 'name' | 'rootPath' | 'bindings'>
        | Pick<ProjectItem, 'name' | 'rootPath' | 'profile' | 'oriaCoreProjectId'>,
      profile: string | null
    ): Promise<{
      projectId: string;
      cwd: string;
      profile: string | null;
      isAuto: boolean;
      created: boolean;
    } | null> => {
      const ensureVersion = ensureVersionRef.current + 1;
      ensureVersionRef.current = ensureVersion;
      const canonicalRoot = canonicalOriaCoreWorkspaceRoot(project.rootPath);
      clearError();
      const exact = 'bindings' in project ? resolveOriaCoreProjectBinding(project, profile) : null;
      if (exact) {
        return {
          projectId: exact.projectId,
          cwd: exact.rootPath,
          profile,
          isAuto: exact.isAuto,
          created: false,
        };
      }
      try {
        const liveProjects = await window.electronAPI.oriaCore.listProjects(profile);
        if (!mountedRef.current || ensureVersionRef.current !== ensureVersion) return null;
        const live = liveProjects.find(
          (candidate) =>
            (candidate.profile ?? null) === profile &&
            canonicalOriaCoreWorkspaceRoot(candidate.path) === canonicalRoot
        );
        if (live) {
          return {
            projectId: live.id,
            cwd: live.path,
            profile,
            isAuto: live.isAuto,
            created: false,
          };
        }

        const acknowledged = await window.electronAPI.oriaCore.upsertProjectPath({
          path: project.rootPath,
          name: project.name,
          profile,
        });
        if (!mountedRef.current || ensureVersionRef.current !== ensureVersion) return null;
        if (
          acknowledged.profile !== profile ||
          canonicalOriaCoreWorkspaceRoot(acknowledged.path) !== canonicalRoot
        ) {
          throw new Error('Oria Core returned a mismatched project acknowledgement.');
        }
        const refreshed = await refresh();
        if (!refreshed || !mountedRef.current || ensureVersionRef.current !== ensureVersion) {
          return null;
        }
        const verifiedProject = refreshed.find(
          (candidate) => canonicalOriaCoreWorkspaceRoot(candidate.rootPath) === canonicalRoot
        );
        const verified = verifiedProject
          ? resolveOriaCoreProjectBinding(verifiedProject, profile)
          : null;
        if (!verified || verified.projectId !== acknowledged.id) {
          throw new Error('Oria Core project refresh did not include the acknowledged target.');
        }
        return {
          projectId: verified.projectId,
          cwd: verified.rootPath,
          profile,
          isAuto: verified.isAuto,
          created: true,
        };
      } catch (cause) {
        if (!mountedRef.current || ensureVersionRef.current !== ensureVersion) return null;
        fail(cause);
        return null;
      }
    },
    [clearError, fail, refresh]
  );

  const discardProjectBinding = useCallback(
    async (binding: {
      projectId: string;
      cwd: string;
      profile: string | null;
      isAuto: boolean;
    }): Promise<boolean> => {
      clearError();
      try {
        await window.electronAPI.oriaCore.removeProject({
          id: binding.projectId,
          path: binding.cwd,
          profile: binding.profile,
          isAuto: binding.isAuto,
        });
        return (await refresh()) !== null;
      } catch (cause) {
        return fail(cause);
      }
    },
    [clearError, fail, refresh]
  );

  return useMemo(
    () => ({
      projects,
      refresh,
      addPath,
      recordWorkspaceSelection,
      oriaCoreProjectRefs,
      rename,
      remove,
      openFolder,
      openTerminal,
      ensureProjectForProfile,
      discardProjectBinding,
      selectedProjectId,
      selectProject,
      projectTerminalTarget,
      clearProjectTerminalTarget: () => setProjectTerminalTarget(null),
      loadState,
      error,
    }),
    [
      addPath,
      error,
      loadState,
      openFolder,
      openTerminal,
      ensureProjectForProfile,
      discardProjectBinding,
      projectTerminalTarget,
      projects,
      refresh,
      recordWorkspaceSelection,
      remove,
      rename,
      selectProject,
      selectedProjectId,
    ]
  );
}
