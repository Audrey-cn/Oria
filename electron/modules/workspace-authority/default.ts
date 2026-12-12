import { databaseService } from '../../services/database';
import {
  getDefaultManagedWorktreeRoot,
  getDefaultManagedWorktreeService,
} from '../worktree/default';
import { getDefaultWorktreeTaskGate } from '../worktree/task-gate';
import { FileWorktreeTaskCoordinatorJournalStore } from '../worktree/task-journal';
import { SessionWorkspaceAuthority } from './service';

let authority: SessionWorkspaceAuthority | undefined;

export function getDefaultSessionWorkspaceAuthority(): SessionWorkspaceAuthority {
  if (authority) return authority;
  const worktrees = getDefaultManagedWorktreeService();
  const journal = new FileWorktreeTaskCoordinatorJournalStore(getDefaultManagedWorktreeRoot());
  authority = new SessionWorkspaceAuthority({
    store: databaseService,
    listManagedWorktrees: () => worktrees.reconcileSnapshot(),
    taskGate: getDefaultWorktreeTaskGate(),
    isManagedWorktreeRemoving: async (bindingId) =>
      (await journal.load()).removals.some((receipt) => receipt.bindingId === bindingId),
  });
  return authority;
}

export function resetDefaultSessionWorkspaceAuthorityForTests(): void {
  authority = undefined;
}
