/**
 * workspace — owned contract describing a workspace (project root) and its VCS
 * state.
 *
 * Original New CC implementation. The agent and the UI both need a stable, small
 * description of "where am I working and is it dirty" without coupling to git
 * plumbing. The Electron inspector adapter fills this in from the filesystem and
 * git; the core only depends on the shape.
 */

export interface WorkspaceInfo {
  /** Absolute path to the workspace root. */
  rootPath: string;
  /** Display name (typically the directory basename). */
  name: string;
  isGitRepo: boolean;
  /** Current branch name, or undefined when detached / not a repo. */
  branch?: string;
  /** Configured upstream ref, when tracking one. */
  upstream?: string;
  /** Uncommitted changes present (staged, unstaged, or untracked). */
  isDirty?: boolean;
  /** Commits ahead of upstream. */
  ahead?: number;
  /** Commits behind upstream. */
  behind?: number;
}
