import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { databaseService } from '../../services/database';
import { agentBridgeService } from '../agent-bridge/service';
import { terminalService } from '../terminal/service';
import { getDefaultManagedWorktreeRoot, getDefaultManagedWorktreeService } from './default';
import { WorktreeTaskCoordinator } from './task-coordinator';
import { FileWorktreeTaskCoordinatorJournalStore } from './task-journal';
import { getDefaultWorktreeTaskGate } from './task-gate';

let coordinator: WorktreeTaskCoordinator | undefined;

async function sessionTreeIds(rootSessionId: string): Promise<string[]> {
  const ids = new Set([rootSessionId]);
  const queue = [rootSessionId];
  while (queue.length > 0 && ids.size <= 1_000) {
    const parentSessionId = queue.shift()!;
    const tasks = await databaseService.getSubAgentTasksByParentSession(parentSessionId);
    for (const task of tasks) {
      if (ids.has(task.child_session_id)) continue;
      ids.add(task.child_session_id);
      queue.push(task.child_session_id);
    }
  }
  return [...ids];
}

export function getDefaultWorktreeTaskCoordinator(): WorktreeTaskCoordinator {
  if (coordinator) return coordinator;
  const managedRoot = getDefaultManagedWorktreeRoot();
  coordinator = new WorktreeTaskCoordinator({
    database: databaseService,
    worktrees: getDefaultManagedWorktreeService(),
    journal: new FileWorktreeTaskCoordinatorJournalStore(managedRoot),
    gate: getDefaultWorktreeTaskGate(),
    usage: {
      hasActiveAgent: async (sessionId) =>
        agentBridgeService.hasActiveRunForAnySession(await sessionTreeIds(sessionId)),
      hasActiveTerminal: async (worktreeRoot) =>
        terminalService.hasActiveSessionInWorkspace(worktreeRoot),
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
  });
  return coordinator;
}

export function resetDefaultWorktreeTaskCoordinatorForTests(): void {
  coordinator = undefined;
}
