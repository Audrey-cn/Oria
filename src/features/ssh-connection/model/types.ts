export type SshAuthMethod = 'password' | 'key' | 'agent';
export type SshConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type SshErrorClass =
  | 'unreachable'
  | 'auth-failed'
  | 'host-key-unknown'
  | 'host-key-changed'
  | 'workspace-unavailable'
  | 'timeout'
  | 'unknown';

export interface SshConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  keyPath?: string;
  remoteDirectory?: string;
  status: SshConnectionStatus;
  lastConnectedAt?: string;
  errorMessage?: string;
  /** Set when status is `error`; cleared on disconnect/successful probe. */
  errorClass?: SshErrorClass;
  createdAt: string;
  updatedAt: string;
}

export interface SshConnectionRegistry {
  connections: SshConnection[];
}

export interface SshFormState {
  id: string;
  name: string;
  host: string;
  port: string;
  username: string;
  authMethod: SshAuthMethod;
  keyPath: string;
  remoteDirectory: string;
}
