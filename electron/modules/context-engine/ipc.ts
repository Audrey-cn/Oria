import { app, ipcMain } from 'electron';
import { ch } from '../../shared/ipc-channels';
import { contextEngineService } from './service';
import { ContextHygieneService } from './hygiene-service';
import type {
  ContextCoolingAsset,
  ContextHygieneApplyRequest,
  ContextHygieneApplyResult,
  ContextHygieneIpcResult,
  ContextHygieneSummary,
  ContextHygieneSummaryInput,
} from './hygiene-types';
import type { CompactContextRequest, RecordToolDigestRequest } from './types';

let hygieneService: ContextHygieneService | undefined;
function getHygieneService(): ContextHygieneService {
  return (hygieneService ??= new ContextHygieneService({ baseDir: app.getPath('userData') }));
}

export function registerContextHygieneIpc(): void {
  ipcMain.handle(
    ch('context-engine:get-cooling-pool'),
    (): ContextHygieneIpcResult<ContextCoolingAsset[]> => {
      try {
        return { ok: true, result: getHygieneService().getCoolingPool() };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  // Catalog snapshots come from the caller's selected profile. Reminder preferences
  // (including +15/+30-day snoozes) persist through the existing app settings store.
  ipcMain.handle(
    'context-engine:get-hygiene-summary',
    async (
      _event,
      input: ContextHygieneSummaryInput
    ): Promise<ContextHygieneIpcResult<ContextHygieneSummary>> => {
      try {
        if (!input || !Array.isArray(input.assets)) throw new Error('Asset inventory is required');
        return {
          ok: true,
          result: getHygieneService().computeContextHygieneSummary({ ...input, now: Date.now() }),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );
  ipcMain.handle(
    'context-engine:apply-hygiene-plan',
    async (
      _event,
      request: ContextHygieneApplyRequest
    ): Promise<ContextHygieneIpcResult<ContextHygieneApplyResult>> => {
      try {
        if (!request || !Array.isArray(request.assets))
          throw new Error('Reviewed asset inventory is required');
        return {
          ok: true,
          result: getHygieneService().applyContextHygienePlan(request.actions, request.assets),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );
}

export function registerContextEngineIpc(): void {
  registerContextHygieneIpc();

  ipcMain.handle(
    'context-engine:compact-session',
    async (_event, request: CompactContextRequest) => {
      try {
        return contextEngineService.compactSession(request);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  ipcMain.handle(
    'context-engine:record-tool-digest',
    async (_event, request: RecordToolDigestRequest) => {
      try {
        return contextEngineService.recordToolDigest(request);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );
}
