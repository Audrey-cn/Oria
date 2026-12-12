import type { IpcRenderer } from 'electron';
import type { CliAgentBotApi } from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels';
import { onIpcEvent } from './helpers';

export type {
  CliAgentBinaryStatus,
  CliAgentEngine,
  CliRoutingModel,
  CliRoutingPolicy,
  CliAgentRunInput,
  CliAgentEvent,
  CliAgentBotApi,
} from '../../src/types/electron-api-features';

export function createCliAgentBotApi(ipcRenderer: IpcRenderer): CliAgentBotApi {
  return {
    getRoutingPolicy: () => ipcRenderer.invoke(ch('cli-agent:get-routing-policy')),
    saveRoutingPolicy: (policy) => ipcRenderer.invoke(ch('cli-agent:save-routing-policy'), policy),
    testEngine: (input) => ipcRenderer.invoke(ch('cli-agent:test-engine'), input),
    detect: () => ipcRenderer.invoke(ch('cli-agent-bot:detect')),
    run: (input) => ipcRenderer.invoke(ch('cli-agent-bot:run'), input),
    cancel: (runId) => ipcRenderer.invoke(ch('cli-agent-bot:cancel'), runId),
    onEvent: (listener) => onIpcEvent(ipcRenderer, ch('cli-agent-bot:event'), listener),
  };
}
