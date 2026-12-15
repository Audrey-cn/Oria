import type { IpcRenderer } from 'electron';
import type { SshStatusChangedEvent } from '../modules/ssh/ipc';
import { onIpcEvent } from './helpers';
import type { RemoteHealthState } from '../modules/ssh/remote-health-supervisor';
import type {
  RemoteDirectoryEntry,
  RemoteFileSnippet,
  RemoteGitDiffSummary,
} from '../modules/ssh/remote-workspace-fs';
import type { DiscoveredSshHost, TestSshConnectionRequest } from '../modules/ssh/types';
import type { SshTerminalLaunch, SshTerminalTarget } from '../shared/ssh-terminal';
import type { createFeatureFlagsApi } from './feature-flags';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface SshConnectionAddRequest {
  name: string;
  host: string;
  port?: number;
  username: string;
  authMethod: 'password' | 'key' | 'agent';
  keyPath?: string;
  remoteDirectory?: string;
}

export interface SshConnectionUpdateRequest {
  id: string;
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  authMethod?: 'password' | 'key' | 'agent';
  keyPath?: string;
  remoteDirectory?: string;
}

export type SshErrorClass =
  | 'unreachable'
  | 'auth-failed'
  | 'host-key-unknown'
  | 'host-key-changed'
  | 'workspace-unavailable'
  | 'timeout'
  | 'unknown';

export interface SshHostKeyInfo {
  host: string;
  port: number;
  hostKeyAlias?: string;
  keyType: string;
  fingerprint: string;
  keys: Array<{ keyType: string; fingerprint: string }>;
}

export type SshProbeResult =
  | { ok: true; hostKeyWarning?: boolean }
  | { ok: false; errorClass: SshErrorClass; message: string; hostKey?: SshHostKeyInfo };

export type SshTrustHostKeyResult =
  | { ok: true }
  | { ok: false; reason: 'unavailable' | 'changed' | 'invalid' | 'failed' };

// The existing Settings toggle owns the runtime flag. Share its successful
// changes with the discovery panel in this renderer without adding another IPC.
export function withSshDiscoveryAvailability<
  T extends {
    ssh: ReturnType<typeof createSshApi>;
    featureFlags: Pick<ReturnType<typeof createFeatureFlagsApi>, 'set'>;
  },
>(api: T) {
  const listeners = new Set<(enabled: boolean) => void>();
  const set = api.featureFlags.set;
  return {
    ...api,
    featureFlags: {
      ...api.featureFlags,
      async set(name: Parameters<typeof set>[0], value: boolean) {
        const result = await set(name, value);
        if (name === 'enableSSH' && result) {
          for (const listener of listeners) listener(value);
        }
        return result;
      },
    },
    ssh: {
      ...api.ssh,
      onDiscoveryAvailabilityChanged(listener: (enabled: boolean) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}

export function createSshApi(ipcRenderer: IpcRenderer) {
  return {
    list: () => ipcRenderer.invoke(ch('ssh:list')),
    discoverLocalHosts: () =>
      ipcRenderer.invoke(ch('ssh:discover-local-hosts')) as Promise<DiscoveredSshHost[]>,
    openTerminal: (target: SshTerminalTarget): Promise<SshTerminalLaunch> =>
      ipcRenderer.invoke(ch('ssh:open-terminal'), target),
    add: (conn: SshConnectionAddRequest) => ipcRenderer.invoke(ch('ssh:add'), conn),
    update: (request: SshConnectionUpdateRequest) => ipcRenderer.invoke(ch('ssh:update'), request),
    remove: (id: string) => ipcRenderer.invoke(ch('ssh:remove'), id),
    runWorkspaceCommand: (id: string, command: string) =>
      ipcRenderer.invoke(ch('ssh:run-workspace-command'), id, command),
    updateWorkspaceText: (id: string, name: string, original: string, text: string) =>
      ipcRenderer.invoke(ch('ssh:update-workspace-text'), id, name, original, text),
    createWorkspaceText: (id: string, name: string, text: string) =>
      ipcRenderer.invoke(ch('ssh:create-workspace-text'), id, name, text),
    readWorkspaceText: (id: string, name: string) =>
      ipcRenderer.invoke(ch('ssh:read-workspace-text'), id, name),
    listWorkspace: (id: string) => ipcRenderer.invoke(ch('ssh:list-workspace'), id),
    listRemoteDirectory: (id: string, remoteDir?: string): Promise<RemoteDirectoryEntry[]> =>
      ipcRenderer.invoke(ch('ssh:list-remote-dir'), id, remoteDir),
    readRemoteFileSnippet: (
      id: string,
      remotePath: string,
      maxBytes?: number
    ): Promise<RemoteFileSnippet> =>
      ipcRenderer.invoke(ch('ssh:read-remote-snippet'), id, remotePath, maxBytes),
    getRemoteGitDiffSummary: (id: string): Promise<RemoteGitDiffSummary> =>
      ipcRenderer.invoke(ch('ssh:get-remote-git-diff'), id),
    getHealthStatus: (id: string): Promise<RemoteHealthState> =>
      ipcRenderer.invoke(ch('ssh:get-health-status'), id),
    connect: (id: string) => ipcRenderer.invoke(ch('ssh:connect'), id),
    test: (conn: TestSshConnectionRequest) =>
      ipcRenderer.invoke(ch('ssh:test'), conn) as Promise<SshProbeResult>,
    trustHostKey: (request: {
      host: string;
      port: number;
      hostKeyAlias?: string;
      fingerprints: string[];
    }) =>
      ipcRenderer.invoke(ch('ssh:trust-host-key'), request) as Promise<SshTrustHostKeyResult>,
    disconnect: (id: string) => ipcRenderer.invoke(ch('ssh:disconnect'), id),
    onStatusChanged: (callback: (data: SshStatusChangedEvent) => void) =>
      onIpcEvent(ipcRenderer, 'ssh:status-changed', callback),
  };
}
