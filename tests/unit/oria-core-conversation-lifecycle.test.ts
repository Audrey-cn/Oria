import { describe, expect, it } from 'vitest';

import { deleteOriaCoreArchivedSessions } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import {
  projectOriaCoreArchivedSessions,
  projectOriaCoreSemanticArchiveBatchPreview,
  projectOriaCoreSemanticArchiveBatchRecord,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import {
  projectOriaCoreSemanticArchiveProgress,
  runOriaCoreSessionBatch,
  shouldPreserveActiveOriaCoreSession,
} from '../../src/modules/oria-shell/model/runOriaCoreSessionBatch';

describe('Hermes conversation lifecycle batches', () => {
  it('mutates unique ids in order and continues after a failure', async () => {
    const calls: string[] = [];

    const result = await runOriaCoreSessionBatch(
      ['one', 'two', 'one', 'three'],
      async (sessionId) => {
        calls.push(sessionId);
        if (sessionId === 'two') throw new Error('database locked');
      }
    );

    expect(calls).toEqual(['one', 'two', 'three']);
    expect(result).toEqual({
      succeededIds: ['one', 'three'],
      failedIds: ['two'],
      errors: ['two: database locked'],
    });
  });

  it('normalizes non-Error failures without stopping the batch', async () => {
    const result = await runOriaCoreSessionBatch(['one'], async () => {
      throw 'offline';
    });

    expect(result).toEqual({
      succeededIds: [],
      failedIds: ['one'],
      errors: ['one: offline'],
    });
  });

  it('deletes archived ids attempt-all, clears only successes, and refreshes once', async () => {
    const deleteCalls: string[] = [];
    const clearedApprovals: string[] = [];
    const clearedTimestamps: string[] = [];
    const clearedCwds: string[] = [];
    let refreshes = 0;

    const result = await deleteOriaCoreArchivedSessions(['one', 'two', 'one', 'three'], {
      deleteSession: async (sessionId) => {
        deleteCalls.push(sessionId);
        if (sessionId === 'two') throw new Error('database locked');
      },
      clearApprovalSession: (sessionId) => clearedApprovals.push(sessionId),
      clearSessionTimestamp: (sessionId) => clearedTimestamps.push(sessionId),
      clearSessionCwd: (sessionId) => clearedCwds.push(sessionId),
      refreshSessions: async () => {
        refreshes += 1;
      },
    });

    expect(deleteCalls).toEqual(['one', 'two', 'three']);
    expect(result).toEqual({
      succeededIds: ['one', 'three'],
      failedIds: ['two'],
      errors: ['two: database locked'],
    });
    expect(clearedApprovals).toEqual(['one', 'three']);
    expect(clearedTimestamps).toEqual(['one', 'three']);
    expect(clearedCwds).toEqual(['one', 'three']);
    expect(refreshes).toBe(1);
  });

  it('rehydrates an active session whenever its mutation was not requested', () => {
    expect(shouldPreserveActiveOriaCoreSession('active', ['other'], ['active'])).toBe(true);
    expect(shouldPreserveActiveOriaCoreSession('active', ['active'], ['active'])).toBe(false);
    expect(shouldPreserveActiveOriaCoreSession('active', ['active'], ['other'])).toBe(false);
  });

  it('projects archived Hermes summaries without inventing archive timestamps', () => {
    const archivedSessions = projectOriaCoreArchivedSessions([
      {
        sessionId: 'archived-1',
        storedSessionId: 'archived-1',
        parentSessionId: null,
        title: 'Archived task',
        workspaceKind: 'project',
        cwd: '/workspace/archived',
        profile: 'default',
        updatedAt: '2026-08-11T03:00:00.000Z',
        pinned: false,
        semanticArchive: {
          state: 'semantic_only',
          archiveId: 'archive-1',
          generatedAt: '2026-08-11T04:00:00.000Z',
          purgeAfter: null,
          retainSource: false,
          sourcePurgedAt: '2026-08-11T05:00:00.000Z',
          staleReason: null,
          sourceMessageCount: 42,
          cleanupError: null,
          memorySyncState: 'not_attempted',
          memorySyncError: null,
        },
      },
      {
        sessionId: 'delegated-1',
        storedSessionId: 'delegated-1',
        parentSessionId: 'archived-1',
        title: 'Delegated source',
        cwd: '/workspace/archived',
        profile: 'default',
        updatedAt: '2026-08-11T03:30:00.000Z',
        pinned: false,
        semanticArchive: null,
      },
    ]);
    const [archived] = archivedSessions;

    expect(archived).toMatchObject({
      id: 'archived-1',
      oriaCoreProfile: 'default',
      kind: 'root',
      title: 'Archived task',
      description: '/workspace/archived',
      messages: [],
      workspaceRoot: '/workspace/archived',
      semanticArchive: {
        state: 'semantic_only',
        archiveId: 'archive-1',
        sourceMessageCount: 42,
      },
    });
    expect(archivedSessions.map((session) => session.id)).toEqual(['archived-1']);
    expect(archived).not.toHaveProperty('archivedAt');
  });

  it('projects batch preview and archive ISO dates before entity state', () => {
    const projectedPreview = projectOriaCoreSemanticArchiveBatchPreview({
      previewToken: 'preview-1',
      logicalSessionId: 'archived-1',
      sourceSessionIds: ['archived-1'],
      sourceMessageCount: 2,
      content: {},
      createdAt: '2026-08-14T01:00:00.000Z',
      expiresAt: null,
      generatorProvider: null,
      generatorModel: null,
      memorySyncState: 'not_attempted',
      memorySyncError: null,
    });
    const projectedArchive = projectOriaCoreSemanticArchiveBatchRecord({
      state: 'semantic_only',
      archiveId: 'archive-1',
      logicalSessionId: 'archived-1',
      sourceSessionIds: ['archived-1'],
      content: {},
      generatedAt: '2026-08-14T03:00:00.000Z',
      purgeAfter: null,
      retainSource: false,
      sourcePurgedAt: '2026-08-14T04:00:00.000Z',
      staleReason: null,
      sourceMessageCount: 2,
      cleanupError: null,
      memorySyncState: 'not_attempted',
      memorySyncError: null,
      generatorProvider: null,
      generatorModel: null,
    });

    expect(projectedPreview.createdAt).toEqual(new Date('2026-08-14T01:00:00.000Z'));
    expect(projectedPreview.expiresAt).toBeNull();
    expect(projectedArchive.generatedAt).toEqual(new Date('2026-08-14T03:00:00.000Z'));
    expect(projectedArchive.purgeAfter).toBeNull();
    expect(projectedArchive.sourcePurgedAt).toEqual(new Date('2026-08-14T04:00:00.000Z'));
  });

  it('accepts progress only for the current semantic archive operation', () => {
    const current = {
      selectedSessionId: 'archived-1',
      phase: 'generating' as const,
      operationId: 'operation-new',
      progress: 'validating' as const,
      preview: null,
      archive: null,
      warnings: [],
      error: null,
    };

    expect(
      projectOriaCoreSemanticArchiveProgress(current, {
        operationId: 'operation-old',
        status: 'completed',
      })
    ).toBe(current);
    expect(
      projectOriaCoreSemanticArchiveProgress(current, {
        operationId: 'operation-new',
        status: 'completed',
      })
    ).toMatchObject({
      phase: 'generating',
      operationId: 'operation-new',
      progress: 'completed',
    });
  });
});
