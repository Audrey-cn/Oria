import type { ProjectItem } from '../../../entities/session';
import {
  canonicalOriaCoreWorkspaceRoot,
  oriaCoreLogicalProjectKey,
  type OriaCoreLogicalProject,
  type OriaCoreLogicalProjectBinding,
} from './oriaCoreLogicalProjects';
import type { OriaCoreProfileCatalogEntry, OriaCoreSessionView } from './types';

export interface OriaCoreComposerWorkspaceOption {
  key: string;
  projectId: string;
  name: string;
  path: string;
  profile: string | null;
  durableFallback?: boolean;
}

export interface OriaCoreComposerAgentOption {
  profile: string | null;
  name: string;
  profileId: string;
  showProfileId: boolean;
}

function pathName(path: string): string {
  const canonical = canonicalOriaCoreWorkspaceRoot(path);
  return canonical.split('/').filter(Boolean).at(-1) ?? canonical;
}

export function oriaCoreComposerWorkspaceKey(
  project: Pick<OriaCoreLogicalProject, 'logicalRootKey'> | Pick<ProjectItem, 'rootPath'>
): string {
  return 'logicalRootKey' in project
    ? project.logicalRootKey
    : oriaCoreLogicalProjectKey(project.rootPath);
}

export function projectOriaCoreComposerWorkspaces(
  projects: readonly (ProjectItem | OriaCoreLogicalProject)[]
): OriaCoreComposerWorkspaceOption[] {
  const workspaces = new Map<string, OriaCoreComposerWorkspaceOption>();
  for (const project of projects) {
    const key = oriaCoreComposerWorkspaceKey(project);
    if (!workspaces.has(key)) {
      workspaces.set(key, {
        key,
        projectId: project.oriaCoreProjectId ?? project.id,
        name: project.name,
        path: canonicalOriaCoreWorkspaceRoot(project.rootPath),
        profile: project.profile ?? null,
      });
    }
  }
  return [...workspaces.values()];
}

export function projectOriaCoreComposerAgents(
  profiles: readonly Pick<OriaCoreProfileCatalogEntry, 'name' | 'profile'>[],
  defaultName: string
): OriaCoreComposerAgentOption[] {
  const catalog = profiles.some((profile) => profile.profile === null)
    ? profiles
    : [{ name: defaultName, profile: null }, ...profiles];
  const localized = catalog.map((profile) => ({
    profile: profile.profile,
    name: profile.profile === null ? defaultName : profile.name,
    profileId: profile.profile ?? 'default',
  }));
  const nameCounts = new Map<string, number>();
  for (const profile of localized) {
    const key = profile.name.trim().toLocaleLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  return localized.map((profile) => ({
    ...profile,
    showProfileId: (nameCounts.get(profile.name.trim().toLocaleLowerCase()) ?? 0) > 1,
  }));
}

function sessionWorkspace(
  session: OriaCoreSessionView,
  projects: readonly (ProjectItem | OriaCoreLogicalProject)[]
): OriaCoreComposerWorkspaceOption | null {
  if (session.workspaceKind === 'projectless') return null;
  const path = session.cwd ?? '';
  let project: ProjectItem | OriaCoreLogicalProject | undefined;
  let binding: OriaCoreLogicalProjectBinding | undefined;
  for (const candidate of projects) {
    if ('bindings' in candidate) {
      const exact = candidate.bindings.find(
        (candidateBinding) =>
          candidateBinding.profile === session.profile &&
          candidateBinding.projectId === session.projectId
      );
      if (exact) {
        project = candidate;
        binding = exact;
        break;
      }
      continue;
    }
    if (
      (candidate.oriaCoreProjectId ?? candidate.id) === session.projectId &&
      (candidate.profile ?? null) === session.profile
    ) {
      project = candidate;
      break;
    }
  }
  if (!project && session.projectId == null) {
    project = projects.find(
      (candidate) =>
        canonicalOriaCoreWorkspaceRoot(candidate.rootPath) === canonicalOriaCoreWorkspaceRoot(path)
    );
    if (project && 'bindings' in project) {
      binding = project.bindings.find(
        (candidateBinding) => candidateBinding.profile === session.profile
      );
    }
  }
  if (project) {
    return {
      key: oriaCoreComposerWorkspaceKey(project),
      projectId: binding?.projectId ?? project.oriaCoreProjectId ?? project.id,
      name: binding?.name ?? project.name,
      path: canonicalOriaCoreWorkspaceRoot(project.rootPath),
      profile: binding?.profile ?? project.profile ?? null,
    };
  }
  return {
    key: oriaCoreLogicalProjectKey(path),
    projectId: session.projectId ?? '',
    name: pathName(path),
    path,
    profile: session.profile,
    durableFallback: true,
  };
}

export function resolveOriaCoreComposerIdentity({
  session,
  projects = [],
  hasCommittedMessages: _hasCommittedMessages,
  hasHandoffContext: _hasHandoffContext,
  selectedWorkspace,
  selectedProfile,
}: {
  session: OriaCoreSessionView | null;
  projects?: readonly (ProjectItem | OriaCoreLogicalProject)[];
  hasCommittedMessages: boolean;
  hasHandoffContext: boolean;
  selectedWorkspace: ProjectItem | OriaCoreLogicalProject | null | undefined;
  selectedProfile: string | null | undefined;
}): {
  editable: boolean;
  workspace: OriaCoreComposerWorkspaceOption | null;
  profile: string | null;
} {
  const editable = session === null;
  const persistedWorkspace = session ? sessionWorkspace(session, projects) : null;
  const workspace =
    editable && selectedWorkspace !== undefined
      ? selectedWorkspace === null
        ? null
        : projectOriaCoreComposerWorkspaces([selectedWorkspace])[0]
      : persistedWorkspace;
  return {
    editable,
    workspace,
    profile:
      editable && selectedProfile !== undefined ? selectedProfile : (session?.profile ?? null),
  };
}
