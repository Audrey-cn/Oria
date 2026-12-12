import type { OriaCoreProjectRef } from '../oria-engine/service-types';

export type TerminalSessionStatus = 'starting' | 'running' | 'exited' | 'error';

export interface TerminalCreateRequest {
  sessionId: string;
  directory?: string;
  name?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalProjectCreateRequest {
  project: OriaCoreProjectRef;
  directory?: string;
  name?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalSessionCreateOptions {
  taskSessionId: string;
  workspaceRoot: string;
  cwd: string;
  name?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalCreateResponse {
  sessionId: string;
  cwd: string;
  shell: string;
  status: TerminalSessionStatus;
}

export interface TerminalReconnectRequest {
  taskSessionId: string;
}

export interface TerminalProjectReconnectRequest {
  project: OriaCoreProjectRef;
}

export interface TerminalDataEvent {
  sessionId: string;
  data: string;
  timestamp: string;
}

export interface TerminalExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
  timestamp: string;
}

export type TerminalSequencedEvent =
  | (TerminalDataEvent & { kind: 'data'; sequence: number })
  | (TerminalExitEvent & { kind: 'exit'; sequence: number });

export type TerminalSequencedDataEvent = Extract<TerminalSequencedEvent, { kind: 'data' }>;
export type TerminalSequencedExitEvent = Extract<TerminalSequencedEvent, { kind: 'exit' }>;

export interface TerminalReconnectSnapshot {
  sessionId: string;
  taskSessionId: string;
  name: string;
  cwd: string;
  shell: string;
  status: TerminalSessionStatus;
  events: TerminalSequencedEvent[];
  latestSequence: number;
  truncated: boolean;
}

export interface TerminalReconnectResponse {
  sessions: TerminalReconnectSnapshot[];
}
