import { ipcMain } from 'electron';
import { z } from 'zod';
import { windowRegistryService } from '../window-registry';
import { threadStateService } from './service';

type ThreadStateIpcEvent = { sender?: { id?: number; isDestroyed?: () => boolean } };

const threadIdSchema = z.string().trim().min(1).max(512);
const attachmentPathsSchema = z.array(z.string().min(1).max(16_384)).max(64);
const threadRequestSchema = z.object({ threadId: threadIdSchema }).strict();
const turnRequestSchema = z
  .object({ threadId: threadIdSchema, turnId: z.string().trim().min(1).max(512) })
  .strict();

function authorizedThread(event: ThreadStateIpcEvent, threadId: string): void {
  const sender = event.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    !windowRegistryService.isSessionAuthorized(sender.id, threadId)
  ) {
    throw new Error('Thread access denied.');
  }
}

function mainWindowOnly(event: ThreadStateIpcEvent): void {
  const sender = event.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

export function registerThreadStateIpc(): void {
  void threadStateService.recoverDispatchingTurns().catch((error) => {
    console.error('[ThreadState] Failed to recover dispatching turns:', error);
  });

  ipcMain.handle('thread-state:get', async (event, raw: unknown) => {
    const input = threadRequestSchema.parse(raw);
    authorizedThread(event, input.threadId);
    return await threadStateService.getThreadState(input.threadId);
  });

  ipcMain.handle('thread-state:set-pinned', async (event, raw: unknown) => {
    const input = threadRequestSchema.extend({ pinned: z.boolean() }).parse(raw);
    authorizedThread(event, input.threadId);
    await threadStateService.setPinned(input.threadId, input.pinned);
    return { ok: true as const };
  });

  ipcMain.handle('thread-state:put-draft', async (event, raw: unknown) => {
    const input = threadRequestSchema
      .extend({
        draft: z.string().max(1_000_000),
        attachmentPaths: attachmentPathsSchema,
        kernelId: z.string().trim().min(1).max(256).optional(),
        expectedRevision: z.number().int().nonnegative(),
      })
      .parse(raw);
    authorizedThread(event, input.threadId);
    return await threadStateService.putDraft(input);
  });

  ipcMain.handle('thread-state:enqueue', async (event, raw: unknown) => {
    const input = threadRequestSchema
      .extend({
        id: z.string().trim().min(1).max(512),
        content: z.string().min(1).max(1_000_000),
        attachmentPaths: attachmentPathsSchema,
        kernelId: z.string().trim().min(1).max(256).optional(),
      })
      .parse(raw);
    authorizedThread(event, input.threadId);
    return await threadStateService.enqueueTurn(input);
  });

  ipcMain.handle('thread-state:move', async (event, raw: unknown) => {
    const input = turnRequestSchema.extend({ direction: z.enum(['up', 'down']) }).parse(raw);
    authorizedThread(event, input.threadId);
    await threadStateService.moveQueuedTurn(input.threadId, input.turnId, input.direction);
    return { ok: true as const };
  });

  ipcMain.handle('thread-state:remove', async (event, raw: unknown) => {
    const input = turnRequestSchema.parse(raw);
    authorizedThread(event, input.threadId);
    await threadStateService.removeQueuedTurn(input.threadId, input.turnId);
    return { ok: true as const };
  });

  ipcMain.handle('thread-state:claim', async (event, raw: unknown) => {
    const input = threadRequestSchema.parse(raw);
    authorizedThread(event, input.threadId);
    return await threadStateService.claimNextQueuedTurn(input.threadId);
  });

  ipcMain.handle('thread-state:release', async (event, raw: unknown) => {
    const input = turnRequestSchema.parse(raw);
    authorizedThread(event, input.threadId);
    await threadStateService.releaseClaim(input.threadId, input.turnId);
    return { ok: true as const };
  });

  ipcMain.handle('thread-state:ack', async (event, raw: unknown) => {
    const input = turnRequestSchema.parse(raw);
    authorizedThread(event, input.threadId);
    await threadStateService.ackClaim(input.threadId, input.turnId);
    return { ok: true as const };
  });

  ipcMain.handle('thread-state:import-legacy', async (event, raw: unknown) => {
    mainWindowOnly(event);
    const input = z
      .object({
        pinnedSessionIds: z.array(threadIdSchema).max(10_000),
        queues: z
          .array(
            z
              .object({
                threadId: threadIdSchema,
                turns: z
                  .array(
                    z
                      .object({
                        id: z.string().trim().min(1).max(512),
                        content: z.string().min(1).max(1_000_000),
                        attachmentPaths: attachmentPathsSchema.optional(),
                        kernelId: z.string().trim().min(1).max(256).optional(),
                      })
                      .strict()
                  )
                  .max(10_000),
              })
              .strict()
          )
          .max(10_000),
      })
      .strict()
      .parse(raw);
    await threadStateService.importLegacy(input);
    return { ok: true as const };
  });
}
