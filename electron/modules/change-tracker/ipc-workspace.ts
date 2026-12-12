import type { WebContents } from 'electron';

import type { SessionWorkspaceAuthority } from '../workspace-authority/service';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';
import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';
import { windowRegistryService } from '../window-registry';
import { resolveSessionWorkspaceRoot } from '../workspace-fs/root-registry';

export type SessionWorkspaceIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

export class SessionWorkspaceAccessError extends Error {
  readonly code = 'change_tracker_access_denied' as const;
}

export async function withAuthorizedSessionWorkspace<T>(
  event: SessionWorkspaceIpcEvent | null | undefined,
  sessionId: string,
  operation: (workspaceRoot: string) => Promise<T>,
  authority: Pick<
    SessionWorkspaceAuthority,
    'acquireStartupLease'
  > = getDefaultSessionWorkspaceAuthority()
): Promise<T> {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    !windowRegistryService.isSessionAuthorized(sender.id, sessionId)
  ) {
    throw new SessionWorkspaceAccessError('Unauthorized session access.');
  }

  // R11-D05: Hermes sessions are owned by the runtime, not the legacy
  // session database. These reads used to resolve ONLY through the database
  // lease, so a live Oria Core session surfaced "Session was not found." here
  // while its changes/diff loaded fine through the hermes IPC. Mirror the
  // git-panel chain: the root bound to this WebContents at activation first,
  // then the runtime-owned session cwd (resolve-only), and only then the
  // legacy database lease — genuine legacy misses keep failing with
  // "Session was not found.".
  const boundRoot = resolveSessionWorkspaceRoot(sender as WebContents, sessionId);
  if (boundRoot) return operation(boundRoot);

  const oriaCoreCwd = await resolveOriaCoreSessionCwd(sender as WebContents, sessionId);
  if (oriaCoreCwd) return operation(oriaCoreCwd);

  let lease;
  try {
    lease = await authority.acquireStartupLease(sessionId);
  } catch (error) {
    throw new SessionWorkspaceAccessError(
      error instanceof Error ? error.message : 'Session workspace access was denied.'
    );
  }
  try {
    const workspaceRoot = lease.workspace.workspaceRoot;
    if (!workspaceRoot) {
      throw new SessionWorkspaceAccessError('Session workspace root is unavailable.');
    }
    return await operation(workspaceRoot);
  } finally {
    lease.release();
  }
}
