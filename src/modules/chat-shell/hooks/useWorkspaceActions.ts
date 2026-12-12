import { useCallback } from 'react';
import type { AgentRunEvent, ContextControlState, RunContextItem } from '../../../entities/run';
import type { ProjectItem } from '../../../entities/session';
import {
  contextWorkspaceOpenRequest,
  resolveWorkspaceTargetPlacement,
  timelineWorkspaceTargetForArtifact,
  workspaceOpenRequestForTarget,
  type WorkspaceTarget,
} from '../components/workspaceNavigation';
import {
  getRunEventStepKey,
  resolveTimelineSelection,
  type TimelineArtifact,
} from '../../../features/run-activity';
import type { useWorkspaceController } from './useWorkspaceController';
import type { useTerminalSessions } from './useTerminalSessions';

interface UseWorkspaceActionsParams {
  currentSessionId: string;
  workspace: ReturnType<typeof useWorkspaceController>;
  terminalSessions: ReturnType<typeof useTerminalSessions>;
  agentActivityEvents: AgentRunEvent[];
  setActiveTimelineEventId: React.Dispatch<React.SetStateAction<string>>;
  setIsProgressPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setExpandedItemsBySession: React.Dispatch<
    React.SetStateAction<Record<string, Record<string, boolean>>>
  >;
  setContextControlsBySession: React.Dispatch<
    React.SetStateAction<Record<string, ContextControlState>>
  >;
  setStepFocusTarget: React.Dispatch<
    React.SetStateAction<{ sessionId: string; stepIds: string[]; nonce: number } | null>
  >;
  handleSelectProject: (project: ProjectItem) => Promise<void>;
}

export function useWorkspaceActions(params: UseWorkspaceActionsParams) {
  const {
    currentSessionId,
    workspace,
    terminalSessions,
    agentActivityEvents,
    setActiveTimelineEventId,
    setIsProgressPopoverOpen,
    setExpandedItemsBySession,
    setContextControlsBySession,
    setStepFocusTarget,
    handleSelectProject,
  } = params;

  const handleExpandedItemChange = useCallback(
    (itemId: string, expanded: boolean) => {
      if (!currentSessionId) return;
      setExpandedItemsBySession((current) => ({
        ...current,
        [currentSessionId]: { ...(current[currentSessionId] ?? {}), [itemId]: expanded },
      }));
    },
    [currentSessionId, setExpandedItemsBySession]
  );

  const handleContextControlsChange = useCallback(
    (controls: ContextControlState) => {
      if (!currentSessionId) return;
      setContextControlsBySession((current) => ({
        ...current,
        [currentSessionId]: {
          pinnedItemIds: Array.from(new Set(controls.pinnedItemIds)),
          excludedItemIds: Array.from(new Set(controls.excludedItemIds)),
        },
      }));
    },
    [currentSessionId, setContextControlsBySession]
  );

  const handleCompactContext = useCallback(
    async (
      strategy: 'extractive' | 'hybrid' = 'extractive'
    ): Promise<
      | {
          status: 'created' | 'existing' | 'skipped' | 'error';
          compressedMessageCount: number;
          tokensBefore?: number;
          tokensAfter?: number;
        }
      | undefined
    > => {
      if (!currentSessionId) return undefined;
      return window.electronAPI?.contextEngine?.compactSession({
        sessionId: currentSessionId,
        reason: 'manual',
        strategy,
      }) as Promise<
        | {
            status: 'created' | 'existing' | 'skipped' | 'error';
            compressedMessageCount: number;
            tokensBefore?: number;
            tokensAfter?: number;
          }
        | undefined
      >;
    },
    [currentSessionId]
  );

  const handleFocusRunSteps = useCallback(
    (stepIds: string[], options: { openTimeline?: boolean } = {}) => {
      const stepIdSet = new Set(stepIds);
      const event = [...agentActivityEvents]
        .reverse()
        .find(
          (item) => stepIdSet.has(item.stepId ?? '') || stepIdSet.has(getRunEventStepKey(item))
        );
      setActiveTimelineEventId(event?.id ?? (options.openTimeline !== false ? '__activity__' : ''));
      setIsProgressPopoverOpen(false);
      if (options.openTimeline !== false) {
        const selectedEventKey = resolveTimelineSelection(agentActivityEvents, { stepIds });
        workspace.openWorkspaceRequest(
          workspaceOpenRequestForTarget({
            view: 'timeline',
            source: 'run-row',
            stepIds,
            eventId: selectedEventKey,
          })!
        );
      }
      const focusableStepIds = stepIds.filter(Boolean);
      if (focusableStepIds.length > 0) {
        setStepFocusTarget({
          sessionId: currentSessionId,
          stepIds: focusableStepIds,
          nonce: Date.now(),
        });
      }
    },
    [
      agentActivityEvents,
      currentSessionId,
      setActiveTimelineEventId,
      setIsProgressPopoverOpen,
      setStepFocusTarget,
      workspace,
    ]
  );

  const handleOpenTerminalPanel = useCallback(
    (placement: 'right' | 'bottom') => {
      void placement;
      const targetSession = terminalSessions.activeSession ?? terminalSessions.sessions[0];
      if (!targetSession) {
        const sessionId = terminalSessions.createSession();
        workspace.openTerminalTab(sessionId);
        void terminalSessions.startSession(sessionId);
        return;
      }
      terminalSessions.setActiveSessionId(targetSession.id);
      workspace.openTerminalTab(targetSession.id);
      void terminalSessions.startSession(targetSession.id);
    },
    [workspace, terminalSessions]
  );

  const handleOpenTerminal = useCallback(
    () => handleOpenTerminalPanel('right'),
    [handleOpenTerminalPanel]
  );

  const handleOpenContextItem = useCallback(
    (item: RunContextItem) => {
      setIsProgressPopoverOpen(false);
      workspace.setWorkspaceContextFocus({
        kind: item.kind,
        title: item.title,
        source: item.source,
        target: item.target,
      });
      workspace.openWorkspaceRequest(contextWorkspaceOpenRequest(item), { keepContextFocus: true });
    },
    [setIsProgressPopoverOpen, workspace]
  );

  const handleOpenContext = useCallback(() => {
    setIsProgressPopoverOpen(false);
    workspace.openWorkspaceRequest(contextWorkspaceOpenRequest());
  }, [setIsProgressPopoverOpen, workspace]);

  const handleOpenTimeline = useCallback(
    (eventId?: string) => {
      setIsProgressPopoverOpen(false);
      const selectedEventKey = resolveTimelineSelection(agentActivityEvents, { eventId });
      workspace.openWorkspaceRequest(
        workspaceOpenRequestForTarget({
          view: 'timeline',
          source: 'manual',
          eventId: selectedEventKey,
        })!
      );
    },
    [agentActivityEvents, setIsProgressPopoverOpen, workspace]
  );

  const handleNavigateWorkspaceTarget = useCallback(
    (target: WorkspaceTarget) => {
      const stepIds = target.stepIds?.filter(Boolean) ?? [];
      if (stepIds.length > 0 && target.view !== 'timeline')
        handleFocusRunSteps(stepIds, { openTimeline: target.view === 'progress' });
      else setIsProgressPopoverOpen(false);
      if (target.view === 'progress') {
        if (stepIds.length === 0) setActiveTimelineEventId('__activity__');
        setIsProgressPopoverOpen(true);
        return;
      }
      const resolvedTarget =
        target.view === 'timeline'
          ? {
              ...target,
              eventId:
                resolveTimelineSelection(agentActivityEvents, {
                  eventId: target.eventId,
                  stepIds,
                }) ?? target.eventId,
            }
          : target;
      const placement = resolveWorkspaceTargetPlacement(resolvedTarget.placement);
      if (resolvedTarget.view === 'terminal') {
        if (resolvedTarget.artifact?.type === 'terminal' && resolvedTarget.artifact.sessionId) {
          workspace.openWorkspaceRequest(workspaceOpenRequestForTarget(resolvedTarget)!);
        } else {
          handleOpenTerminalPanel(placement);
        }
        return;
      }
      const request = workspaceOpenRequestForTarget(resolvedTarget);
      if (request) {
        workspace.openWorkspaceRequest(request, {
          keepContextFocus: resolvedTarget.keepContextFocus,
        });
      }
    },
    [
      agentActivityEvents,
      handleFocusRunSteps,
      handleOpenTerminalPanel,
      setActiveTimelineEventId,
      setIsProgressPopoverOpen,
      workspace,
    ]
  );

  const handleOpenTimelineArtifact = useCallback(
    (artifact: TimelineArtifact) => {
      const target = timelineWorkspaceTargetForArtifact(artifact);
      if (target) handleNavigateWorkspaceTarget(target);
    },
    [handleNavigateWorkspaceTarget]
  );

  const handleCreateTerminal = useCallback(
    (placement: 'right' | 'bottom') => {
      void placement;
      const sessionId = terminalSessions.createSession();
      terminalSessions.setActiveSessionId(sessionId);
      workspace.openTerminalTab(sessionId);
      void terminalSessions.startSession(sessionId);
    },
    [workspace, terminalSessions]
  );

  const handleSelectDiffFile = useCallback(
    (filePath: string) =>
      handleNavigateWorkspaceTarget({
        view: 'changes',
        source: 'manual',
        selectedChangeFile: filePath,
        artifact: { type: 'file', path: filePath },
      }),
    [handleNavigateWorkspaceTarget]
  );

  const handleOpenProjectFiles = useCallback(
    async (project: ProjectItem) => {
      await handleSelectProject(project);
      workspace.openRightWorkspaceView('files');
    },
    [handleSelectProject, workspace]
  );

  const handleOpenProjectTerminal = useCallback(
    async (project: ProjectItem) => {
      await handleSelectProject(project);
      handleOpenTerminal();
    },
    [handleOpenTerminal, handleSelectProject]
  );

  const handleRestartTerminal = useCallback(() => {
    const s = terminalSessions.activeSession;
    if (s) void s.stop().then(() => s.start());
  }, [terminalSessions.activeSession]);

  return {
    handleExpandedItemChange,
    handleContextControlsChange,
    handleCompactContext,
    handleFocusRunSteps,
    handleOpenTerminalPanel,
    handleOpenTerminal,
    handleOpenContextItem,
    handleOpenContext,
    handleOpenTimeline,
    handleNavigateWorkspaceTarget,
    handleOpenTimelineArtifact,
    handleCreateTerminal,
    handleSelectDiffFile,
    handleOpenProjectFiles,
    handleOpenProjectTerminal,
    handleRestartTerminal,
  };
}
