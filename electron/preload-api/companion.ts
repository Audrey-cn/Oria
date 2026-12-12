import type { IpcRenderer } from 'electron';
import type {
  CompanionApprovalAction,
  CompanionMissionOutcome,
  CompanionCursorGaze,
  CompanionDockState,
  CompanionLayoutState,
  CompanionMissionSnapshot,
  CompanionRestoreMode,
  CompanionScreenLookupResult,
  CompanionScreenRequest,
  CompanionDrop,
  CompanionSendQuickMessageInput,
  CompanionTargetRef,
  CompanionTurnState,
  QuickCompanionApi,
} from '../shared/companion';
import { ch, onQuickIpcEvent } from './quick';

export function createQuickCompanionApi(ipcRenderer: IpcRenderer): QuickCompanionApi {
  const screenLookupListeners = new Set<() => void>();
  let screenLookupPending = false;
  ipcRenderer.on('companion:trigger-screen-lookup', () => {
    // A shortcut can create this window before the renderer subscribes.
    if (!screenLookupListeners.size) screenLookupPending = true;
    for (const listener of screenLookupListeners) listener();
  });

  return {
    surface: 'companion' as const,
    getDock: () => ipcRenderer.invoke(ch('companion:get-dock')) as Promise<CompanionDockState>,
    getLayoutState: () =>
      ipcRenderer.invoke(ch('companion:get-layout-state')) as Promise<CompanionLayoutState>,
    movePosition: (position: { x: number; y: number }): Promise<void> =>
      ipcRenderer.invoke(ch('companion:move-position'), position),
    snapToEdge: (position?: { x: number; y: number }) =>
      ipcRenderer.invoke(ch('companion:snap-to-edge'), position) as Promise<CompanionDockState>,
    showContextMenu: (): Promise<void> => ipcRenderer.invoke(ch('companion:show-context-menu')),
    setHalfHidden: (halfHidden: boolean) =>
      ipcRenderer.invoke(
        ch('companion:set-half-hidden'),
        halfHidden
      ) as Promise<CompanionDockState>,
    setOrbHovered: (hovered: boolean): Promise<void> =>
      ipcRenderer.invoke(ch('companion:set-orb-hovered'), hovered),
    setPinned: (pinned: boolean): Promise<void> =>
      ipcRenderer.invoke(ch('companion:set-pinned'), pinned),
    dismissDreamToday: (): Promise<void> => ipcRenderer.invoke(ch('companion:dismiss-dream-today')),
    setExpanded: (expanded: boolean, intent?: 'idea'): Promise<void> =>
      ipcRenderer.invoke(ch('companion:set-expanded'), expanded, ...(intent ? [intent] : [])),
    restoreMain: (mode?: CompanionRestoreMode): Promise<void> =>
      ipcRenderer.invoke(ch('companion:restore-main'), mode),
    setQuietMode: (quiet: boolean): Promise<void> =>
      ipcRenderer.invoke(ch('companion:set-quiet-mode'), quiet),
    screenLookup: (request?: CompanionScreenRequest) =>
      ipcRenderer.invoke(
        ch('companion:screen-lookup'),
        request
      ) as Promise<CompanionScreenLookupResult>,
    stageDrop: (drop: CompanionDrop) =>
      ipcRenderer.invoke(ch('companion:stage-drop'), drop) as Promise<boolean>,
    takeDrop: (scope: string) =>
      ipcRenderer.invoke(ch('companion:take-drop'), scope) as Promise<CompanionDrop | null>,
    sendQuickMessageWithContext: (input: CompanionSendQuickMessageInput): Promise<void> =>
      ipcRenderer.invoke(ch('companion:send-quick-message'), input),
    selectTarget: (target: CompanionTargetRef): Promise<boolean> =>
      ipcRenderer.invoke(ch('companion:select-target'), target),
    cancelQuickMessage: (target?: CompanionTargetRef): Promise<boolean> =>
      ipcRenderer.invoke(ch('companion:cancel-quick-message'), target),
    getMissionState: () =>
      ipcRenderer.invoke(
        ch('companion:get-mission-state')
      ) as Promise<CompanionMissionSnapshot | null>,
    approvalAction: (action: CompanionApprovalAction): Promise<CompanionMissionOutcome> =>
      ipcRenderer.invoke(ch('companion:submit-approval-action'), action),
    onLayoutState: (callback: (layout: CompanionLayoutState) => void) =>
      onQuickIpcEvent(ipcRenderer, 'companion:layout-state', callback),
    onTurnStatus: (callback: (state: CompanionTurnState) => void) =>
      onQuickIpcEvent(ipcRenderer, 'companion:turn-status', callback),
    onMissionState: (callback: (snapshot: CompanionMissionSnapshot) => void) =>
      onQuickIpcEvent(ipcRenderer, 'companion:mission-state', callback),
    onCursorGaze: (callback: (gaze: CompanionCursorGaze) => void) =>
      onQuickIpcEvent(ipcRenderer, 'companion:cursor-gaze', callback),
    onTriggerScreenLookup: (callback: () => void) => {
      screenLookupListeners.add(callback);
      if (screenLookupPending) {
        screenLookupPending = false;
        callback();
      }
      return () => {
        screenLookupListeners.delete(callback);
      };
    },
  };
}
