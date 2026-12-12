import {
  readPromptCacheProofUsage,
  type PromptCacheProofInput,
} from '../../../../electron/shared/cache-telemetry';
import { completedOriaCoreProcessIds } from './oriaCoreWorkbenchNavigation';
import { oriaCoreSessionSummaryRunning } from './oriaCoreLiveTurn';
import type {
  ChatMessage,
  ChatSession,
  ConversationSemanticArchivePreview,
  ConversationSemanticArchiveRecord,
  ConversationSemanticArchiveOperation,
  ProjectItem,
} from '../../../entities/session';
import type { TaskStatus } from '../../../widgets/codex-shell';
import { isInternalOriaCoreCallback } from '../../chat-shell';
import type {
  OriaCoreChatProjection,
  OriaCoreHistoryMessageView,
  OriaCoreManagedWorktreeBindingView,
  OriaCoreProjectView,
  OriaCoreProjectedMessage,
  OriaCoreSemanticArchiveOperationView,
  OriaCoreSemanticArchivePreviewView,
  OriaCoreSemanticArchiveRecordView,
  OriaCoreSessionView,
} from './types';
import {
  buildOriaCoreActivitySnapshot,
  projectOriaCoreToolHistory,
} from './oriaCoreActivityAdapter';
import { historyThinking, historyToolCalls, historyToolId } from './oriaCoreHistoryDetails';
import type { OriaCoreTurnSegment } from './types';
import { stripMediaDirectives } from '../../../shared/lib/oria-core/oriaCoreAssistantText';
import { botOwnedSessionIds } from '../../../shared/lib/sessionOwnership';
import { tLang } from '../../../shared/i18n';
import {
  canonicalOriaCoreWorkspaceRoot,
  projectOriaCoreLogicalProjects,
  type OriaCoreLogicalProject,
  type OriaCoreLogicalProjectBinding,
} from './oriaCoreLogicalProjects';

const FALLBACK_TIMESTAMP = new Date(0);

export function resolveOriaCoreQuoteRow(
  content: string,
  history: readonly OriaCoreHistoryMessageView[],
  precedingRow: number | undefined,
  followingRow: number | undefined
): number | undefined {
  const rows = history.filter(
    (row) =>
      row.role === 'assistant' &&
      typeof row.rowId === 'number' &&
      (precedingRow === undefined || row.rowId > precedingRow) &&
      (followingRow === undefined || row.rowId < followingRow) &&
      typeof row.content === 'string' &&
      stripMediaDirectives(row.content).trim() === content.trim()
  );
  return rows.length === 1 ? rows[0]?.rowId : undefined;
}

function oriaCoreProjectViewId(profile: string | null, projectId: string): string {
  return `oria-core-project:${profile ?? 'launch'}:${encodeURIComponent(projectId)}`;
}

function logicalBindings(project: ProjectItem): readonly OriaCoreLogicalProjectBinding[] | null {
  return 'bindings' in project && Array.isArray(project.bindings) ? project.bindings : null;
}

export function selectOriaCoreProjectSession(
  sessions: readonly ChatSession[],
  project: ProjectItem
): ChatSession | undefined {
  const bindings = logicalBindings(project);
  const matchesProfile = (profile: string | null) =>
    bindings
      ? bindings.some((binding) => binding.profile === profile)
      : profile === (project.profile ?? null);
  return (
    sessions.find(
      (session) =>
        session.workspaceKind === 'project' &&
        session.projectId != null &&
        (bindings
          ? bindings.some(
              (binding) =>
                binding.profile === session.oriaCoreProfile &&
                (binding.projectId === session.projectId ||
                  oriaCoreProjectViewId(binding.profile, binding.projectId) === session.projectId)
            )
          : session.oriaCoreProfile === (project.profile ?? null) &&
            (session.projectId === project.id ||
              (project.oriaCoreProjectId !== undefined &&
                session.projectId === project.oriaCoreProjectId)))
    ) ??
    sessions.find(
      (session) =>
        session.workspaceKind === 'project' &&
        session.projectId == null &&
        matchesProfile(session.oriaCoreProfile ?? null) &&
        Boolean(session.workspaceRoot) &&
        canonicalOriaCoreWorkspaceRoot(session.workspaceRoot!) ===
          canonicalOriaCoreWorkspaceRoot(project.rootPath)
    )
  );
}

export function projectOriaCoreProductProjects(
  projects: readonly OriaCoreProjectView[]
): OriaCoreLogicalProject[] {
  return projectOriaCoreLogicalProjects(projects);
}

function date(value: string | null | undefined): Date {
  if (!value) return FALLBACK_TIMESTAMP;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? FALLBACK_TIMESTAMP : parsed;
}

export const readOriaCorePromptCacheUsage = readPromptCacheProofUsage;
export type OriaCorePromptCacheUsage = PromptCacheProofInput;

function message(value: OriaCoreProjectedMessage, fallbackTimestamp: Date): ChatMessage | null {
  if (value.role === 'system' || value.role === 'tool' || isInternalOriaCoreCallback(value))
    return null;
  return {
    id: value.id,
    role: value.role,
    content: stripMediaDirectives(value.content),
    timestamp: value.timestamp ? date(value.timestamp) : fallbackTimestamp,
    source: 'newcc-native',
    ...(value.metadata ? { metadata: value.metadata } : {}),
    ...(value.rowId !== undefined ? { oriaCoreRowId: value.rowId } : {}),
    ...(value.optimisticUserId ? { optimisticUserId: value.optimisticUserId } : {}),
    ...(value.reactions ? { reactions: value.reactions } : {}),
    ...(value.thinking ? { thinking: value.thinking } : {}),
    ...(value.runBlocks?.length ? { runBlocks: value.runBlocks } : {}),
    ...(value.interim ? { interim: true } : {}),
    ...(value.midTurnSteer ? { midTurnSteer: true } : {}),
    ...(value.turnSegments && value.turnSegments.length > 0
      ? { turnSegments: value.turnSegments }
      : {}),
  };
}

/** Project hydrated history into product ChatMessages (system/tool rows dropped). */
export function projectOriaCoreProductMessages(
  messages: readonly OriaCoreProjectedMessage[],
  fallbackTimestamp: Date | string
): ChatMessage[] {
  const fallback =
    typeof fallbackTimestamp === 'string' ? date(fallbackTimestamp) : fallbackTimestamp;
  return messages
    .map((item) => message(item, fallback))
    .filter((candidate): candidate is ChatMessage => candidate !== null);
}

function historyContent(value: unknown): string {
  const raw =
    typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value
            .map((part) => {
              if (typeof part === 'string') return part;
              if (part && typeof part === 'object' && 'text' in part) {
                return typeof part.text === 'string' ? part.text : '';
              }
              return '';
            })
            .filter(Boolean)
            .join('\n')
        : value == null
          ? ''
          : JSON.stringify(value);
  return stripMediaDirectives(raw);
}

export function projectOriaCoreHistory(
  history: readonly OriaCoreHistoryMessageView[],
  sessionId = 'history',
  fallbackTimestamp = new Date(0).toISOString(),
  historyOffset = 0,
  running = false
): Pick<OriaCoreChatProjection, 'messages' | 'tools' | 'processLifecycle'> {
  const tools = projectOriaCoreToolHistory(history, sessionId, historyOffset, running);
  const runBlocks = buildOriaCoreActivitySnapshot(sessionId, tools, []).runBlocks;
  const messages: OriaCoreProjectedMessage[] = [];
  let segments: OriaCoreTurnSegment[] = [];
  let assistantIndexes: number[] = [];
  const seenToolIds = new Set<string>();
  const appendTools = (ids: string[], segmentId: string) => {
    const fresh = ids.filter((id) => !seenToolIds.has(id));
    for (const id of fresh) seenToolIds.add(id);
    if (!fresh.length) return;
    const last = segments.at(-1);
    if (last?.kind === 'tools') last.toolIds.push(...fresh);
    else segments.push({ id: segmentId, kind: 'tools', toolIds: fresh });
  };
  const sealTurn = () => {
    const finalIndex = assistantIndexes.at(-1);
    if (finalIndex !== undefined) {
      const final = messages[finalIndex]!;
      const thinkingSegments = segments.filter((segment) => segment.kind === 'thinking');
      const hasProcess =
        thinkingSegments.length > 0 || segments.some((segment) => segment.kind === 'tools');
      if (hasProcess) {
        for (const index of assistantIndexes.slice(0, -1))
          messages[index] = { ...messages[index]!, interim: true };
        const toolIds = new Set(
          segments.flatMap((segment) => (segment.kind === 'tools' ? segment.toolIds : []))
        );
        const thinkingText = thinkingSegments.map((segment) => segment.text).join('\n\n');
        const hasAllDurations =
          thinkingSegments.length > 0 &&
          thinkingSegments.every((segment) => segment.elapsedMs !== undefined);
        messages[finalIndex] = {
          ...final,
          turnSegments: segments,
          ...(thinkingText
            ? {
                thinking: {
                  text: thinkingText,
                  ...(hasAllDurations
                    ? {
                        elapsedMs: thinkingSegments.reduce(
                          (sum, segment) => sum + segment.elapsedMs!,
                          0
                        ),
                      }
                    : {}),
                },
              }
            : {}),
          ...(toolIds.size
            ? { runBlocks: runBlocks.filter((block) => toolIds.has(block.id)) }
            : {}),
        };
      }
    }
    segments = [];
    assistantIndexes = [];
    seenToolIds.clear();
  };
  history.forEach((item, index) => {
    const id =
      item.rowId !== undefined
        ? `history-${sessionId}-row-${item.rowId}`
        : `history-${sessionId}-${historyOffset + index}`;
    if (isInternalOriaCoreCallback(item)) return;
    const midTurnSteer = item.role === 'user' && item.display_kind === 'steer';
    if (item.role === 'user' && !midTurnSteer) sealTurn();
    if (item.role === 'tool') {
      const toolId = historyToolId(item);
      if (toolId) appendTools([toolId], `${id}-tools`);
      return;
    }
    const rawContent = historyContent(item.content);
    const displayContent = midTurnSteer
      ? rawContent.replace(
          /^\[OUT-OF-BAND USER MESSAGE[^\n]*\]\r?\n([\s\S]*)\r?\n\[\/OUT-OF-BAND USER MESSAGE\]$/,
          '$1'
        )
      : rawContent;
    const content =
      item.role === 'assistant' && isOriaCoreInterruptedTurnText(rawContent)
        ? formatInterruptedTurnNotice('zh')
        : displayContent;
    const thinking = item.role === 'assistant' ? historyThinking(item) : undefined;
    const usage = item.role === 'assistant' ? readOriaCorePromptCacheUsage(item) : undefined;
    messages.push({
      id,
      role: item.role,
      content,
      timestamp: item.timestamp ?? fallbackTimestamp,
      ...(item.rowId !== undefined ? { rowId: item.rowId } : {}),
      ...(item.reactions ? { reactions: item.reactions } : {}),
      ...(midTurnSteer ? { midTurnSteer: true } : {}),
      ...(thinking ? { thinking } : {}),
      ...(usage ? { metadata: { usage } } : {}),
    });
    if (item.role !== 'assistant') return;
    assistantIndexes.push(messages.length - 1);
    if (thinking)
      segments.push({ id: `${id}-thinking`, kind: 'thinking', ...thinking, running: false });
    if (content.trim())
      segments.push({
        id: `${id}-text`,
        kind: 'text',
        text: content,
        messageId: id,
        interim: true,
      });
    appendTools(
      historyToolCalls(item).map((call) => call.id),
      `${id}-tools`
    );
  });
  sealTurn();
  // The final body remains outside the collapsed process and keeps its action footer.
  for (const message of messages) {
    if (!message.turnSegments) continue;
    message.turnSegments = message.turnSegments.map((segment) =>
      segment.kind === 'text' && segment.messageId === message.id
        ? { ...segment, interim: false }
        : segment
    );
  }
  const completedProcessIds = [...completedOriaCoreProcessIds(history)];
  return {
    messages,
    tools,
    ...(completedProcessIds.length ? { processLifecycle: { sessionId, completedProcessIds } } : {}),
  };
}

// Both reactivation and pagination can bring the missing durable result for
// an interrupted live call. Retain newer live-only tools in first-seen order.
export function mergeOriaCoreTools(
  history: OriaCoreChatProjection['tools'],
  live: OriaCoreChatProjection['tools']
): OriaCoreChatProjection['tools'] {
  const currentTools = new Map(live.map((tool) => [tool.id, tool]));
  const historyToolIds = new Set(history.map((tool) => tool.id));
  return [
    ...history.map((tool) => {
      const existing = currentTools.get(tool.id);
      if (!existing) return tool;
      const confirmed = tool.status === 'complete' && existing.status !== 'complete';
      return {
        ...tool,
        ...existing,
        name: existing.name === 'tool' ? tool.name : existing.name,
        args: existing.args ?? tool.args,
        result: confirmed ? tool.result : (existing.result ?? tool.result),
        status: confirmed || existing.status === 'interrupted' ? tool.status : existing.status,
        payload: confirmed
          ? { ...existing.payload, ...tool.payload }
          : { ...tool.payload, ...existing.payload },
      };
    }),
    ...live.filter((tool) => !historyToolIds.has(tool.id)),
  ].map((tool, order) => ({ ...tool, order }));
}

/** Merge a rebuilt loaded transcript without replacing newer live-only rows or results. */
export function mergeOriaCoreHistoryProjection(
  projection: OriaCoreChatProjection,
  history: Pick<OriaCoreChatProjection, 'messages' | 'tools' | 'processLifecycle'>
): Pick<OriaCoreChatProjection, 'messages' | 'tools' | 'processLifecycle'> {
  const completedProcessIds = [
    ...new Set([
      ...(projection.processLifecycle?.sessionId === projection.activeSessionId
        ? projection.processLifecycle.completedProcessIds
        : []),
      ...(history.processLifecycle?.sessionId === projection.activeSessionId
        ? history.processLifecycle.completedProcessIds
        : []),
    ]),
  ];
  const historyIds = new Set(history.messages.map((message) => message.id));
  const historyRows = new Set(
    history.messages.flatMap((message) => (message.rowId === undefined ? [] : [message.rowId]))
  );
  const existingMessages = new Map(projection.messages.map((message) => [message.id, message]));
  return {
    ...(projection.activeSessionId && completedProcessIds.length
      ? { processLifecycle: { sessionId: projection.activeSessionId, completedProcessIds } }
      : {}),
    messages: [
      ...history.messages.map((message) => {
        const existing = existingMessages.get(message.id);
        const usage = readOriaCorePromptCacheUsage(existing);
        return existing
          ? {
              ...existing,
              ...message,
              ...(usage
                ? {
                    metadata: {
                      ...existing.metadata,
                      ...message.metadata,
                      usage: { ...usage, ...readOriaCorePromptCacheUsage(message) },
                    },
                  }
                : {}),
              ...(existing.reactions ? { reactions: existing.reactions } : {}),
            }
          : message;
      }),
      ...projection.messages.filter(
        (message) =>
          !historyIds.has(message.id) &&
          (message.rowId === undefined || !historyRows.has(message.rowId))
      ),
    ],
    tools: mergeOriaCoreTools(history.tools, projection.tools),
  };
}

export const ORIA_CORE_HISTORY_WINDOW_SIZE = 100;

export function prependOlderOriaCoreHistory(
  projection: OriaCoreChatProjection,
  history: readonly OriaCoreHistoryMessageView[],
  sessionId: string,
  fallbackTimestamp: string
): OriaCoreChatProjection {
  const end = projection.hiddenMessageCount;
  if (projection.activeSessionId !== sessionId || end <= 0) return projection;
  const start = Math.max(0, end - ORIA_CORE_HISTORY_WINDOW_SIZE);
  const older = projectOriaCoreHistory(history.slice(start), sessionId, fallbackTimestamp, start);
  return {
    ...projection,
    ...mergeOriaCoreHistoryProjection(projection, older),
    hiddenMessageCount: start,
  };
}

export function addOriaCoreOptimisticCommittedSession(
  projection: OriaCoreChatProjection,
  session: OriaCoreSessionView
): OriaCoreChatProjection {
  return {
    ...projection,
    sessions: [
      session,
      ...projection.sessions.filter((item) => item.sessionId !== session.sessionId),
    ],
    activeSessionId: session.sessionId,
    messages: [],
    streamingText: '',
    assistantStreamAccum: '',
    sealedStreamOffset: 0,
    streamSegmentId: 0,
    tools: [],
    pendingPrompt: null,
    approvalsBySession: projection.approvalsBySession,
    activeTurnStatus: 'idle',
  };
}

export function adoptOriaCoreSessionWorkspaceCwd(
  projection: OriaCoreChatProjection,
  sessionId: string,
  cwd: string
): OriaCoreChatProjection {
  return {
    ...projection,
    sessions: projection.sessions.map((session) =>
      session.sessionId === sessionId ? { ...session, cwd } : session
    ),
  };
}

/**
 * Localized fallback for empty/whitespace session titles. The stored title is
 * user content and is never rewritten — only the empty-title default is
 * localized (R8B-GUI-03: the English UI must never render CJK defaults).
 */
const INTERRUPTED_TURN_PATTERN =
  /^(?:Gateway shutting down:\s*this turn was interrupted|任务已暂停，可点击下方 ▶ 按钮继续|Task paused — click ▶ below to continue)/i;

export function isOriaCoreInterruptedTurnText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    INTERRUPTED_TURN_PATTERN.test(trimmed) ||
    /this turn was interrupted and will not be run again/i.test(trimmed)
  );
}

export function formatInterruptedTurnNotice(language?: string): string {
  return language === 'zh'
    ? '任务已暂停，可点击下方 ▶ 按钮继续，或直接输入新指令。'
    : 'Task paused — click ▶ below to continue, or type a new direction.';
}

function defaultSessionTitle(language?: string): string {
  return tLang(language ?? 'en', 'shell.session.defaultTitle');
}

export function projectOriaCoreProductSessions(
  projection: OriaCoreChatProjection,
  bindings: readonly OriaCoreManagedWorktreeBindingView[] = [],
  projects: readonly OriaCoreProjectView[] = [],
  language?: string
): ChatSession[] {
  const fallbackTitle = defaultSessionTitle(language);
  const botSessionIds = botOwnedSessionIds(projection.sessions);
  return projection.sessions.map((session) => {
    const isActive = session.sessionId === projection.activeSessionId;
    const sessionTimestamp = date(session.updatedAt);
    const messages = isActive
      ? projectOriaCoreProductMessages(projection.messages, sessionTimestamp)
      : [];
    const isRoot = session.parentSessionId === null;
    const binding = isRoot
      ? bindings.find(
          (candidate) =>
            candidate.owner.profile === session.profile &&
            candidate.owner.storedSessionId === session.storedSessionId
        )
      : undefined;
    const legacyProject =
      session.workspaceKind === 'project' && session.projectId == null && session.cwd
        ? projects.find(
            (candidate) =>
              candidate.profile === session.profile &&
              canonicalOriaCoreWorkspaceRoot(candidate.path) ===
                canonicalOriaCoreWorkspaceRoot(session.cwd!)
          )
        : undefined;
    const projectId =
      session.workspaceKind === 'project' && session.projectId
        ? oriaCoreProjectViewId(session.profile, session.projectId)
        : legacyProject
          ? oriaCoreProjectViewId(legacyProject.profile, legacyProject.id)
          : undefined;
    return {
      id: session.sessionId,
      ...('discoveryOwner' in session && session.discoveryOwner === 'workbench'
        ? { discoveryOwner: 'workbench' as const }
        : botSessionIds.has(session.sessionId)
          ? { discoveryOwner: 'bot' as const }
          : {}),
      storedSessionId: session.storedSessionId,
      title: session.title?.trim() || fallbackTitle,
      description: session.cwd ?? '',
      updatedAt: sessionTimestamp,
      messages,
      mode: 'auto',
      pinned: session.pinned,
      oriaCoreProfile: session.profile,
      ...(session.workflowId ? { workflowId: session.workflowId } : {}),
      ...(session.handoffId ? { handoffId: session.handoffId } : {}),
      ...(session.handoffFrom ? { handoffFrom: session.handoffFrom } : {}),
      ...(session.handoffOrdinal !== undefined ? { handoffOrdinal: session.handoffOrdinal } : {}),
      ...(session.handoffContext ? { handoffContext: session.handoffContext } : {}),
      // session.list excludes compute/delegate children; a remaining parent id is
      // conversation lineage (for example session.branch), not a hidden subagent.
      kind: 'root',
      ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
      ...(binding ? { worktreeBindingId: binding.bindingId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(session.workspaceKind === 'project' && session.cwd
        ? { workspaceRoot: session.cwd, workspaceKind: 'project' as const }
        : { workspaceKind: 'projectless' as const }),
    };
  });
}

export function projectOriaCoreArchivedSessions(
  sessions: readonly OriaCoreSessionView[],
  language?: string
): ChatSession[] {
  const fallbackTitle = defaultSessionTitle(language);
  const botSessionIds = botOwnedSessionIds(sessions);
  return sessions
    .filter((session) => !botSessionIds.has(session.sessionId))
    .map<ChatSession>((session) => {
      const semanticArchive = session.semanticArchive;
      return {
        id: session.sessionId,
        storedSessionId: session.storedSessionId,
        title: session.title?.trim() || fallbackTitle,
        description: session.cwd ?? '',
        updatedAt: date(session.updatedAt),
        messages: [],
        mode: 'auto',
        pinned: session.pinned,
        oriaCoreProfile: session.profile,
        ...(session.workflowId ? { workflowId: session.workflowId } : {}),
        ...(session.handoffId ? { handoffId: session.handoffId } : {}),
        ...(session.handoffFrom ? { handoffFrom: session.handoffFrom } : {}),
        ...(session.handoffOrdinal !== undefined ? { handoffOrdinal: session.handoffOrdinal } : {}),
        ...(session.handoffContext ? { handoffContext: session.handoffContext } : {}),
        ...(session.workspaceKind === 'project' && session.projectId
          ? { projectId: oriaCoreProjectViewId(session.profile, session.projectId) }
          : {}),
        kind: session.parentSessionId ? 'subagent' : 'root',
        ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
        semanticArchive: semanticArchive
          ? {
              ...semanticArchive,
              generatedAt: semanticArchive.generatedAt ? date(semanticArchive.generatedAt) : null,
              purgeAfter: semanticArchive.purgeAfter ? date(semanticArchive.purgeAfter) : null,
              sourcePurgedAt: semanticArchive.sourcePurgedAt
                ? date(semanticArchive.sourcePurgedAt)
                : null,
            }
          : null,
        ...(session.workspaceKind === 'project' && session.cwd
          ? {
              workspaceRoot: session.cwd,
              workspaceKind: 'project' as const,
            }
          : { workspaceKind: 'projectless' as const }),
      };
    })
    .filter((session) => session.kind !== 'subagent');
}

export function projectOriaCoreSemanticArchiveBatchPreview(
  preview: OriaCoreSemanticArchivePreviewView
): ConversationSemanticArchivePreview {
  return {
    ...preview,
    createdAt: preview.createdAt ? date(preview.createdAt) : null,
    expiresAt: preview.expiresAt ? date(preview.expiresAt) : null,
  };
}

export function projectOriaCoreSemanticArchiveBatchRecord(
  archive: OriaCoreSemanticArchiveRecordView
): ConversationSemanticArchiveRecord {
  return {
    ...archive,
    generatedAt: archive.generatedAt ? date(archive.generatedAt) : null,
    purgeAfter: archive.purgeAfter ? date(archive.purgeAfter) : null,
    sourcePurgedAt: archive.sourcePurgedAt ? date(archive.sourcePurgedAt) : null,
  };
}

export function projectOriaCoreSemanticArchiveOperation(
  operation: OriaCoreSemanticArchiveOperationView
): ConversationSemanticArchiveOperation {
  return {
    ...operation,
    preview: operation.preview
      ? projectOriaCoreSemanticArchiveBatchPreview(operation.preview)
      : null,
    archive: operation.archive
      ? projectOriaCoreSemanticArchiveBatchRecord(operation.archive)
      : null,
  };
}

export function projectOriaCoreTaskStatus(
  projection: OriaCoreChatProjection
): Readonly<Record<string, TaskStatus>> {
  const sessionId = projection.activeSessionId;
  const statuses: Record<string, TaskStatus> = {};
  for (const [approvalSessionId, approvals] of Object.entries(projection.approvalsBySession)) {
    if (Object.values(approvals).some((approval) => approval.status === 'pending')) {
      statuses[approvalSessionId] = 'needs-approval';
    }
  }
  for (const session of projection.sessions) {
    const id = session.sessionId;
    if (id === sessionId || statuses[id]) continue;
    const turnStatus = projection.liveTurnsBySession?.get(id)?.activeTurnStatus;
    if (projection.pendingPromptBuffer?.[id]) statuses[id] = 'needs-input';
    else if (turnStatus === 'complete') statuses[id] = 'completed';
    else if (turnStatus === 'error') statuses[id] = 'failed';
    else if (turnStatus === 'running' || session.running === true) statuses[id] = 'running';
  }
  if (!sessionId) return statuses;
  const status: TaskStatus = projection.pendingPrompt
    ? 'needs-input'
    : projection.activeTurnStatus === 'running' ||
        oriaCoreSessionSummaryRunning(projection, sessionId)
      ? 'running'
      : projection.activeTurnStatus === 'error'
        ? 'failed'
        : projection.activeTurnStatus === 'complete'
          ? 'completed'
          : 'idle';
  if (!statuses[sessionId]) statuses[sessionId] = status;
  return statuses;
}
