/**
 * WorkspaceInspector port — discover and describe workspaces.
 *
 * The core owns the WorkspaceInfo shape; the concrete inspector (filesystem +
 * git) is an Electron-side adapter wired at the composition root. Lets the agent
 * answer "what/where am I working on" without embedding git plumbing in the loop.
 */

import type { WorkspaceInfo } from '../contracts/workspace';

export interface WorkspaceInspector {
  /** Describe a single workspace root (VCS state included when it is a repo). */
  inspect(rootPath: string): Promise<WorkspaceInfo>;
  /** List candidate workspaces directly under a base path. */
  list(basePath: string): Promise<WorkspaceInfo[]>;
}
