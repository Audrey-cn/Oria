import { act, create, type RenderedTree } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatSession, ConversationProfileHandoffWorkflow } from '../../src/entities/session';
import { buildProfileHandoffWorkflowDeletionPreflight } from '../../src/features/settings-maintenance/model/archivedConversationManagement';
import { ArchivedConversationManager } from '../../src/features/settings-maintenance/ui/ArchivedConversationManager';
import {
  deleteOriaCoreArchivedSessions,
  mutateOriaCoreProfileHandoffWorkflow,
  renameOriaCoreProfileHandoffWorkflow,
} from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { useConfirmStore } from '../../src/shared/ui';
import type { AppSettings } from '../../src/types';
import { ProfileHandoffWorkflowMenu } from '../../src/widgets/codex-shell/ui/ProfileHandoffWorkflowMenu';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';

const mounted: RenderedTree[] = [];

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount());
  }
  if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
  vi.unstubAllGlobals();
});

function archivedSession(
  id: string,
  profile: string | null,
  storedSessionId: string,
  overrides: Partial<ChatSession> = {}
): ChatSession {
  return {
    id,
    storedSessionId,
    title: `${profile ?? 'main'} segment`,
    description: '',
    updatedAt: new Date('2026-08-14T00:00:00.000Z'),
    archivedAt: new Date('2026-08-14T00:00:00.000Z'),
    messages: [],
    mode: 'auto',
    oriaCoreProfile: profile,
    ...overrides,
  };
}

const workflow: ConversationProfileHandoffWorkflow = {
  workflowId: 'workflow-1',
  title: 'Appointment conversion review',
  root: { profile: null, storedSessionId: 'source-a' },
  archivedAt: null,
  segments: [
    {
      sessionId: 'public-a',
      durable: { profile: null, storedSessionId: 'source-a' },
      handoffId: null,
      from: null,
      ordinal: 0,
      title: 'Original diagnosis',
      profileAvailable: true,
      deleted: false,
    },
    {
      sessionId: 'public-b',
      durable: { profile: 'compliance', storedSessionId: 'review-b' },
      handoffId: 'handoff-b',
      from: { profile: null, storedSessionId: 'source-a' },
      ordinal: 1,
      title: 'Compliance review',
      profileAvailable: true,
      deleted: false,
    },
    {
      sessionId: 'public-c',
      durable: { profile: 'qa', storedSessionId: 'verify-c' },
      handoffId: 'handoff-c',
      from: { profile: 'compliance', storedSessionId: 'review-b' },
      ordinal: 2,
      title: 'QA verification',
      profileAvailable: true,
      deleted: false,
    },
  ],
};

describe('Oria Core profile handoff workflow lifecycle', () => {
  it('archives attempt-all and never marks a partially failed workflow fully archived', async () => {
    const memberCalls: Array<{ sessionId: string; archived: boolean }> = [];
    const workflowCalls: Array<{ workflowId: string; archived: boolean }> = [];

    const result = await mutateOriaCoreProfileHandoffWorkflow(workflow, true, {
      setSessionArchived: async (sessionId, archived) => {
        memberCalls.push({ sessionId, archived });
        if (sessionId === 'public-b') throw new Error('profile offline');
      },
      setWorkflowArchived: async (workflowId, archived) => {
        workflowCalls.push({ workflowId, archived });
      },
      refreshSessions: async () => undefined,
    });

    expect(memberCalls).toEqual([
      { sessionId: 'public-a', archived: true },
      { sessionId: 'public-b', archived: true },
      { sessionId: 'public-c', archived: true },
    ]);
    expect(result).toEqual({
      succeededIds: ['public-a', 'public-c'],
      failed: [{ sessionId: 'public-b', profile: 'compliance', error: 'profile offline' }],
    });
    expect(workflowCalls).toEqual([]);
  });

  it('restores every resolvable member and records workflow state only after all succeed', async () => {
    const memberCalls: Array<{ sessionId: string; archived: boolean }> = [];
    const workflowCalls: Array<{ workflowId: string; archived: boolean }> = [];

    const result = await mutateOriaCoreProfileHandoffWorkflow(
      { ...workflow, archivedAt: new Date('2026-08-14T01:00:00.000Z') },
      false,
      {
        setSessionArchived: async (sessionId, archived) => {
          memberCalls.push({ sessionId, archived });
        },
        setWorkflowArchived: async (workflowId, archived) => {
          workflowCalls.push({ workflowId, archived });
        },
        refreshSessions: async () => undefined,
      }
    );

    expect(result).toEqual({
      succeededIds: ['public-a', 'public-b', 'public-c'],
      failed: [],
    });
    expect(memberCalls.every((call) => call.archived === false)).toBe(true);
    expect(workflowCalls).toEqual([{ workflowId: 'workflow-1', archived: false }]);
  });

  it('preserves exact mutation outcomes when the authoritative refresh fails', async () => {
    const result = await mutateOriaCoreProfileHandoffWorkflow(workflow, true, {
      setSessionArchived: async (sessionId) => {
        if (sessionId === 'public-c') throw new Error('permission denied');
      },
      setWorkflowArchived: async () => undefined,
      refreshSessions: async () => {
        throw new Error('catalog unavailable');
      },
    });

    expect(result).toEqual({
      succeededIds: ['public-a', 'public-b'],
      failed: [{ sessionId: 'public-c', profile: 'qa', error: 'permission denied' }],
      refreshError: 'catalog unavailable',
    });
  });

  it('renames only the authoritative workflow title and leaves every segment title untouched', async () => {
    const before = workflow.segments.map((segment) => segment.title);
    const rename = vi.fn(async () => undefined);

    await renameOriaCoreProfileHandoffWorkflow(workflow, 'Regulatory launch review', {
      renameWorkflow: rename,
      refreshSessions: async () => undefined,
    });

    expect(rename).toHaveBeenCalledWith('workflow-1', 'Regulatory launch review');
    expect(workflow.segments.map((segment) => segment.title)).toEqual(before);
  });

  it('builds reviewed deletion from exact Profile identities and excludes structural gaps', () => {
    const archivedA = archivedSession('public-a', null, 'source-a');
    const archivedB = archivedSession('public-b', 'compliance', 'review-b', {
      semanticArchive: {
        state: 'semantic_only',
        archiveId: 'archive-b',
        generatedAt: new Date('2026-08-14T01:00:00.000Z'),
        purgeAfter: null,
        retainSource: false,
        sourcePurgedAt: new Date('2026-08-14T02:00:00.000Z'),
        staleReason: null,
        sourceMessageCount: 4,
        cleanupError: null,
        memorySyncState: 'complete',
        memorySyncError: null,
      },
    });
    const structuralWorkflow: ConversationProfileHandoffWorkflow = {
      ...workflow,
      archivedAt: new Date('2026-08-14T03:00:00.000Z'),
      segments: [
        workflow.segments[0]!,
        workflow.segments[1]!,
        { ...workflow.segments[2]!, sessionId: null, profileAvailable: false },
        {
          sessionId: null,
          durable: { profile: 'legal', storedSessionId: 'deleted-d' },
          handoffId: 'handoff-d',
          from: { profile: 'qa', storedSessionId: 'verify-c' },
          ordinal: 3,
          title: 'Deleted legal review',
          profileAvailable: true,
          deleted: true,
        },
      ],
    };

    const preflight = buildProfileHandoffWorkflowDeletionPreflight(
      structuralWorkflow,
      [archivedA, archivedB],
      new Set(['public-b'])
    );

    expect(preflight).toEqual({
      workflowId: 'workflow-1',
      title: 'Appointment conversion review',
      includedIds: ['public-a'],
      profiles: [
        { profile: null, includedIds: ['public-a'], excludedCount: 0 },
        { profile: 'compliance', includedIds: [], excludedCount: 1 },
        { profile: 'qa', includedIds: [], excludedCount: 1 },
        { profile: 'legal', includedIds: [], excludedCount: 1 },
      ],
      counts: {
        fullSource: 1,
        semanticOnly: 0,
        tombstone: 1,
        unavailable: 1,
        excluded: 3,
      },
      exclusions: [
        { sessionId: 'public-b', profile: 'compliance', reason: 'user_excluded' },
        { sessionId: null, profile: 'qa', reason: 'unavailable' },
        { sessionId: null, profile: 'legal', reason: 'tombstone' },
      ],
    });
  });

  it('records lineage tombstones only for archived sessions Hermes actually deleted', async () => {
    const tombstones: string[] = [];

    const result = await deleteOriaCoreArchivedSessions(['public-a', 'public-b'], {
      deleteSession: async (sessionId) => {
        if (sessionId === 'public-b') throw new Error('database locked');
      },
      recordProfileHandoffTombstone: async (sessionId) => {
        tombstones.push(sessionId);
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => undefined,
    });

    expect(result).toEqual({
      succeededIds: ['public-a'],
      failedIds: ['public-b'],
      errors: ['public-b: database locked'],
    });
    expect(tombstones).toEqual(['public-a']);
  });

  it('does not create profile lineage tombstones for ordinary archived conversations', async () => {
    const tombstones: string[] = [];

    const result = await deleteOriaCoreArchivedSessions(['ordinary'], {
      deleteSession: async () => undefined,
      shouldRecordProfileHandoffTombstone: () => false,
      recordProfileHandoffTombstone: async (sessionId) => {
        tombstones.push(sessionId);
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => undefined,
    });

    expect(result.succeededIds).toEqual(['ordinary']);
    expect(tombstones).toEqual([]);
  });

  it('retries a failed tombstone without deleting the already deleted session twice', async () => {
    const pendingTombstones = new Set<string>();
    const deletes: string[] = [];
    const tombstones: string[] = [];
    let refreshes = 0;
    let failTombstone = true;
    const ports = {
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        tombstones.push(sessionId);
        if (failTombstone) throw new Error('lineage locked');
      },
      pendingTombstoneSessionIds: pendingTombstones,
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => {
        refreshes += 1;
      },
    };

    const first = await deleteOriaCoreArchivedSessions(['public-b'], ports);
    expect(first).toEqual({
      succeededIds: [],
      failedIds: ['public-b'],
      errors: ['public-b: lineage locked'],
    });
    expect(pendingTombstones).toEqual(new Set(['public-b']));
    expect(refreshes).toBe(0);

    failTombstone = false;
    const retry = await deleteOriaCoreArchivedSessions(['public-b'], ports);

    expect(retry).toEqual({ succeededIds: ['public-b'], failedIds: [], errors: [] });
    expect(deletes).toEqual(['public-b']);
    expect(tombstones).toEqual(['public-b', 'public-b']);
    expect(pendingTombstones.size).toBe(0);
    expect(refreshes).toBe(1);
  });

  it('retries only the incomplete tombstone after a mixed workflow deletion batch', async () => {
    const deletionLedger = {
      pendingTombstoneSessionIds: new Set<string>(),
      completedUnrefreshedSessionIds: new Set<string>(),
      inFlightBySessionId: new Map<string, Promise<void>>(),
      refreshInFlight: null,
    };
    const deletes: string[] = [];
    const tombstones: string[] = [];
    let failSecondTombstone = true;
    let refreshes = 0;
    const ports = {
      deletionLedger,
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        tombstones.push(sessionId);
        if (sessionId === 'public-b' && failSecondTombstone) throw new Error('lineage locked');
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => {
        refreshes += 1;
      },
    };

    const first = await deleteOriaCoreArchivedSessions(['public-a', 'public-b'], ports);

    expect(first).toEqual({
      succeededIds: ['public-a'],
      failedIds: ['public-b'],
      errors: ['public-b: lineage locked'],
    });
    expect(deletes).toEqual(['public-a', 'public-b']);
    expect(tombstones).toEqual(['public-a', 'public-b']);
    expect(refreshes).toBe(0);

    failSecondTombstone = false;
    const retry = await deleteOriaCoreArchivedSessions(['public-a', 'public-b'], ports);

    expect(retry).toEqual({
      succeededIds: ['public-a', 'public-b'],
      failedIds: [],
      errors: [],
    });
    expect(deletes).toEqual(['public-a', 'public-b']);
    expect(tombstones).toEqual(['public-a', 'public-b', 'public-b']);
    expect(refreshes).toBe(1);
  });

  it('keeps completed deletion outcomes durable when refresh fails', async () => {
    const deletionLedger = {
      pendingTombstoneSessionIds: new Set<string>(),
      completedUnrefreshedSessionIds: new Set<string>(),
      inFlightBySessionId: new Map<string, Promise<void>>(),
      refreshInFlight: null,
    };
    const deletes: string[] = [];
    const tombstones: string[] = [];
    let refreshFails = true;
    const ports = {
      deletionLedger,
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        tombstones.push(sessionId);
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => {
        if (refreshFails) throw new Error('refresh offline');
      },
    };

    const first = await deleteOriaCoreArchivedSessions(['public-a', 'public-b'], ports);
    expect(first).toEqual({
      succeededIds: ['public-a', 'public-b'],
      failedIds: [],
      errors: [],
      refreshError: 'refresh offline',
    });

    refreshFails = false;
    const retry = await deleteOriaCoreArchivedSessions(['public-a', 'public-b'], ports);

    expect(retry).toEqual({
      succeededIds: ['public-a', 'public-b'],
      failedIds: [],
      errors: [],
    });
    expect(deletes).toEqual(['public-a', 'public-b']);
    expect(tombstones).toEqual(['public-a', 'public-b']);
  });

  it('coalesces overlapping workflow deletion attempts for the same session', async () => {
    const deletionLedger = {
      pendingTombstoneSessionIds: new Set<string>(),
      completedUnrefreshedSessionIds: new Set<string>(),
      inFlightBySessionId: new Map<string, Promise<void>>(),
      refreshInFlight: null,
    };
    const deletes: string[] = [];
    const tombstones: string[] = [];
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const ports = {
      deletionLedger,
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
        await deleteGate;
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        tombstones.push(sessionId);
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => undefined,
    };

    const first = deleteOriaCoreArchivedSessions(['public-a'], ports);
    await vi.waitFor(() => expect(deletes).toEqual(['public-a']));
    const overlap = deleteOriaCoreArchivedSessions(['public-a'], ports);
    await Promise.resolve();

    expect(deletes).toEqual(['public-a']);
    releaseDelete();
    const [firstResult, overlapResult] = await Promise.all([first, overlap]);

    expect(firstResult.succeededIds).toEqual(['public-a']);
    expect(overlapResult.succeededIds).toEqual(['public-a']);
    expect(deletes).toEqual(['public-a']);
    expect(tombstones).toEqual(['public-a']);
  });

  it('blocks an unrelated workflow refresh while any shared tombstone remains pending', async () => {
    const deletionLedger = {
      pendingTombstoneSessionIds: new Set<string>(),
      completedUnrefreshedSessionIds: new Set<string>(),
      inFlightBySessionId: new Map<string, Promise<void>>(),
      refreshInFlight: null,
    };
    const deletes: string[] = [];
    const tombstones: string[] = [];
    let failPendingTombstone = true;
    let refreshes = 0;
    const ports = {
      deletionLedger,
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        tombstones.push(sessionId);
        if (sessionId === 'workflow-b' && failPendingTombstone) {
          throw new Error('lineage locked');
        }
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => {
        refreshes += 1;
      },
    };

    const pending = await deleteOriaCoreArchivedSessions(['workflow-b'], ports);
    expect(pending.failedIds).toEqual(['workflow-b']);

    const unrelated = await deleteOriaCoreArchivedSessions(['workflow-c'], ports);
    expect(unrelated.succeededIds).toEqual(['workflow-c']);
    expect(refreshes).toBe(0);

    failPendingTombstone = false;
    const retry = await deleteOriaCoreArchivedSessions(['workflow-b'], ports);

    expect(retry.succeededIds).toEqual(['workflow-b']);
    expect(deletes).toEqual(['workflow-b', 'workflow-c']);
    expect(tombstones).toEqual(['workflow-b', 'workflow-c', 'workflow-b']);
    expect(refreshes).toBe(1);
  });

  it('registers a new workflow deletion before another session can begin refresh', async () => {
    const deletionLedger = {
      pendingTombstoneSessionIds: new Set<string>(),
      completedUnrefreshedSessionIds: new Set<string>(),
      inFlightBySessionId: new Map<string, Promise<void>>(),
      refreshInFlight: null,
    };
    const deletes: string[] = [];
    let refreshes = 0;
    let releaseDeleteD!: () => void;
    const deleteDGate = new Promise<void>((resolve) => {
      releaseDeleteD = resolve;
    });
    let deletionD: Promise<unknown> | null = null;
    const ports = {
      deletionLedger,
      deleteSession: async (sessionId: string) => {
        deletes.push(sessionId);
        if (sessionId === 'workflow-d') await deleteDGate;
      },
      recordProfileHandoffTombstone: async (sessionId: string) => {
        if (sessionId === 'workflow-c') {
          deletionD = deleteOriaCoreArchivedSessions(['workflow-d'], ports);
        }
      },
      clearApprovalSession: () => undefined,
      clearSessionTimestamp: () => undefined,
      clearSessionCwd: () => undefined,
      refreshSessions: async () => {
        refreshes += 1;
      },
    };

    const deletionC = await deleteOriaCoreArchivedSessions(['workflow-c'], ports);

    expect(deletionC.succeededIds).toEqual(['workflow-c']);
    await vi.waitFor(() => expect(deletes).toEqual(['workflow-c', 'workflow-d']));
    expect(refreshes).toBe(0);

    releaseDeleteD();
    await deletionD;

    expect(deletes).toEqual(['workflow-c', 'workflow-d']);
    expect(refreshes).toBe(1);
  });

  it('edits the workflow title explicitly and keeps permanent delete out of the active menu', () => {
    const rename = vi.fn();
    const archive = vi.fn();
    let renderer!: RenderedTree;
    act(() => {
      renderer = create(
        <ProfileHandoffWorkflowMenu
          workflowId="workflow-1"
          title="Appointment conversion review"
          language="en"
          onRename={rename}
          onArchive={archive}
        />
      );
    });
    mounted.push(renderer);

    act(() =>
      renderer.root.findByProps({ 'aria-label': 'Workflow actions' }).props.onClick({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      })
    );
    act(() =>
      renderer.root
        .findByProps({ 'data-profile-handoff-workflow-action': 'rename' })
        .props.onClick()
    );
    const input = renderer.root.findByProps({ 'data-profile-handoff-workflow-rename-input': true });
    act(() => input.props.onChange({ target: { value: 'Regulatory launch review' } }));
    act(() =>
      renderer.root
        .findByProps({ 'data-profile-handoff-workflow-rename-save': true })
        .props.onClick()
    );

    expect(rename).toHaveBeenCalledWith('workflow-1', 'Regulatory launch review');
    expect(
      renderer.root.findAllByProps({ 'data-profile-handoff-workflow-action': 'delete' })
    ).toHaveLength(0);
  });

  it('reviews active workflow archive scope grouped by exact Profile before mutation', () => {
    const archive = vi.fn();
    let renderer!: RenderedTree;
    act(() => {
      renderer = create(
        <ProfileHandoffWorkflowMenu
          workflowId="workflow-1"
          title="Appointment conversion review"
          language="en"
          archiveProfileGroups={[
            { profile: null, sessionIds: ['public-a'] },
            { profile: 'compliance', sessionIds: ['public-b'] },
          ]}
          onArchive={archive}
        />
      );
    });
    mounted.push(renderer);
    act(() =>
      renderer.root.findByProps({ 'aria-label': 'Workflow actions' }).props.onClick({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      })
    );
    act(() =>
      renderer.root
        .findByProps({ 'data-profile-handoff-workflow-action': 'archive' })
        .props.onClick()
    );

    expect(archive).not.toHaveBeenCalled();
    expect(renderer.root.findByProps({ children: 'Main Profile: 1' })).toBeTruthy();
    expect(renderer.root.findByProps({ children: 'compliance: 1' })).toBeTruthy();
    act(() =>
      renderer.root
        .findByProps({ 'data-profile-handoff-workflow-archive-confirm': true })
        .props.onClick()
    );
    expect(archive).toHaveBeenCalledWith('workflow-1');
  });

  it('passes authoritative archived workflows through settings and deletes only reviewed inclusions', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const archivedA = archivedSession('public-a', null, 'source-a');
    const archivedB = archivedSession('public-b', 'compliance', 'review-b');
    const archivedWorkflow: ConversationProfileHandoffWorkflow = {
      ...workflow,
      archivedAt: new Date('2026-08-14T03:00:00.000Z'),
      segments: [
        workflow.segments[0]!,
        workflow.segments[1]!,
        { ...workflow.segments[2]!, sessionId: null, profileAvailable: false },
      ],
    };
    const onBatchDelete = vi.fn(async () => ({
      succeededIds: ['public-a'],
      failedIds: [],
      errors: [],
    }));
    const settings = { language: 'en' } as AppSettings;
    const batchController = {
      batchOperation: { action: null, running: false, items: [] },
      onBatchRefine: vi.fn(),
      onBatchCommitValid: vi.fn(),
      onBatchRetry: vi.fn(),
      onBatchCancelPreview: vi.fn(),
      onBatchRetainSource: vi.fn(),
      onBatchPurgeSource: vi.fn(),
      onBatchExport: vi.fn(),
      onBatchDelete,
      onBatchReset: vi.fn(),
      onSearch: vi.fn(async () => ({ matchedSessionIds: [], failed: [] })),
    };

    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        initialSection="archived-chats"
        settings={settings}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
        archivedSessions={[archivedA, archivedB]}
        profileHandoffWorkflows={[archivedWorkflow]}
        semanticArchiveBatchController={batchController}
      />
    );
    expect(html).toContain('data-archived-profile-handoff-workflow="workflow-1"');
    expect(html).toContain('Bot unavailable');

    let renderer!: RenderedTree;
    act(() => {
      renderer = create(
        <ArchivedConversationManager
          settings={settings}
          t={i18n.en}
          archivedSessions={[archivedA, archivedB]}
          profileHandoffWorkflows={[archivedWorkflow]}
          batchController={batchController}
        />
      );
    });
    mounted.push(renderer);
    const exclusion = renderer.root.findByProps({
      'data-profile-handoff-workflow-delete-exclusion': 'public-b',
    });
    act(() => exclusion.props.onChange({ target: { checked: false } }));

    await act(async () => {
      renderer.root
        .findByProps({ 'data-profile-handoff-workflow-delete': 'workflow-1' })
        .props.onClick();
      await Promise.resolve();
    });
    expect(useConfirmStore.getState().state?.message).toContain('1 full-source');
    expect(useConfirmStore.getState().state?.message).toContain('1 unavailable');
    await act(async () => useConfirmStore.getState().resolveConfirm(true));

    expect(onBatchDelete).toHaveBeenCalledWith(['public-a']);
  });
});
