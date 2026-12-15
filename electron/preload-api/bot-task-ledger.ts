import type { IpcRenderer } from 'electron';
import type { BotTaskLedgerApi } from '../shared/bot-task-ledger';
import type { BotGoalsApi } from '../shared/bot-goals';
import { ch } from '../shared/ipc-channels';
import { onIpcEvent } from './helpers';

export type { BotTaskLedgerApi, BotTaskResolveApprovalOptions } from '../shared/bot-task-ledger';
export type { BotGoalsApi } from '../shared/bot-goals';

export function createBotGoalsApi(ipcRenderer: IpcRenderer): BotGoalsApi {
  return {
    list: () => ipcRenderer.invoke(ch('bot-goals:list')),
    save: (roomId, goal, expectedVersion) =>
      ipcRenderer.invoke(ch('bot-goals:save'), roomId, goal, expectedVersion),
    remove: (roomId) => ipcRenderer.invoke(ch('bot-goals:remove'), roomId),
  };
}

export function createBotTaskLedgerApi(ipcRenderer: IpcRenderer): BotTaskLedgerApi {
  return {
    create: (input) => ipcRenderer.invoke(ch('bot-task:create'), input),
    overview: () => ipcRenderer.invoke(ch('bot-task:overview')),
    list: (filter) => ipcRenderer.invoke(ch('bot-task:list'), filter),
    get: (taskId) => ipcRenderer.invoke(ch('bot-task:get'), taskId),
    events: (taskId) => ipcRenderer.invoke(ch('bot-task:events'), taskId),
    cancel: (taskId, reason) => ipcRenderer.invoke(ch('bot-task:cancel'), taskId, reason),
    pause: (taskId, reason) => ipcRenderer.invoke(ch('bot-task:pause'), taskId, reason),
    resume: (taskId) => ipcRenderer.invoke(ch('bot-task:resume'), taskId),
    steer: (taskId, text) => ipcRenderer.invoke(ch('bot-task:steer'), taskId, text),
    retryTask: (taskId) => ipcRenderer.invoke(ch('bot-task-runner:retry-task'), taskId),
    resolveApproval: (taskId, approvalId, decision, noteOrOptions) => {
      const options = typeof noteOrOptions === 'string' ? { note: noteOrOptions } : noteOrOptions;
      return ipcRenderer.invoke(
        ch('bot-task:resolve-approval'),
        taskId,
        approvalId,
        decision,
        options
      );
    },
    acknowledge: (taskId) => ipcRenderer.invoke(ch('bot-task:acknowledge'), taskId),
    onChanged: (callback) => onIpcEvent(ipcRenderer, ch('bot-task:changed'), callback),
    listAgentProposals: () => ipcRenderer.invoke(ch('bot-task:agent-proposals')),
    resolveAgentProposal: (id, decision) =>
      ipcRenderer.invoke(ch('bot-task:agent-proposal-resolve'), id, decision),
    onAgentProposal: (callback) => onIpcEvent(ipcRenderer, ch('bot-task:agent-proposal'), callback),
  };
}
