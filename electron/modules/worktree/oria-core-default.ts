import { randomBytes, randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { terminalService } from '../terminal/service';
import { getDefaultManagedWorktreeRoot, getDefaultManagedWorktreeService } from './default';
import {
  OriaCoreWorktreeTaskCoordinator,
  type OriaCoreWorktreeSessionPort,
} from './oria-core-task-coordinator';
import { FileWorktreeTaskCoordinatorJournalStore } from './task-journal';
import { getDefaultWorktreeTaskGate } from './task-gate';

export function createDefaultOriaCoreWorktreeTaskCoordinator(
  service: OriaCoreWorktreeSessionPort
): OriaCoreWorktreeTaskCoordinator {
  const managedRoot = getDefaultManagedWorktreeRoot();
  return new OriaCoreWorktreeTaskCoordinator({
    oriaCore: service,
    worktrees: getDefaultManagedWorktreeService(),
    journal: new FileWorktreeTaskCoordinatorJournalStore(managedRoot),
    gate: getDefaultWorktreeTaskGate(),
    terminalUsage: {
      hasActiveTerminal: async (root) => terminalService.hasActiveSessionInWorkspace(root),
    },
    pathExists: async (candidate) => {
      try {
        await lstat(candidate);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    },
    createId: randomUUID,
    createBranchSuffix: () => randomBytes(4).toString('hex'),
  });
}
