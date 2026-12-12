import type { BrowserWindow } from 'electron';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { loggerService } from '../logger';
import { databaseService } from '../../services/database';
import type { TerminalBackend, TerminalBackendDisposable, TerminalBackendProcess } from './backend';
import { nodePtyBackend } from './node-pty-backend';
import { readProcessCwd } from './process-cwd';
import type {
  TerminalCreateResponse,
  TerminalExitEvent,
  TerminalReconnectSnapshot,
  TerminalSequencedEvent,
  TerminalSessionCreateOptions,
  TerminalSessionStatus,
} from './types';

const log = loggerService.createModuleLogger('terminal');
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const DEFAULT_MAX_EVENTS = 512;
const DEFAULT_MAX_DATA_LENGTH = 256_000;
const MAX_FINALIZED_SESSION_RECORDS = 100;
const MAX_RESTART_TOMBSTONES = 8;
const RESTART_INTERRUPTION_NOTICE =
  '\r\n[Oria] Terminal interrupted by application restart. Previous process and output were not restored.\r\n';
const DEV_SERVER_URL = /\bhttp:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?![\w:@-]|\.\w)/g;

export type TerminalBufferResult = { ok: boolean; output: string; error?: string };
export type TerminalDevServerEvent = { sessionId: string; url: string };

export interface TerminalOwner {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  once?(event: 'destroyed', listener: () => void): unknown;
  removeListener?(event: 'destroyed', listener: () => void): unknown;
}

interface TerminalSession {
  id: string;
  taskSessionId: string;
  workspaceRoot: string;
  name: string;
  cwd: string;
  shell: string;
  process: TerminalBackendProcess;
  subscribers: Map<number, TerminalOwner>;
  authorizedSubscriberIds: Set<number>;
  status: TerminalSessionStatus;
  createdAt: string;
  finalized: boolean;
  transient: boolean;
  subscriptions: TerminalBackendDisposable[];
  events: TerminalSequencedEvent[];
  detectedDevServers: Set<string>;
  nextSequence: number;
  retainedDataLength: number;
  truncated: boolean;
}

export interface TerminalServiceOptions {
  backend?: TerminalBackend;
  maxEvents?: number;
  maxDataLength?: number;
}

function resolveShell(): { shell: string; args: string[] } {
  if (process.platform === 'win32') {
    return { shell: 'powershell.exe', args: ['-NoLogo', '-NoExit'] };
  }

  // GUI launches can inherit a minimal PATH before shell-env preloading finishes.
  // An interactive login shell reads the user's profile and CLI manager setup.
  return { shell: process.env.SHELL || '/bin/sh', args: ['-l'] };
}

function resolveCwd(cwd?: string): string {
  return cwd ? path.resolve(cwd) : process.cwd();
}

function terminalEnvironment(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
  return {
    ...env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  };
}

export class TerminalService {
  private readonly backend: TerminalBackend;
  private readonly maxEvents: number;
  private readonly maxDataLength: number;
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly finalizedOwners = new Map<string, Set<number>>();
  private readonly interruptedDescriptors = new Map<
    string,
    { taskSessionId: string; workspaceRoot: string }
  >();
  private readonly suppressedDescriptorIds = new Set<string>();
  private readonly pendingPersistence = new Set<Promise<unknown>>();
  private readonly scopeCreateEpoch = new Map<string, number>();
  private readonly scopeCreateFlights = new Map<string, Promise<void>>();
  private readonly ownerSessions = new Map<number, Set<string>>();
  private readonly ownerBindings = new Map<
    number,
    { owner: TerminalOwner; listener: () => void }
  >();

  constructor(options: TerminalServiceOptions = {}) {
    this.backend = options.backend ?? nodePtyBackend;
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.maxDataLength = options.maxDataLength ?? DEFAULT_MAX_DATA_LENGTH;
  }

  /** @deprecated Terminal events are scoped to the WebContents that created each session. */
  setWindow(win: BrowserWindow | null): void {
    void win;
  }

  async createSession(
    request: TerminalSessionCreateOptions,
    owner: TerminalOwner
  ): Promise<TerminalCreateResponse> {
    return this.startSession(request, owner, resolveShell(), false);
  }

  async createSshSession(args: string[], owner: TerminalOwner): Promise<TerminalCreateResponse> {
    return this.startSession(
      { taskSessionId: '', workspaceRoot: '', cwd: homedir() },
      owner,
      { shell: 'ssh', args },
      true
    );
  }

  private async startSession(
    request: TerminalSessionCreateOptions,
    owner: TerminalOwner,
    { shell, args }: { shell: string; args: string[] },
    transient: boolean
  ): Promise<TerminalCreateResponse> {
    if (!owner) {
      throw new Error('A terminal owner is required.');
    }
    if (owner.isDestroyed()) {
      throw new Error('Cannot create a terminal session for a destroyed owner.');
    }

    const cwd = resolveCwd(request.cwd);
    const sessionId = `terminal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const terminalProcess = this.backend.spawn({
      shell,
      args,
      cwd,
      env: terminalEnvironment(),
      cols: request.cols ?? DEFAULT_COLS,
      rows: request.rows ?? DEFAULT_ROWS,
      name: 'xterm-256color',
    });
    const session: TerminalSession = {
      id: sessionId,
      taskSessionId: request.taskSessionId,
      workspaceRoot: request.workspaceRoot,
      name: request.name || '',
      cwd,
      shell,
      process: terminalProcess,
      subscribers: new Map([[owner.id, owner]]),
      authorizedSubscriberIds: new Set([owner.id]),
      status: 'running',
      createdAt: new Date().toISOString(),
      finalized: false,
      transient,
      subscriptions: [],
      events: [],
      detectedDevServers: new Set(),
      nextSequence: 1,
      retainedDataLength: 0,
      truncated: false,
    };

    this.sessions.set(sessionId, session);
    this.trackOwner(session, owner);
    session.subscriptions.push(
      terminalProcess.onData((data) => {
        if (session.finalized) return;
        session.status = 'running';
        const event = {
          sessionId,
          data,
          timestamp: new Date().toISOString(),
          kind: 'data',
          sequence: session.nextSequence++,
        } satisfies TerminalSequencedEvent;
        this.appendEvent(session, event);
        this.sendToRenderer('terminal:data', session, event);
        for (const [url, port] of data.matchAll(DEV_SERVER_URL)) {
          if (Number(port) < 1 || Number(port) > 65_535 || session.detectedDevServers.has(url)) {
            continue;
          }
          session.detectedDevServers.add(url);
          this.sendToRenderer('terminal:dev-server-detected', session, { sessionId, url });
        }
      }),
      terminalProcess.onExit(({ exitCode, signal }) => {
        this.finalizeSession(session, {
          sessionId,
          code: exitCode,
          signal: signal === undefined ? null : String(signal),
          timestamp: new Date().toISOString(),
        });
      })
    );

    if (transient) return { sessionId, cwd, shell, status: session.status };

    const scopeKey = this.scopeKey(session.taskSessionId, session.workspaceRoot);
    this.scopeCreateEpoch.set(scopeKey, (this.scopeCreateEpoch.get(scopeKey) ?? 0) + 1);
    const persistence = this.trackPersistence(
      (async () => {
        try {
          await databaseService.createTerminalSession({
            id: sessionId,
            taskSessionId: session.taskSessionId,
            workspaceRoot: session.workspaceRoot,
            name: session.name,
            cwd: session.cwd,
            shell: session.shell,
            createdAt: session.createdAt,
          });
          await this.retireInterruptedDescriptors(
            session.taskSessionId,
            session.workspaceRoot,
            session.id
          );
        } catch (error) {
          this.finalizeSession(
            session,
            {
              sessionId,
              code: null,
              signal: 'PERSISTENCE_ERROR',
              timestamp: new Date().toISOString(),
            },
            false
          );
          try {
            terminalProcess.kill();
          } catch {
            // The session is already finalized and must still fail closed.
          }
          try {
            await databaseService.deleteTerminalSession(sessionId);
          } catch {
            // Best-effort compensation for a partially committed backend write.
          }
          throw error;
        }
      })()
    );
    const createFlight = persistence.then(
      () => undefined,
      () => undefined
    );
    this.scopeCreateFlights.set(scopeKey, createFlight);
    try {
      await persistence;
    } finally {
      if (this.scopeCreateFlights.get(scopeKey) === createFlight) {
        this.scopeCreateFlights.delete(scopeKey);
      }
    }

    log.info('Terminal session created', {
      sessionId,
      shell,
      cwd,
      pid: terminalProcess.pid,
    });

    return {
      sessionId,
      cwd,
      shell,
      status: session.status,
    };
  }

  async attachTaskSessions(
    taskSessionId: string,
    workspaceRoot: string,
    owner: TerminalOwner
  ): Promise<TerminalReconnectSnapshot[]> {
    if (!owner || owner.isDestroyed()) return [];
    const scopeKey = this.scopeKey(taskSessionId, workspaceRoot);
    await this.scopeCreateFlights.get(scopeKey);
    const snapshots: TerminalReconnectSnapshot[] = [];
    for (const session of this.sessions.values()) {
      if (
        session.finalized ||
        session.transient ||
        session.status === 'exited' ||
        session.taskSessionId !== taskSessionId ||
        session.workspaceRoot !== workspaceRoot
      ) {
        continue;
      }
      this.attachSubscriber(session, owner);
      snapshots.push(this.snapshotSession(session));
    }
    const initialEpoch = this.scopeCreateEpoch.get(scopeKey) ?? 0;
    let persisted = await databaseService.listTerminalSessions(taskSessionId);
    if ((this.scopeCreateEpoch.get(scopeKey) ?? 0) !== initialEpoch) {
      await this.scopeCreateFlights.get(scopeKey);
      persisted = await databaseService.listTerminalSessions(taskSessionId);
      for (const session of this.sessions.values()) {
        if (
          session.finalized ||
          session.status === 'exited' ||
          session.taskSessionId !== taskSessionId ||
          session.workspaceRoot !== workspaceRoot ||
          snapshots.some((snapshot) => snapshot.sessionId === session.id)
        ) {
          continue;
        }
        this.attachSubscriber(session, owner);
        snapshots.push(this.snapshotSession(session));
      }
    }
    let restoredTombstones = 0;
    for (const descriptor of persisted) {
      if (
        restoredTombstones >= MAX_RESTART_TOMBSTONES ||
        this.sessions.has(descriptor.id) ||
        this.suppressedDescriptorIds.has(descriptor.id) ||
        descriptor.task_session_id !== taskSessionId ||
        descriptor.workspace_root !== workspaceRoot ||
        !this.isAuthorizedCwd(workspaceRoot, descriptor.cwd)
      ) {
        continue;
      }
      this.interruptedDescriptors.set(descriptor.id, { taskSessionId, workspaceRoot });
      snapshots.push(this.snapshotInterruptedDescriptor(descriptor));
      restoredTombstones += 1;
    }
    return snapshots;
  }

  write(sessionId: string, data: string, owner: TerminalOwner): { ok: boolean; error?: string } {
    const session = this.sessions.get(sessionId);
    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) return ownershipError;

    try {
      session!.process.write(data);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  resize(
    sessionId: string,
    cols: number,
    rows: number,
    owner: TerminalOwner
  ): { ok: boolean; error?: string } {
    const session = this.sessions.get(sessionId);
    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) return ownershipError;

    try {
      session!.process.resize(cols, rows);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  kill(sessionId: string, owner: TerminalOwner): { ok: boolean; error?: string } {
    const session = this.sessions.get(sessionId);
    if (!session) {
      const finalizedOwnerIds = this.finalizedOwners.get(sessionId);
      if (owner && finalizedOwnerIds?.has(owner.id)) return { ok: true };
      if (finalizedOwnerIds !== undefined) return this.ownerMismatchError();
      return { ok: false, error: 'Terminal session not found.' };
    }

    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) return ownershipError;

    return this.killSessionProcess(session!);
  }

  private killSessionProcess(session: TerminalSession): { ok: boolean; error?: string } {
    const sessionId = session.id;
    try {
      session.process.kill();
    } catch (error) {
      log.warn('Failed to stop terminal process', { sessionId, error });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    this.finalizeSession(session, {
      sessionId,
      code: null,
      signal: 'SIGTERM',
      timestamp: new Date().toISOString(),
    });
    log.info('Terminal session killed', { sessionId });
    return { ok: true };
  }

  async renameSession(
    sessionId: string,
    name: string,
    owner: TerminalOwner
  ): Promise<{ ok: boolean; error?: string }> {
    const session = this.sessions.get(sessionId);
    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) return ownershipError;
    try {
      if (!session!.transient) await databaseService.renameTerminalSession(sessionId, name);
      session!.name = name;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Best-effort current working directory of a live terminal session.
   *
   * Port of the official Hermes Desktop `oria-core:terminal:cwd` handler:
   * unknown sessions resolve to null, and a stale pid (exited shell)
   * naturally resolves to null as well. Unlike the official handler, New CC
   * gates on the sender with the same ownership check as write/kill; the
   * gate's error is thrown because this method's contract is
   * `string | null`, not the `{ ok, error }` result shape.
   */
  async readSessionCwd(sessionId: string, owner: TerminalOwner): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }
    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) {
      throw new Error(ownershipError.error);
    }
    return session.transient ? null : readProcessCwd(session.process.pid);
  }

  readBuffer(
    sessionId: string,
    maxChars: number | undefined,
    owner: TerminalOwner
  ): TerminalBufferResult {
    const session = this.sessions.get(sessionId);
    const ownershipError = this.validateOwner(sessionId, session, owner);
    if (ownershipError) return { ...ownershipError, output: '' };

    const output = session!.events
      .map((event) => (event.kind === 'data' ? event.data : ''))
      .join('');
    return {
      ok: true,
      output: output.slice(Math.max(0, output.length - (maxChars ?? output.length))),
    };
  }

  hasActiveSessionInWorkspace(workspaceRoot: string): boolean {
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(workspaceRoot);
    } catch {
      return false;
    }
    return [...this.sessions.values()].some((session) => {
      if (session.finalized || session.transient || session.status !== 'running') return false;
      try {
        const canonicalCwd = realpathSync(session.cwd);
        const relative = path.relative(canonicalRoot, canonicalCwd);
        return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
      } catch {
        return false;
      }
    });
  }

  async killAll(): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      try {
        session.process.kill();
      } catch (error) {
        log.warn('Failed to stop terminal process during shutdown', {
          sessionId: session.id,
          error,
        });
      }
      this.finalizeSession(
        session,
        {
          sessionId: session.id,
          code: null,
          signal: 'SIGTERM',
          timestamp: new Date().toISOString(),
        },
        false
      );
    }
    while (this.pendingPersistence.size > 0) {
      await Promise.allSettled([...this.pendingPersistence]);
    }
  }

  /** Stop and durably acknowledge every PTY owned by the task/session tree. */
  async stopTaskSessions(taskSessionIds: readonly string[]): Promise<{ stopped: number }> {
    const ownedIds = new Set(taskSessionIds);
    const matching = [...this.sessions.values()].filter(
      (session) => ownedIds.has(session.taskSessionId) && !session.finalized
    );
    const failures: string[] = [];
    for (const session of matching) {
      try {
        session.process.kill();
        this.finalizeSession(
          session,
          {
            sessionId: session.id,
            code: null,
            signal: 'SIGTERM',
            timestamp: new Date().toISOString(),
          },
          false
        );
      } catch (error) {
        failures.push(`${session.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length > 0) {
      throw new Error(`Failed to stop owned terminal sessions: ${failures.join('; ')}`);
    }
    const descriptors = (
      await Promise.all(
        taskSessionIds.map((taskSessionId) => databaseService.listTerminalSessions(taskSessionId))
      )
    ).flat();
    await Promise.all(
      [...new Set(descriptors.map((descriptor) => descriptor.id))].map((descriptorId) =>
        databaseService.deleteTerminalSession(descriptorId)
      )
    );
    for (const descriptor of descriptors) {
      this.interruptedDescriptors.delete(descriptor.id);
      this.suppressedDescriptorIds.add(descriptor.id);
    }
    return { stopped: matching.length };
  }

  private validateOwner(
    sessionId: string,
    session: TerminalSession | undefined,
    owner: TerminalOwner | undefined
  ): { ok: false; error: string } | undefined {
    if (!session) {
      const finalizedOwnerIds = this.finalizedOwners.get(sessionId);
      if (finalizedOwnerIds !== undefined && (!owner || !finalizedOwnerIds.has(owner.id))) {
        return this.ownerMismatchError();
      }
      return { ok: false, error: 'Terminal session not found.' };
    }
    if (!owner || owner.isDestroyed() || !session.subscribers.has(owner.id)) {
      return this.ownerMismatchError();
    }
    return undefined;
  }

  private ownerMismatchError(): { ok: false; error: string } {
    return { ok: false, error: 'Terminal session is not attached to this renderer.' };
  }

  private finalizeSession(
    session: TerminalSession,
    event: TerminalExitEvent,
    removePersisted = true
  ): void {
    if (session.finalized) return;
    session.finalized = true;
    session.status = 'exited';
    const sequencedEvent = {
      ...event,
      kind: 'exit',
      sequence: session.nextSequence++,
    } satisfies TerminalSequencedEvent;
    this.appendEvent(session, sequencedEvent);
    this.sendToRenderer('terminal:exit', session, sequencedEvent);

    const finalizedOwnerIds = new Set(session.authorizedSubscriberIds);
    this.sessions.delete(session.id);
    try {
      for (const subscription of session.subscriptions.splice(0)) {
        try {
          subscription.dispose();
        } catch (error) {
          log.warn('Failed to dispose terminal backend subscription', {
            sessionId: session.id,
            error,
          });
        }
      }
      for (const ownerId of finalizedOwnerIds) this.untrackOwner(session, ownerId);
    } finally {
      session.subscribers.clear();
      this.rememberFinalizedOwners(session.id, finalizedOwnerIds);
      if (removePersisted && !session.transient) this.deletePersistedSession(session.id);
    }
  }

  private rememberFinalizedOwners(sessionId: string, ownerIds: Set<number>): void {
    this.finalizedOwners.set(sessionId, ownerIds);
    if (this.finalizedOwners.size <= MAX_FINALIZED_SESSION_RECORDS) return;
    const oldestSessionId = this.finalizedOwners.keys().next().value as string | undefined;
    if (oldestSessionId) this.finalizedOwners.delete(oldestSessionId);
  }

  private attachSubscriber(session: TerminalSession, owner: TerminalOwner): void {
    session.subscribers.set(owner.id, owner);
    session.authorizedSubscriberIds.add(owner.id);
    this.trackOwner(session, owner);
  }

  private trackOwner(session: TerminalSession, owner: TerminalOwner): void {
    const ownedSessionIds = this.ownerSessions.get(owner.id) ?? new Set<string>();
    ownedSessionIds.add(session.id);
    this.ownerSessions.set(owner.id, ownedSessionIds);

    if (this.ownerBindings.has(owner.id) || !owner.once) return;
    const listener = () => this.handleOwnerDestroyed(owner.id);
    owner.once('destroyed', listener);
    this.ownerBindings.set(owner.id, { owner, listener });
  }

  private untrackOwner(session: TerminalSession, ownerId: number): void {
    const ownedSessionIds = this.ownerSessions.get(ownerId);
    if (!ownedSessionIds) return;
    ownedSessionIds.delete(session.id);
    if (ownedSessionIds.size > 0) return;

    this.ownerSessions.delete(ownerId);
    const binding = this.ownerBindings.get(ownerId);
    try {
      if (binding && !binding.owner.isDestroyed()) {
        binding.owner.removeListener?.('destroyed', binding.listener);
      }
    } catch (error) {
      log.warn('Failed to remove terminal owner destruction listener', { ownerId, error });
    } finally {
      this.ownerBindings.delete(ownerId);
    }
  }

  private handleOwnerDestroyed(ownerId: number): void {
    const sessionIds = [...(this.ownerSessions.get(ownerId) ?? [])];
    for (const sessionId of sessionIds) {
      const session = this.sessions.get(sessionId);
      if (!session) continue;
      session.subscribers.delete(ownerId);
      if (session.transient) this.killSessionProcess(session);
    }
    this.ownerSessions.delete(ownerId);
    this.ownerBindings.delete(ownerId);
  }

  private sendToRenderer(
    channel: 'terminal:data' | 'terminal:exit' | 'terminal:dev-server-detected',
    session: TerminalSession,
    event: TerminalSequencedEvent | TerminalDevServerEvent
  ): void {
    for (const [ownerId, owner] of [...session.subscribers]) {
      if (owner.isDestroyed()) {
        session.subscribers.delete(ownerId);
        this.untrackOwner(session, ownerId);
        continue;
      }
      try {
        owner.send(channel, event);
      } catch (error) {
        log.warn('Failed to emit terminal event', { sessionId: session.id, channel, error });
      }
    }
  }

  private appendEvent(session: TerminalSession, event: TerminalSequencedEvent): void {
    session.events.push(event);
    if (event.kind === 'data') session.retainedDataLength += event.data.length;
    while (
      session.events.length > this.maxEvents ||
      session.retainedDataLength > this.maxDataLength
    ) {
      const removed = session.events.shift();
      if (!removed) break;
      if (removed.kind === 'data') session.retainedDataLength -= removed.data.length;
      session.truncated = true;
    }
  }

  private snapshotSession(session: TerminalSession): TerminalReconnectSnapshot {
    return {
      sessionId: session.id,
      taskSessionId: session.taskSessionId,
      name: session.name,
      cwd: session.cwd,
      shell: session.shell,
      status: session.status,
      events: session.events.map((event) => ({ ...event })),
      latestSequence: session.nextSequence - 1,
      truncated: session.truncated,
    };
  }

  private deletePersistedSession(sessionId: string): void {
    this.suppressedDescriptorIds.add(sessionId);
    try {
      this.trackPersistence(
        databaseService.deleteTerminalSession(sessionId).then(
          () => {
            this.suppressedDescriptorIds.delete(sessionId);
          },
          (error) => {
            log.warn('Failed to remove terminal session persistence', { sessionId, error });
          }
        )
      );
    } catch (error) {
      log.warn('Failed to remove terminal session persistence', { sessionId, error });
    }
  }

  private async retireInterruptedDescriptors(
    taskSessionId: string,
    workspaceRoot: string,
    currentSessionId: string
  ): Promise<void> {
    const descriptorIds = (await databaseService.listTerminalSessions(taskSessionId))
      .filter(
        (descriptor) =>
          descriptor.id !== currentSessionId &&
          descriptor.workspace_root === workspaceRoot &&
          !this.sessions.has(descriptor.id)
      )
      .map((descriptor) => descriptor.id);
    await Promise.all(
      descriptorIds.map((descriptorId) => databaseService.deleteTerminalSession(descriptorId))
    );
    for (const descriptorId of descriptorIds) {
      this.interruptedDescriptors.delete(descriptorId);
      this.suppressedDescriptorIds.add(descriptorId);
    }
  }

  private trackPersistence<T>(operation: Promise<T>): Promise<T> {
    this.pendingPersistence.add(operation);
    void operation.then(
      () => this.pendingPersistence.delete(operation),
      () => this.pendingPersistence.delete(operation)
    );
    return operation;
  }

  private scopeKey(taskSessionId: string, workspaceRoot: string): string {
    return `${taskSessionId}\u0000${workspaceRoot}`;
  }

  private isAuthorizedCwd(workspaceRoot: string, cwd: string): boolean {
    try {
      const canonicalRoot = realpathSync(workspaceRoot);
      const canonicalCwd = realpathSync(cwd);
      const relative = path.relative(canonicalRoot, canonicalCwd);
      return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
    } catch {
      return false;
    }
  }

  private snapshotInterruptedDescriptor(
    descriptor: Awaited<ReturnType<typeof databaseService.listTerminalSessions>>[number]
  ): TerminalReconnectSnapshot {
    const timestamp = new Date().toISOString();
    return {
      sessionId: descriptor.id,
      taskSessionId: descriptor.task_session_id!,
      name: descriptor.name,
      cwd: descriptor.cwd,
      shell: descriptor.shell,
      status: 'exited',
      events: [
        {
          sessionId: descriptor.id,
          kind: 'data',
          data: RESTART_INTERRUPTION_NOTICE,
          timestamp,
          sequence: 1,
        },
        {
          sessionId: descriptor.id,
          kind: 'exit',
          code: null,
          signal: 'APP_RESTART',
          timestamp,
          sequence: 2,
        },
      ],
      latestSequence: 2,
      truncated: false,
    };
  }
}

export const terminalService = new TerminalService();
