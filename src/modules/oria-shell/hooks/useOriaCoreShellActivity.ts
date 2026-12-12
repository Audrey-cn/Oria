import { useMemo } from 'react';
import type { ChatSession } from '../../../entities/session';
import { useArtifactsForSession } from '../../../stores/useArtifactRegistry';
import type { ActivityStatus, SidebarSubagentSummary } from '../../../widgets/codex-shell';
import { buildOriaCoreActivitySnapshot } from '../model/oriaCoreActivityAdapter';
import { oriaCoreSessionSummaryRunning } from '../model/oriaCoreLiveTurn';
import { buildOriaCoreSessionRadarEvents } from '../model/oriaCoreSessionRadar';
import { oriaCoreSubagentProjectionToSummary } from '../model/oriaCoreSubagentSummaries';
import { restoreSubagentSnapshotOrEmpty } from '../model/oriaCoreSubagentSnapshot';
import { buildOriaCoreTurnOutcomeIndex } from '../model/oriaCoreTurnOutcomes';
import { projectOriaCoreTaskStatus } from '../model/projectOriaCoreProductShell';
import type { useOriaCoreChat } from './useOriaCoreChat';
import type { OriaCoreNewConversationDraft } from './useOriaCoreNewConversationDraft';

export function useOriaCoreShellActivity(
  projection: ReturnType<typeof useOriaCoreChat>['projection'],
  activeSession: ChatSession | undefined,
  activeNewConversationDraft: OriaCoreNewConversationDraft | null
) {
  const taskStatusBySessionId = useMemo(() => projectOriaCoreTaskStatus(projection), [projection]);
  // 侧栏会话行子代理摘要徽章：活跃会话用实时 subagentActivity，其余会话用
  // localStorage 快照（切会话/重启时保存）。Oria Core 无排队态 → queued 恒 0。
  const subagentSummaryBySessionId = useMemo(() => {
    const activeSessionId = projection.activeSessionId;
    const map: Record<string, SidebarSubagentSummary> = {};
    for (const session of projection.sessions) {
      const activity =
        session.sessionId === activeSessionId
          ? projection.subagentActivity
          : (projection.liveTurnsBySession?.get(session.sessionId)?.subagentActivity ??
            restoreSubagentSnapshotOrEmpty(session.sessionId));
      map[session.sessionId] = oriaCoreSubagentProjectionToSummary(activity);
    }
    return map;
  }, [projection]);
  const activeApprovals = useMemo(
    () =>
      projection.activeSessionId
        ? Object.values(projection.approvalsBySession[projection.activeSessionId] ?? {})
        : [],
    [projection.activeSessionId, projection.approvalsBySession]
  );
  const activity = useMemo(
    () =>
      buildOriaCoreActivitySnapshot(
        projection.activeSessionId ?? 'oria-core-draft',
        projection.tools,
        activeApprovals
      ),
    [activeApprovals, projection.activeSessionId, projection.tools]
  );
  const activeTool = [...projection.tools].reverse().find((tool) => tool.status === 'running');
  const activeToolCall = activeTool
    ? {
        sessionId: projection.activeSessionId ?? 'oria-core-draft',
        toolName: activeTool.name,
        input: activeTool.args ?? activeTool.payload,
      }
    : null;
  const activityMessages = useMemo(() => {
    const messages = activeSession?.messages ?? [];
    if (projection.activeTurnStatus === 'running' || activity.runBlocks.length === 0) {
      return messages;
    }
    const latestAssistantIndex = messages.findLastIndex((message) => message.role === 'assistant');
    if (latestAssistantIndex < 0) return messages;
    const currentBlocks = new Map(activity.runBlocks.map((block) => [block.id, block]));
    return messages.map((message, index) =>
      // History hydration includes tools from every turn. Refresh only block
      // identities already owned by this answer; never attach an earlier plan
      // or tool chain to an unrelated plain answer.
      index === latestAssistantIndex && message.runBlocks?.length
        ? {
            ...message,
            runBlocks: message.runBlocks.map((block) => currentBlocks.get(block.id) ?? block),
          }
        : message
    );
  }, [activeSession?.messages, activity.runBlocks, projection.activeTurnStatus]);
  const sessionRadarEvents = useMemo(
    () =>
      buildOriaCoreSessionRadarEvents(
        projection.activeSessionId ?? '',
        activityMessages,
        activity.events
      ),
    [projection.activeSessionId, activityMessages, activity.events]
  );
  const draftSubmissionMessages = useMemo(() => {
    if (
      !activeNewConversationDraft ||
      (activeNewConversationDraft.phase !== 'creating' &&
        activeNewConversationDraft.phase !== 'submitting')
    ) {
      return [];
    }
    const content = activeNewConversationDraft.text.trim();
    if (!content) return [];
    return [
      {
        id: `oria-core-draft-user-${activeNewConversationDraft.draftId}`,
        role: 'user' as const,
        content,
        timestamp: new Date(),
      },
    ];
  }, [activeNewConversationDraft]);
  const showingDraftSubmission = !activeSession && draftSubmissionMessages.length > 0;
  const registeredArtifacts = useArtifactsForSession(projection.activeSessionId);
  const turnOutcomeIndex = useMemo(
    () =>
      buildOriaCoreTurnOutcomeIndex({
        sessionId: projection.activeSessionId ?? 'oria-core-draft',
        events: activity.events,
        turnStatus: projection.activeTurnStatus,
        messages: activeSession?.messages ?? [],
        streamingText: projection.streamingText,
        registeredArtifacts,
      }),
    [
      activeSession?.messages,
      activity.events,
      projection.activeSessionId,
      projection.activeTurnStatus,
      projection.streamingText,
      registeredArtifacts,
    ]
  );

  const activityStatus: ActivityStatus = projection.pendingPrompt
    ? 'waiting'
    : activeTool
      ? 'running'
      : projection.activeTurnStatus === 'error'
        ? 'error'
        : projection.activeTurnStatus === 'complete'
          ? 'complete'
          : 'idle';

  const isResponding =
    showingDraftSubmission ||
    projection.activeTurnStatus === 'running' ||
    oriaCoreSessionSummaryRunning(projection, projection.activeSessionId) ||
    Boolean(projection.streamingText || projection.thinkingText) ||
    Boolean(activeToolCall);
  // Pending decisions have a single interactive owner in the conversation surface.
  // Completed approval receipts can still appear in the timeline.
  const recoveredApprovals = activeNewConversationDraft
    ? []
    : activeApprovals.filter((approval) => approval.status === 'pending');
  const inlineApprovalPlacements = recoveredApprovals.length
    ? Object.fromEntries(
        Object.entries(activity.approvalPlacements ?? {}).filter(
          ([id]) => !recoveredApprovals.some((approval) => approval.approvalId === id)
        )
      )
    : activity.approvalPlacements;

  return {
    taskStatusBySessionId,
    subagentSummaryBySessionId,
    activeApprovals,
    activity,
    activeToolCall,
    activityMessages,
    sessionRadarEvents,
    draftSubmissionMessages,
    showingDraftSubmission,
    turnOutcomeIndex,
    activityStatus,
    isResponding,
    recoveredApprovals,
    inlineApprovalPlacements,
  };
}
