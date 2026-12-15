export type SshAuthMethod = 'password' | 'key' | 'agent';
export type SshConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Mirrors the official desktop's SSH_ERROR taxonomy for truthful probe reporting. */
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

export interface AddSshConnectionRequest {
  name: string;
  host: string;
  port?: number;
  username: string;
  authMethod: SshAuthMethod;
  keyPath?: string;
  remoteDirectory?: string;
}

export interface TestSshConnectionRequest extends AddSshConnectionRequest {
  useSshConfig?: boolean;
}

export interface UpdateSshConnectionRequest {
  id: string;
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  authMethod?: SshAuthMethod;
  keyPath?: string;
  remoteDirectory?: string;
}

export interface SshWorkspaceListing {
  directory: string;
  entries: string[];
  truncated: boolean;
}

export interface SshWorkspaceCommandResult {
  output: string;
  exitCode: number;
  outcome: 'exited' | 'timeout' | 'output-limit';
}

export interface SshConfigHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  proxyJump?: string;
}

export type DiscoveredSshHost =
  | (SshConfigHost & { source: 'ssh-config'; name: string; host: string; username: string })
  | { source: 'tailscale'; name: string; host: string; username: string };
