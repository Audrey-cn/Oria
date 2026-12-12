import { ipcMain } from 'electron';
import type { z } from 'zod';
import { writeFile } from 'node:fs/promises';
import { dialog } from 'electron';

import type { GatedOriaCoreRuntimeService } from './service-types';
import {
  sessionIdSchema,
  uniqueSessionIdsSchema,
  semanticSearchSchema,
  sessionArchiveSchema,
  sessionMetadataSchema,
  semanticLookupSchema,
  semanticRetainSchema,
  semanticDueSchema,
  invalidInput,
  type OriaCoreIpcEvent,
} from './ipc-schemas';

type OriaCoreArchiveService = Pick<
  GatedOriaCoreRuntimeService,
  | 'setSessionArchived'
  | 'updateSessionMetadata'
  | 'exportSessionPayload'
  | 'searchSemanticArchives'
  | 'exportArchivedConversationPayload'
  | 'createSemanticArchive'
  | 'getSemanticArchive'
  | 'commitSemanticArchive'
  | 'cancelSemanticArchive'
  | 'retainSemanticArchiveSource'
  | 'purgeSemanticArchiveSource'
  | 'purgeDueSemanticArchives'
  | 'exportSemanticArchiveSource'
  | 'continueFromSemanticArchive'
>;

export function registerOriaCoreArchiveHandlers({
  service,
  rememberSender,
}: {
  service: OriaCoreArchiveService;
  rememberSender: (event: OriaCoreIpcEvent) => number;
}): void {
  ipcMain.handle('oria-engine:set-session-archived', (event, input) => {
    const parsed = invalidInput('session archive input', input, sessionArchiveSchema) as z.infer<
      typeof sessionArchiveSchema
    >;
    return service.setSessionArchived(rememberSender(event), parsed.sessionId, parsed.archived);
  });
  ipcMain.handle('oria-engine:update-session-metadata', (event, input) => {
    const parsed = invalidInput('session metadata input', input, sessionMetadataSchema) as z.infer<
      typeof sessionMetadataSchema
    >;
    return service.updateSessionMetadata(rememberSender(event), parsed.sessionId, parsed.patch);
  });
  ipcMain.handle('oria-engine:export-session', async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput('session export id', input, sessionIdSchema) as string;
    try {
      const exported = await service.exportSessionPayload(ownerId, sessionId);
      const shortId = exported.session.id.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 12);
      const safeTitle =
        (exported.session.title || 'oria-core-session')
          .replace(/[^\p{L}\p{N}._ -]+/gu, '-')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100) || 'oria-core-session';
      const result = await dialog.showSaveDialog({
        title: 'Export Oria Core conversation',
        defaultPath: `${safeTitle}-${shortId || 'session'}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { cancelled: true, filePath: null };
      await writeFile(result.filePath, JSON.stringify(exported, null, 2), 'utf-8');
      return { cancelled: false, filePath: result.filePath };
    } catch (error) {
      return {
        cancelled: false,
        filePath: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle('oria-engine:search-semantic-archives', (event, input) =>
    service.searchSemanticArchives(
      rememberSender(event),
      invalidInput('semantic archive search', input, semanticSearchSchema) as z.infer<
        typeof semanticSearchSchema
      >
    )
  );
  ipcMain.handle('oria-engine:export-archived-conversations', async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionIds = invalidInput(
      'archived conversation export ids',
      input,
      uniqueSessionIdsSchema
    ) as string[];
    const result = await dialog.showSaveDialog({
      title: 'Export archived Oria Core conversations',
      defaultPath: 'oria-core-archived-conversations.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return { cancelled: true, filePath: null, succeededIds: [], failed: [] };
    }
    const conversations: Array<{
      sessionId: string;
      kind: 'full_source' | 'semantic_source' | 'semantic_only';
      payload: unknown;
    }> = [];
    const failed: Array<{ sessionId: string; error: string }> = [];
    for (const sessionId of sessionIds) {
      try {
        const exported = await service.exportArchivedConversationPayload(ownerId, sessionId);
        conversations.push({ sessionId, ...exported });
      } catch (error) {
        failed.push({
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await writeFile(
      result.filePath,
      JSON.stringify(
        {
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          conversations,
          failures: failed,
        },
        null,
        2
      ),
      'utf-8'
    );
    return {
      cancelled: false,
      filePath: result.filePath,
      succeededIds: conversations.map((conversation) => conversation.sessionId),
      failed,
    };
  });
  ipcMain.handle('oria-engine:create-semantic-archive', (event, input) =>
    service.createSemanticArchive(
      rememberSender(event),
      invalidInput('semantic archive session id', input, sessionIdSchema) as string
    )
  );
  ipcMain.handle('oria-engine:get-semantic-archive', (event, input) =>
    service.getSemanticArchive(
      rememberSender(event),
      invalidInput('semantic archive lookup', input, semanticLookupSchema) as z.infer<
        typeof semanticLookupSchema
      >
    )
  );
  ipcMain.handle('oria-engine:commit-semantic-archive', (event, input) =>
    service.commitSemanticArchive(
      rememberSender(event),
      invalidInput('semantic archive preview token', input, sessionIdSchema) as string
    )
  );
  ipcMain.handle('oria-engine:cancel-semantic-archive', (event, input) =>
    service.cancelSemanticArchive(
      rememberSender(event),
      invalidInput('semantic archive cancellation', input, semanticLookupSchema) as z.infer<
        typeof semanticLookupSchema
      >
    )
  );
  ipcMain.handle('oria-engine:retain-semantic-archive-source', (event, input) => {
    const parsed = invalidInput(
      'semantic archive retention',
      input,
      semanticRetainSchema
    ) as z.infer<typeof semanticRetainSchema>;
    return service.retainSemanticArchiveSource(
      rememberSender(event),
      parsed.sessionId,
      parsed.retain
    );
  });
  ipcMain.handle('oria-engine:purge-semantic-archive-source', (event, input) =>
    service.purgeSemanticArchiveSource(
      rememberSender(event),
      invalidInput('semantic archive purge session id', input, sessionIdSchema) as string
    )
  );
  ipcMain.handle('oria-engine:purge-due-semantic-archives', (event, input = {}) => {
    const parsed = invalidInput(
      'semantic archive due cleanup',
      input,
      semanticDueSchema
    ) as z.infer<typeof semanticDueSchema>;
    return service.purgeDueSemanticArchives(rememberSender(event), parsed.batchSize);
  });
  ipcMain.handle('oria-engine:export-semantic-archive-source', async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput(
      'semantic archive export session id',
      input,
      sessionIdSchema
    ) as string;
    try {
      const exported = await service.exportSemanticArchiveSource(ownerId, sessionId);
      const result = await dialog.showSaveDialog({
        title: 'Export Oria Core conversation source',
        defaultPath: `oria-core-conversation-${sessionId}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { cancelled: true, filePath: null };
      await writeFile(result.filePath, JSON.stringify(exported, null, 2), 'utf-8');
      return { cancelled: false, filePath: result.filePath };
    } catch (error) {
      return {
        cancelled: false,
        filePath: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle('oria-engine:continue-from-semantic-archive', (event, input) =>
    service.continueFromSemanticArchive(
      rememberSender(event),
      invalidInput('semantic archive continuation session id', input, sessionIdSchema) as string
    )
  );
}
