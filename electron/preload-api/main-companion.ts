import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels';
import type {
  CompanionMissionRequest,
  CompanionChiefPromptAck,
  CompanionChiefPromptCancellation,
  CompanionChiefPromptRequest,
  CompanionDockState,
  CompanionMissionSnapshot,
  CompanionRestoreMode,
  CompanionRestoreRequest,
  CompanionTargetRef,
  MainCompanionApi,
} from '../shared/companion';
import { onIpcEvent } from './helpers';

export function createMainCompanionApi(ipcRenderer: IpcRenderer): MainCompanionApi {
  type RestorePayload = CompanionRestoreMode | CompanionRestoreRequest;
  let pendingRestore: RestorePayload | undefined;
  let restoreModeListener: Parameters<MainCompanionApi['onRestoreMode']>[0] | undefined;
  const deliverRestore = (restore: RestorePayload) => {
    if (!restoreModeListener) pendingRestore = restore;
    else if (typeof restore === 'string') restoreModeListener(restore);
    else restoreModeListener(restore.mode, restore.target);
  };
  onIpcEvent(ipcRenderer, 'companion:restore-mode', deliverRestore);
  return {
    surface: 'main' as const,
    getDock: () => ipcRenderer.invoke(ch('companion:get-dock')) as Promise<CompanionDockState>,
    getMissionState: () =>
      ipcRenderer.invoke(
        ch('companion:get-mission-state')
      ) as Promise<CompanionMissionSnapshot | null>,
    updateMissionState: (snapshot: CompanionMissionSnapshot): Promise<void> =>
      ipcRenderer.invoke(ch('companion:update-mission-state'), snapshot),
    setChiefRelayReady: (ready: boolean): Promise<void> =>
      ipcRenderer.invoke(ch('companion:set-chief-relay-ready'), ready),
    ackChiefPrompt: (id: string, status: CompanionChiefPromptAck): Promise<boolean> =>
      ipcRenderer.invoke(ch('companion:ack-chief-prompt'), id, status),
    onTargetSelected: (callback: (target: CompanionTargetRef) => void) =>
      onIpcEvent(ipcRenderer, 'companion:target-selected', callback),
    onChiefPrompt: (callback: (prompt: CompanionChiefPromptRequest) => void) =>
      onIpcEvent(ipcRenderer, 'companion:chief-prompt', callback),
    onCancelChiefPrompt: (callback: (request: CompanionChiefPromptCancellation) => void) =>
      onIpcEvent(ipcRenderer, 'companion:cancel-chief-prompt', callback),
    onRestoreMode(callback) {
      restoreModeListener = callback;
      if (pendingRestore) {
        const restore = pendingRestore;
        pendingRestore = undefined;
        deliverRestore(restore);
      }
      return () => {
        if (restoreModeListener === callback) restoreModeListener = undefined;
      };
    },
    onMissionState: (callback: (snapshot: CompanionMissionSnapshot) => void) =>
      onIpcEvent(ipcRenderer, 'companion:mission-state', callback),
    ackMissionAction: (id, status) =>
      ipcRenderer.invoke(ch('companion:ack-mission-action'), id, status),
    onApprovalAction: (callback: (action: CompanionMissionRequest) => void) =>
      onIpcEvent(ipcRenderer, 'companion:approval-action', callback),
    onGenieCollapse: (callback: (dock: Pick<CompanionDockState, 'edge'>) => void) =>
      onIpcEvent(ipcRenderer, 'companion:genie-collapse', callback),
    onHomeDive: (callback: (dock: Pick<CompanionDockState, 'edge'>) => void) =>
      onIpcEvent(ipcRenderer, 'companion:home-dive', callback),
  };
}
