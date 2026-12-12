import type { ProjectItem } from '../../../entities/session';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import type { OriaCoreProjectView } from './types';

export interface OriaCoreLogicalProjectBinding {
  projectId: string;
  profile: string | null;
  rootPath: string;
  name: string;
  isAuto: boolean;
  lastActive: string | null;
}

export interface OriaCoreLogicalProject extends ProjectItem {
  logicalRootKey: string;
  bindings: readonly OriaCoreLogicalProjectBinding[];
}

interface ProjectBindingSource extends OriaCoreLogicalProjectBinding {
  logicalRoot: string;
}

export { canonicalWorkspaceRoot as canonicalOriaCoreWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';

export function oriaCoreLogicalProjectKey(rootPath: string, hostId = 'local'): string {
  return `${hostId}\0${canonicalWorkspaceRoot(rootPath)}`;
}

function activityTimestamp(value: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
}

function displayBinding(bindings: readonly ProjectBindingSource[]): ProjectBindingSource {
  return bindings.reduce((current, candidate) => {
    const currentActivity = activityTimestamp(current.lastActive);
    const candidateActivity = activityTimestamp(candidate.lastActive);
    if (candidateActivity > currentActivity) return candidate;
    if (candidateActivity === currentActivity && current.isAuto && !candidate.isAuto)
      return candidate;
    return current;
  });
}

function projectDate(value: string | null): Date {
  const timestamp = activityTimestamp(value);
  return new Date(timestamp === Number.NEGATIVE_INFINITY ? 0 : timestamp);
}

function logicalProject(
  logicalRootKey: string,
  sources: readonly ProjectBindingSource[]
): OriaCoreLogicalProject {
  const representative = displayBinding(sources);
  const bindings = [...sources]
    .sort((left, right) => {
      const leftProfile = left.profile ?? '';
      const rightProfile = right.profile ?? '';
      if (leftProfile !== rightProfile) return leftProfile < rightProfile ? -1 : 1;
      if (left.projectId === right.projectId) return 0;
      return left.projectId < right.projectId ? -1 : 1;
    })
    .map(({ logicalRoot: _logicalRoot, ...binding }) => binding);
  const updatedAt = projectDate(representative.lastActive);

  return {
    id: `oria-core-logical-project:${encodeURIComponent(logicalRootKey)}`,
    oriaCoreProjectId: representative.projectId,
    logicalRootKey,
    rootPath: representative.logicalRoot,
    name: representative.name,
    profile: representative.profile,
    isAuto: representative.isAuto,
    description: '',
    createdAt: updatedAt,
    updatedAt,
    ...(representative.lastActive ? { lastOpenedAt: updatedAt } : {}),
    bindings,
  };
}

function aggregateProjectBindings(
  bindings: readonly ProjectBindingSource[],
  hostId: string
): OriaCoreLogicalProject[] {
  const groups = new Map<string, ProjectBindingSource[]>();
  for (const binding of bindings) {
    const key = oriaCoreLogicalProjectKey(binding.rootPath, hostId);
    groups.set(key, [...(groups.get(key) ?? []), binding]);
  }
  return [...groups.entries()].map(([logicalRootKey, sources]) =>
    logicalProject(logicalRootKey, sources)
  );
}

export function projectOriaCoreLogicalProjects(
  projects: readonly OriaCoreProjectView[],
  hostId = 'local'
): OriaCoreLogicalProject[] {
  return aggregateProjectBindings(
    projects.map((project) => ({
      projectId: project.id,
      profile: project.profile,
      rootPath: project.path,
      logicalRoot: canonicalWorkspaceRoot(project.path),
      name: project.name,
      isAuto: project.isAuto,
      lastActive: project.lastActive,
    })),
    hostId
  );
}

function cachedProjectLastActive(project: ProjectItem): string | null {
  const date = project.lastOpenedAt ?? project.updatedAt;
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function projectCachedOriaCoreLogicalProjects(
  projects: readonly ProjectItem[],
  hostId = 'local'
): OriaCoreLogicalProject[] {
  return aggregateProjectBindings(
    projects.map((project) => ({
      projectId: project.oriaCoreProjectId ?? project.id,
      profile: project.profile ?? null,
      rootPath: project.rootPath,
      logicalRoot: canonicalWorkspaceRoot(project.rootPath),
      name: project.name,
      isAuto: project.isAuto ?? false,
      lastActive: cachedProjectLastActive(project),
    })),
    hostId
  );
}

export function resolveOriaCoreProjectBinding(
  project: Pick<OriaCoreLogicalProject, 'bindings' | 'rootPath'>,
  profile: string | null
): OriaCoreLogicalProjectBinding | null {
  return project.bindings.find((binding) => binding.profile === profile) ?? null;
}

export function prepareOriaCoreProjectDraft(
  path: string,
  profile: string | null = null
): OriaCoreLogicalProject | null {
  const canonicalRoot = canonicalWorkspaceRoot(path);
  if (!canonicalRoot.startsWith('/') && !/^[A-Za-z]:\//.test(canonicalRoot)) return null;
  const logicalRootKey = oriaCoreLogicalProjectKey(canonicalRoot);
  const name = canonicalRoot.split('/').filter(Boolean).at(-1) ?? canonicalRoot;
  const now = new Date();

  return {
    id: `oria-core-draft-project:${encodeURIComponent(logicalRootKey)}`,
    logicalRootKey,
    rootPath: canonicalRoot,
    name,
    profile,
    isAuto: false,
    description: '',
    createdAt: now,
    updatedAt: now,
    bindings: [],
  };
}
