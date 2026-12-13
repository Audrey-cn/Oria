import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { ch } from '../shared/ipc-channels';
import type { RpeWorkflowApi, RpeComponentState } from '../shared/rpe-workflow';

export function createRpeWorkflowApi(ipcRenderer: IpcRenderer): Required<RpeWorkflowApi> {
  return {
    component: (action) => ipcRenderer.invoke(ch('rpe-workflow:component'), action),
    onComponentChanged(callback) {
      const listener = (_event: IpcRendererEvent, state: RpeComponentState) => callback(state);
      ipcRenderer.on(ch('rpe-workflow:component-changed'), listener);
      return () => ipcRenderer.removeListener(ch('rpe-workflow:component-changed'), listener);
    },
    getStatus: () => ipcRenderer.invoke(ch('rpe-workflow:get-status')),
    setEnabled: (input) => ipcRenderer.invoke(ch('rpe-workflow:set-enabled'), input),
    listTasks: () => ipcRenderer.invoke(ch('rpe-workflow:list')),
    checkBotReceipt: (input) => ipcRenderer.invoke(ch('rpe-workflow:check-bot-receipt'), input),
    claimBotProposal: (input) => ipcRenderer.invoke(ch('rpe-workflow:claim-bot-proposal'), input),
    listReviews: (input) => ipcRenderer.invoke(ch('rpe-workflow:list-reviews'), input),
    onReviewsChanged(callback) {
      const listener = (_event: IpcRendererEvent, sessionId: string) => callback(sessionId);
      ipcRenderer.on(ch('rpe-workflow:reviews-changed'), listener);
      return () => ipcRenderer.removeListener(ch('rpe-workflow:reviews-changed'), listener);
    },
    startTask: (input) => ipcRenderer.invoke(ch('rpe-workflow:start'), input),
    showTask: (input) => ipcRenderer.invoke(ch('rpe-workflow:show'), input),
    confirmTask: (input) => ipcRenderer.invoke(ch('rpe-workflow:confirm'), input),
    cancelTask: (input) => ipcRenderer.invoke(ch('rpe-workflow:cancel'), input),
    reconcileTask: (input) => ipcRenderer.invoke(ch('rpe-workflow:reconcile'), input),
    precheckAttachment: (input) =>
      ipcRenderer.invoke(ch('rpe-workflow:precheck-attachment'), input),
    withdrawRule: (operationId) =>
      ipcRenderer.invoke(ch('rpe-workflow:withdraw-rule'), { operationId }),
    getRuleSharing: (operationId) =>
      ipcRenderer.invoke(ch('rpe-workflow:get-rule-sharing'), { operationId }),
    setRuleSharing: (input) => ipcRenderer.invoke(ch('rpe-workflow:set-rule-sharing'), input),
    executeOperation: (operationId) =>
      ipcRenderer.invoke(ch('rpe-workflow:execute'), { operationId }),
    handoffOperation: (operationId, targetOwner) =>
      ipcRenderer.invoke(ch('rpe-workflow:handoff'), { operationId, targetOwner }),
  };
}
