export { registerTerminalIpc } from './ipc';
export { terminalService, TerminalService } from './service';
export type { TerminalOwner, TerminalServiceOptions } from './service';
export type {
  TerminalBackend,
  TerminalBackendDisposable,
  TerminalBackendExitEvent,
  TerminalBackendProcess,
  TerminalBackendSpawnOptions,
} from './backend';
export type {
  TerminalCreateRequest,
  TerminalCreateResponse,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalReconnectRequest,
  TerminalReconnectResponse,
  TerminalReconnectSnapshot,
  TerminalSequencedDataEvent,
  TerminalSequencedEvent,
  TerminalSequencedExitEvent,
  TerminalSessionCreateOptions,
  TerminalSessionStatus,
} from './types';
