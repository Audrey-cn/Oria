import type { WelcomePromptWorkspace } from '../../../features/usage-tracking';
import {
  canonicalOriaCoreWorkspaceRoot,
  prepareOriaCoreProjectDraft,
  type OriaCoreLogicalProject,
} from './oriaCoreLogicalProjects';

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mentionsName(text: string, name: string) {
  if (!name.trim()) return false;
  const word = /\p{Script=Han}/u.test(name)
    ? '[\\p{Script=Latin}\\p{N}_]'
    : '[\\p{Script=Latin}\\p{N}_-]';
  return new RegExp(`(?<!${word})${escapePattern(name.trim())}(?!${word})`, 'iu').test(text);
}

export function resolveWelcomePromptProject(
  projects: readonly OriaCoreLogicalProject[],
  prompt: string,
  target?: WelcomePromptWorkspace,
  profile?: string | null
): OriaCoreLogicalProject | undefined {
  const names = (project: OriaCoreLogicalProject) => [
    project.name,
    ...project.bindings.map(({ name }) => name),
  ];
  const paths = (project: OriaCoreLogicalProject) => [
    project.rootPath,
    ...project.bindings.map(({ rootPath }) => rootPath),
  ];
  const unique = (matches: OriaCoreLogicalProject[]) =>
    matches.length === 1 ? matches[0] : undefined;

  const id = target?.projectId?.trim();
  const path = target?.workspacePath?.trim();
  const name = target?.workspaceName?.trim().toLowerCase();
  if (id) {
    const matches = projects.filter(
      (project) =>
        project.id === id ||
        project.oriaCoreProjectId === id ||
        project.bindings.some(({ projectId }) => projectId === id)
    );
    if (matches.length === 1) return matches[0];
  }
  if (path) {
    const canonical = canonicalOriaCoreWorkspaceRoot(path);
    const matches = projects.filter((project) =>
      paths(project).some((root) => canonicalOriaCoreWorkspaceRoot(root) === canonical)
    );
    return matches.length
      ? unique(matches)
      : (prepareOriaCoreProjectDraft(path, profile) ?? undefined);
  }
  if (name) {
    const matches = projects.filter((project) =>
      names(project).some((alias) => alias.trim().toLowerCase() === name)
    );
    if (matches.length === 1) return matches[0];
  }
  const text = [prompt, target?.title, target?.insight].filter(Boolean).join('\n');
  const normalizedText = text.replace(/\\/g, '/');
  const pathMatches = projects.filter((project) =>
    paths(project).some((root) => {
      const canonical = canonicalOriaCoreWorkspaceRoot(root).replace(/\/$/, '');
      return (
        canonical &&
        new RegExp(
          `(?<![\\p{L}\\p{N}_/.-])${escapePattern(canonical)}(?![\\p{L}\\p{N}_-])`,
          /^[A-Z]:\//.test(canonical) ? 'iu' : 'u'
        ).test(normalizedText)
      );
    })
  );
  if (pathMatches.length) return unique(pathMatches);
  return unique(
    projects.filter((project) => names(project).some((alias) => mentionsName(text, alias)))
  );
}
