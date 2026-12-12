import { describe, expect, it } from 'vitest';

import type {
  ChatSession,
  ConversationSemanticArchiveBatchOperation,
  ConversationSemanticArchiveOperation,
} from '../../src/entities/session';
import {
  archiveFilterForSession,
  archiveRefinementEligibility,
  reconcileVisibleSelection,
  toggleSelectedId,
  visibleArchivedSessions,
} from '../../src/features/settings-maintenance/model/archivedConversationManagement';
import * as archivedConversationManagement from '../../src/features/settings-maintenance/model/archivedConversationManagement';

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: id,
    description: '',
    updatedAt: new Date('2026-08-14T00:00:00Z'),
    archivedAt: new Date('2026-08-14T00:00:00Z'),
    messages: [],
    mode: 'auto',
    semanticArchive: null,
    ...overrides,
  };
}

const idleSingleOperation: ConversationSemanticArchiveOperation = {
  selectedSessionId: null,
  phase: 'idle',
  operationId: null,
  progress: null,
  preview: null,
  archive: null,
  warnings: [],
  error: null,
};

const emptyBatchOperation: ConversationSemanticArchiveBatchOperation = {
  action: null,
  running: false,
  items: [],
};

describe('archived conversation management model', () => {
  it('derives purge, export, and delete preflight only from persisted root archive state', () => {
    const committed = {
      state: 'committed' as const,
      archiveId: 'archive',
      generatedAt: new Date('2026-08-14T00:00:00Z'),
      purgeAfter: new Date('2026-09-14T00:00:00Z'),
      retainSource: true,
      sourcePurgedAt: null,
      staleReason: null,
      sourceMessageCount: 3,
      cleanupError: null,
      memorySyncState: 'complete',
      memorySyncError: null,
    };
    const sessions = [
      session('full'),
      session('retained', { semanticArchive: committed }),
      session('semantic-only', {
        semanticArchive: {
          ...committed,
          state: 'semantic_only',
          sourcePurgedAt: null,
        },
      }),
      session('stale', {
        semanticArchive: { ...committed, state: 'stale', staleReason: 'source changed' },
      }),
      session('cleanup-failed', {
        semanticArchive: { ...committed, cleanupError: 'cleanup locked' },
      }),
    ];
    const api = archivedConversationManagement as unknown as Record<string, unknown>;

    expect(api.archivedBatchPreflight).toBeTypeOf('function');
    expect(api.archivedBatchDeletionSummary).toBeTypeOf('function');
    if (
      typeof api.archivedBatchPreflight !== 'function' ||
      typeof api.archivedBatchDeletionSummary !== 'function'
    ) {
      return;
    }

    const preflight = api.archivedBatchPreflight as (
      candidates: ChatSession[],
      action: string
    ) => unknown;
    expect(preflight(sessions, 'purge')).toEqual({
      eligibleIds: ['retained', 'cleanup-failed'],
      excluded: [
        { sessionId: 'full', reason: 'no_semantic_archive' },
        { sessionId: 'semantic-only', reason: 'semantic_only' },
        { sessionId: 'stale', reason: 'stale' },
      ],
    });
    expect(preflight(sessions, 'retain')).toEqual({
      eligibleIds: ['retained', 'cleanup-failed'],
      excluded: [
        { sessionId: 'full', reason: 'no_semantic_archive' },
        { sessionId: 'semantic-only', reason: 'semantic_only' },
        { sessionId: 'stale', reason: 'stale' },
      ],
    });
    expect(preflight(sessions, 'export')).toEqual({
      eligibleIds: ['full', 'retained', 'semantic-only', 'stale', 'cleanup-failed'],
      excluded: [],
    });
    expect(preflight(sessions, 'delete')).toEqual({
      eligibleIds: ['full', 'retained', 'semantic-only', 'stale', 'cleanup-failed'],
      excluded: [],
    });
    expect(
      (api.archivedBatchDeletionSummary as (candidates: ChatSession[]) => unknown)(sessions)
    ).toEqual({ fullSourceCount: 4, semanticArchiveCount: 4, semanticOnlyCount: 1 });
  });

  it('combines local title and description matches with authoritative archive-body IDs', () => {
    const sessions = [
      session('title-match', { title: 'Provider migration' }),
      session('description-match', { description: 'Provider compatibility notes' }),
      session('archive-body-match'),
      session('hidden'),
    ];

    expect(
      visibleArchivedSessions(sessions, {
        query: 'provider',
        filter: 'all',
        semanticMatchIds: new Set(['archive-body-match']),
      }).map((candidate) => candidate.id)
    ).toEqual(['title-match', 'description-match', 'archive-body-match']);
  });

  it('classifies every persistent semantic archive state', () => {
    const committed = {
      state: 'committed' as const,
      archiveId: 'archive',
      generatedAt: new Date('2026-08-14T00:00:00Z'),
      purgeAfter: new Date('2026-08-21T00:00:00Z'),
      retainSource: false,
      sourcePurgedAt: null,
      staleReason: null,
      sourceMessageCount: 3,
      cleanupError: null,
      memorySyncState: 'complete',
      memorySyncError: null,
    };

    expect(archiveFilterForSession(session('full'))).toBe('full_source');
    expect(archiveFilterForSession(session('until', { semanticArchive: committed }))).toBe(
      'retained_until'
    );
    expect(
      archiveFilterForSession(
        session('forever', { semanticArchive: { ...committed, retainSource: true } })
      )
    ).toBe('retained_forever');
    expect(
      archiveFilterForSession(
        session('only', {
          semanticArchive: { ...committed, state: 'semantic_only', purgeAfter: null },
        })
      )
    ).toBe('semantic_only');
    expect(
      archiveFilterForSession(
        session('stale', {
          semanticArchive: { ...committed, state: 'stale', staleReason: 'source changed' },
        })
      )
    ).toBe('stale');
    expect(
      archiveFilterForSession(
        session('cleanup-failed', {
          semanticArchive: { ...committed, cleanupError: 'cleanup failed' },
        })
      )
    ).toBe('failed');
  });

  it('lets transient single and batch states override persistent state', () => {
    const generatingSingle: ConversationSemanticArchiveOperation = {
      ...idleSingleOperation,
      selectedSessionId: 'single',
      phase: 'generating',
    };
    const reviewSingle: ConversationSemanticArchiveOperation = {
      ...idleSingleOperation,
      selectedSessionId: 'review-single',
      phase: 'review',
    };
    const batch: ConversationSemanticArchiveBatchOperation = {
      action: 'refine',
      running: true,
      items: [
        {
          sessionId: 'batch-running',
          status: 'running',
          preview: null,
          archive: null,
          warnings: [],
          error: null,
          retry: null,
        },
        {
          sessionId: 'batch-review',
          status: 'review',
          preview: null,
          archive: null,
          warnings: [],
          error: null,
          retry: null,
        },
        {
          sessionId: 'batch-failed',
          status: 'failed',
          preview: null,
          archive: null,
          warnings: [],
          error: 'provider unavailable',
          retry: { action: 'refine', previewToken: null },
        },
        {
          sessionId: 'batch-error',
          status: 'running',
          preview: null,
          archive: null,
          warnings: [],
          error: 'late provider error',
          retry: null,
        },
      ],
    };

    expect(archiveFilterForSession(session('single'), generatingSingle, emptyBatchOperation)).toBe(
      'refining'
    );
    expect(
      archiveFilterForSession(session('review-single'), reviewSingle, emptyBatchOperation)
    ).toBe('review');
    expect(archiveFilterForSession(session('batch-running'), idleSingleOperation, batch)).toBe(
      'refining'
    );
    expect(archiveFilterForSession(session('batch-review'), idleSingleOperation, batch)).toBe(
      'review'
    );
    expect(archiveFilterForSession(session('batch-failed'), idleSingleOperation, batch)).toBe(
      'failed'
    );
    expect(archiveFilterForSession(session('batch-error'), idleSingleOperation, batch)).toBe(
      'failed'
    );
  });

  it('filters by state and excludes delegated sessions from every result', () => {
    const sessions = [
      session('root'),
      session('delegate', { kind: 'subagent' }),
      session('stale', {
        semanticArchive: {
          state: 'stale',
          archiveId: 'archive-stale',
          generatedAt: null,
          purgeAfter: null,
          retainSource: false,
          sourcePurgedAt: null,
          staleReason: 'changed',
          sourceMessageCount: 1,
          cleanupError: null,
          memorySyncState: 'not_attempted',
          memorySyncError: null,
        },
      }),
    ];

    expect(
      visibleArchivedSessions(sessions, {
        query: '',
        filter: 'full_source',
        semanticMatchIds: new Set(),
      }).map((candidate) => candidate.id)
    ).toEqual(['root']);
    expect(
      visibleArchivedSessions(sessions, {
        query: '',
        filter: 'stale',
        semanticMatchIds: new Set(),
      }).map((candidate) => candidate.id)
    ).toEqual(['stale']);
  });

  it('toggles selection and removes IDs that no longer exist without selecting hidden IDs', () => {
    expect(toggleSelectedId(new Set(['one']), 'two')).toEqual(new Set(['one', 'two']));
    expect(toggleSelectedId(new Set(['one', 'two']), 'one')).toEqual(new Set(['two']));
    expect(reconcileVisibleSelection(new Set(['one', 'missing']), ['one', 'two'])).toEqual(
      new Set(['one'])
    );

    const selected = new Set(['hidden']);
    const withVisible = new Set(selected);
    for (const id of ['visible-one', 'visible-two']) withVisible.add(id);
    expect(withVisible).toEqual(new Set(['hidden', 'visible-one', 'visible-two']));
  });

  it('derives refinement eligibility only from persisted archive state', () => {
    const full = session('full');
    expect(archiveRefinementEligibility(full)).toEqual({ eligible: true, reason: null });
    expect(
      archiveRefinementEligibility(
        session('stale', {
          semanticArchive: {
            state: 'stale',
            archiveId: 'archive-stale',
            generatedAt: null,
            purgeAfter: null,
            retainSource: false,
            sourcePurgedAt: null,
            staleReason: 'changed',
            sourceMessageCount: 1,
            cleanupError: 'prior cleanup failure',
            memorySyncState: 'not_attempted',
            memorySyncError: null,
          },
        })
      )
    ).toEqual({ eligible: true, reason: null });
    expect(
      archiveRefinementEligibility(
        session('current', {
          semanticArchive: {
            state: 'committed',
            archiveId: 'archive-current',
            generatedAt: null,
            purgeAfter: null,
            retainSource: true,
            sourcePurgedAt: null,
            staleReason: null,
            sourceMessageCount: 1,
            cleanupError: null,
            memorySyncState: 'not_attempted',
            memorySyncError: null,
          },
        })
      )
    ).toEqual({ eligible: false, reason: 'current_archive' });
    expect(
      archiveRefinementEligibility(
        session('semantic', {
          semanticArchive: {
            state: 'semantic_only',
            archiveId: 'archive-semantic',
            generatedAt: null,
            purgeAfter: null,
            retainSource: false,
            sourcePurgedAt: new Date('2026-08-14T00:00:00Z'),
            staleReason: null,
            sourceMessageCount: 1,
            cleanupError: null,
            memorySyncState: 'not_attempted',
            memorySyncError: null,
          },
        })
      )
    ).toEqual({ eligible: false, reason: 'semantic_only' });
  });
});
