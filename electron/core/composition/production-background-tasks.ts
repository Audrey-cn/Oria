import { BackgroundTaskManager } from '@oria/agent-core';
import { getProductionMailboxBus } from './production-mailbox';

const productionBackgroundTasks = new BackgroundTaskManager({
  mailbox: getProductionMailboxBus(),
});

/**
 * Zero-cycle leaf owning the shared background-task manager. Composition roots
 * use the manager for `manage`/`launch`; IPC and UI consume the read/control
 * facade below.
 */
export function getProductionBackgroundTaskManager(): BackgroundTaskManager {
  return productionBackgroundTasks;
}

export function listProductionBackgroundTasks() {
  return productionBackgroundTasks.list();
}

export function getProductionBackgroundTaskOutput(taskId: string): string {
  return productionBackgroundTasks.status(taskId).recentLog;
}

export function killProductionBackgroundTask(taskId: string) {
  return productionBackgroundTasks.kill(taskId);
}
