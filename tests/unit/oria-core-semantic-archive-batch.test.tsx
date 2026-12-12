import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useOriaCoreSemanticArchiveBatch,
  type OriaCoreSemanticArchiveBatchPorts,
  type OriaCoreSemanticArchiveCreateResult,
  type OriaCoreSemanticArchiveGetResult,
} from '../../src/modules/oria-shell/hooks/useOriaCoreSemanticArchiveBatch';
import { deleteOriaCoreArchivedSessions } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';

function preview(sessionId: string, token = `preview-${sessionId}`) {
  return {
    previewToken: token,
    logicalSessionId: sessionId,
    sourceSessionIds: [sessionId],
    sourceMessageCount: 2,
    content: { summary: sessionId },
    createdAt: '2026-08-14T01:00:00.000Z',
    expiresAt: '2026-08-14T02:00:00.000Z',
    generatorProvider: 'test',
    generatorModel: 'test-model',
    memorySyncState: 'not_attempted',
    memorySyncError: null,
  };
}

function archive(sessionId: string) {
  return {
    state: 'committed' as const,
    archiveId: `archive-${sessionId}`,
    logicalSessionId: sessionId,
    sourceSessionIds: [sessionId],
    content: { summary: sessionId },
    generatedAt: '2026-08-14T03:00:00.000Z',
    purgeAfter: '2026-09-13T03:00:00.000Z',
    retainSource: false,
    sourcePurgedAt: null,
    staleReason: null,
    sourceMessageCount: 2,
    cleanupError: null,
    memorySyncState: 'not_attempted',
    memorySyncError: null,
    generatorProvider: 'test',
    generatorModel: 'test-model',
  };
}

function createResult(sessionId: string): OriaCoreSemanticArchiveCreateResult {
  return {
    operationId: `operation-${sessionId}`,
    state: 'preview',
    preview: preview(sessionId),
    warnings: sessionId === 'three' ? [{ kind: 'truncated', message: 'trimmed' }] : [],
  };
}

function committedResult(sessionId: string): OriaCoreSemanticArchiveGetResult {
  return { state: 'committed', archive: archive(sessionId) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function ports(overrides: Partial<OriaCoreSemanticArchiveBatchPorts> = {}) {
  return {
    create: vi.fn(async (sessionId: string) => createResult(sessionId)),
    commit: vi.fn(async (previewToken: string) =>
      committedResult(previewToken.replace('preview-', ''))
    ),
    cancel: vi.fn(async () => undefined),
    retain: vi.fn(async (sessionId: string, retain: boolean) => ({
      ...archive(sessionId),
      generatedAt: new Date('2026-08-14T03:00:00.000Z'),
      purgeAfter: retain ? null : new Date('2026-09-13T03:00:00.000Z'),
      sourcePurgedAt: null,
      retainSource: retain,
    })),
    purge: vi.fn(async () => undefined),
    exportMany: vi.fn(async (sessionIds: string[]) => ({
      cancelled: false,
      filePath: '/tmp/archives.zip',
      succeededIds: sessionIds,
      failed: [],
    })),
    deleteMany: vi.fn(async (sessionIds: string[]) => ({
      succeededIds: sessionIds,
      failedIds: [],
      errors: [],
    })),
    search: vi.fn(async ({ sessionIds }: { query: string; sessionIds: string[] }) => ({
      matchedSessionIds: sessionIds,
      failed: [],
    })),
    refresh: vi.fn(async () => undefined),
    ...overrides,
  } satisfies OriaCoreSemanticArchiveBatchPorts;
}

describe('useOriaCoreSemanticArchiveBatch', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  async function renderBatch(batchPorts: OriaCoreSemanticArchiveBatchPorts) {
    let latest!: ReturnType<typeof useOriaCoreSemanticArchiveBatch>;
    function Harness() {
      latest = useOriaCoreSemanticArchiveBatch(batchPorts);
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    return () => latest;
  }

  it('refines unique ids sequentially and keeps independent partial failures', async () => {
    const createCalls: string[] = [];
    const cancelCalls: string[] = [];
    const batchPorts = ports({
      create: async (sessionId) => {
        createCalls.push(sessionId);
        if (sessionId === 'two') throw new Error('provider unavailable');
        return createResult(sessionId);
      },
      cancel: async (previewToken) => {
        cancelCalls.push(previewToken);
      },
    });
    const current = await renderBatch(batchPorts);

    await act(() => current().onBatchRefine(['one', 'two', 'one', 'three']));

    expect(createCalls).toEqual(['one', 'two', 'three']);
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['one', 'review'],
      ['two', 'failed'],
      ['three', 'review'],
    ]);
    expect(current().batchOperation.items[0]?.preview?.createdAt).toEqual(
      new Date('2026-08-14T01:00:00.000Z')
    );
    expect(current().batchOperation.items[2]?.warnings).toEqual([
      { kind: 'truncated', message: 'trimmed' },
    ]);
    expect(cancelCalls).toEqual([]);
  });

  it('does not start a new refinement while an uncommitted preview token is tracked', async () => {
    const batchPorts = ports();
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));

    await act(() => current().onBatchRefine(['two']));

    expect(batchPorts.create).toHaveBeenCalledTimes(1);
    expect(current().batchOperation.items).toMatchObject([
      {
        sessionId: 'one',
        status: 'review',
        preview: { previewToken: 'preview-one' },
      },
    ]);
  });

  it('refuses every lifecycle mutation while an uncommitted preview token is tracked', async () => {
    const batchPorts = ports();
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));

    await act(() => current().onBatchRetainSource(['two'], true));
    await act(() => current().onBatchRetainSource(['two'], false));
    await act(() => current().onBatchPurgeSource(['two']));
    const exportResult = await act(() => current().onBatchExport(['two']));
    const deleteResult = await act(() => current().onBatchDelete(['two']));

    expect(batchPorts.retain).not.toHaveBeenCalled();
    expect(batchPorts.purge).not.toHaveBeenCalled();
    expect(batchPorts.exportMany).not.toHaveBeenCalled();
    expect(batchPorts.deleteMany).not.toHaveBeenCalled();
    expect(batchPorts.refresh).not.toHaveBeenCalled();
    expect(exportResult).toBeUndefined();
    expect(deleteResult).toBeUndefined();
    expect(current().batchOperation).toMatchObject({
      action: 'refine',
      running: false,
      items: [
        {
          sessionId: 'one',
          status: 'review',
          preview: { previewToken: 'preview-one' },
          archive: null,
        },
      ],
    });
  });

  it('commits only review previews and continues after a stale token failure', async () => {
    const commitCalls: string[] = [];
    const batchPorts = ports({
      commit: async (previewToken) => {
        commitCalls.push(previewToken);
        if (previewToken === 'preview-two') throw new Error('preview token is stale');
        return committedResult(previewToken.replace('preview-', ''));
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one', 'two', 'three']));

    await act(() => current().onBatchCommitValid());

    expect(commitCalls).toEqual(['preview-one', 'preview-two', 'preview-three']);
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['one', 'succeeded'],
      ['two', 'failed'],
      ['three', 'succeeded'],
    ]);
    expect(current().batchOperation.items[0]?.archive?.generatedAt).toEqual(
      new Date('2026-08-14T03:00:00.000Z')
    );
    expect(current().batchOperation.items[1]).toMatchObject({
      preview: { previewToken: 'preview-two' },
      error: 'preview token is stale',
      retry: { action: 'commit', previewToken: 'preview-two' },
    });
    expect(batchPorts.refresh).toHaveBeenCalledTimes(1);
  });

  it('regenerates one review row by cancelling and replacing only its preview', async () => {
    const createCalls: string[] = [];
    const cancelCalls: string[] = [];
    let oneAttempt = 0;
    const batchPorts = ports({
      create: async (sessionId) => {
        createCalls.push(sessionId);
        if (sessionId === 'one') oneAttempt += 1;
        return {
          ...createResult(sessionId),
          preview: preview(
            sessionId,
            `preview-${sessionId}-${sessionId === 'one' ? oneAttempt : 1}`
          ),
        };
      },
      cancel: async (previewToken) => {
        cancelCalls.push(previewToken);
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one', 'two']));

    await act(() => current().onBatchRetry('one'));

    expect(createCalls).toEqual(['one', 'two', 'one']);
    expect(cancelCalls).toEqual(['preview-one-1']);
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'review', preview: { previewToken: 'preview-one-2' } },
      { sessionId: 'two', status: 'review', preview: { previewToken: 'preview-two-1' } },
    ]);
  });

  it('does not generate a replacement when cancelling the prior review preview fails', async () => {
    const createCalls: string[] = [];
    const batchPorts = ports({
      create: async (sessionId) => {
        createCalls.push(sessionId);
        return createResult(sessionId);
      },
      cancel: async () => {
        throw new Error('cancel refused');
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one', 'two']));

    await act(() => current().onBatchRetry('one'));

    expect(createCalls).toEqual(['one', 'two']);
    expect(current().batchOperation.items).toMatchObject([
      {
        sessionId: 'one',
        status: 'failed',
        preview: { previewToken: 'preview-one' },
        error: 'cancel refused',
      },
      { sessionId: 'two', status: 'review', preview: { previewToken: 'preview-two' } },
    ]);
  });

  it('retries a failed commit with the same tracked preview token', async () => {
    const commitCalls: string[] = [];
    let commitAttempt = 0;
    const batchPorts = ports({
      commit: async (previewToken) => {
        commitCalls.push(previewToken);
        commitAttempt += 1;
        if (commitAttempt === 1) throw new Error('stale read');
        return committedResult('one');
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));
    await act(() => current().onBatchCommitValid());

    await act(() => current().onBatchRetry('one'));

    expect(commitCalls).toEqual(['preview-one', 'preview-one']);
    expect(batchPorts.create).toHaveBeenCalledTimes(1);
    expect(current().batchOperation.items).toMatchObject([
      {
        sessionId: 'one',
        status: 'succeeded',
        preview: null,
        archive: { archiveId: 'archive-one' },
      },
    ]);
  });

  it('reset cancels every remaining review preview attempt-all', async () => {
    const cancelCalls: string[] = [];
    const batchPorts = ports({
      cancel: async (previewToken) => {
        cancelCalls.push(previewToken);
        if (previewToken === 'preview-two') throw new Error('already expired');
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['two', 'three']));

    await act(() => current().onBatchReset());

    expect(cancelCalls).toEqual(['preview-two', 'preview-three']);
    expect(current().batchOperation).toMatchObject({
      action: null,
      running: false,
      items: [
        {
          sessionId: 'two',
          status: 'failed',
          preview: { previewToken: 'preview-two' },
          error: 'already expired',
        },
      ],
    });
  });

  it('reset cancels a preview retained by a failed commit', async () => {
    const batchPorts = ports({
      commit: vi.fn(async () => {
        throw new Error('commit refused');
      }),
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));
    await act(() => current().onBatchCommitValid());

    await act(() => current().onBatchReset());

    expect(batchPorts.cancel).toHaveBeenCalledWith('preview-one');
    expect(current().batchOperation).toEqual({ action: null, running: false, items: [] });
  });

  it('reset retries cancellation for a failed cancel row without dropping its token', async () => {
    let cancelAttempt = 0;
    const batchPorts = ports({
      cancel: vi.fn(async () => {
        cancelAttempt += 1;
        if (cancelAttempt === 1) throw new Error('cancel refused');
      }),
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));
    await act(() => current().onBatchCancelPreview('one'));

    await act(() => current().onBatchReset());

    expect(batchPorts.cancel).toHaveBeenCalledTimes(2);
    expect(current().batchOperation).toEqual({ action: null, running: false, items: [] });
  });

  it('reset never cancels a committed row', async () => {
    const batchPorts = ports();
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));
    await act(() => current().onBatchCommitValid());

    await act(() => current().onBatchReset());

    expect(batchPorts.cancel).not.toHaveBeenCalled();
  });

  it('cancels one review preview without cancelling its neighbors', async () => {
    const cancelCalls: string[] = [];
    const batchPorts = ports({
      cancel: async (previewToken) => {
        cancelCalls.push(previewToken);
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one', 'two']));

    await act(() => current().onBatchCancelPreview('two'));

    expect(cancelCalls).toEqual(['preview-two']);
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'review', preview: { previewToken: 'preview-one' } },
      { sessionId: 'two', status: 'cancelled', preview: null },
    ]);
  });

  it('does not persist, cancel, or purge previews merely because the renderer unmounts', async () => {
    const batchPorts = ports();
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchRefine(['one']));

    act(() => renderer?.unmount());
    renderer = undefined;

    expect(batchPorts.cancel).not.toHaveBeenCalled();
    expect(batchPorts.purge).not.toHaveBeenCalled();
  });

  it('runs retain and purge over unique ids in order and keeps each failed row', async () => {
    const retainCalls: string[] = [];
    const purgeCalls: string[] = [];
    const batchPorts = ports({
      retain: async (sessionId, retain) => {
        retainCalls.push(sessionId);
        if (sessionId === 'two') throw new Error('retain locked');
        return {
          ...archive(sessionId),
          generatedAt: new Date('2026-08-14T03:00:00.000Z'),
          purgeAfter: null,
          sourcePurgedAt: null,
          retainSource: retain,
        };
      },
      purge: async (sessionId) => {
        purgeCalls.push(sessionId);
        if (sessionId === 'two') throw new Error('purge locked');
      },
    });
    const current = await renderBatch(batchPorts);

    await act(() => current().onBatchRetainSource(['one', 'two', 'one', 'three'], true));
    expect(retainCalls).toEqual(['one', 'two', 'three']);
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['one', 'succeeded'],
      ['two', 'failed'],
      ['three', 'succeeded'],
    ]);

    await act(() => current().onBatchPurgeSource(['three', 'two', 'three', 'one']));
    expect(purgeCalls).toEqual(['three', 'two', 'one']);
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['three', 'succeeded'],
      ['two', 'failed'],
      ['one', 'succeeded'],
    ]);
    expect(current().batchOperation.items[1]?.error).toBe('purge locked');
    expect(batchPorts.refresh).toHaveBeenCalledTimes(2);
  });

  it('uses one ordered delete batch and keeps failed ids selected', async () => {
    const batchPorts = ports({
      deleteMany: vi.fn(async () => ({
        succeededIds: ['one', 'three'],
        failedIds: ['two'],
        errors: ['two: delete locked'],
      })),
    });
    const current = await renderBatch(batchPorts);

    const result = await act(() => current().onBatchDelete(['one', 'two', 'one', 'three']));

    expect(batchPorts.deleteMany).toHaveBeenCalledWith(['one', 'two', 'three']);
    expect(result).toEqual({
      succeededIds: ['one', 'three'],
      failedIds: ['two'],
      errors: ['two: delete locked'],
    });
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['one', 'succeeded'],
      ['two', 'failed'],
      ['three', 'succeeded'],
    ]);
  });

  it('preserves delete outcomes when refresh fails and retries only the failed id', async () => {
    const deleteCalls: string[] = [];
    const batchPorts = ports({
      deleteMany: (sessionIds) =>
        deleteOriaCoreArchivedSessions(sessionIds, {
          deleteSession: async (sessionId) => {
            deleteCalls.push(sessionId);
            if (sessionId === 'two') throw new Error('delete locked');
          },
          clearApprovalSession: vi.fn(),
          clearSessionTimestamp: vi.fn(),
          clearSessionCwd: vi.fn(),
          refreshSessions: async () => {
            throw new Error('archive list unavailable');
          },
        }),
    });
    const current = await renderBatch(batchPorts);

    const result = await act(() => current().onBatchDelete(['one', 'two']));

    expect(result).toEqual({
      succeededIds: ['one'],
      failedIds: ['two'],
      errors: ['two: delete locked'],
      refreshError: 'archive list unavailable',
    });
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'succeeded', retry: null },
      { sessionId: 'two', status: 'failed', retry: { action: 'delete' } },
    ]);

    await act(() => current().onBatchRetry('two'));

    expect(deleteCalls).toEqual(['one', 'two', 'two']);
  });

  it('uses the same deleteMany batch path for a one-item deletion', async () => {
    const batchPorts = ports();
    const current = await renderBatch(batchPorts);

    await act(() => current().onBatchDelete(['one']));

    expect(batchPorts.deleteMany).toHaveBeenCalledWith(['one']);
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'succeeded' },
    ]);
  });

  it('retries failed retain, purge, and delete with their exact original operation', async () => {
    const retainCalls: Array<[string, boolean]> = [];
    const purgeCalls: string[] = [];
    const deleteCalls: string[][] = [];
    let retainAttempt = 0;
    let purgeAttempt = 0;
    let deleteAttempt = 0;
    const batchPorts = ports({
      retain: async (sessionId, retain) => {
        retainCalls.push([sessionId, retain]);
        retainAttempt += 1;
        if (retainAttempt === 1) throw new Error('retain locked');
        return {
          ...archive(sessionId),
          generatedAt: new Date('2026-08-14T03:00:00.000Z'),
          purgeAfter: null,
          sourcePurgedAt: null,
          retainSource: retain,
        };
      },
      purge: async (sessionId) => {
        purgeCalls.push(sessionId);
        purgeAttempt += 1;
        if (purgeAttempt === 1) throw new Error('purge locked');
      },
      deleteMany: async (sessionIds) => {
        deleteCalls.push(sessionIds);
        deleteAttempt += 1;
        return deleteAttempt === 1
          ? { succeededIds: [], failedIds: ['one'], errors: ['one: delete locked'] }
          : { succeededIds: ['one'], failedIds: [], errors: [] };
      },
    });
    const current = await renderBatch(batchPorts);

    await act(() => current().onBatchRetainSource(['one'], false));
    await act(() => current().onBatchRetry('one'));
    expect(retainCalls).toEqual([
      ['one', false],
      ['one', false],
    ]);

    await act(() => current().onBatchPurgeSource(['one']));
    await act(() => current().onBatchRetry('one'));
    expect(purgeCalls).toEqual(['one', 'one']);

    await act(() => current().onBatchDelete(['one']));
    await act(() => current().onBatchRetry('one'));
    expect(deleteCalls).toEqual([['one'], ['one']]);
    expect(batchPorts.create).not.toHaveBeenCalled();
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'succeeded', preview: null },
    ]);
  });

  it('retries a failed aggregate export through exportMany and never through generation', async () => {
    const exportCalls: string[][] = [];
    let attempt = 0;
    const batchPorts = ports({
      exportMany: async (sessionIds) => {
        exportCalls.push(sessionIds);
        attempt += 1;
        return attempt === 1
          ? {
              cancelled: false,
              filePath: '/tmp/archives.zip',
              succeededIds: ['one'],
              failed: [{ sessionId: 'two', error: 'write failed' }],
            }
          : {
              cancelled: false,
              filePath: '/tmp/archive-two.zip',
              succeededIds: ['two'],
              failed: [],
            };
      },
    });
    const current = await renderBatch(batchPorts);
    await act(() => current().onBatchExport(['one', 'two']));

    await act(() => current().onBatchRetry('two'));

    expect(exportCalls).toEqual([['one', 'two'], ['two']]);
    expect(batchPorts.create).not.toHaveBeenCalled();
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'succeeded' },
      { sessionId: 'two', status: 'succeeded' },
    ]);
  });

  it('leaves every row selected and reports no success when export is cancelled', async () => {
    const cancelled = {
      cancelled: true,
      filePath: null,
      succeededIds: [],
      failed: [],
    };
    const batchPorts = ports({ exportMany: vi.fn(async () => cancelled) });
    const current = await renderBatch(batchPorts);

    const result = await act(() => current().onBatchExport(['one', 'two', 'one']));

    expect(result).toEqual(cancelled);
    expect(batchPorts.exportMany).toHaveBeenCalledWith(['one', 'two']);
    expect(
      current().batchOperation.items.map(({ sessionId, status }) => [sessionId, status])
    ).toEqual([
      ['one', 'pending'],
      ['two', 'pending'],
    ]);
  });

  it('moves every aggregate export row to failed when the export request rejects', async () => {
    const batchPorts = ports({
      exportMany: vi.fn(async () => {
        throw new Error('dialog unavailable');
      }),
    });
    const current = await renderBatch(batchPorts);

    let failure: unknown;
    await act(async () => {
      try {
        await current().onBatchExport(['one', 'two']);
      } catch (cause) {
        failure = cause;
      }
    });
    expect(failure).toEqual(new Error('dialog unavailable'));
    expect(current().batchOperation.items).toMatchObject([
      { sessionId: 'one', status: 'failed', error: 'dialog unavailable' },
      { sessionId: 'two', status: 'failed', error: 'dialog unavailable' },
    ]);
  });

  it('moves every aggregate delete row to failed when the delete request rejects', async () => {
    const batchPorts = ports({
      deleteMany: vi.fn(async () => {
        throw new Error('refresh unavailable');
      }),
    });
    const current = await renderBatch(batchPorts);

    let failure: unknown;
    await act(async () => {
      try {
        await current().onBatchDelete(['one', 'two']);
      } catch (cause) {
        failure = cause;
      }
    });
    expect(failure).toEqual(new Error('refresh unavailable'));
    expect(current().batchOperation.items).toMatchObject([
      {
        sessionId: 'one',
        status: 'failed',
        error: 'refresh unavailable',
        retry: { action: 'delete' },
      },
      {
        sessionId: 'two',
        status: 'failed',
        error: 'refresh unavailable',
        retry: { action: 'delete' },
      },
    ]);

    await act(() => current().onBatchRetry('one'));
    expect(batchPorts.deleteMany).toHaveBeenNthCalledWith(1, ['one', 'two']);
    expect(batchPorts.deleteMany).toHaveBeenNthCalledWith(2, ['one']);
    expect(batchPorts.create).not.toHaveBeenCalled();
  });

  it('filters semantic search results to unique candidate ids', async () => {
    const batchPorts = ports({
      search: vi.fn(async () => ({
        matchedSessionIds: ['outside', 'two', 'one', 'two'],
        failed: [
          {
            profile: 'offline',
            sessionIds: ['outside', 'two', 'two'],
            error: 'profile unavailable',
          },
        ],
      })),
    });
    const current = await renderBatch(batchPorts);

    await expect(current().onSearch('provider', ['one', 'two', 'one'])).resolves.toEqual({
      matchedSessionIds: ['two', 'one'],
      failed: [
        {
          profile: 'offline',
          sessionIds: ['two'],
          error: 'profile unavailable',
        },
      ],
    });
    expect(batchPorts.search).toHaveBeenCalledWith({
      query: 'provider',
      sessionIds: ['one', 'two'],
    });
  });

  it('fences a second batch while the first batch is running', async () => {
    const pending = deferred<OriaCoreSemanticArchiveCreateResult>();
    const createCalls: string[] = [];
    const batchPorts = ports({
      create: async (sessionId) => {
        createCalls.push(sessionId);
        return pending.promise;
      },
    });
    const current = await renderBatch(batchPorts);
    let first!: Promise<void>;
    act(() => {
      first = current().onBatchRefine(['one']);
    });

    await act(() => current().onBatchRefine(['two']));
    expect(createCalls).toEqual(['one']);
    expect(current().batchOperation).toMatchObject({ action: 'refine', running: true });

    await act(async () => {
      pending.resolve(createResult('one'));
      await first;
    });
    expect(current().batchOperation).toMatchObject({ action: 'refine', running: false });
  });
});
