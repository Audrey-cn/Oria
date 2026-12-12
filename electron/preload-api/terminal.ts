import type { IpcRenderer } from 'electron';
import type { TerminalBufferResult, TerminalDevServerEvent } from '../modules/terminal/service';
import type {
  TerminalCreateRequest,
  TerminalProjectCreateRequest,
  TerminalProjectReconnectRequest,
  TerminalReconnectRequest,
  TerminalReconnectResponse,
  TerminalSequencedDataEvent,
  TerminalSequencedExitEvent,
} from '../modules/terminal/types';
import { onIpcEvent } from './helpers';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createTerminalApi(ipcRenderer: IpcRenderer) {
  return {
    create: (request: TerminalCreateRequest) => ipcRenderer.invoke(ch('terminal:create'), request),
    reconnect: (request: TerminalReconnectRequest): Promise<TerminalReconnectResponse> =>
      ipcRenderer.invoke(ch('terminal:reconnect'), request),
    createProject: (request: TerminalProjectCreateRequest) =>
      ipcRenderer.invoke(ch('oria-engine:create-project-terminal'), request),
    reconnectProject: (
      request: TerminalProjectReconnectRequest
    ): Promise<TerminalReconnectResponse> =>
      ipcRenderer.invoke(ch('oria-engine:reconnect-project-terminal'), request),
    write: (sessionId: string, data: string) =>
      ipcRenderer.invoke(ch('terminal:write'), { sessionId, data }),
    resize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.invoke(ch('terminal:resize'), { sessionId, cols, rows }),
    kill: (sessionId: string) => ipcRenderer.invoke(ch('terminal:kill'), sessionId),
    rename: (sessionId: string, name: string) =>
      ipcRenderer.invoke(ch('terminal:rename'), { sessionId, name }),
    cwd: (sessionId: string) => ipcRenderer.invoke(ch('terminal:cwd'), sessionId),
    readBuffer: (sessionId: string, maxChars?: number): Promise<TerminalBufferResult> =>
      ipcRenderer.invoke(ch('terminal:readBuffer'), { sessionId, maxChars }),
    onData: (callback: (data: TerminalSequencedDataEvent) => void) =>
      onIpcEvent(ipcRenderer, 'terminal:data', callback),
    onExit: (callback: (data: TerminalSequencedExitEvent) => void) =>
      onIpcEvent(ipcRenderer, 'terminal:exit', callback),
    onDevServerDetected: (callback: (event: TerminalDevServerEvent) => void) =>
      onIpcEvent(ipcRenderer, 'terminal:dev-server-detected', callback),
  };
}
