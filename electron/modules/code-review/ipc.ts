import { ipcMain } from 'electron';
import { isMainWindowSender } from '../window-registry';
import { codeReviewService } from './service';
import type { StartReviewRequest, FindingStatus } from './types';

export function registerCodeReviewIpc(): void {
  ipcMain.handle('code-review:start', async (event, incoming: StartReviewRequest) => {
    if (!isMainWindowSender(event)) return { ok: false, error: 'Main window access required.' };
    const request = incoming ?? ({} as StartReviewRequest);
    if (typeof request?.baseRef === 'string' && request.baseRef.trim().startsWith('-')) {
      return { ok: false, error: 'Invalid base ref.' };
    }
    try {
      return await codeReviewService.startReview(request);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('code-review:list-sessions', async () => {
    try {
      return await codeReviewService.listSessions();
    } catch {
      return [];
    }
  });

  ipcMain.handle('code-review:get-findings', async (_event, sessionId: string) => {
    try {
      return await codeReviewService.getFindings(sessionId);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    'code-review:update-finding',
    async (_event, payload: { findingId: string; status: FindingStatus }) => {
      try {
        await codeReviewService.updateFindingStatus(payload.findingId, payload.status);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );
}
