import { ipcMain } from 'electron';
import { z } from 'zod';
import type { WorktreeTaskCoordinator } from './task-coordinator';
import { getDefaultWorktreeTaskCoordinator } from './task-default';
import { windowRegistryService } from '../window-registry';

const sessionIdSchema = z.string().min(1).max(256);
const creationIdSchema = z.string().uuid();
const beginCreateSchema = z.object({
  projectId: z.string().min(1).max(256),
  baseRef: z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => !value.startsWith('-') && !/[\0\r\n]/.test(value), 'Invalid base ref.'),
  branchName: z
    .string()
    .min(1)
    .max(255)
    .refine((value) => !value.startsWith('-') && !/[\0\r\n]/.test(value)),
});
const finalizeCreateSchema = z.object({
  creationId: creationIdSchema,
  sessionId: sessionIdSchema,
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mainWindowAuthorized(event: { sender: { id: number; isDestroyed?: () => boolean } }) {
  if (event.sender.isDestroyed?.() === true) return false;
  return windowRegistryService.getByWebContentsId(event.sender.id)?.type === 'main';
}

function sessionAuthorized(
  event: { sender: { id: number; isDestroyed?: () => boolean } },
  sessionId: string
) {
  return (
    event.sender.isDestroyed?.() !== true &&
    windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)
  );
}

async function taskResult(operation: () => Promise<unknown>) {
  try {
    return await operation();
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export function registerWorktreeIpc(
  coordinator: Pick<
    WorktreeTaskCoordinator,
    | 'beginCreate'
    | 'finalizeCreate'
    | 'abortCreate'
    | 'deleteTask'
    | 'retryTaskRecordCleanup'
    | 'reconcile'
  > = getDefaultWorktreeTaskCoordinator()
): void {
  ipcMain.handle('worktree-task:begin-create', async (event, request: unknown) => {
    if (!mainWindowAuthorized(event)) return { ok: false, error: 'Main window access required.' };
    const parsed = beginCreateSchema.safeParse(request);
    if (!parsed.success) return { ok: false, error: 'Invalid worktree task create request.' };
    return taskResult(() => coordinator.beginCreate(parsed.data));
  });
  ipcMain.handle('worktree-task:finalize-create', async (event, request: unknown) => {
    const parsed = finalizeCreateSchema.safeParse(request);
    if (!parsed.success) return { ok: false, error: 'Invalid worktree task finalize request.' };
    if (!sessionAuthorized(event, parsed.data.sessionId)) {
      return { ok: false, error: 'Unauthorized session access.' };
    }
    return taskResult(() => coordinator.finalizeCreate(parsed.data));
  });
  ipcMain.handle('worktree-task:abort-create', async (event, creationId: unknown) => {
    if (!mainWindowAuthorized(event)) return { ok: false, error: 'Main window access required.' };
    const parsed = creationIdSchema.safeParse(creationId);
    if (!parsed.success) return { ok: false, error: 'Invalid worktree creation id.' };
    return taskResult(() => coordinator.abortCreate(parsed.data));
  });
  ipcMain.handle('worktree-task:delete', async (event, sessionId: unknown) => {
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return { ok: false, error: 'Invalid session id.' };
    if (!sessionAuthorized(event, parsed.data)) {
      return { ok: false, error: 'Unauthorized session access.' };
    }
    return taskResult(() => coordinator.deleteTask(parsed.data));
  });
  ipcMain.handle('worktree-task:retry-cleanup', async (event, sessionId: unknown) => {
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return { ok: false, error: 'Invalid session id.' };
    if (!sessionAuthorized(event, parsed.data)) {
      return { ok: false, error: 'Unauthorized session access.' };
    }
    return taskResult(() => coordinator.retryTaskRecordCleanup(parsed.data));
  });
  ipcMain.handle('worktree-task:reconcile', async (event) => {
    if (!mainWindowAuthorized(event)) return { ok: false, error: 'Main window access required.' };
    return taskResult(() => coordinator.reconcile());
  });
}
