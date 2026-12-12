import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ConversationArchiveBatchExportResult,
  ConversationSemanticArchiveBatchItem,
  ConversationSemanticArchiveBatchOperation,
  ConversationSemanticArchiveRecord,
  ConversationSemanticArchiveSearchResult,
} from '../../../entities/session';
import {
  projectOriaCoreSemanticArchiveBatchPreview,
  projectOriaCoreSemanticArchiveBatchRecord,
} from '../model/projectOriaCoreProductShell';
import type { OriaCoreSessionBatchResult } from '../model/runOriaCoreSessionBatch';
import type {
  OriaCoreSemanticArchivePreviewView,
  OriaCoreSemanticArchiveRecordView,
} from '../model/types';

export interface OriaCoreSemanticArchiveCreateResult {
  operationId: string;
  state: 'preview';
  preview: OriaCoreSemanticArchivePreviewView;
  warnings: Array<{ kind: string; message: string }>;
}

export type OriaCoreSemanticArchiveGetResult =
  | { state: 'preview'; preview: OriaCoreSemanticArchivePreviewView }
  | {
      state: 'committed' | 'semantic_only' | 'stale';
      archive: OriaCoreSemanticArchiveRecordView;
    };

export interface OriaCoreSemanticArchiveBatchPorts {
  create(sessionId: string): Promise<OriaCoreSemanticArchiveCreateResult>;
  commit(previewToken: string): Promise<OriaCoreSemanticArchiveGetResult>;
  cancel(previewToken: string): Promise<void>;
  retain(sessionId: string, retain: boolean): Promise<ConversationSemanticArchiveRecord>;
  purge(sessionId: string): Promise<void>;
  exportMany(sessionIds: string[]): Promise<ConversationArchiveBatchExportResult>;
  deleteMany(sessionIds: string[]): Promise<OriaCoreSessionBatchResult>;
  search(input: {
    query: string;
    sessionIds: string[];
  }): Promise<ConversationSemanticArchiveSearchResult>;
  refresh(): Promise<void>;
}

const emptyBatchOperation: ConversationSemanticArchiveBatchOperation = {
  action: null,
  running: false,
  items: [],
};

function uniqueIds(sessionIds: readonly string[]): string[] {
  return [...new Set(sessionIds)];
}

function emptyItem(sessionId: string): ConversationSemanticArchiveBatchItem {
  return {
    sessionId,
    status: 'pending',
    preview: null,
    archive: null,
    warnings: [],
    error: null,
    retry: null,
  };
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function errorForSession(result: OriaCoreSessionBatchResult, sessionId: string): string {
  const prefix = `${sessionId}: `;
  const error = result.errors.find((candidate) => candidate.startsWith(prefix));
  return error ? error.slice(prefix.length) : 'Delete failed.';
}

function hasUncommittedPreview(items: readonly ConversationSemanticArchiveBatchItem[]): boolean {
  return items.some((item) => item.preview && !item.archive);
}

export function useOriaCoreSemanticArchiveBatch(ports: OriaCoreSemanticArchiveBatchPorts) {
  const [batchOperation, setBatchOperation] =
    useState<ConversationSemanticArchiveBatchOperation>(emptyBatchOperation);
  const operationRef = useRef(batchOperation);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const update = useCallback(
    (
      project: (
        current: ConversationSemanticArchiveBatchOperation
      ) => ConversationSemanticArchiveBatchOperation
    ) => {
      const next = project(operationRef.current);
      operationRef.current = next;
      if (mountedRef.current) setBatchOperation(next);
    },
    []
  );

  const replaceItem = useCallback(
    (
      sessionId: string,
      project: (
        current: ConversationSemanticArchiveBatchItem
      ) => ConversationSemanticArchiveBatchItem
    ) => {
      update((current) => ({
        ...current,
        items: current.items.map((item) => (item.sessionId === sessionId ? project(item) : item)),
      }));
    },
    [update]
  );

  const begin = useCallback(
    (
      action: ConversationSemanticArchiveBatchOperation['action'],
      items?: ConversationSemanticArchiveBatchItem[]
    ) => {
      if (runningRef.current) return false;
      runningRef.current = true;
      update((current) => ({
        action,
        running: true,
        items: items ?? current.items,
      }));
      return true;
    },
    [update]
  );

  const finish = useCallback(() => {
    runningRef.current = false;
    update((current) => ({ ...current, running: false }));
  }, [update]);

  const itemsFor = useCallback((sessionIds: readonly string[]) => {
    const existing = new Map(
      operationRef.current.items.map((item) => [item.sessionId, item] as const)
    );
    return uniqueIds(sessionIds).map(
      (sessionId) => existing.get(sessionId) ?? emptyItem(sessionId)
    );
  }, []);

  const onBatchRefine = useCallback(
    async (sessionIds: readonly string[]) => {
      if (hasUncommittedPreview(operationRef.current.items)) return;
      const items = uniqueIds(sessionIds).map(emptyItem);
      if (!begin('refine', items)) return;
      try {
        for (const { sessionId } of items) {
          replaceItem(sessionId, (item) => ({ ...item, status: 'running', error: null }));
          try {
            const result = await ports.create(sessionId);
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'review',
              preview: projectOriaCoreSemanticArchiveBatchPreview(result.preview),
              archive: null,
              warnings: result.warnings,
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'failed',
              error: message(cause),
              retry: { action: 'refine', previewToken: null },
            }));
          }
        }
      } finally {
        finish();
      }
    },
    [begin, finish, ports, replaceItem]
  );

  const onBatchCommitValid = useCallback(async () => {
    const eligible = operationRef.current.items.filter(
      (item) => item.status === 'review' && item.preview
    );
    if (!eligible.length || !begin('commit')) return;
    try {
      for (const item of eligible) {
        const previewToken = item.preview!.previewToken;
        replaceItem(item.sessionId, (current) => ({
          ...current,
          status: 'running',
          error: null,
        }));
        try {
          const result = await ports.commit(previewToken);
          if (result.state === 'preview') {
            throw new Error('Semantic archive commit did not complete.');
          }
          replaceItem(item.sessionId, (current) => ({
            ...current,
            status: 'succeeded',
            preview: null,
            archive: projectOriaCoreSemanticArchiveBatchRecord(result.archive),
            error: null,
            retry: null,
          }));
        } catch (cause) {
          replaceItem(item.sessionId, (current) => ({
            ...current,
            status: 'failed',
            error: message(cause),
            retry: { action: 'commit', previewToken },
          }));
        }
      }
      await ports.refresh();
    } finally {
      finish();
    }
  }, [begin, finish, ports, replaceItem]);

  const onBatchRetry = useCallback(
    async (sessionId: string) => {
      const item = operationRef.current.items.find(
        (candidate) => candidate.sessionId === sessionId
      );
      const retry =
        item?.status === 'review' && item.preview
          ? ({ action: 'refine', previewToken: item.preview.previewToken } as const)
          : item?.status === 'failed'
            ? item.retry
            : null;
      if (!item || !retry || !begin(retry.action)) return;
      replaceItem(sessionId, (current) => ({ ...current, status: 'running', error: null }));
      try {
        if (retry.action === 'refine') {
          if (retry.previewToken) {
            try {
              await ports.cancel(retry.previewToken);
              replaceItem(sessionId, (current) => ({ ...current, preview: null }));
            } catch (cause) {
              replaceItem(sessionId, (current) => ({
                ...current,
                status: 'failed',
                error: message(cause),
                retry,
              }));
              return;
            }
          }
          try {
            const result = await ports.create(sessionId);
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'review',
              preview: projectOriaCoreSemanticArchiveBatchPreview(result.preview),
              archive: null,
              warnings: result.warnings,
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'failed',
              error: message(cause),
              retry: { action: 'refine', previewToken: null },
            }));
          }
          return;
        }

        if (retry.action === 'commit') {
          try {
            const result = await ports.commit(retry.previewToken);
            if (result.state === 'preview') {
              throw new Error('Semantic archive commit did not complete.');
            }
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'succeeded',
              preview: null,
              archive: projectOriaCoreSemanticArchiveBatchRecord(result.archive),
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'failed',
              error: message(cause),
              retry,
            }));
          }
          await ports.refresh();
          return;
        }

        if (retry.action === 'retain' || retry.action === 'resume_cleanup') {
          try {
            const archive = await ports.retain(sessionId, retry.retain);
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'succeeded',
              archive,
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'failed',
              error: message(cause),
              retry,
            }));
          }
          await ports.refresh();
          return;
        }

        if (retry.action === 'purge') {
          try {
            await ports.purge(sessionId);
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'succeeded',
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'failed',
              error: message(cause),
              retry,
            }));
          }
          await ports.refresh();
          return;
        }

        if (retry.action === 'export') {
          try {
            const result = await ports.exportMany([sessionId]);
            if (result.cancelled) {
              replaceItem(sessionId, () => item);
            } else {
              const failure = result.failed.find((candidate) => candidate.sessionId === sessionId);
              replaceItem(sessionId, (current) =>
                result.succeededIds.includes(sessionId)
                  ? { ...current, status: 'succeeded', error: null, retry: null }
                  : {
                      ...current,
                      status: 'failed',
                      error: failure?.error ?? 'Export failed.',
                      retry,
                    }
              );
            }
          } catch (cause) {
            replaceItem(sessionId, (current) => ({
              ...current,
              status: 'failed',
              error: message(cause),
              retry,
            }));
          }
          return;
        }

        try {
          const result = await ports.deleteMany([sessionId]);
          replaceItem(sessionId, (current) =>
            result.succeededIds.includes(sessionId)
              ? { ...current, status: 'succeeded', error: null, retry: null }
              : {
                  ...current,
                  status: 'failed',
                  error: errorForSession(result, sessionId),
                  retry,
                }
          );
        } catch (cause) {
          replaceItem(sessionId, (current) => ({
            ...current,
            status: 'failed',
            error: message(cause),
            retry,
          }));
        }
      } finally {
        finish();
      }
    },
    [begin, finish, ports, replaceItem]
  );

  const onBatchCancelPreview = useCallback(
    async (sessionId: string) => {
      const item = operationRef.current.items.find(
        (candidate) => candidate.sessionId === sessionId
      );
      if (!item?.preview || item.status === 'succeeded' || !begin(operationRef.current.action)) {
        return;
      }
      const previewToken = item.preview.previewToken;
      replaceItem(sessionId, (current) => ({ ...current, status: 'running', error: null }));
      try {
        await ports.cancel(previewToken);
        replaceItem(sessionId, (current) => ({
          ...current,
          status: 'cancelled',
          preview: null,
          error: null,
          retry: null,
        }));
      } catch (cause) {
        replaceItem(sessionId, (current) => ({
          ...current,
          status: 'failed',
          error: message(cause),
          retry: { action: 'refine', previewToken },
        }));
      } finally {
        finish();
      }
    },
    [begin, finish, ports, replaceItem]
  );

  const onBatchRetainSource = useCallback(
    async (sessionIds: readonly string[], retain: boolean) => {
      if (hasUncommittedPreview(operationRef.current.items)) return;
      const items = itemsFor(sessionIds).map((item) => ({
        ...item,
        status: 'pending' as const,
        error: null,
      }));
      if (!begin(retain ? 'retain' : 'resume_cleanup', items)) return;
      try {
        for (const { sessionId } of items) {
          replaceItem(sessionId, (item) => ({ ...item, status: 'running', error: null }));
          try {
            const archive = await ports.retain(sessionId, retain);
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'succeeded',
              archive,
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'failed',
              error: message(cause),
              retry: {
                action: retain ? 'retain' : 'resume_cleanup',
                retain,
              },
            }));
          }
        }
        await ports.refresh();
      } finally {
        finish();
      }
    },
    [begin, finish, itemsFor, ports, replaceItem]
  );

  const onBatchPurgeSource = useCallback(
    async (sessionIds: readonly string[]) => {
      if (hasUncommittedPreview(operationRef.current.items)) return;
      const items = itemsFor(sessionIds).map((item) => ({
        ...item,
        status: 'pending' as const,
        error: null,
      }));
      if (!begin('purge', items)) return;
      try {
        for (const { sessionId } of items) {
          replaceItem(sessionId, (item) => ({ ...item, status: 'running', error: null }));
          try {
            await ports.purge(sessionId);
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'succeeded',
              error: null,
              retry: null,
            }));
          } catch (cause) {
            replaceItem(sessionId, (item) => ({
              ...item,
              status: 'failed',
              error: message(cause),
              retry: { action: 'purge' },
            }));
          }
        }
        await ports.refresh();
      } finally {
        finish();
      }
    },
    [begin, finish, itemsFor, ports, replaceItem]
  );

  const onBatchExport = useCallback(
    async (sessionIds: readonly string[]) => {
      if (hasUncommittedPreview(operationRef.current.items)) return undefined;
      const items = itemsFor(sessionIds);
      const ids = items.map((item) => item.sessionId);
      if (!begin('export', items)) return undefined;
      update((current) => ({
        ...current,
        items: current.items.map((item) => ({ ...item, status: 'running', error: null })),
      }));
      try {
        const result = await ports.exportMany(ids);
        if (result.cancelled) {
          update((current) => ({ ...current, items }));
          return result;
        }
        const succeeded = new Set(result.succeededIds);
        const failed = new Map(result.failed.map((item) => [item.sessionId, item.error]));
        update((current) => ({
          ...current,
          items: current.items.map((item) =>
            succeeded.has(item.sessionId)
              ? { ...item, status: 'succeeded', error: null, retry: null }
              : {
                  ...item,
                  status: 'failed',
                  error: failed.get(item.sessionId) ?? 'Export failed.',
                  retry: { action: 'export' },
                }
          ),
        }));
        return result;
      } catch (cause) {
        const error = message(cause);
        update((current) => ({
          ...current,
          items: current.items.map((item) => ({
            ...item,
            status: 'failed',
            error,
            retry: { action: 'export' },
          })),
        }));
        throw cause;
      } finally {
        finish();
      }
    },
    [begin, finish, itemsFor, ports, update]
  );

  const onBatchDelete = useCallback(
    async (sessionIds: readonly string[]) => {
      if (hasUncommittedPreview(operationRef.current.items)) return undefined;
      const items = itemsFor(sessionIds);
      const ids = items.map((item) => item.sessionId);
      if (!begin('delete', items)) return undefined;
      update((current) => ({
        ...current,
        items: current.items.map((item) => ({ ...item, status: 'running', error: null })),
      }));
      try {
        const result = await ports.deleteMany(ids);
        const succeeded = new Set(result.succeededIds);
        const failed = new Set(result.failedIds);
        update((current) => ({
          ...current,
          items: current.items.map((item) =>
            succeeded.has(item.sessionId)
              ? { ...item, status: 'succeeded', error: null, retry: null }
              : {
                  ...item,
                  status: 'failed',
                  error: failed.has(item.sessionId)
                    ? errorForSession(result, item.sessionId)
                    : 'Delete failed.',
                  retry: { action: 'delete' },
                }
          ),
        }));
        return result;
      } catch (cause) {
        const error = message(cause);
        update((current) => ({
          ...current,
          items: current.items.map((item) => ({
            ...item,
            status: 'failed',
            error,
            retry: { action: 'delete' },
          })),
        }));
        throw cause;
      } finally {
        finish();
      }
    },
    [begin, finish, itemsFor, ports, update]
  );

  const onBatchReset = useCallback(async () => {
    const previews = operationRef.current.items.filter((item) => item.preview && !item.archive);
    if (!begin(null)) return;
    try {
      for (const item of previews) {
        replaceItem(item.sessionId, (current) => ({
          ...current,
          status: 'running',
          error: null,
        }));
        try {
          await ports.cancel(item.preview!.previewToken);
          replaceItem(item.sessionId, (current) => ({
            ...current,
            status: 'cancelled',
            preview: null,
            error: null,
            retry: null,
          }));
        } catch (cause) {
          replaceItem(item.sessionId, (current) => ({
            ...current,
            status: 'failed',
            error: message(cause),
            retry: { action: 'refine', previewToken: item.preview!.previewToken },
          }));
        }
      }
    } finally {
      runningRef.current = false;
      const next: ConversationSemanticArchiveBatchOperation = {
        action: null,
        running: false,
        items: operationRef.current.items.filter((item) => item.preview && !item.archive),
      };
      operationRef.current = next;
      if (mountedRef.current) setBatchOperation(next);
    }
  }, [begin, ports, replaceItem]);

  const onSearch = useCallback(
    async (query: string, sessionIds: readonly string[]) => {
      const ids = uniqueIds(sessionIds);
      const candidates = new Set(ids);
      const result = await ports.search({ query, sessionIds: ids });
      return {
        matchedSessionIds: uniqueIds(result.matchedSessionIds).filter((sessionId) =>
          candidates.has(sessionId)
        ),
        failed: result.failed
          .map((failure) => ({
            ...failure,
            sessionIds: uniqueIds(failure.sessionIds).filter((sessionId) =>
              candidates.has(sessionId)
            ),
          }))
          .filter((failure) => failure.sessionIds.length > 0),
      };
    },
    [ports]
  );

  return {
    batchOperation,
    onBatchRefine,
    onBatchCommitValid,
    onBatchRetry,
    onBatchCancelPreview,
    onBatchRetainSource,
    onBatchPurgeSource,
    onBatchExport,
    onBatchDelete,
    onBatchReset,
    onSearch,
  };
}
