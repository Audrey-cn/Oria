export { registerSshIpc } from './ipc';
export { sshService } from './service';
export {
  getRemoteGitDiffSummary,
  listRemoteDirectory,
  readRemoteFileSnippet,
  type RemoteDirectoryEntry,
  type RemoteDirectoryOptions,
  type RemoteFileSnippet,
  type RemoteGitDiffFile,
  type RemoteGitDiffSummary,
  type RemoteWorkspaceExec,
  type RemoteWorkspaceSftp,
} from './remote-workspace-fs';
export {
  classifySshLatency,
  createRemoteReconnectSupervisor,
  type RemoteConnectionStatus,
  type RemoteHealthState,
  type RemoteReconnectOptions,
  type RemoteReconnectSupervisor,
  type SshLatencyHealth,
} from './remote-health-supervisor';
export type {
  AddSshConnectionRequest,
  SshConnection,
  SshConnectionRegistry,
  SshConnectionStatus,
  SshAuthMethod,
  UpdateSshConnectionRequest,
} from './types';
export { attachSshEngine, probeSshEngine } from './ssh-engine-attach';
export type {
  SshEngineAttachment,
  SshEngineAttachResult,
  SshEngineProbe,
  SshEngineTransport,
} from './ssh-engine-attach';
export { createSharedSshProfileBackend } from './ssh-shared-profile-backend';
export type { SharedSshProfile } from './ssh-shared-profile-backend';
