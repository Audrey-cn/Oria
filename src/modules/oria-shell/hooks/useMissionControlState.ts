import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TurnOutcome } from '../../../entities/run';
import type { ChatSession } from '../../../entities/session';
import type { CompanionMissionOutcome } from '../../../../electron/shared/companion';
import type { OriaCoreApprovalView, OriaCoreSubagentActivityProjection } from '../model/types';

export interface MissionItem {
  id: string;
  title: string;
  summary?: string | null;
  detail?: string;
  kind: 'agent' | 'approval' | 'worktree' | 'kanban' | 'prompt' | 'output';
  timestamp?: number;
  sessionId?: string;
  approve?: () => void | Promise<CompanionMissionOutcome>;
  reject?: () => void | Promise<CompanionMissionOutcome>;
  inspect?: () => void;
  openArtifact?: () => void | Promise<void>;
}

interface Options {
  sessionId?: string | null;
  latestOutcome?: TurnOutcome;
  onOpenOutput?: (kind: 'file' | 'registry', value: string) => void | Promise<void>;
  activity: OriaCoreSubagentActivityProjection;
  approvals: OriaCoreApprovalView[];
  worktrees: ChatSession[];
  taskStatuses: Readonly<Record<string, string>>;
  drawerOpen: boolean;
  onApproval: (
    approval: OriaCoreApprovalView,
    choice: 'once' | 'deny'
  ) => void | Promise<CompanionMissionOutcome>;
  onInspectTask?: (id: string) => void;
  onInspectAgent: (id: string) => void;
  onInspectSession: (id: string, approvalId?: string) => void;
  pendingPrompt?: { requestId: string } | null;
  language: 'zh' | 'en';
}

export function useMissionControlState(options: Options) {
  const {
    sessionId,
    latestOutcome,
    onOpenOutput,
    activity,
    approvals,
    worktrees,
    taskStatuses,
    drawerOpen,
    onApproval,
    onInspectTask,
    onInspectAgent,
    onInspectSession,
    pendingPrompt,
    language,
  } = options;
  const [snapshot, setSnapshot] = useState<{
    board: Awaited<
      ReturnType<NonNullable<Window['electronAPI']['oriaCoreRuntime']>['getKanbanBoard']>
    >;
    stats: Awaited<
      ReturnType<NonNullable<Window['electronAPI']['oriaCoreRuntime']>['getKanbanStats']>
    >;
  } | null>(null);
  const agents = useMemo(() => {
    const byId = new Map<string, (typeof activity.open)[number]>();
    for (const doc of [...activity.groups.flatMap((group) => group.items), ...activity.open])
      byId.set(doc.id, doc);
    return [...byId.values()];
  }, [activity]);
  const activeAgents = agents.filter(
    (agent) => agent.status === 'active' || agent.status === 'updated'
  ).length;
  const onRefresh = useCallback(async () => {
    const api = window.electronAPI?.oriaCoreRuntime;
    if (!api?.getKanbanBoard || !api?.getKanbanStats) return;
    try {
      const [board, stats] = await Promise.all([api.getKanbanBoard({}), api.getKanbanStats({})]);
      setSnapshot({ board, stats });
    } catch {
      /* The optional board may be unavailable. */
    }
  }, []);
  const hasActiveAgents = activeAgents > 0;
  useEffect(() => {
    if (!drawerOpen && !hasActiveAgents) {
      if (sessionId === null) return;
      // The board is global. Load it once for shell callers without a session option.
      const initial = window.setTimeout(() => void onRefresh(), 0);
      return () => window.clearTimeout(initial);
    }
    void onRefresh();
    const timer = window.setInterval(() => void onRefresh(), 10000);
    return () => window.clearInterval(timer);
  }, [drawerOpen, hasActiveAgents, onRefresh, sessionId]);
  return useMemo(() => {
    const inProgress: MissionItem[] = [];
    const needsReview: MissionItem[] = [];
    const delivered: MissionItem[] = [];
    // Only a completed, identified turn may publish a preview. Never resolve
    // paths mentioned in prose or associate an unrelated file with an agent.
    if (
      sessionId &&
      latestOutcome?.sessionId === sessionId &&
      latestOutcome.status === 'complete' &&
      latestOutcome.scope !== 'session' &&
      onOpenOutput
    ) {
      const seen = new Set<string>();
      for (const output of latestOutcome.outputs) {
        const file =
          output.source === 'structured' && (output.kind === 'file' || output.kind === 'image');
        const registered = output.source === 'registry' && output.kind === 'code';
        if (!file && !registered) continue;
        const value = output.value.trim();
        if (!value || seen.has(value) || value.includes('\0') || /[\r\n]/.test(value)) continue;
        if (file && /^[a-z][a-z0-9+.-]+:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) continue;
        const id = 'output:' + JSON.stringify([latestOutcome.id, output.id]);
        if (id.length > 4096 || !output.id) continue;
        seen.add(value);
        const name = file ? value.replaceAll('\\', '/').split('/').pop() : undefined;
        delivered.push({
          id,
          sessionId,
          kind: 'output',
          title: name || output.title || value,
          summary:
            output.summary ||
            (name && name !== output.title ? output.title : undefined) ||
            (file
              ? value
              : language === 'zh'
                ? '当前对话的预览作品'
                : 'Preview from this conversation'),
          timestamp: latestOutcome.updatedAt.getTime(),
          openArtifact: () => onOpenOutput(file ? 'file' : 'registry', value),
          inspect: () => onInspectSession(''),
        });
      }
    }
    for (const agent of agents) {
      const item: MissionItem = {
        id: `agent:${agent.id}`,
        sessionId: sessionId ?? undefined,
        kind: 'agent',
        title: agent.displayName || (language === 'zh' ? '子智能体' : 'Agent'),
        summary: agent.result || agent.objective,
        timestamp: Date.parse(agent.completedAt || agent.startedAt || '') || 0,
        inspect: () => onInspectAgent(agent.id),
      };
      if (agent.status === 'active' || agent.status === 'updated') inProgress.push(item);
      else if (agent.status === 'done') delivered.push(item);
      else needsReview.push(item);
    }
    for (const approval of approvals.filter((item) => item.status === 'pending')) {
      needsReview.push({
        id: `approval:${approval.approvalId}`,
        sessionId: approval.sessionId,
        kind: 'approval',
        title: approval.toolName || (language === 'zh' ? '等待审批' : 'Approval requested'),
        summary: [...new Set([approval.description, approval.command].filter(Boolean))].join('\n'),
        approve:
          !approval.submittingChoice && approval.choices.includes('once')
            ? () => onApproval(approval, 'once')
            : undefined,
        reject:
          !approval.submittingChoice && approval.choices.includes('deny')
            ? () => onApproval(approval, 'deny')
            : undefined,
        inspect: () => onInspectSession('', approval.approvalId),
      });
    }
    if (pendingPrompt)
      needsReview.push({
        id: `prompt:${pendingPrompt.requestId}`,
        kind: 'prompt',
        title: language === 'zh' ? '等待你的回复' : 'Your response is needed',
        inspect: () => onInspectSession(''),
      });
    for (const session of worktrees) {
      const status = taskStatuses[session.id];
      if (!status || status === 'idle' || status === 'completed') continue;
      const item: MissionItem = {
        id: `worktree:${session.id}`,
        kind: 'worktree',
        title: session.title,
        summary: session.description,
        detail: session.workspaceRoot?.split('/').pop(),
        inspect: () => onInspectSession(session.id),
      };
      if (status === 'running') inProgress.push(item);
      else if (status === 'needs-approval' || status === 'needs-input' || status === 'failed')
        needsReview.push(item);
    }
    for (const column of snapshot?.board.columns ?? [])
      for (const task of column.tasks) {
        const item: MissionItem = {
          id: `kanban:${task.id}`,
          inspect:
            onInspectTask && task.status === 'done' ? () => onInspectTask(task.id) : undefined,
          kind: 'kanban',
          title: task.title,
          summary: task.latestSummary || task.body,
          timestamp: task.createdAt ?? 0,
        };
        if (task.status === 'in_progress') inProgress.push(item);
        else if (task.status === 'review' || task.status === 'blocked') needsReview.push(item);
        else if (task.status === 'done') delivered.push(item);
      }
    const counts = snapshot?.stats.byStatus ?? {};
    const activeKanbanCount =
      (counts.in_progress ?? 0) + (counts.review ?? 0) + (counts.blocked ?? 0);
    delivered.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    return {
      inProgress,
      needsReview,
      delivered: delivered.slice(0, 8),
      activeKanbanCount,
      activeAgents,
      isVisible:
        inProgress.length > 0 ||
        needsReview.length > 0 ||
        activeKanbanCount > 0 ||
        (drawerOpen && delivered.length > 0),
      onApproveItem: (item: MissionItem) => item.approve?.(),
      onRejectItem: (item: MissionItem) => item.reject?.(),
      onInspectItem: (item: MissionItem) => item.inspect?.(),
      onOpenArtifact: (item: MissionItem) => item.openArtifact?.(),
      onRefresh,
    };
  }, [
    agents,
    latestOutcome,
    onOpenOutput,
    approvals,
    worktrees,
    taskStatuses,
    snapshot,
    onApproval,
    onInspectTask,
    sessionId,
    drawerOpen,
    onInspectAgent,
    onInspectSession,
    pendingPrompt,
    language,
    activeAgents,
    onRefresh,
  ]);
}
export type MissionControlState = ReturnType<typeof useMissionControlState>;
