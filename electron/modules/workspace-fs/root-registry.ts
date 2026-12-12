import { lstatSync, realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import { isPathWithinRoot } from '../../shared/path-identity';
import { windowRegistryService } from '../window-registry';
import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';
import {
  accessSessionToolWrittenPath,
  type SessionToolWrittenAccess,
} from '../oria-engine/session-tool-written-paths';

interface WorkspaceRootState {
  activeRoot: string | null;
  activeSessionId: string | null;
  sessionRoots: Map<string, string>;
}

const workspaceRoots = new WeakMap<WebContents, WorkspaceRootState>();

function stateFor(sender: WebContents): WorkspaceRootState {
  const existing = workspaceRoots.get(sender);
  if (existing) return existing;
  const state: WorkspaceRootState = {
    activeRoot: null,
    activeSessionId: null,
    sessionRoots: new Map(),
  };
  workspaceRoots.set(sender, state);
  return state;
}

async function requireRealDirectory(root: string): Promise<string> {
  if (!path.isAbsolute(root)) throw new Error('Workspace root must be absolute.');
  const realRoot = realpathSync(root);
  if (!(await stat(realRoot)).isDirectory()) throw new Error('Workspace root must be a directory.');
  return realRoot;
}

function resolveThroughExistingAncestor(targetPath: string): string | null {
  let cursor = targetPath;
  const missingSegments: string[] = [];
  while (true) {
    try {
      return path.join(realpathSync(cursor), ...missingSegments);
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return null;
      missingSegments.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

export async function bindSessionWorkspaceRoot(
  sender: WebContents,
  sessionId: string,
  root: string
): Promise<void> {
  const realRoot = await requireRealDirectory(root);
  const state = stateFor(sender);
  state.sessionRoots.set(sessionId, realRoot);
  state.activeSessionId = sessionId;
  state.activeRoot = realRoot;
}

export async function bindActiveWorkspaceRoot(sender: WebContents, root: string): Promise<void> {
  const state = stateFor(sender);
  state.activeSessionId = null;
  state.activeRoot = await requireRealDirectory(root);
}

export function clearActiveWorkspaceRoot(sender: WebContents): void {
  const state = workspaceRoots.get(sender);
  if (!state) return;
  state.activeSessionId = null;
  state.activeRoot = null;
}

export function unbindSessionWorkspaceRoot(sender: WebContents, sessionId: string): void {
  const state = workspaceRoots.get(sender);
  if (!state) return;
  state.sessionRoots.delete(sessionId);
  if (state.activeSessionId === sessionId) {
    state.activeSessionId = null;
    state.activeRoot = null;
  }
}

export function releaseWorkspaceRoots(sender: WebContents): void {
  workspaceRoots.delete(sender);
}

export function resolveSessionWorkspaceRoot(sender: WebContents, sessionId: string): string | null {
  return workspaceRoots.get(sender)?.sessionRoots.get(sessionId) ?? null;
}

export async function validateSessionWorkspacePath(
  sender: WebContents,
  sessionId: string,
  target: string
): Promise<string | null> {
  // Prefer the bound session workspace root; for projectless Oria Core sessions
  // fall back to the runtime-owned session cwd (same allowlist as git-panel).
  // The hermes fallback goes through the initialization gate, so it is async
  // (R9N-D01) — never hand its result to path APIs before awaiting.
  const root =
    resolveSessionWorkspaceRoot(sender, sessionId) ??
    (await resolveOriaCoreSessionCwd(sender, sessionId));
  if (!root) return null;
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return null;
  }
  const resolved = path.resolve(realRoot, target);
  const realTarget = resolveThroughExistingAncestor(resolved);
  if (!realTarget || !isPathWithinRoot(realRoot, realTarget)) return null;
  return realTarget;
}

/**
 * UX-4 Mac acceptance: allow preview/open of (1) session workspace paths OR
 * (2) absolute paths the Oria Core runtime recorded as tool-written in THIS session.
 * Never trusts a renderer-supplied allow flag.
 */
export type SessionAccessiblePathResult =
  { status: 'allowed'; path: string } | { status: 'missing' } | { status: 'denied' };

export async function validateSessionAccessiblePathDetailed(
  sender: WebContents,
  sessionId: string,
  target: string
): Promise<SessionAccessiblePathResult> {
  const inWorkspace = await validateSessionWorkspacePath(sender, sessionId, target);
  if (inWorkspace) return { status: 'allowed', path: inWorkspace };
  // Tool-written allowlist is session-scoped — require the sender owns the session
  // (same gate as terminal / change-tracker IPC). Never trust a bare sessionId.
  if (sender.isDestroyed() || !windowRegistryService.isSessionAuthorized(sender.id, sessionId)) {
    return { status: 'denied' };
  }
  const cwd =
    resolveSessionWorkspaceRoot(sender, sessionId) ??
    (await resolveOriaCoreSessionCwd(sender, sessionId));
  const access: SessionToolWrittenAccess = accessSessionToolWrittenPath(sessionId, target, cwd);
  if (access.status === 'allowed') return { status: 'allowed', path: access.path };
  if (access.status === 'missing') return { status: 'missing' };
  return { status: 'denied' };
}

export async function validateSessionAccessiblePath(
  sender: WebContents,
  sessionId: string,
  target: string
): Promise<string | null> {
  const result = await validateSessionAccessiblePathDetailed(sender, sessionId, target);
  return result.status === 'allowed' ? result.path : null;
}

export function validateActiveWorkspacePath(sender: WebContents, target: string): string | null {
  const root = workspaceRoots.get(sender)?.activeRoot;
  if (!root) return null;
  const resolved = path.resolve(root, target);
  const realTarget = resolveThroughExistingAncestor(resolved);
  if (!realTarget) return null;
  if (!isPathWithinRoot(root, realTarget)) return null;
  return realTarget;
}

export function validateActiveWorkspaceDeletePath(
  sender: WebContents,
  target: string
): string | null {
  const root = workspaceRoots.get(sender)?.activeRoot;
  if (!root) return null;

  const lexicalTarget = path.resolve(root, target);
  const realParent = resolveThroughExistingAncestor(path.dirname(lexicalTarget));
  if (!realParent || !isPathWithinRoot(root, realParent)) return null;
  const deleteTarget = path.join(realParent, path.basename(lexicalTarget));

  const realTarget = resolveThroughExistingAncestor(deleteTarget);
  if (!realTarget || !isPathWithinRoot(root, realTarget)) return null;

  try {
    return lstatSync(deleteTarget).isSymbolicLink() ? deleteTarget : realTarget;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    return realTarget;
  }
}
