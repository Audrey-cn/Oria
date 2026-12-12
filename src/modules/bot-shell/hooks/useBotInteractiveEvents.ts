import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  emptyBotInteractiveRuntime,
  projectBotApproval,
  reduceBotInteractiveEvent,
  type BotInteractiveRuntimeState,
} from '../model/botInteractiveCards';
import { projectBotCards, selectBotThread } from '../model/botProjection';
import { formatBotUserError } from '../model/botErrorFormatting';
import { botCompletionNotice, persistBotRuntimeInteractive } from '../model/botRuntimePersistence';
import { resolveTaskBotTarget } from '../model/groupCandidates';
import type { BotHostEvent, BotProfile, BotSession } from '../model/types';
import { record } from './botShellRuntimeHelpers';
import type { BotShellController } from './botShellTypes';

interface BotInteractiveEventsOptions {
  canReadApprovals: (id: string) => boolean;
  connectionGeneration: RefObject<number>;
  languageRef: RefObject<string>;
  runtime: ElectronAPI['oriaCoreRuntime'] | undefined;
  mounted: RefObject<boolean>;
  lifetime: RefObject<number>;
  current: (epoch: number) => boolean;
  sessionsRef: RefObject<BotSession[]>;
  profilesRef: RefObject<BotProfile[]>;
  refresh: BotShellController['refresh'];
  interactiveRef: RefObject<Record<string, BotInteractiveRuntimeState>>;
  setInteractiveBySession: Dispatch<SetStateAction<Record<string, BotInteractiveRuntimeState>>>;
  invalidateHistory: (id: string, reload?: boolean) => void;
  markBotActivity: (key: string, preview?: string, timestamp?: string) => void;
}

export function useBotInteractiveEvents({
  canReadApprovals,
  connectionGeneration,
  languageRef,
  runtime,
  mounted,
  lifetime,
  current,
  sessionsRef,
  profilesRef,
  refresh,
  interactiveRef,
  setInteractiveBySession,
  invalidateHistory,
  markBotActivity,
}: BotInteractiveEventsOptions) {
  // Per-ID revisions include resolution tombstones, so an old snapshot cannot revive a prompt.
  const approvalRevision = useRef(0);
  const approvalTouches = useRef<Record<string, Record<string, number>>>({});
  const approvalSettled = useRef<Record<string, Set<string>>>({});
  const approvalHydrationGeneration = useRef<Record<string, number>>({});

  const updateInteractive = useCallback(
    (id: string, next: BotInteractiveRuntimeState) => {
      persistBotRuntimeInteractive(id, next);
      interactiveRef.current = { ...interactiveRef.current, [id]: next };
      setInteractiveBySession(interactiveRef.current);
    },
    [interactiveRef, setInteractiveBySession]
  );
  const touchApproval = useCallback((sessionId: string, id: string) => {
    approvalTouches.current[sessionId] = {
      ...approvalTouches.current[sessionId],
      [id]: ++approvalRevision.current,
    };
  }, []);
  const hydrateApprovals = useCallback(
    async (id: string, cancelled: () => boolean = () => false) => {
      if (!runtime?.listApprovals || !canReadApprovals(id)) return;
      const epoch = lifetime.current;
      const connection = connectionGeneration.current;
      const revision = approvalRevision.current;
      const generation = (approvalHydrationGeneration.current[id] ?? 0) + 1;
      approvalHydrationGeneration.current[id] = generation;
      try {
        const snapshot = await runtime.listApprovals(id);
        if (
          cancelled() ||
          connection !== connectionGeneration.current ||
          !canReadApprovals(id) ||
          !current(epoch) ||
          approvalHydrationGeneration.current[id] !== generation
        )
          return;
        const previous = interactiveRef.current[id] ?? emptyBotInteractiveRuntime();
        const touched = approvalTouches.current[id] ?? {};
        const settled = approvalSettled.current[id];
        const pendingApprovals = snapshot.flatMap((item) => {
          const approval = projectBotApproval(item, id);
          return approval && !settled?.has(approval.id) && !(touched[approval.id] > revision)
            ? [approval]
            : [];
        });
        pendingApprovals.push(
          ...previous.pendingApprovals.filter((item) => touched[item.id] > revision)
        );
        updateInteractive(id, { ...previous, pendingApprovals });
      } catch {
        // A failed refresh cannot erase requests already observed on the live stream.
      }
    },
    [
      canReadApprovals,
      connectionGeneration,
      current,
      interactiveRef,
      lifetime,
      runtime,
      updateInteractive,
    ]
  );
  const handleInteractiveEvent = useCallback(
    (event: BotHostEvent) => {
      if (!mounted.current) return;
      const id = event.session_id;
      if (!id || !sessionsRef.current.some((session) => session.sessionId === id)) return;
      const payload = record(event.payload);
      if (
        (payload.session_id !== undefined && payload.session_id !== id) ||
        (payload.sessionId !== undefined && payload.sessionId !== id)
      )
        return;
      if (event.type === 'approval.snapshot.changed') {
        void hydrateApprovals(id);
        return;
      }
      if (event.type === 'approval.request' || event.type === 'approval.resolved') {
        const approvalId = payload.approval_id ?? payload.approvalId;
        if (typeof approvalId === 'string' && approvalId.trim()) {
          touchApproval(id, approvalId);
          const settled = (approvalSettled.current[id] ??= new Set());
          if (event.type === 'approval.resolved') settled.add(approvalId);
          else settled.delete(approvalId);
        }
      }
      const previous = interactiveRef.current[id] ?? emptyBotInteractiveRuntime();
      const notice = botCompletionNotice(event.type, payload);
      let next = reduceBotInteractiveEvent(previous, id, event.type, payload);
      for (const result of notice?.results ?? [])
        next = reduceBotInteractiveEvent(next, id, 'background.complete', {
          task_id: result.id,
          text: result.text,
        });
      if (next !== previous) updateInteractive(id, next);
      const timestamp = new Date(event.receivedAt).toISOString();
      const roster = projectBotCards({
        profiles: profilesRef.current,
        sessions: sessionsRef.current,
      });
      for (const task of next.tasks) {
        if (task.toolName !== 'message_agent' || previous.tasks.includes(task)) continue;
        const target = resolveTaskBotTarget(roster, task.value.target);
        if (!target) continue;
        const noticeResult = notice?.results.find((result) => task.aliases.includes(result.id));
        const preview = noticeResult?.preview ?? task.value.result ?? task.value.summary;
        markBotActivity(
          target.id,
          task.value.status === 'failed' || noticeResult?.status === 'failed'
            ? formatBotUserError(noticeResult?.error ?? preview, languageRef.current)
            : preview,
          timestamp
        );
        const targetSession = selectBotThread(sessionsRef.current, target.profile);
        if (targetSession) invalidateHistory(targetSession.sessionId);
        if (event.type !== 'tool.start') void refresh({ silent: true });
      }
      if (notice || event.type === 'background.complete' || event.type === 'subagent.complete') {
        invalidateHistory(id);
        void refresh({ silent: true });
      }
    },
    [
      hydrateApprovals,
      interactiveRef,
      mounted,
      profilesRef,
      sessionsRef,
      touchApproval,
      updateInteractive,
      invalidateHistory,
      markBotActivity,
      languageRef,
      refresh,
    ]
  );

  const resolveSessionApproval = useCallback(
    (activeSessionId: string | null, id: string) => {
      if (!activeSessionId || !mounted.current) return;
      const previous = interactiveRef.current[activeSessionId] ?? emptyBotInteractiveRuntime();
      touchApproval(activeSessionId, id);
      (approvalSettled.current[activeSessionId] ??= new Set()).add(id);
      updateInteractive(activeSessionId, {
        ...previous,
        pendingApprovals: previous.pendingApprovals.filter((item) => item.id !== id),
      });
    },
    [interactiveRef, mounted, touchApproval, updateInteractive]
  );

  return { handleInteractiveEvent, hydrateApprovals, resolveSessionApproval, updateInteractive };
}
