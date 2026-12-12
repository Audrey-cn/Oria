import {
  Download,
  Eye,
  Folder,
  LoaderCircle,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;

import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ConversationArchiveBatchExportResult,
  ConversationSemanticArchiveBatchController,
  ConversationSemanticArchiveController,
} from '../../../entities/session';
import {
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsStateRow,
  useConfirmStore,
} from '../../../shared/ui';
import { formatRelativeTime } from '../../../shared/utils/formatRelativeTime';
import type { AppSettings } from '../../../types';
import {
  archiveFilterForSession,
  archivedBatchDeletionSummary,
  archivedBatchPreflight,
  archiveRefinementEligibility,
  reconcileVisibleSelection,
  toggleSelectedId,
  visibleArchivedSessions,
  buildProfileHandoffWorkflowDeletionPreflight,
  type ArchivedBatchExclusionReason,
  type ArchivedConversationFilter,
  type ArchiveRefinementExclusionReason,
} from '../model/archivedConversationManagement';
import { runConfirmedAction } from '../model/confirmedAction';
import { StatusPill } from './section-helpers';

export interface ArchivedConversationManagerProps {
  settings: AppSettings;
  t: Record<string, string>;
  archivedSessions: ChatSession[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
  semanticArchiveController?: ConversationSemanticArchiveController;
  batchController?: ConversationSemanticArchiveBatchController;
  onRestoreArchivedSession?: (sessionId: string) => void | Promise<void>;
  onDeleteArchivedSession?: (sessionId: string) => void | Promise<void>;
  onRestoreProfileHandoffWorkflow?: (workflowId: string) => void | Promise<void>;
}

interface ArchivedBatchDeleteResult {
  succeededIds: string[];
  failedIds: string[];
  errors: string[];
}

function isBatchExportResult(value: unknown): value is ConversationArchiveBatchExportResult {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'cancelled' in value &&
    'succeededIds' in value &&
    'failed' in value
  );
}

function isBatchDeleteResult(value: unknown): value is ArchivedBatchDeleteResult {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'succeededIds' in value &&
    'failedIds' in value &&
    'errors' in value
  );
}

function exactDate(value: Date | null, language: string): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(value);
}

function archiveValue(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item, null, 2)));
}

function SemanticArchiveSections({
  content,
  t,
}: {
  content: Record<string, unknown>;
  t: Record<string, string>;
}) {
  const sections = [
    ['overview', t.semanticArchiveOverview],
    ['current_state', t.semanticArchiveCurrentState],
    ['decisions', t.semanticArchiveDecisions],
    ['artifacts', t.semanticArchiveArtifacts],
    ['unresolved_work', t.semanticArchiveUnresolved],
    ['timeline', t.semanticArchiveTimeline],
  ] as const;
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {sections.map(([key, title]) => {
        const values = archiveValue(content[key]);
        if (values.length === 0) return null;
        return (
          <section key={key} className="rounded-md border border-border-subtle bg-control/30 p-3">
            <h4 className="text-xs font-medium text-text-200">{title}</h4>
            <div className="mt-2 space-y-1.5 text-xs leading-5 text-text-400">
              {values.map((value, index) => (
                <p key={`${key}-${index}`} className="whitespace-pre-wrap break-words">
                  {value}
                </p>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function semanticStatus(
  session: ChatSession,
  controller: ConversationSemanticArchiveController | undefined,
  batchController: ConversationSemanticArchiveBatchController | undefined,
  t: Record<string, string>,
  language: string
): { label: string; tone: 'neutral' | 'success' | 'warning' } {
  const state = archiveFilterForSession(
    session,
    controller?.operation,
    batchController?.batchOperation
  );
  if (state === 'refining') return { label: t.semanticArchiveRefining, tone: 'warning' };
  if (state === 'review') return { label: t.semanticArchiveReviewRequired, tone: 'warning' };
  if (state === 'failed') return { label: t.semanticArchiveFailed, tone: 'warning' };
  if (state === 'full_source') return { label: t.semanticArchiveFullHistory, tone: 'neutral' };
  if (state === 'stale') return { label: t.semanticArchiveStale, tone: 'warning' };
  if (state === 'semantic_only') return { label: t.semanticArchiveOnly, tone: 'success' };
  if (state === 'retained_forever') {
    return { label: t.semanticArchiveRetainedForever, tone: 'success' };
  }
  return {
    label: t.semanticArchiveRetainedUntil.replace(
      '{date}',
      exactDate(session.semanticArchive?.purgeAfter ?? null, language)
    ),
    tone: 'success',
  };
}

const FILTERS: ArchivedConversationFilter[] = [
  'all',
  'full_source',
  'refining',
  'review',
  'retained_until',
  'retained_forever',
  'semantic_only',
  'stale',
  'failed',
];

interface ArchiveProjectGroup {
  id: string;
  name: string;
  conversations: ChatSession[];
}

function archiveProjectIdentity(session: ChatSession, language: AppSettings['language']) {
  const id = session.projectId ?? session.workspaceRoot ?? 'projectless';
  const pathSegments = session.workspaceRoot?.split(/[\\/]/u).filter(Boolean) ?? [];
  const name =
    pathSegments.at(-1) ?? session.projectId ?? (language === 'zh' ? '无项目' : 'No project');
  return { id, name };
}

function groupArchivedSessions(
  sessions: readonly ChatSession[],
  language: AppSettings['language']
): ArchiveProjectGroup[] {
  const groups = new Map<string, ArchiveProjectGroup>();
  for (const session of sessions) {
    const project = archiveProjectIdentity(session, language);
    const group = groups.get(project.id);
    if (group) group.conversations.push(session);
    else groups.set(project.id, { ...project, conversations: [session] });
  }
  return [...groups.values()];
}

function ArchiveStickyControls({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Element | null>(null);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
    setTarget(document.querySelector('[data-settings-page-header]'));
  }, []);
  const controls = (
    <div
      data-archive-sticky-controls
      className="mt-4 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4"
    >
      {children}
    </div>
  );
  return target ? createPortal(controls, target) : controls;
}

export function ArchivedConversationManager({
  settings,
  t,
  archivedSessions,
  profileHandoffWorkflows = [],
  semanticArchiveController,
  batchController,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onRestoreProfileHandoffWorkflow,
}: ArchivedConversationManagerProps) {
  const [managementMode, setManagementMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ArchivedConversationFilter>('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [semanticMatchIds, setSemanticMatchIds] = useState<Set<string>>(() => new Set());
  const [searchError, setSearchError] = useState('');
  const [batchMessage, setBatchMessage] = useState('');
  const [workflowDeleteExclusions, setWorkflowDeleteExclusions] = useState<
    Record<string, ReadonlySet<string>>
  >({});
  const [refineExclusions, setRefineExclusions] = useState<
    Array<{ sessionId: string; title: string; reason: ArchiveRefinementExclusionReason }>
  >([]);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const activeBatchRunRef = useRef<
    NonNullable<ConversationSemanticArchiveBatchController['batchOperation']['action']> | undefined
  >(undefined);
  const mountedRef = useRef(true);

  const rootSessions = useMemo(
    () => archivedSessions.filter((session) => session.kind !== 'subagent'),
    [archivedSessions]
  );
  const archivedWorkflowSessionIds = useMemo(
    () =>
      new Set(
        profileHandoffWorkflows.flatMap((workflow) =>
          workflow.segments.flatMap((segment) => (segment.sessionId ? [segment.sessionId] : []))
        )
      ),
    [profileHandoffWorkflows]
  );
  const candidateIds = useMemo(() => rootSessions.map((session) => session.id), [rootSessions]);
  const archiveProjects = useMemo(
    () => groupArchivedSessions(rootSessions, settings.language),
    [rootSessions, settings.language]
  );
  const projectFilteredSessions = useMemo(
    () =>
      projectFilter === 'all'
        ? rootSessions
        : rootSessions.filter(
            (session) => archiveProjectIdentity(session, settings.language).id === projectFilter
          ),
    [projectFilter, rootSessions, settings.language]
  );
  const selectedSessions = useMemo(
    () => rootSessions.filter((session) => selectedIds.has(session.id)),
    [rootSessions, selectedIds]
  );
  const sourceLifecyclePreflight = useMemo(
    () => archivedBatchPreflight(selectedSessions, 'retain'),
    [selectedSessions]
  );
  const purgePreflight = useMemo(
    () => archivedBatchPreflight(selectedSessions, 'purge'),
    [selectedSessions]
  );
  const exportPreflight = useMemo(
    () => archivedBatchPreflight(selectedSessions, 'export'),
    [selectedSessions]
  );
  const deletePreflight = useMemo(
    () => archivedBatchPreflight(selectedSessions, 'delete'),
    [selectedSessions]
  );
  const deleteSummary = useMemo(
    () => archivedBatchDeletionSummary(selectedSessions),
    [selectedSessions]
  );
  const onSearch = batchController?.onSearch;
  const visibleSessions = useMemo(
    () =>
      visibleArchivedSessions(projectFilteredSessions, {
        query,
        filter,
        semanticMatchIds,
        singleOperation: semanticArchiveController?.operation,
        batchOperation: batchController?.batchOperation,
      }),
    [
      batchController?.batchOperation,
      filter,
      query,
      projectFilteredSessions,
      semanticArchiveController?.operation,
      semanticMatchIds,
    ]
  );
  const uncommittedPreviewIds = useMemo(
    () =>
      new Set(
        batchController?.batchOperation.items
          .filter((item) => item.preview && !item.archive)
          .map((item) => item.sessionId) ?? []
      ),
    [batchController?.batchOperation.items]
  );
  const failedBatchIds = useMemo(
    () =>
      new Set(
        batchController?.batchOperation.items
          .filter((item) => item.status === 'failed')
          .map((item) => item.sessionId) ?? []
      ),
    [batchController?.batchOperation.items]
  );
  const displayedSessions = useMemo(() => {
    const visibleIds = new Set(visibleSessions.map((session) => session.id));
    return [
      ...visibleSessions,
      ...rootSessions.filter(
        (session) =>
          (uncommittedPreviewIds.has(session.id) || failedBatchIds.has(session.id)) &&
          !visibleIds.has(session.id)
      ),
    ].filter((session) => !archivedWorkflowSessionIds.has(session.id));
  }, [
    archivedWorkflowSessionIds,
    failedBatchIds,
    rootSessions,
    uncommittedPreviewIds,
    visibleSessions,
  ]);
  const visibleSessionIds = useMemo(
    () => new Set(visibleSessions.map((session) => session.id)),
    [visibleSessions]
  );
  const previewsOutsideFilterCount = rootSessions.filter(
    (session) => uncommittedPreviewIds.has(session.id) && !visibleSessionIds.has(session.id)
  ).length;
  const failuresOutsideFilterCount = rootSessions.filter(
    (session) =>
      failedBatchIds.has(session.id) &&
      !uncommittedPreviewIds.has(session.id) &&
      !visibleSessionIds.has(session.id)
  ).length;

  const archiveGroups = useMemo(
    () => groupArchivedSessions(displayedSessions, settings.language),
    [displayedSessions, settings.language]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (
      projectFilter !== 'all' &&
      !archiveProjects.some((project) => project.id === projectFilter)
    ) {
      setProjectFilter('all');
    }
  }, [archiveProjects, projectFilter]);

  useEffect(() => {
    setSelectedIds((current) => reconcileVisibleSelection(current, candidateIds));
  }, [candidateIds]);

  useEffect(() => {
    const operation = batchController?.batchOperation;
    if (!operation) return;
    if (operation.running && operation.action) {
      activeBatchRunRef.current = operation.action;
      return;
    }
    const completedAction = activeBatchRunRef.current;
    if (!completedAction || operation.running) return;
    activeBatchRunRef.current = undefined;
    if (completedAction === 'export' || completedAction === 'delete') return;
    const succeeded = operation.items.filter((item) => item.status === 'succeeded').length;
    const failed = operation.items.filter((item) => item.status === 'failed').length;
    setBatchMessage(
      t.archivedBatchCompleted
        .replace('{succeeded}', String(succeeded))
        .replace('{failed}', String(failed))
    );
  }, [batchController?.batchOperation, t]);

  useEffect(() => {
    const normalized = query.trim();
    if (!normalized || !onSearch) {
      setSemanticMatchIds(new Set());
      setSearchError('');
      return;
    }
    let cancelled = false;
    const timer = globalThis.setTimeout(() => {
      void onSearch(normalized, candidateIds)
        .then((result) => {
          if (!cancelled) {
            setSemanticMatchIds(new Set(result.matchedSessionIds));
            setSearchError(
              result.failed
                .map(
                  (failure) =>
                    `[${failure.profile ?? 'default'}] ${failure.sessionIds.join(', ')}: ${failure.error}`
                )
                .join('\n')
            );
          }
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setSemanticMatchIds(new Set());
            setSearchError(cause instanceof Error ? cause.message : String(cause));
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [candidateIds, onSearch, query]);

  const hasUncommittedPreviews = uncommittedPreviewIds.size > 0;
  const finishManagement = useCallback(async () => {
    const clear = async () => {
      if (hasUncommittedPreviews) await batchController?.onBatchReset();
      if (!mountedRef.current) return;
      setSelectedIds(new Set());
      setManagementMode(false);
      setBatchMessage('');
      setRefineExclusions([]);
    };
    if (!hasUncommittedPreviews) {
      await clear();
      return;
    }
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: t.archivedManagementExitPreviewConfirm,
          confirmLabel: t.archivedManagementDone,
          danger: false,
        }),
      clear
    );
  }, [batchController, hasUncommittedPreviews, t]);

  const refineSelected = useCallback(() => {
    if (!batchController || batchController.batchOperation.running || hasUncommittedPreviews) {
      return;
    }
    const selectedInOrder = rootSessions.filter((session) => selectedIds.has(session.id));
    const eligible = selectedInOrder.filter(
      (session) => archiveRefinementEligibility(session).eligible
    );
    const excluded = selectedInOrder.length - eligible.length;
    const eligibleIds = new Set(eligible.map((session) => session.id));
    setRefineExclusions(
      selectedInOrder.flatMap((session) => {
        if (eligibleIds.has(session.id)) return [];
        const eligibility = archiveRefinementEligibility(session);
        return eligibility.eligible
          ? []
          : [{ sessionId: session.id, title: session.title, reason: eligibility.reason }];
      })
    );
    setBatchMessage(
      excluded
        ? t.archivedRefinePreflightExcluded.replace('{count}', String(excluded))
        : t.archivedRefinePreflightReady.replace('{count}', String(eligible.length))
    );
    if (eligible.length) void batchController.onBatchRefine(eligible.map((session) => session.id));
  }, [batchController, hasUncommittedPreviews, rootSessions, selectedIds, t]);

  const dataCopy = useMemo(() => {
    const zh = settings.language === 'zh';
    return {
      deleteArchivedMessage: (title: string, hasSemanticArchive: boolean) =>
        zh
          ? `永久删除已归档对话“${title}”${hasSemanticArchive ? '、语义档案与剩余原文' : ''}？此操作无法撤销。`
          : `Permanently delete archived thread “${title}”${hasSemanticArchive ? ', its semantic archive, and any remaining source' : ''}? This cannot be undone.`,
      purgeSourceMessage: zh
        ? '立即清理完整原文？精炼档案会保留，但原对话将无法逐字还原。'
        : 'Purge the full source now? The refined archive remains, but the original chat can no longer be reproduced word for word.',
      cancelCleanupMessage: zh
        ? '取消清理并删除语义档案？完整原文会保留。'
        : 'Cancel cleanup and delete the semantic archive? The full source will remain.',
    };
  }, [settings.language]);

  const focusFailedRow = useCallback((sessionId: string | undefined) => {
    if (!sessionId) return;
    const focus = () => rowRefs.current.get(sessionId)?.focus();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(focus);
    } else {
      focus();
    }
  }, []);

  const exclusionText = useCallback(
    (
      excluded: Array<{ sessionId: string; reason: ArchivedBatchExclusionReason }>,
      sessions: readonly ChatSession[]
    ) => {
      const byId = new Map(sessions.map((session) => [session.id, session.title]));
      return excluded
        .map(({ sessionId, reason }) =>
          t.archivedBatchExcludedRow
            .replace('{title}', byId.get(sessionId) ?? sessionId)
            .replace('{reason}', t[`archivedBatchExcludedReason_${reason}`])
        )
        .join('; ');
    },
    [t]
  );

  const retainSource = useCallback(
    async (sessions: readonly ChatSession[], retain: boolean) => {
      const preflight = archivedBatchPreflight(sessions, retain ? 'retain' : 'resume_cleanup');
      if (batchController) {
        await batchController.onBatchRetainSource(preflight.eligibleIds, retain);
        return;
      }
      if (sessions.length === 1) {
        await semanticArchiveController?.onRetainSource(sessions[0].id, retain);
      }
    },
    [batchController, semanticArchiveController]
  );

  const exportSessions = useCallback(
    async (sessions: readonly ChatSession[]) => {
      if (batchController) {
        const preflight = archivedBatchPreflight(sessions, 'export');
        try {
          const result = await batchController.onBatchExport(preflight.eligibleIds);
          if (!mountedRef.current) return;
          if (!isBatchExportResult(result)) return;
          setBatchMessage(
            result.cancelled
              ? t.semanticArchiveExportCancelled
              : t.archivedBatchExported
                  .replace('{path}', result.filePath ?? '—')
                  .replace('{failed}', String(result.failed.length))
          );
        } catch (cause) {
          if (!mountedRef.current) return;
          setBatchMessage(cause instanceof Error ? cause.message : String(cause));
        }
        return;
      }
      if (sessions.length === 1 && semanticArchiveController) {
        const result = await semanticArchiveController.onExportSource(sessions[0].id);
        if (!mountedRef.current) return;
        setBatchMessage(
          result.cancelled
            ? t.semanticArchiveExportCancelled
            : t.semanticArchiveExported.replace('{path}', result.filePath ?? '—')
        );
      }
    },
    [batchController, semanticArchiveController, t]
  );

  const runDelete = useCallback(
    async (sessions: readonly ChatSession[]) => {
      const ids = archivedBatchPreflight(sessions, 'delete').eligibleIds;
      if (batchController) {
        try {
          const result = await batchController.onBatchDelete(ids);
          if (!mountedRef.current) return;
          if (!isBatchDeleteResult(result)) return;
          const succeeded = new Set(result.succeededIds);
          const failed = new Set(result.failedIds);
          setSelectedIds((current) => {
            const next = new Set(current);
            for (const sessionId of succeeded) next.delete(sessionId);
            for (const sessionId of failed) next.add(sessionId);
            return next;
          });
          setBatchMessage(
            t.archivedBatchDeleteCompleted
              .replace('{succeeded}', String(result.succeededIds.length))
              .replace('{failed}', String(result.failedIds.length))
          );
          focusFailedRow(result.failedIds[0]);
        } catch (cause) {
          if (!mountedRef.current) return;
          setBatchMessage(cause instanceof Error ? cause.message : String(cause));
          focusFailedRow(ids[0]);
        }
        return;
      }
      if (ids.length === 1) await onDeleteArchivedSession?.(ids[0]);
    },
    [batchController, focusFailedRow, onDeleteArchivedSession, t]
  );

  const deleteArchived = useCallback(
    async (session: ChatSession) => {
      const summary = archivedBatchDeletionSummary([session]);
      await runConfirmedAction(
        () =>
          useConfirmStore.getState().showConfirm({
            message: batchController
              ? t.archivedBatchDeleteConfirm
                  .replace('{count}', '1')
                  .replace('{fullSource}', String(summary.fullSourceCount))
                  .replace('{semanticArchive}', String(summary.semanticArchiveCount))
                  .replace('{semanticOnly}', String(summary.semanticOnlyCount))
              : dataCopy.deleteArchivedMessage(session.title, Boolean(session.semanticArchive)),
            confirmLabel: semanticArchiveController
              ? t.semanticArchiveDeleteEverything
              : t.deleteArchivedThread,
            danger: true,
          }),
        () => runDelete([session])
      );
    },
    [batchController, dataCopy, runDelete, semanticArchiveController, t]
  );

  const purgeSource = useCallback(
    async (sessions: readonly ChatSession[]) => {
      const preflight = archivedBatchPreflight(sessions, 'purge');
      if (!preflight.eligibleIds.length) return;
      const excluded = exclusionText(preflight.excluded, sessions);
      await runConfirmedAction(
        () =>
          useConfirmStore.getState().showConfirm({
            message: batchController
              ? `${t.archivedBatchPurgeConfirm.replace('{count}', String(preflight.eligibleIds.length))}${excluded ? ` ${t.archivedBatchExcludedSummary.replace('{count}', String(preflight.excluded.length)).replace('{rows}', excluded)}` : ''}`
              : dataCopy.purgeSourceMessage,
            confirmLabel: t.semanticArchivePurgeNow,
            danger: true,
          }),
        () =>
          batchController
            ? batchController.onBatchPurgeSource(preflight.eligibleIds)
            : semanticArchiveController?.onPurgeSource(preflight.eligibleIds[0])
      );
    },
    [batchController, dataCopy.purgeSourceMessage, exclusionText, semanticArchiveController, t]
  );

  const deleteSelected = useCallback(async () => {
    if (!deletePreflight.eligibleIds.length) return;
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: t.archivedBatchDeleteConfirm
            .replace('{count}', String(deletePreflight.eligibleIds.length))
            .replace('{fullSource}', String(deleteSummary.fullSourceCount))
            .replace('{semanticArchive}', String(deleteSummary.semanticArchiveCount))
            .replace('{semanticOnly}', String(deleteSummary.semanticOnlyCount)),
          confirmLabel: t.archivedDeleteSelected,
          danger: true,
        }),
      () => runDelete(selectedSessions)
    );
  }, [deletePreflight.eligibleIds.length, deleteSummary, runDelete, selectedSessions, t]);

  const cancelCleanup = useCallback(async () => {
    if (!semanticArchiveController) return;
    await runConfirmedAction(
      () =>
        useConfirmStore.getState().showConfirm({
          message: dataCopy.cancelCleanupMessage,
          confirmLabel: t.semanticArchiveCancelCleanup,
          danger: true,
        }),
      semanticArchiveController.onCancel
    );
  }, [dataCopy.cancelCleanupMessage, semanticArchiveController, t]);

  const setWorkflowSegmentIncluded = useCallback(
    (workflowId: string, sessionId: string, included: boolean) => {
      setWorkflowDeleteExclusions((current) => {
        const nextExcluded = new Set(current[workflowId] ?? []);
        if (included) nextExcluded.delete(sessionId);
        else nextExcluded.add(sessionId);
        return { ...current, [workflowId]: nextExcluded };
      });
    },
    []
  );

  const deleteProfileHandoffWorkflow = useCallback(
    async (workflow: ConversationProfileHandoffWorkflow) => {
      const excluded = workflowDeleteExclusions[workflow.workflowId] ?? new Set<string>();
      const preflight = buildProfileHandoffWorkflowDeletionPreflight(
        workflow,
        rootSessions,
        excluded
      );
      if (!preflight.includedIds.length) return;
      const message = t.profileHandoffDeleteWorkflowConfirm
        .replace('{count}', String(preflight.includedIds.length))
        .replace('{fullSource}', String(preflight.counts.fullSource))
        .replace('{semanticOnly}', String(preflight.counts.semanticOnly))
        .replace('{tombstone}', String(preflight.counts.tombstone))
        .replace('{unavailable}', String(preflight.counts.unavailable))
        .replace('{excluded}', String(preflight.counts.excluded));
      await runConfirmedAction(
        () =>
          useConfirmStore.getState().showConfirm({
            message,
            confirmLabel: t.profileHandoffDeleteWorkflow,
            danger: true,
          }),
        () =>
          runDelete(
            preflight.includedIds.flatMap((sessionId) => {
              const session = rootSessions.find((candidate) => candidate.id === sessionId);
              return session ? [session] : [];
            })
          )
      );
    },
    [rootSessions, runDelete, t, workflowDeleteExclusions]
  );

  const validPreviewItems =
    batchController?.batchOperation.items.filter(
      (item) => item.status === 'review' && item.preview && !item.archive
    ) ?? [];
  const validPreviewCount = validPreviewItems.length;
  const rootSessionIds = new Set(rootSessions.map((session) => session.id));
  const unreviewablePreviewCount = validPreviewItems.filter(
    (item) => !rootSessionIds.has(item.sessionId)
  ).length;
  const lifecycleMutationLocked = Boolean(
    batchController?.batchOperation.running || hasUncommittedPreviews
  );
  const lifecycleActionsLocked = selectedIds.size === 0 || lifecycleMutationLocked;

  return (
    <div className="flex flex-col gap-[var(--settings-section-gap)]">
      {rootSessions.length === 0 && profileHandoffWorkflows.length === 0 ? (
        <SettingsCard>
          <SettingsRowStack>
            <SettingsStateRow state="empty" title={t.archivedThreadsEmpty} />
          </SettingsRowStack>
        </SettingsCard>
      ) : (
        <>
          {profileHandoffWorkflows.length > 0 ? (
            <div className="mt-4 space-y-2">
              {profileHandoffWorkflows.map((workflow) => {
                const excluded = workflowDeleteExclusions[workflow.workflowId] ?? new Set<string>();
                const preflight = buildProfileHandoffWorkflowDeletionPreflight(
                  workflow,
                  rootSessions,
                  excluded
                );
                return (
                  <section
                    key={workflow.workflowId}
                    data-archived-profile-handoff-workflow={workflow.workflowId}
                    className="rounded-md border border-border-subtle bg-control/30 p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="truncate text-sm font-medium text-text-100">
                          {workflow.title}
                        </h4>
                        <p className="mt-0.5 text-xs text-text-500">
                          {t.profileHandoffArchivedWorkflowSummary
                            .replace('{included}', String(preflight.includedIds.length))
                            .replace('{excluded}', String(preflight.counts.excluded))}
                        </p>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={!onRestoreProfileHandoffWorkflow}
                          onClick={() =>
                            void onRestoreProfileHandoffWorkflow?.(workflow.workflowId)
                          }
                          className="h-8 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-45"
                        >
                          {t.profileHandoffRestoreWorkflow}
                        </button>
                        <button
                          type="button"
                          data-profile-handoff-workflow-delete={workflow.workflowId}
                          disabled={!preflight.includedIds.length || !batchController}
                          onClick={() => void deleteProfileHandoffWorkflow(workflow)}
                          className="h-8 rounded-md border border-danger/25 bg-danger/5 px-2.5 text-xs text-danger hover:bg-danger/10 disabled:opacity-45"
                        >
                          {t.profileHandoffDeleteWorkflow}
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 space-y-1">
                      {workflow.segments.map((segment) => {
                        const session = segment.sessionId
                          ? rootSessions.find((candidate) => candidate.id === segment.sessionId)
                          : undefined;
                        const unavailable =
                          !segment.profileAvailable || segment.deleted || !session;
                        return (
                          <label
                            key={`${segment.durable.profile ?? 'launch'}:${segment.durable.storedSessionId}`}
                            className="flex min-h-8 items-center gap-2 text-xs text-text-300"
                          >
                            <input
                              type="checkbox"
                              data-profile-handoff-workflow-delete-exclusion={session?.id}
                              checked={Boolean(session && !excluded.has(session.id))}
                              disabled={unavailable}
                              onChange={(event) => {
                                if (session) {
                                  setWorkflowSegmentIncluded(
                                    workflow.workflowId,
                                    session.id,
                                    event.target.checked
                                  );
                                }
                              }}
                            />
                            <span className="min-w-0 flex-1 truncate">{segment.title}</span>
                            <span className="shrink-0 text-text-500">
                              {segment.durable.profile ?? t.profileHandoffMainProfile}
                            </span>
                            {segment.deleted ? (
                              <span>{t.profileHandoffSourceDeleted}</span>
                            ) : !segment.profileAvailable ? (
                              <span>{t.profileHandoffProfileUnavailable}</span>
                            ) : !session ? (
                              <span>{t.profileHandoffExcludedNotArchived}</span>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : null}
          <ArchiveStickyControls>
            <label className="relative min-w-[220px] flex-1">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-500"
              />
              <span className="sr-only">{t.archivedSearchLabel}</span>
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSemanticMatchIds(new Set());
                }}
                placeholder={t.archivedSearchPlaceholder}
                aria-label={t.archivedSearchLabel}
                className="h-9 w-full rounded-md border border-border bg-control pl-8 pr-3 text-xs text-text-200 outline-none placeholder:text-text-500 focus:border-border-strong"
              />
            </label>
            <select
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
              aria-label={settings.language === 'zh' ? '筛选归档项目' : 'Filter archive projects'}
              className="h-9 rounded-md border border-border bg-control px-3 text-xs text-text-200 outline-none focus:border-border-strong"
            >
              <option value="all">
                {settings.language === 'zh' ? '所有项目' : 'All projects'}
              </option>
              {archiveProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <select
              value={filter}
              onChange={(event) => setFilter(event.target.value as ArchivedConversationFilter)}
              aria-label={t.archivedFilterLabel}
              className="h-9 rounded-md border border-border bg-control px-3 text-xs text-text-200 outline-none focus:border-border-strong"
            >
              {FILTERS.map((value) => (
                <option key={value} value={value}>
                  {t[`archivedFilter_${value}`]}
                </option>
              ))}
            </select>
            {managementMode ? (
              <button
                type="button"
                aria-label={t.archivedManagementDone}
                disabled={batchController?.batchOperation.running}
                onClick={() => void finishManagement()}
                className="h-9 rounded-md border border-border bg-control px-3 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
              >
                {t.archivedManagementDone}
              </button>
            ) : batchController ? (
              <button
                type="button"
                aria-label={t.archivedManage}
                onClick={() => setManagementMode(true)}
                className="h-9 rounded-md border border-border bg-control px-3 text-xs text-text-200 hover:bg-control-hover"
              >
                {t.archivedManage}
              </button>
            ) : null}
            <StatusPill>
              {t.archivedThreadsCount.replace('{count}', String(rootSessions.length))}
            </StatusPill>
          </ArchiveStickyControls>
          {previewsOutsideFilterCount > 0 ? (
            <p className="mt-2 text-xs text-status-warning">
              {t.archivedBatchPreviewsOutsideFilter.replace(
                '{count}',
                String(previewsOutsideFilterCount)
              )}
            </p>
          ) : null}
          {failuresOutsideFilterCount > 0 ? (
            <p className="mt-2 text-xs text-status-warning">
              {(failuresOutsideFilterCount === 1
                ? t.archivedBatchFailureOutsideFilter
                : t.archivedBatchFailuresOutsideFilter
              ).replace('{count}', String(failuresOutsideFilterCount))}
            </p>
          ) : null}
          {searchError && displayedSessions.length > 0 ? (
            <SettingsCard>
              <SettingsRowStack>
                <SettingsStateRow state="error" title={searchError} />
              </SettingsRowStack>
            </SettingsCard>
          ) : null}

          {managementMode ? (
            <div className="mt-3 rounded-md border border-border-subtle bg-control/30 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="archived-management-selected-count"
                  className="mr-auto text-xs font-medium text-text-200"
                >
                  {t.archivedSelectedCount.replace('{count}', String(selectedIds.size))}
                </span>
                <button
                  type="button"
                  aria-label={t.archivedSelectVisible}
                  onClick={() =>
                    setSelectedIds((current) => {
                      const next = new Set(current);
                      for (const session of visibleSessions) next.add(session.id);
                      return next;
                    })
                  }
                  className="h-8 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 hover:bg-control-hover"
                >
                  {t.archivedSelectVisible}
                </button>
                <button
                  type="button"
                  aria-label={t.archivedClearSelection}
                  disabled={selectedIds.size === 0}
                  onClick={() => setSelectedIds(new Set())}
                  className="h-8 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                >
                  {t.archivedClearSelection}
                </button>
                <button
                  type="button"
                  aria-label={t.archivedRefineSelected}
                  disabled={
                    selectedIds.size === 0 ||
                    batchController?.batchOperation.running ||
                    hasUncommittedPreviews
                  }
                  onClick={refineSelected}
                  className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                >
                  {t.archivedRefineSelected}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-stretch gap-2 border-t border-border-subtle pt-3">
                <button
                  type="button"
                  aria-label={t.semanticArchiveKeepOriginal}
                  disabled={
                    lifecycleActionsLocked || sourceLifecyclePreflight.eligibleIds.length === 0
                  }
                  onClick={() => void retainSource(selectedSessions, true)}
                  className="min-h-9 rounded-md border border-border bg-control px-3 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                >
                  <span className="block">{t.semanticArchiveKeepOriginal}</span>
                  <span className="block text-[11px] text-text-500">
                    {t.archivedBatchEligibility
                      .replace('{eligible}', String(sourceLifecyclePreflight.eligibleIds.length))
                      .replace('{excluded}', String(sourceLifecyclePreflight.excluded.length))}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t.semanticArchiveResumeCleanup}
                  disabled={
                    lifecycleActionsLocked || sourceLifecyclePreflight.eligibleIds.length === 0
                  }
                  onClick={() => void retainSource(selectedSessions, false)}
                  className="min-h-9 rounded-md border border-border bg-control px-3 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                >
                  <span className="block">{t.semanticArchiveResumeCleanup}</span>
                  <span className="block text-[11px] text-text-500">
                    {t.archivedBatchEligibility
                      .replace('{eligible}', String(sourceLifecyclePreflight.eligibleIds.length))
                      .replace('{excluded}', String(sourceLifecyclePreflight.excluded.length))}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t.semanticArchivePurgeNow}
                  data-settings-dangerous-action="purge-semantic-source-batch"
                  disabled={lifecycleActionsLocked || purgePreflight.eligibleIds.length === 0}
                  onClick={() => void purgeSource(selectedSessions)}
                  className="min-h-9 rounded-md border border-danger/25 bg-danger/5 px-3 py-1.5 text-left text-xs text-danger hover:bg-danger/10 disabled:opacity-50"
                >
                  <span className="block">{t.semanticArchivePurgeNow}</span>
                  <span className="block text-[11px] opacity-75">
                    {t.archivedBatchEligibility
                      .replace('{eligible}', String(purgePreflight.eligibleIds.length))
                      .replace('{excluded}', String(purgePreflight.excluded.length))}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t.archivedExportSelected}
                  disabled={lifecycleActionsLocked || exportPreflight.eligibleIds.length === 0}
                  onClick={() => void exportSessions(selectedSessions)}
                  className="min-h-9 rounded-md border border-border bg-control px-3 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                >
                  <span className="block">{t.archivedExportSelected}</span>
                  <span className="block text-[11px] text-text-500">
                    {t.archivedBatchEligibility
                      .replace('{eligible}', String(exportPreflight.eligibleIds.length))
                      .replace('{excluded}', String(exportPreflight.excluded.length))}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t.archivedDeleteSelected}
                  data-settings-dangerous-action="delete-archived-thread-batch"
                  disabled={lifecycleActionsLocked || deletePreflight.eligibleIds.length === 0}
                  onClick={() => void deleteSelected()}
                  className="min-h-9 rounded-md border border-danger/25 bg-danger/5 px-3 py-1.5 text-left text-xs text-danger hover:bg-danger/10 disabled:opacity-50"
                >
                  <span className="block">{t.archivedDeleteSelected}</span>
                  <span className="block text-[11px] opacity-75">
                    {t.archivedBatchEligibility
                      .replace('{eligible}', String(deletePreflight.eligibleIds.length))
                      .replace('{excluded}', String(deletePreflight.excluded.length))}
                  </span>
                </button>
              </div>
              {selectedIds.size > 0 ? (
                <div className="mt-3 space-y-1 text-xs leading-5 text-text-400">
                  <p>
                    {t.archivedBatchDeleteDataSummary
                      .replace('{fullSource}', String(deleteSummary.fullSourceCount))
                      .replace('{semanticArchive}', String(deleteSummary.semanticArchiveCount))
                      .replace('{semanticOnly}', String(deleteSummary.semanticOnlyCount))}
                  </p>
                  {purgePreflight.excluded.length > 0 ? (
                    <ul data-testid="archived-batch-source-exclusions" className="space-y-0.5">
                      {purgePreflight.excluded.map((excluded) => (
                        <li key={excluded.sessionId}>
                          {t.archivedBatchExcludedRow
                            .replace(
                              '{title}',
                              rootSessions.find((session) => session.id === excluded.sessionId)
                                ?.title ?? excluded.sessionId
                            )
                            .replace(
                              '{reason}',
                              t[`archivedBatchExcludedReason_${excluded.reason}`]
                            )}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {batchMessage ? (
            <p role="status" aria-live="polite" className="mt-2 text-xs text-text-400">
              {batchMessage}
            </p>
          ) : null}
          {refineExclusions.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs leading-5 text-text-400">
              {refineExclusions.map((exclusion) => (
                <li key={exclusion.sessionId}>
                  {t[`archivedRefineExcludedReason_${exclusion.reason}`].replace(
                    '{title}',
                    exclusion.title
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          {validPreviewCount > 0 ? (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-status-warning/30 bg-status-warning/5 px-3 py-2">
              <span className="text-xs text-text-300">
                {unreviewablePreviewCount > 0
                  ? t.archivedBatchUnreviewableCount.replace(
                      '{count}',
                      String(unreviewablePreviewCount)
                    )
                  : t.archivedBatchValidCount.replace('{count}', String(validPreviewCount))}
              </span>
              <button
                type="button"
                disabled={batchController?.batchOperation.running || unreviewablePreviewCount > 0}
                onClick={() => void batchController?.onBatchCommitValid()}
                className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                {t.archivedAcceptValid}
              </button>
            </div>
          ) : null}

          {displayedSessions.length === 0 ? (
            <SettingsCard>
              <SettingsRowStack>
                <SettingsStateRow
                  state={searchError ? 'error' : 'empty'}
                  title={searchError || t.archivedNoResults}
                />
              </SettingsRowStack>
            </SettingsCard>
          ) : (
            <div className="space-y-6">
              {archiveGroups.map((project) => (
                <section key={project.id} data-archive-project-group>
                  <div className="mb-3 flex items-center justify-between gap-4 text-base text-text-200">
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <Folder aria-hidden="true" className="icon-sm shrink-0 text-text-400" />
                      <span className="truncate">{project.name}</span>
                    </span>
                    <SettingsActionGroup>
                      <span className="text-sm text-text-500 tabular-nums">
                        {project.conversations.length}
                      </span>
                    </SettingsActionGroup>
                  </div>
                  <SettingsCard>
                    <SettingsRowStack>
                      {project.conversations.map((session) => {
                        const status = semanticStatus(
                          session,
                          semanticArchiveController,
                          batchController,
                          t,
                          settings.language
                        );
                        const operation = semanticArchiveController?.operation;
                        const isSingleSelected = operation?.selectedSessionId === session.id;
                        const isBusy =
                          isSingleSelected &&
                          operation.phase !== 'idle' &&
                          operation.phase !== 'review' &&
                          operation.phase !== 'error';
                        const hasConflictingOperation = Boolean(
                          operation?.selectedSessionId &&
                          operation.phase !== 'idle' &&
                          operation.phase !== 'error' &&
                          !isSingleSelected
                        );
                        const destructiveActionLocked = Boolean(
                          lifecycleMutationLocked ||
                          (operation?.selectedSessionId &&
                            operation.phase !== 'idle' &&
                            operation.phase !== 'error')
                        );
                        const preview = isSingleSelected ? operation.preview : null;
                        const archive =
                          isSingleSelected &&
                          operation.archive &&
                          session.semanticArchive?.archiveId === operation.archive.archiveId
                            ? { ...operation.archive, ...session.semanticArchive }
                            : null;
                        const detailContent = preview?.content ?? archive?.content;
                        const batchItem = batchController?.batchOperation.items.find(
                          (item) => item.sessionId === session.id
                        );
                        return (
                          <SettingsRow
                            key={session.id}
                            className="max-md:flex-col max-md:items-stretch [&>div:first-child]:w-full [&>div:first-child]:flex-1"
                            layout={batchItem || isSingleSelected ? 'stack' : 'split'}
                            size="compact"
                            icon={
                              managementMode ? (
                                <input
                                  type="checkbox"
                                  checked={selectedIds.has(session.id)}
                                  onChange={() =>
                                    setSelectedIds((current) =>
                                      toggleSelectedId(current, session.id)
                                    )
                                  }
                                  aria-label={`${t.archivedSelectConversation} ${session.title}`}
                                  className="h-4 w-4 accent-accent"
                                />
                              ) : undefined
                            }
                            title={
                              <span className="flex w-full min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-start">
                                <span className="max-w-full truncate">{session.title}</span>
                                {semanticArchiveController ? (
                                  <span className="shrink-0 whitespace-nowrap">
                                    <StatusPill tone={status.tone}>{status.label}</StatusPill>
                                  </span>
                                ) : null}
                              </span>
                            }
                            description={
                              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                {session.description ? (
                                  <span className="min-w-0 truncate">{session.description}</span>
                                ) : null}
                                {session.archivedAt ? (
                                  <span className="shrink-0">
                                    {t.archivedAtLabel.replace(
                                      '{time}',
                                      formatRelativeTime(session.archivedAt, settings.language)
                                    )}
                                  </span>
                                ) : null}
                              </span>
                            }
                          >
                            <div
                              ref={(node) => {
                                if (node) rowRefs.current.set(session.id, node);
                                else rowRefs.current.delete(session.id);
                              }}
                              tabIndex={-1}
                              data-archived-session-id={session.id}
                              className="min-w-0"
                            >
                              {!managementMode ? (
                                <SettingsActionGroup className="flex-wrap justify-end">
                                  {semanticArchiveController && !session.semanticArchive ? (
                                    <button
                                      type="button"
                                      disabled={Boolean(isBusy || hasConflictingOperation)}
                                      onClick={() =>
                                        void semanticArchiveController.onCreate(session.id)
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-60"
                                    >
                                      <Sparkles size={13} />
                                      {t.semanticArchiveRefine}
                                    </button>
                                  ) : null}
                                  {semanticArchiveController && session.semanticArchive ? (
                                    <button
                                      type="button"
                                      disabled={Boolean(isBusy || hasConflictingOperation)}
                                      onClick={() =>
                                        void semanticArchiveController.onOpen(session.id)
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-60"
                                    >
                                      <Eye size={13} />
                                      {t.semanticArchiveView}
                                    </button>
                                  ) : null}
                                  {semanticArchiveController &&
                                  session.semanticArchive?.state === 'semantic_only' ? (
                                    <button
                                      type="button"
                                      disabled={Boolean(isBusy || hasConflictingOperation)}
                                      onClick={() =>
                                        void semanticArchiveController.onContinue(session.id)
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-60"
                                    >
                                      <Play size={13} />
                                      {t.semanticArchiveContinue}
                                    </button>
                                  ) : null}
                                  {session.semanticArchive?.state !== 'semantic_only' ? (
                                    <button
                                      type="button"
                                      disabled={destructiveActionLocked}
                                      aria-label={`${t.restoreArchivedThread} ${session.title}`}
                                      title={`${t.restoreArchivedThread} ${session.title}`}
                                      onClick={() => void onRestoreArchivedSession?.(session.id)}
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-60"
                                    >
                                      <RotateCcw size={13} />
                                      {t.restoreArchivedThread}
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    disabled={destructiveActionLocked}
                                    data-settings-dangerous-action="delete-archived-thread"
                                    aria-label={`${semanticArchiveController ? t.semanticArchiveDeleteEverything : t.deleteArchivedThread} ${session.title}`}
                                    title={`${semanticArchiveController ? t.semanticArchiveDeleteEverything : t.deleteArchivedThread} ${session.title}`}
                                    onClick={() => void deleteArchived(session)}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-danger/25 bg-danger/5 px-2.5 text-xs text-danger hover:bg-danger/10 disabled:opacity-60"
                                  >
                                    <Trash2 size={13} />
                                    {semanticArchiveController
                                      ? t.semanticArchiveDeleteEverything
                                      : t.deleteArchivedThread}
                                  </button>
                                </SettingsActionGroup>
                              ) : null}
                            </div>

                            {batchItem ? (
                              <div className="mt-3 space-y-2 border-t border-border-subtle pt-3">
                                <div className="flex flex-wrap items-center gap-2 text-xs text-text-300">
                                  <span>{t[`archivedBatchStatus_${batchItem.status}`]}</span>
                                  {batchItem.status === 'running' ? (
                                    <LoaderCircle size={13} className="animate-spin" />
                                  ) : null}
                                  {batchItem.status === 'review' ||
                                  batchItem.status === 'failed' ? (
                                    <button
                                      type="button"
                                      aria-label={`${t.archivedBatchRetry} ${session.title}`}
                                      disabled={batchController?.batchOperation.running}
                                      onClick={() => void batchController?.onBatchRetry(session.id)}
                                      className="ml-auto h-8 rounded-md border border-border bg-control px-2.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                                    >
                                      {t.archivedBatchRetry}
                                    </button>
                                  ) : null}
                                  {batchItem.preview ? (
                                    <button
                                      type="button"
                                      aria-label={`${t.archivedBatchCancelPreview} ${session.title}`}
                                      disabled={batchController?.batchOperation.running}
                                      onClick={() =>
                                        void batchController?.onBatchCancelPreview(session.id)
                                      }
                                      className="h-8 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                                    >
                                      {t.archivedBatchCancelPreview}
                                    </button>
                                  ) : null}
                                </div>
                                {batchItem.error ? (
                                  <div className="rounded-md border border-danger/25 bg-danger/5 px-3 py-2 text-xs leading-5 text-danger">
                                    {batchItem.error}
                                  </div>
                                ) : null}
                                {batchItem.preview ? (
                                  <>
                                    <div className="rounded-md border border-status-warning/30 bg-status-warning/5 px-3 py-2 text-xs leading-5 text-text-300">
                                      {t.semanticArchiveLossyNotice}
                                    </div>
                                    <div className="flex flex-wrap gap-2 text-xs text-text-500">
                                      <span>
                                        {t.semanticArchiveCoverage
                                          .replace(
                                            '{messages}',
                                            String(batchItem.preview.sourceMessageCount)
                                          )
                                          .replace(
                                            '{sessions}',
                                            String(batchItem.preview.sourceSessionIds.length)
                                          )}
                                      </span>
                                      <span>
                                        {t.semanticArchiveGenerator
                                          .replace(
                                            '{provider}',
                                            batchItem.preview.generatorProvider ?? '—'
                                          )
                                          .replace(
                                            '{model}',
                                            batchItem.preview.generatorModel ?? '—'
                                          )}
                                      </span>
                                    </div>
                                    <SemanticArchiveSections
                                      content={batchItem.preview.content}
                                      t={t}
                                    />
                                    {batchItem.preview.memorySyncError ? (
                                      <div className="rounded-md border border-status-warning/25 bg-status-warning/5 px-3 py-2 text-xs leading-5 text-text-400">
                                        <span className="font-medium text-text-200">
                                          {t.semanticArchiveMemoryWarning}:
                                        </span>{' '}
                                        {batchItem.preview.memorySyncError}
                                      </div>
                                    ) : null}
                                    {batchItem.warnings.map((warning) => (
                                      <div
                                        key={`${warning.kind}-${warning.message}`}
                                        className="text-xs leading-5 text-status-warning"
                                      >
                                        {warning.message}
                                      </div>
                                    ))}
                                  </>
                                ) : null}
                              </div>
                            ) : null}

                            {isSingleSelected && operation ? (
                              <div
                                data-semantic-archive-review
                                role="region"
                                aria-label={`${t.semanticArchiveView} ${session.title}`}
                                className="mt-3 space-y-3 border-t border-border-subtle pt-3"
                              >
                                {operation.phase === 'loading' ||
                                operation.phase === 'generating' ? (
                                  <div className="flex items-center gap-2 rounded-md border border-border-subtle bg-panel/60 px-3 py-3 text-xs text-text-300">
                                    <LoaderCircle size={14} className="animate-spin" />
                                    {operation.phase === 'generating'
                                      ? `${t.semanticArchiveRefining}${operation.progress ? ` · ${operation.progress}` : ''}`
                                      : t.semanticArchiveView}
                                    {operation.phase === 'generating' ? (
                                      <button
                                        type="button"
                                        onClick={() => void semanticArchiveController?.onCancel()}
                                        className="ml-auto rounded-md border border-border bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
                                      >
                                        {t.semanticArchiveCancel}
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                                {operation.error ? (
                                  <div className="rounded-md border border-danger/25 bg-danger/5 px-3 py-2 text-xs leading-5 text-danger">
                                    {operation.error}
                                  </div>
                                ) : null}
                                {detailContent ? (
                                  <>
                                    <div className="rounded-md border border-status-warning/30 bg-status-warning/5 px-3 py-2 text-xs leading-5 text-text-300">
                                      {t.semanticArchiveLossyNotice}
                                    </div>
                                    <div className="flex flex-wrap gap-2 text-xs text-text-500">
                                      <span>
                                        {t.semanticArchiveCoverage
                                          .replace(
                                            '{messages}',
                                            String(
                                              preview?.sourceMessageCount ??
                                                archive?.sourceMessageCount ??
                                                0
                                            )
                                          )
                                          .replace(
                                            '{sessions}',
                                            String(
                                              preview?.sourceSessionIds.length ??
                                                archive?.sourceSessionIds.length ??
                                                0
                                            )
                                          )}
                                      </span>
                                      <span>
                                        {t.semanticArchiveGenerator
                                          .replace(
                                            '{provider}',
                                            preview?.generatorProvider ??
                                              archive?.generatorProvider ??
                                              '—'
                                          )
                                          .replace(
                                            '{model}',
                                            preview?.generatorModel ??
                                              archive?.generatorModel ??
                                              '—'
                                          )}
                                      </span>
                                    </div>
                                    <SemanticArchiveSections content={detailContent} t={t} />
                                  </>
                                ) : null}
                                {preview?.memorySyncError || archive?.memorySyncError ? (
                                  <div className="rounded-md border border-status-warning/25 bg-status-warning/5 px-3 py-2 text-xs leading-5 text-text-400">
                                    <span className="font-medium text-text-200">
                                      {t.semanticArchiveMemoryWarning}:
                                    </span>{' '}
                                    {preview?.memorySyncError ?? archive?.memorySyncError}
                                  </div>
                                ) : null}
                                {operation.warnings.map((warning) => (
                                  <div
                                    key={`${warning.kind}-${warning.message}`}
                                    className="text-xs leading-5 text-status-warning"
                                  >
                                    {warning.message}
                                  </div>
                                ))}
                                {preview ? (
                                  <div className="flex flex-wrap justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => void semanticArchiveController?.onCancel()}
                                      className="h-8 rounded-md border border-border bg-control px-3 text-xs text-text-300 hover:bg-control-hover"
                                    >
                                      {t.semanticArchiveCancel}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void semanticArchiveController?.onCreate(session.id)
                                      }
                                      className="h-8 rounded-md border border-border bg-control px-3 text-xs text-text-200 hover:bg-control-hover"
                                    >
                                      {t.semanticArchiveRegenerate}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void semanticArchiveController?.onCommit()}
                                      className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover"
                                    >
                                      {t.semanticArchiveAccept}
                                    </button>
                                  </div>
                                ) : null}
                                {archive ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    {archive.state === 'committed' ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={lifecycleMutationLocked}
                                          onClick={() =>
                                            void retainSource([session], !archive.retainSource)
                                          }
                                          className="h-8 rounded-md border border-border bg-control px-3 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                                        >
                                          {archive.retainSource
                                            ? t.semanticArchiveResumeCleanup
                                            : t.semanticArchiveKeepOriginal}
                                        </button>
                                        <button
                                          type="button"
                                          data-settings-dangerous-action="purge-semantic-source"
                                          disabled={lifecycleMutationLocked}
                                          onClick={() => void purgeSource([session])}
                                          className="h-8 rounded-md border border-danger/25 bg-danger/5 px-3 text-xs text-danger hover:bg-danger/10 disabled:opacity-50"
                                        >
                                          {t.semanticArchivePurgeNow}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={lifecycleMutationLocked}
                                          onClick={() => void cancelCleanup()}
                                          className="h-8 rounded-md border border-border bg-control px-3 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                                        >
                                          {t.semanticArchiveCancelCleanup}
                                        </button>
                                      </>
                                    ) : null}
                                    {archive.state === 'semantic_only' ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void semanticArchiveController?.onContinue(session.id)
                                        }
                                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover"
                                      >
                                        <Play size={13} />
                                        {t.semanticArchiveContinue}
                                      </button>
                                    ) : null}
                                    {archive.state === 'stale' ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void semanticArchiveController?.onCreate(session.id)
                                        }
                                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover"
                                      >
                                        <Sparkles size={13} />
                                        {t.semanticArchiveRegenerate}
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      disabled={lifecycleMutationLocked}
                                      onClick={() => void exportSessions([session])}
                                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-3 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                                    >
                                      <Download size={13} />
                                      {t.semanticArchiveExportConversation}
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </SettingsRow>
                        );
                      })}
                    </SettingsRowStack>
                  </SettingsCard>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
