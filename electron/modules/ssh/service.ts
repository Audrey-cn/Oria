import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import {
  normalizeRemoteDirectory,
  openSshTransport,
  SshConnectionError,
  type SshTransport,
} from './connection';
import { discoverLocalSshHosts, isSshConfigAlias } from './discovery';
import { discoverHostKey, hostKeyOptions, userDisabledHostKeyChecking } from './host-keys';
import {
  buildSshDestinationArgs,
  probeSshConnection,
  sshResolveArgs,
  type SshProbeResult,
} from './probe';
import { classifySshLatency, type RemoteHealthState } from './remote-health-supervisor';
import {
  getRemoteGitDiffSummary,
  listRemoteDirectory,
  readRemoteFileSnippet,
} from './remote-workspace-fs';
import type {
  AddSshConnectionRequest,
  SshConnection,
  SshConnectionRegistry,
  SshErrorClass,
  TestSshConnectionRequest,
  UpdateSshConnectionRequest,
} from './types';
import { ensureParentDir } from '../../shared/fs-utils';
import { validSshHost, validSshUser } from '../../shared/companion-screen';
import { isSshIdentityPath } from '../../shared/ssh-identity-path';
import type { SshTerminalTarget } from '../../shared/ssh-terminal';

const SSH_FILE = 'ssh-connections.json';

function nowIso(): string {
  return new Date().toISOString();
}

function filePath(): string {
  return join(app.getPath('userData'), SSH_FILE);
}

function readRegistry(): SshConnectionRegistry {
  const file = filePath();
  if (!existsSync(file)) {
    return { connections: [] };
  }

  try {
    const payload = JSON.parse(readFileSync(file, 'utf-8')) as SshConnectionRegistry;
    return {
      connections: Array.isArray(payload?.connections)
        ? payload.connections.map((item) =>
            item.status === 'connected' && !liveConnections.has(item.id)
              ? { ...item, status: 'disconnected' }
              : item
          )
        : [],
    };
  } catch {
    return { connections: [] };
  }
}

function writeRegistry(registry: SshConnectionRegistry): void {
  const file = filePath();
  ensureParentDir(file);
  writeFileSync(file, JSON.stringify(registry, null, 2), 'utf-8');
}

function sortByUpdate(registry: SshConnectionRegistry): SshConnectionRegistry {
  const connections = [...registry.connections].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  return { connections };
}

function findById(registry: SshConnectionRegistry, id: string): SshConnection | undefined {
  return registry.connections.find((item) => item.id === id);
}

function upsertConnection(
  registry: SshConnectionRegistry,
  item: SshConnection
): SshConnectionRegistry {
  const withoutDuplicate = registry.connections.filter((candidate) => candidate.id !== item.id);
  return { connections: [item, ...withoutDuplicate] };
}

type SshProbeFn = typeof probeSshConnection;
let activeProbe: SshProbeFn = probeSshConnection;
const pendingConnections = new Map<string, AbortController>();
const liveConnections = new Map<string, SshTransport>();
const statusListeners = new Set<() => void>();
const reconnectTimers = new Map<string, NodeJS.Timeout>();
const RECONNECT_DELAYS_MS = [1_000, 3_000, 10_000];
const STABLE_CONNECTION_MS = 60_000;

async function withWorkspaceTransport<Result>(
  id: string,
  operation: (transport: SshTransport) => Promise<Result>
): Promise<Result> {
  const transport = liveConnections.get(id);
  if (!transport?.remoteDirectory) throw new Error('SSH work directory is unavailable.');
  const result = await operation(transport);
  if (liveConnections.get(id) !== transport) throw new Error('SSH connection changed.');
  return result;
}

function notifyStatus(): void {
  for (const listener of statusListeners) listener();
}

function scheduleReconnect(
  id: string,
  error: SshErrorClass | undefined,
  retries: number,
  expectedDirectory?: string
): void {
  const delay = RECONNECT_DELAYS_MS[retries];
  if (delay === undefined || (error !== 'unreachable' && error !== 'timeout')) return;
  const timer = setTimeout(() => {
    if (reconnectTimers.get(id) !== timer) return;
    reconnectTimers.delete(id);
    void connect(id, retries + 1, expectedDirectory).catch(() => {});
  }, delay);
  timer.unref?.();
  reconnectTimers.set(id, timer);
}

function cancelConnection(id: string): void {
  const attempt = pendingConnections.get(id);
  const live = liveConnections.get(id);
  clearTimeout(reconnectTimers.get(id));
  reconnectTimers.delete(id);
  pendingConnections.delete(id);
  liveConnections.delete(id);
  attempt?.abort();
  void live?.close();
}

function writeConnection(item: SshConnection): void {
  const registry = readRegistry();
  const withoutCurrent = registry.connections.filter((candidate) => candidate.id !== item.id);
  writeRegistry(sortByUpdate({ connections: [item, ...withoutCurrent] }));
}

async function connect(
  id: string,
  retries = 0,
  expectedDirectory?: string
): Promise<SshConnection> {
  const registry = readRegistry();
  const current = findById(registry, id);
  if (!current) {
    throw new Error(`SSH connection ${id} not found.`);
  }

  const connecting: SshConnection = {
    ...current,
    status: 'connecting',
    errorMessage: undefined,
    errorClass: undefined,
    updatedAt: nowIso(),
  };
  writeConnection(connecting);

  cancelConnection(id);
  const attempt = new AbortController();
  pendingConnections.set(id, attempt);
  notifyStatus();
  try {
    let transport: SshTransport | undefined;
    let failure: SshConnectionError | undefined;
    try {
      transport = await openSshTransport(
        {
          host: current.host,
          port: current.port,
          username: current.username,
          authMethod: current.authMethod,
          keyPath: current.keyPath,
          ...(current.remoteDirectory ? { remoteDirectory: current.remoteDirectory } : {}),
        },
        { signal: attempt.signal }
      );
    } catch (error) {
      if (!(error instanceof SshConnectionError) && pendingConnections.get(id) === attempt) {
        throw error;
      }
      if (error instanceof SshConnectionError) failure = error;
    }
    const latest = findById(readRegistry(), id);
    if (pendingConnections.get(id) !== attempt || !latest) {
      void transport?.close();
      if (!latest) throw new Error(`SSH connection ${id} not found.`);
      return latest;
    }
    if (
      transport &&
      expectedDirectory !== undefined &&
      transport.remoteDirectory !== expectedDirectory
    ) {
      void transport.close();
      transport = undefined;
      failure = new SshConnectionError(
        'workspace-unavailable',
        'The SSH work directory resolved to a different path.'
      );
    }
    const settled: SshConnection = {
      ...latest,
      status: transport ? 'connected' : 'error',
      lastConnectedAt: transport ? nowIso() : latest.lastConnectedAt,
      errorMessage: failure?.message,
      errorClass: failure?.errorClass,
      updatedAt: nowIso(),
    };
    if (transport) {
      liveConnections.set(id, transport);
      const connectedAt = Date.now();
      const verifiedDirectory = transport.remoteDirectory;
      void transport.closed
        .then(({ errorClass }) => {
          if (liveConnections.get(id) !== transport) return;
          const saved = findById(readRegistry(), id);
          liveConnections.delete(id);
          if (!saved) return;
          writeConnection({
            ...saved,
            status: 'error',
            errorClass: errorClass ?? 'unknown',
            errorMessage: 'SSH connection was closed.',
            updatedAt: nowIso(),
          });
          const nextRetries = Date.now() - connectedAt >= STABLE_CONNECTION_MS ? 0 : retries;
          scheduleReconnect(id, errorClass, nextRetries, verifiedDirectory);
          notifyStatus();
        })
        .catch(() => {});
    }
    try {
      writeConnection(settled);
    } catch (error) {
      cancelConnection(id);
      throw error;
    }
    if (!transport && retries > 0)
      scheduleReconnect(id, failure?.errorClass, retries, expectedDirectory);
    notifyStatus();
    return settled;
  } finally {
    if (pendingConnections.get(id) === attempt) pendingConnections.delete(id);
  }
}

export const sshService = {
  discoverLocalHosts: discoverLocalSshHosts,

  buildTerminalArgs(target: SshTerminalTarget): string[] {
    const saved = target.source === 'saved' ? findById(readRegistry(), target.id) : undefined;
    if (target.source === 'saved' && !saved) throw new Error('SSH connection not found.');
    const host = target.source === 'saved' ? saved?.host : target.host;
    if (typeof host !== 'string' || !validSshHost(host)) throw new Error('Invalid SSH host.');

    // OpenSSH reads trusted local configuration for aliases, including ProxyJump.
    // This user-opened interactive PTY honors the alias's RemoteCommand (e.g. WSL).
    const args = [
      '-tt',
      '-o',
      'BatchMode=no',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ForwardX11=no',
      '-o',
      'PermitLocalCommand=no',
      '-o',
      'SessionType=default',
      '-o',
      'StdinNull=no',
      '-o',
      'EscapeChar=none',
      '-o',
      'ControlMaster=no',
      '-S',
      'none',
    ];
    const targetArgs: string[] = [];
    if (target.source !== 'ssh-config') {
      const username = target.source === 'saved' ? saved?.username : target.username;
      if (typeof username !== 'string' || !validSshUser(username)) {
        throw new Error('Invalid SSH username.');
      }
      targetArgs.push('-l', username);
    }

    if (saved) {
      if (!Number.isInteger(saved.port) || saved.port < 1 || saved.port > 65535) {
        throw new Error('Invalid SSH port.');
      }
      targetArgs.push('-p', String(saved.port));
      if (saved.authMethod === 'key' && saved.keyPath !== undefined) {
        if (typeof saved.keyPath !== 'string' || !isSshIdentityPath(saved.keyPath)) {
          throw new Error('Invalid SSH identity file path.');
        }
        targetArgs.push('-i', saved.keyPath);
      }
    }
    const operand = host.startsWith('[') ? host.slice(1, -1) : host;
    // Interactive PTY: OpenSSH itself shows the fingerprint and asks; the answer lands in the
    // Oria-managed known_hosts (first UserKnownHostsFile). Every user known_hosts file stays
    // read for lookups, and a user-configured StrictHostKeyChecking=no is left untouched.
    return [...args, ...hostKeyOptions([...targetArgs, '--', operand], 'ask'), ...targetArgs, '--', operand];
  },

  onStatusChange(listener: () => void): void {
    statusListeners.add(listener);
  },

  closeAll(): void {
    for (const id of new Set([
      ...pendingConnections.keys(),
      ...liveConnections.keys(),
      ...reconnectTimers.keys(),
    ])) {
      cancelConnection(id);
    }
  },

  /**
   * Test/DI hook: swap the real system-ssh probe for a fake. Returns the
   * restore function. Production code never calls this.
   */
  __setProbeForTests(probe: SshProbeFn): () => void {
    const previous = activeProbe;
    activeProbe = probe;
    return () => {
      activeProbe = previous;
    };
  },

  list: async (): Promise<SshConnectionRegistry> => {
    return sortByUpdate(readRegistry());
  },

  add: async (request: AddSshConnectionRequest): Promise<SshConnection> => {
    if (!request.name.trim()) {
      throw new Error('Connection name is required.');
    }
    if (!request.host.trim()) {
      throw new Error('Host is required.');
    }
    if (!request.username.trim()) {
      throw new Error('Username is required.');
    }

    const now = nowIso();
    const item: SshConnection = {
      id: randomUUID(),
      name: request.name.trim(),
      host: request.host.trim(),
      port: request.port ?? 22,
      username: request.username.trim(),
      authMethod: request.authMethod ?? 'password',
      keyPath: request.authMethod === 'key' ? request.keyPath?.trim() : undefined,
      remoteDirectory: normalizeRemoteDirectory(request.remoteDirectory),
      status: 'disconnected',
      createdAt: now,
      updatedAt: now,
    };

    const registry = readRegistry();
    const updated = upsertConnection(registry, item);
    writeRegistry(sortByUpdate(updated));
    return item;
  },

  update: async (request: UpdateSshConnectionRequest): Promise<SshConnection> => {
    const registry = readRegistry();
    const current = findById(registry, request.id);
    if (!current) {
      throw new Error(`SSH connection ${request.id} not found.`);
    }

    const nextAuthMethod = request.authMethod ?? current.authMethod;
    const next: SshConnection = {
      ...current,
      name: request.name?.trim() || current.name,
      host: request.host?.trim() || current.host,
      port: request.port ?? current.port,
      username: request.username?.trim() || current.username,
      authMethod: nextAuthMethod,
      keyPath: nextAuthMethod === 'key' ? request.keyPath?.trim() || current.keyPath : undefined,
      remoteDirectory:
        request.remoteDirectory === undefined
          ? current.remoteDirectory
          : normalizeRemoteDirectory(request.remoteDirectory),
      updatedAt: nowIso(),
    };

    if (!next.name) {
      throw new Error('Connection name is required.');
    }
    if (!next.host) {
      throw new Error('Host is required.');
    }
    if (!next.username) {
      throw new Error('Username is required.');
    }

    const targetChanged =
      next.host !== current.host ||
      next.port !== current.port ||
      next.username !== current.username ||
      next.authMethod !== current.authMethod ||
      next.keyPath !== current.keyPath ||
      next.remoteDirectory !== current.remoteDirectory;
    if (targetChanged) {
      next.status = 'disconnected';
      next.lastConnectedAt = undefined;
      next.errorMessage = undefined;
      next.errorClass = undefined;
    }
    writeRegistry(sortByUpdate(upsertConnection(registry, next)));
    if (targetChanged) cancelConnection(request.id);
    return next;
  },

  remove: async (id: string): Promise<void> => {
    const registry = readRegistry();
    const next = {
      connections: registry.connections.filter((item) => item.id !== id),
    };
    writeRegistry(sortByUpdate(next));
    cancelConnection(id);
  },

  listWorkspace(id: string) {
    return withWorkspaceTransport(id, (transport) => transport.listWorkspace());
  },

  readWorkspaceText(id: string, name: string) {
    return withWorkspaceTransport(id, (transport) => transport.readWorkspaceText(name));
  },

  createWorkspaceText(id: string, name: string, text: string) {
    return withWorkspaceTransport(id, (transport) => transport.createWorkspaceText(name, text));
  },

  updateWorkspaceText(id: string, name: string, original: string, text: string) {
    return withWorkspaceTransport(id, (transport) =>
      transport.updateWorkspaceText(name, original, text)
    );
  },

  runWorkspaceCommand(id: string, command: string) {
    return withWorkspaceTransport(id, (transport) => transport.runWorkspaceCommand(command));
  },

  listRemoteDirectory(id: string, remoteDir = '.') {
    return withWorkspaceTransport(id, (transport) => listRemoteDirectory(transport, remoteDir));
  },

  readRemoteFileSnippet(id: string, remotePath: string, maxBytes?: number) {
    return withWorkspaceTransport(id, (transport) =>
      readRemoteFileSnippet(transport, remotePath, maxBytes)
    );
  },

  getRemoteGitDiffSummary(id: string) {
    return withWorkspaceTransport(id, (transport) => getRemoteGitDiffSummary(transport, '.'));
  },

  async getHealthStatus(id: string): Promise<RemoteHealthState> {
    const transport = liveConnections.get(id);
    let rttMs: number | null = null;
    if (transport?.remoteDirectory) {
      const startedAt = performance.now();
      try {
        const { outcome, exitCode } = await transport.runWorkspaceCommand(':');
        if (outcome === 'exited' && exitCode === 0 && liveConnections.get(id) === transport) {
          rttMs = performance.now() - startedAt;
        }
      } catch {
        // The single-request transport may be busy. Its close event tracks connection loss.
      }
    }
    const status = liveConnections.has(id)
      ? 'connected'
      : reconnectTimers.has(id) || pendingConnections.has(id)
        ? 'reconnecting'
        : 'disconnected';
    return { status, rttMs, health: classifySshLatency(rttMs) };
  },

  connect: (id: string) => connect(id),

  /** One-shot probe for the form’s test action. */
  test: async (request: TestSshConnectionRequest): Promise<SshProbeResult> => {
    const host = request.host.trim();
    if (request.useSshConfig === true) {
      if (!isSshConfigAlias(host)) throw new Error('Invalid SSH config alias.');
      return activeProbe({ host, port: 22, username: '', authMethod: 'agent', useSshConfig: true });
    }
    if (!host) {
      throw new Error('Host is required.');
    }
    if (!request.username.trim()) {
      throw new Error('Username is required.');
    }
    const target = {
      host,
      port: request.port ?? 22,
      username: request.username.trim(),
      authMethod: request.authMethod ?? 'password',
      keyPath: request.authMethod === 'key' ? request.keyPath?.trim() : undefined,
    };
    const remoteDirectory = normalizeRemoteDirectory(request.remoteDirectory);
    if (!remoteDirectory) return activeProbe(target);
    try {
      const transport = await openSshTransport({ ...target, remoteDirectory });
      await transport.close();
      return userDisabledHostKeyChecking(sshResolveArgs(target))
        ? { ok: true, hostKeyWarning: true }
        : { ok: true };
    } catch (error) {
      if (!(error instanceof SshConnectionError)) throw error;
      const failure = { ok: false, errorClass: error.errorClass, message: error.message } as const;
      if (error.errorClass !== 'host-key-unknown') return failure;
      const hostKey = await discoverHostKey(buildSshDestinationArgs(target));
      return hostKey ? { ...failure, hostKey } : failure;
    }
  },

  disconnect: async (id: string): Promise<SshConnection> => {
    const registry = readRegistry();
    const current = findById(registry, id);
    if (!current) {
      throw new Error(`SSH connection ${id} not found.`);
    }

    const next: SshConnection = {
      ...current,
      status: 'disconnected',
      errorMessage: undefined,
      errorClass: undefined,
      updatedAt: nowIso(),
    };
    writeConnection(next);
    cancelConnection(id);
    return next;
  },
};
