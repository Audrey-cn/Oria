import { createHash, randomUUID } from 'node:crypto';
import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import type {
  ConnectorErrorCode,
  ConnectorRuntimeSnapshot,
  ConnectorRuntimeStatus,
  ConnectorSnapshotEnvelope,
} from '../../shared/connector-snapshot';
import type { McpRuntimeRegistry, RuntimeKey, RuntimeObservation, RuntimeToolLease } from '../mcp';
import { normalizeMcpToolResult } from '../tool-registry/tool-builder';
import type { ConnectorAppAdapterService, TrustedAppOwner } from './app-adapter';
import type { ConnectorHookAdapter } from './hook-adapter';
import { getDefaultConnectorToolPruningStore } from './connector-permission-policy';
import type { ConnectorToolPruningStore } from './connector-permission-policy';
import { ApprovedStdioPolicy, ApprovedStdioPolicyError } from './approved-stdio-policy';
import {
  ConnectorStore,
  hashConnectorOwner,
  type PersistedConnectorEntry,
  type PersistedConnectorOwner,
  type ConnectorStoreMutationPlan,
} from './connector-store';
import type {
  ApprovedStdioDeclaration,
  ConnectorOwner,
  InternalConnectorOwnerId,
  UnsupportedHookDeclaration,
} from './types';

export type ConnectorDeactivationReason = 'disable' | 'update' | 'remove' | 'shutdown';

/** Closed outcome: disable persisted, but restoring the previous account tuple was rejected. */
export class ConnectorDeactivationRollbackError extends Error {
  readonly outcome = 'disabled-fail-closed' as const;

  constructor() {
    super('Connector disable failed and remains disabled.');
    this.name = 'ConnectorDeactivationRollbackError';
  }
}

export interface OwnerScopedToolRegistration {
  registerOwnerTools(ownerGeneration: number, tools: AgentTool[]): void;
  unregisterOwnerTools(ownerGeneration: number): void;
}

export interface ConnectorBrokerOptions {
  store: ConnectorStore;
  runtimeRegistry: Pick<
    McpRuntimeRegistry,
    | 'upsert'
    | 'connect'
    | 'remove'
    | 'observe'
    | 'onChanged'
    | 'leaseTool'
    | 'callLease'
    | 'agentToolName'
    | 'revokeOwner'
    | 'list'
  >;
  toolRegistration: OwnerScopedToolRegistration;
  policy?: ApprovedStdioPolicy;
  hasComponent?: (componentId: string) => boolean;
  resolveOwner?: (ownerId: InternalConnectorOwnerId) => Promise<ConnectorOwner | undefined>;
  verifyOwner?: (owner: ConnectorOwner) => void | Promise<void>;
  runtimeAvailable?: boolean;
  recoveredOwnerGenerations?: Iterable<number>;
  appAdapter?: ConnectorAppAdapterService;
  hookAdapter?: ConnectorHookAdapter;
  toolPruningStore?: Pick<ConnectorToolPruningStore, 'isConnectorToolEnabled'>;
}

interface RuntimeEntryState {
  persisted: PersistedConnectorEntry;
  status: ConnectorRuntimeStatus;
  errorCode?: ConnectorErrorCode;
  toolCount?: number;
  accountState: ConnectorRuntimeSnapshot['accountState'];
  runtimeKey?: RuntimeKey;
  wasViable: boolean;
}

interface OwnerState {
  owner?: ConnectorOwner;
  persisted: PersistedConnectorOwner;
  entries: RuntimeEntryState[];
}

function runtimeKeyId(key: RuntimeKey): string {
  return `${key.sourceKind}\0${key.sourceId}`;
}

function connectorRuntimeKey(ownerId: string, declarationKey: string): RuntimeKey {
  const sourceId = createHash('sha256')
    .update('newcc-connector-runtime-v1\0', 'utf8')
    .update(ownerId, 'utf8')
    .update('\0', 'utf8')
    .update(declarationKey, 'utf8')
    .digest('hex');
  return Object.freeze({ sourceKind: 'connector', sourceId });
}

function safeSnapshotEntry(owner: OwnerState, entry: RuntimeEntryState): ConnectorRuntimeSnapshot {
  return {
    entryId: entry.persisted.entryId,
    pluginId: owner.persisted.pluginId,
    kind: entry.persisted.kind,
    status: entry.status,
    ...(entry.persisted.kind === 'mcp' && entry.status === 'ready'
      ? { toolCount: entry.toolCount ?? 0 }
      : {}),
    requiredComponents: [...entry.persisted.requiredComponents],
    accountState: entry.accountState,
    ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
  };
}

export class ConnectorBroker {
  private readonly owners = new Map<InternalConnectorOwnerId, OwnerState>();
  private readonly runtimeEntries = new Map<
    string,
    { ownerId: InternalConnectorOwnerId; entryId: string }
  >();
  private readonly epoch = randomUUID();
  private readonly revokedOwnerGenerations = new Set<number>();
  private readonly snapshotListeners = new Set<(snapshot: ConnectorSnapshotEnvelope) => void>();
  private readonly observedHookSourceStatuses = new Map<string, ConnectorRuntimeStatus>();
  private revision = 0;
  private transactionQueue: Promise<void> = Promise.resolve();
  private readonly disposeRuntimeListener: () => void;
  private shuttingDown = false;

  constructor(private readonly options: ConnectorBrokerOptions) {
    for (const generation of options.recoveredOwnerGenerations ?? []) {
      if (!Number.isSafeInteger(generation) || generation <= 0) continue;
      this.revokedOwnerGenerations.add(generation);
      options.runtimeRegistry.revokeOwner(generation);
    }
    this.disposeRuntimeListener = options.runtimeRegistry.onChanged((key) => {
      if (key.sourceKind !== 'connector') return;
      this.applyObservation(key);
    });
  }

  stage(owner: ConnectorOwner, plan?: ConnectorStoreMutationPlan): Promise<void> {
    return this.enqueue(async () => this.stageInternal(owner, plan));
  }

  activate(ownerId: InternalConnectorOwnerId): Promise<void> {
    return this.enqueue(async () => this.activateInternal(ownerId));
  }

  /**
   * Disable persistence and lease revocation intentionally happen before the
   * first await. A caller holding a cached run closure cannot race transport close.
   */
  deactivate(
    ownerId: InternalConnectorOwnerId,
    reason: ConnectorDeactivationReason,
    plan?: ConnectorStoreMutationPlan
  ): Promise<void> {
    const state = this.owners.get(ownerId);
    const previousAccounts =
      state && reason !== 'shutdown' ? this.options.appAdapter?.snapshotAccounts() : undefined;
    if (state) this.beginDeactivation(state, reason);
    const expectedAccountVersion = previousAccounts
      ? this.options.appAdapter?.snapshotAccounts().storeVersion
      : undefined;
    return this.enqueue(async () => {
      try {
        await this.finishDeactivation(ownerId, reason, true, plan);
      } catch (error) {
        if (plan) throw error;
        if (previousAccounts && expectedAccountVersion !== undefined) {
          try {
            this.options.appAdapter?.restoreAccountsIfVersion(
              previousAccounts,
              expectedAccountVersion
            );
          } catch {
            throw new ConnectorDeactivationRollbackError();
          }
        }
        throw error;
      }
    });
  }

  replace(
    previousOwnerId: InternalConnectorOwnerId,
    next: ConnectorOwner,
    activateNext = true,
    plan?: ConnectorStoreMutationPlan
  ): Promise<void> {
    const previousAccounts = this.options.appAdapter?.snapshotAccounts();
    const livePrevious = this.owners.get(previousOwnerId);
    const expectedGeneration = livePrevious?.persisted.ownerGeneration;
    if (livePrevious) this.beginDeactivation(livePrevious, 'update');
    const expectedAccountVersion = previousAccounts
      ? this.options.appAdapter?.snapshotAccounts().storeVersion
      : undefined;
    return this.enqueue(async () => {
      if (this.shuttingDown) throw new Error('Connector broker is shutting down.');
      const previousState = this.owners.get(previousOwnerId);
      if (
        expectedGeneration !== undefined &&
        (!previousState || previousState.persisted.ownerGeneration !== expectedGeneration)
      ) {
        throw new Error('Connector owner changed before replacement could start.');
      }
      const previousStore = this.options.store.snapshot();
      try {
        await this.finishDeactivation(previousOwnerId, 'update', false, undefined, false);
        const persisted = this.options.store.replace(previousOwnerId, next, plan);
        this.owners.delete(previousOwnerId);
        const nextState = this.createOwnerState(next, persisted);
        this.owners.set(next.ownerId, nextState);
        this.publish();
        if (next.enabled && activateNext) await this.activateInternal(next.ownerId);
      } catch (error) {
        if (plan) {
          this.options.store.reload();
          throw error;
        }
        let accountRollbackFailed = false;
        this.options.store.restore(previousStore);
        if (previousAccounts && expectedAccountVersion !== undefined) {
          try {
            this.options.appAdapter?.restoreAccountsIfVersion(
              previousAccounts,
              expectedAccountVersion
            );
          } catch {
            accountRollbackFailed = true;
          }
        }
        this.owners.delete(next.ownerId);
        if (previousState) {
          const restored = this.options.store
            .snapshot()
            .owners.find((owner) => owner.ownerId === previousOwnerId);
          if (restored) {
            const replacementGeneration = this.options.store.replace(previousOwnerId, {
              ...previousState.owner!,
              enabled: restored.enabled,
            });
            const restoredState = this.createOwnerState(
              previousState.owner!,
              replacementGeneration
            );
            this.owners.set(previousOwnerId, restoredState);
            if (restored.enabled) await this.activateInternal(previousOwnerId);
          }
        }
        if (accountRollbackFailed) {
          throw new Error('Connector replacement failed and account binding rollback failed.');
        }
        throw error;
      }
    });
  }

  async rehydrate(): Promise<void> {
    return this.enqueue(async () => {
      const persisted = this.options.store.snapshot();
      this.owners.clear();
      this.runtimeEntries.clear();
      for (const storedDesired of persisted.owners) {
        let desired = storedDesired;
        let owner: ConnectorOwner | undefined;
        let terminallyInvalidOwner = false;
        try {
          if (this.options.resolveOwner) {
            owner = await this.options.resolveOwner(desired.ownerId);
            if (!owner) terminallyInvalidOwner = true;
          }
          if (owner && hashConnectorOwner(owner) !== desired.recordHash) {
            owner = undefined;
            terminallyInvalidOwner = true;
          }
          if (owner) await this.options.verifyOwner?.(owner);
        } catch {
          owner = undefined;
          terminallyInvalidOwner = true;
        }
        if (terminallyInvalidOwner) {
          this.options.appAdapter?.removeOwnerBindings(desired.ownerId);
          this.options.hookAdapter?.revokeOwner(desired.ownerId);
        }
        try {
          if (
            owner &&
            (owner.enabled !== desired.enabled ||
              (owner.enabled && this.revokedOwnerGenerations.has(desired.ownerGeneration)))
          ) {
            if (owner.enabled) {
              desired = this.options.store.upsert(owner, {
                forceNewGeneration: true,
              });
            } else {
              this.options.store.setEnabled(desired.ownerId, false);
              desired = { ...desired, enabled: false };
            }
          }
        } catch {
          owner = undefined;
        }
        const state: OwnerState = owner
          ? this.createOwnerState(owner, desired)
          : {
              persisted: desired,
              entries: desired.entries.map((entry) => ({
                persisted: entry,
                status: 'degraded',
                errorCode: 'integrity_mismatch',
                accountState: 'not-required',
                wasViable: false,
              })),
            };
        this.owners.set(desired.ownerId, state);
      }
      this.publish();
      for (const state of [...this.owners.values()]) {
        if (state.owner && state.persisted.enabled)
          await this.activateInternal(state.persisted.ownerId);
      }
    });
  }

  snapshot(): ConnectorSnapshotEnvelope {
    const entries = [...this.owners.values()]
      .flatMap((owner) => owner.entries.map((entry) => safeSnapshotEntry(owner, entry)))
      .sort((left, right) => {
        const plugin = left.pluginId.localeCompare(right.pluginId);
        const kind = left.kind.localeCompare(right.kind);
        return plugin || kind || left.entryId.localeCompare(right.entryId);
      });
    return { epoch: this.epoch, revision: this.revision, entries };
  }

  onSnapshotChanged(listener: (snapshot: ConnectorSnapshotEnvelope) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  revokeRecoveredOwnerGeneration(ownerGeneration: number): void {
    this.revokedOwnerGenerations.add(ownerGeneration);
    this.options.runtimeRegistry.revokeOwner(ownerGeneration);
  }

  grantHookConsent(
    entryId: string,
    hookId: string
  ): Promise<import('../../shared/connector-hook').ConnectorHookConsentResult> {
    return this.enqueue(async () => {
      const binding = this.resolveHookEntry(entryId, hookId);
      const owner = await this.resolveCurrentOwner(binding.owner);
      const result = this.options.hookAdapter?.grant(owner, binding.declaration, {
        windowType: 'main',
        gesture: true,
      });
      if (!result) throw new Error('Connector Hook adapter is unavailable.');
      this.setEntry(binding.entry, 'ready');
      this.publish();
      return result;
    });
  }

  revokeHookConsent(
    entryId: string,
    hookId: string
  ): Promise<import('../../shared/connector-hook').ConnectorHookRevokeResult> {
    return this.enqueue(async () => {
      const binding = this.resolveHookEntry(entryId, hookId);
      const revoked =
        this.options.hookAdapter?.revoke(binding.owner.persisted.ownerId, hookId) ?? false;
      this.setEntry(binding.entry, 'needs-setup');
      this.publish();
      return { revoked };
    });
  }

  getHookAudit(input: {
    cursor?: string;
    limit: number;
  }): import('../../shared/connector-hook').ConnectorHookAuditPage {
    if (!this.options.hookAdapter) throw new Error('Connector Hook adapter is unavailable.');
    return this.options.hookAdapter.pageAudit(input);
  }

  shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const state of this.owners.values()) this.beginDeactivation(state, 'shutdown');
    return this.enqueue(async () => {
      for (const ownerId of [...this.owners.keys()]) {
        await this.finishDeactivation(ownerId, 'shutdown', false);
      }
      this.options.store.flush();
      this.options.appAdapter?.flush();
      this.options.hookAdapter?.flush();
      this.disposeRuntimeListener();
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.transactionQueue.then(operation, operation);
    this.transactionQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private stageInternal(owner: ConnectorOwner, plan?: ConnectorStoreMutationPlan): void {
    if (this.shuttingDown) throw new Error('Connector broker is shutting down.');
    if (
      owner.inventory.provenance.ownerId !== owner.ownerId ||
      owner.inventory.provenance.pluginId !== owner.pluginId
    ) {
      throw new Error('Connector owner provenance is invalid.');
    }
    const previous = this.owners.get(owner.ownerId);
    const identityChanged =
      previous?.persisted.recordHash !== undefined &&
      previous.persisted.recordHash !== hashConnectorOwner(owner);
    const previousAccounts = identityChanged
      ? this.options.appAdapter?.snapshotAccounts()
      : undefined;
    let expectedAccountVersion: number | undefined;
    try {
      if (identityChanged) {
        this.options.appAdapter?.removeOwnerBindings(owner.ownerId);
        this.options.hookAdapter?.revokeOwner(owner.ownerId);
      }
      expectedAccountVersion = previousAccounts
        ? this.options.appAdapter?.snapshotAccounts().storeVersion
        : undefined;
      const persisted = this.options.store.upsert(owner, {
        forceNewGeneration:
          previous !== undefined &&
          this.revokedOwnerGenerations.has(previous.persisted.ownerGeneration),
        plan,
      });
      this.owners.set(owner.ownerId, this.createOwnerState(owner, persisted));
      this.publish();
    } catch (error) {
      if (plan) throw error;
      if (previousAccounts && expectedAccountVersion !== undefined) {
        try {
          this.options.appAdapter?.restoreAccountsIfVersion(
            previousAccounts,
            expectedAccountVersion
          );
        } catch {
          throw new Error('Connector staging failed and account binding rollback failed.');
        }
      }
      throw error;
    }
  }

  private createOwnerState(owner: ConnectorOwner, persisted: PersistedConnectorOwner): OwnerState {
    const prior = this.owners.get(owner.ownerId);
    const priorEntries = new Map(
      prior?.entries.map((entry) => [`${entry.persisted.kind}:${entry.persisted.key}`, entry])
    );
    return {
      owner,
      persisted,
      entries: persisted.entries.map((entry) => {
        const previous = priorEntries.get(`${entry.kind}:${entry.key}`);
        const appProjection =
          entry.kind === 'app'
            ? this.options.appAdapter?.project(owner as TrustedAppOwner, entry.key)
            : undefined;
        const hookDeclaration =
          entry.kind === 'hook'
            ? owner.inventory.declarations.find(
                (candidate): candidate is UnsupportedHookDeclaration =>
                  candidate.kind === 'hook' && candidate.key === entry.key
              )
            : undefined;
        const hookReady = Boolean(
          hookDeclaration && this.options.hookAdapter?.hasConsent(owner, hookDeclaration)
        );
        return {
          persisted: entry,
          status: !persisted.enabled
            ? 'disabled'
            : entry.kind === 'mcp'
              ? 'connecting'
              : entry.kind === 'hook'
                ? hookReady
                  ? 'ready'
                  : 'needs-setup'
                : (appProjection?.status ?? 'needs-setup'),
          ...(!persisted.enabled || entry.kind === 'mcp'
            ? {}
            : entry.kind === 'app'
              ? appProjection?.errorCode
                ? { errorCode: appProjection.errorCode }
                : {}
              : entry.kind === 'hook' && this.options.hookAdapter
                ? {}
                : { errorCode: 'adapter_unavailable' as const }),
          accountState:
            !persisted.enabled || entry.kind !== 'app'
              ? ('not-required' as const)
              : (appProjection?.accountState ?? 'not-required'),
          wasViable: previous?.wasViable ?? false,
        };
      }),
    };
  }

  private async activateInternal(ownerId: InternalConnectorOwnerId): Promise<void> {
    const state = this.owners.get(ownerId);
    if (!state) return;
    let owner = state.owner;
    try {
      if (this.options.resolveOwner) owner = await this.options.resolveOwner(ownerId);
      if (!owner || hashConnectorOwner(owner) !== state.persisted.recordHash) {
        throw new Error('integrity mismatch');
      }
      await this.options.verifyOwner?.(owner);
      state.owner = owner;
    } catch {
      await this.failOwner(state, 'integrity_mismatch');
      return;
    }
    if (!state.persisted.enabled || !owner.enabled) {
      for (const entry of state.entries) this.setEntry(entry, 'disabled');
      this.publish();
      return;
    }
    if (this.options.runtimeAvailable === false) {
      await this.failOwner(state, 'runtime_lost');
      return;
    }

    for (const entry of state.entries) {
      if (entry.persisted.kind === 'app') {
        const projection = this.options.appAdapter?.project(
          owner as TrustedAppOwner,
          entry.persisted.key
        );
        this.setEntry(
          entry,
          projection?.status ?? 'needs-setup',
          projection?.errorCode ?? 'adapter_unavailable',
          undefined,
          projection?.accountState ?? 'not-required'
        );
        continue;
      }
      if (entry.persisted.kind === 'hook') {
        const declaration = owner.inventory.declarations.find(
          (candidate): candidate is UnsupportedHookDeclaration =>
            candidate.kind === 'hook' && candidate.key === entry.persisted.key
        );
        if (!declaration) {
          await this.failOwner(state, 'integrity_mismatch');
          return;
        }
        if (!this.options.hookAdapter) {
          this.setEntry(entry, 'needs-setup', 'adapter_unavailable');
        } else {
          this.setEntry(
            entry,
            this.options.hookAdapter.hasConsent(owner, declaration) ? 'ready' : 'needs-setup'
          );
        }
        continue;
      }
      if (entry.persisted.kind !== 'mcp') {
        this.setEntry(entry, 'needs-setup', 'adapter_unavailable');
        continue;
      }
      const declaration = owner.inventory.declarations.find(
        (candidate): candidate is ApprovedStdioDeclaration =>
          candidate.kind === 'mcp' && candidate.key === entry.persisted.key
      );
      if (!declaration) {
        await this.failOwner(state, 'integrity_mismatch');
        return;
      }
      const missingComponent = declaration.requiredComponents.some(
        (component) => !(this.options.hasComponent?.(component) ?? false)
      );
      if (declaration.requiredComponents.length > 0 && missingComponent) {
        if (entry.wasViable) await this.failOwner(state, 'runtime_lost');
        else {
          for (const candidate of state.entries) this.setEntry(candidate, 'needs-setup');
          this.publish();
        }
        return;
      }
      if (!this.options.policy) {
        await this.failOwner(state, 'adapter_unavailable', 'needs-setup');
        return;
      }
      try {
        const config = this.options.policy.resolve(owner, declaration);
        const key = connectorRuntimeKey(owner.ownerId, declaration.key);
        entry.runtimeKey = key;
        this.runtimeEntries.set(runtimeKeyId(key), { ownerId, entryId: entry.persisted.entryId });
        this.setEntry(entry, 'connecting');
        this.publish();
        await this.options.runtimeRegistry.upsert(key, config, {
          displayName: `${owner.pluginId}:${declaration.key}`,
          ownerGeneration: state.persisted.ownerGeneration,
          role: 'normal',
          verifyBeforeTransport: () => this.options.policy!.verifyLaunch(owner!, declaration),
        });
        const observation = await this.options.runtimeRegistry.connect(key);
        this.applyObservationSnapshot(observation);
      } catch (error) {
        if (error instanceof ApprovedStdioPolicyError) {
          await this.failOwner(
            state,
            error.code === 'integrity_mismatch' ? 'integrity_mismatch' : 'adapter_unavailable',
            error.code === 'integrity_mismatch' ? 'degraded' : 'needs-setup'
          );
        } else {
          await this.failOwner(state, 'runtime_lost');
        }
        return;
      }
    }
    try {
      this.rebuildOwnerTools(state);
    } catch (error) {
      await this.failToolRegistration(error, state);
      return;
    }
    this.publish();
  }

  private beginDeactivation(state: OwnerState, reason: ConnectorDeactivationReason): void {
    if (reason === 'disable') {
      this.options.store.setEnabled(state.persisted.ownerId, false);
      state.persisted = {
        ...state.persisted,
        enabled: false,
      };
    }
    this.options.runtimeRegistry.revokeOwner(state.persisted.ownerGeneration);
    if (reason !== 'shutdown') this.options.hookAdapter?.revokeOwner(state.persisted.ownerId);
    this.revokedOwnerGenerations.add(state.persisted.ownerGeneration);
    this.options.toolRegistration.unregisterOwnerTools(state.persisted.ownerGeneration);
    if (reason !== 'shutdown')
      this.options.appAdapter?.removeOwnerBindings(state.persisted.ownerId);
    for (const entry of state.entries) this.setEntry(entry, 'disabled');
    this.publish();
  }

  private async finishDeactivation(
    ownerId: InternalConnectorOwnerId,
    reason: ConnectorDeactivationReason,
    publish = true,
    plan?: ConnectorStoreMutationPlan,
    persistRemoval = true
  ): Promise<void> {
    const state = this.owners.get(ownerId);
    if (!state) return;
    for (const entry of state.entries) {
      if (!entry.runtimeKey) continue;
      this.runtimeEntries.delete(runtimeKeyId(entry.runtimeKey));
      await this.options.runtimeRegistry.remove(entry.runtimeKey);
      entry.runtimeKey = undefined;
    }
    if (persistRemoval && (reason === 'remove' || reason === 'update')) {
      this.options.store.remove(ownerId, plan);
      this.owners.delete(ownerId);
    }
    if (publish) this.publish();
  }

  private applyObservation(key: RuntimeKey): void {
    const observation = this.options.runtimeRegistry.observe(key);
    if (!observation) return;
    try {
      this.applyObservationSnapshot(observation);
    } catch (error) {
      const binding = this.runtimeEntries.get(runtimeKeyId(key));
      const owner = binding ? this.owners.get(binding.ownerId) : undefined;
      if (owner) void this.failToolRegistration(error, owner);
    }
  }

  private applyObservationSnapshot(observation: RuntimeObservation): void {
    const binding = this.runtimeEntries.get(runtimeKeyId(observation.key));
    if (!binding) return;
    const owner = this.owners.get(binding.ownerId);
    const entry = owner?.entries.find(
      (candidate) => candidate.persisted.entryId === binding.entryId
    );
    if (!owner || !entry || observation.ownerGeneration !== owner.persisted.ownerGeneration) return;
    if (observation.connectionState === 'connecting') {
      this.setEntry(entry, 'connecting');
    } else if (observation.connectionState === 'connected' && observation.discovery === 'not-run') {
      this.setEntry(entry, 'discovering');
    } else if (
      observation.connectionState === 'connected' &&
      observation.discovery === 'succeeded'
    ) {
      entry.wasViable = true;
      this.setEntry(entry, 'ready', undefined, observation.connection.server.tools?.length ?? 0);
    } else if (observation.discovery === 'failed') {
      this.setEntry(entry, 'degraded', 'discovery_failed');
    } else if (
      observation.connectionState === 'error' ||
      observation.connectionState === 'disconnected'
    ) {
      this.setEntry(entry, 'degraded', 'runtime_lost');
    }
    this.rebuildOwnerTools(owner);
    this.publish();
  }

  private rebuildOwnerTools(owner: OwnerState): void {
    const tools: AgentTool[] = [];
    const names = new Set<string>();
    const pruning = this.options.toolPruningStore ?? getDefaultConnectorToolPruningStore();
    for (const entry of owner.entries) {
      if (entry.status !== 'ready' || !entry.runtimeKey) continue;
      const observation = this.options.runtimeRegistry.observe(entry.runtimeKey);
      if (!observation || observation.discovery !== 'succeeded') continue;
      for (const tool of observation.connection.server.tools ?? []) {
        if (!pruning.isConnectorToolEnabled(owner.persisted.pluginId, tool.name)) continue;
        const lease = this.options.runtimeRegistry.leaseTool(entry.runtimeKey, tool.name);
        if (!lease) continue;
        const name = this.options.runtimeRegistry.agentToolName(lease);
        if (names.has(name)) throw new Error('Connector tool name collision.');
        names.add(name);
        tools.push(this.toolFromLease(name, tool.description, tool.inputSchema, lease));
      }
    }
    this.options.toolRegistration.unregisterOwnerTools(owner.persisted.ownerGeneration);
    if (tools.length > 0) {
      this.options.toolRegistration.registerOwnerTools(owner.persisted.ownerGeneration, tools);
    }
  }

  private toolFromLease(
    name: string,
    description: string | undefined,
    inputSchema: unknown,
    lease: RuntimeToolLease
  ): AgentTool {
    return {
      name,
      description: description ?? 'Plugin connector MCP tool.',
      inputSchema: (inputSchema as AgentTool['inputSchema']) ?? {
        type: 'object',
        properties: {},
      },
      execute: async (input: Record<string, unknown>, context?: AgentToolContext) => {
        try {
          const result = await this.options.runtimeRegistry.callLease(lease, input, {
            signal: context?.signal,
          });
          return normalizeMcpToolResult(result);
        } catch {
          return {
            output: 'MCP connector tool is unavailable.',
            isError: true,
            images: [],
          };
        }
      },
    } as AgentTool;
  }

  private async failOwner(
    owner: OwnerState,
    errorCode: ConnectorErrorCode | undefined,
    status: ConnectorRuntimeStatus = 'degraded'
  ): Promise<void> {
    if (errorCode === 'integrity_mismatch') {
      this.options.hookAdapter?.revokeOwner(owner.persisted.ownerId);
    }
    this.options.runtimeRegistry.revokeOwner(owner.persisted.ownerGeneration);
    this.revokedOwnerGenerations.add(owner.persisted.ownerGeneration);
    this.options.toolRegistration.unregisterOwnerTools(owner.persisted.ownerGeneration);
    const runtimeKeys: RuntimeKey[] = [];
    for (const entry of owner.entries) {
      if (entry.runtimeKey) {
        this.runtimeEntries.delete(runtimeKeyId(entry.runtimeKey));
        runtimeKeys.push(entry.runtimeKey);
        entry.runtimeKey = undefined;
      }
      this.setEntry(entry, status, errorCode);
    }
    this.publish();
    await Promise.all(runtimeKeys.map((key) => this.options.runtimeRegistry.remove(key)));
  }

  private async failToolRegistration(error: unknown, fallbackOwner: OwnerState): Promise<void> {
    const generations =
      error &&
      typeof error === 'object' &&
      Array.isArray(
        (error as { conflictingOwnerGenerations?: unknown }).conflictingOwnerGenerations
      )
        ? (error as { conflictingOwnerGenerations: unknown[] }).conflictingOwnerGenerations.filter(
            (value): value is number => Number.isSafeInteger(value) && Number(value) > 0
          )
        : [];
    const affected = [...this.owners.values()].filter((owner) =>
      generations.includes(owner.persisted.ownerGeneration)
    );
    if (!affected.includes(fallbackOwner)) affected.push(fallbackOwner);
    await Promise.all(affected.map((owner) => this.failOwner(owner, 'runtime_lost')));
  }

  private setEntry(
    entry: RuntimeEntryState,
    status: ConnectorRuntimeStatus,
    errorCode?: ConnectorErrorCode,
    toolCount?: number,
    accountState: ConnectorRuntimeSnapshot['accountState'] = 'not-required'
  ): void {
    entry.status = status;
    entry.errorCode = errorCode;
    entry.toolCount = status === 'ready' ? (toolCount ?? 0) : undefined;
    entry.accountState = accountState;
  }

  private resolveHookEntry(
    entryId: string,
    hookId: string
  ): {
    owner: OwnerState;
    entry: RuntimeEntryState;
    declaration: UnsupportedHookDeclaration;
  } {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entryId) ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(hookId)
    ) {
      throw new TypeError('Connector Hook consent request is invalid.');
    }
    for (const owner of this.owners.values()) {
      const entry = owner.entries.find(
        (candidate) =>
          candidate.persisted.entryId === entryId &&
          candidate.persisted.kind === 'hook' &&
          candidate.persisted.key === hookId
      );
      const declaration = owner.owner?.inventory.declarations.find(
        (candidate): candidate is UnsupportedHookDeclaration =>
          candidate.kind === 'hook' && candidate.key === hookId
      );
      if (entry && declaration) return { owner, entry, declaration };
    }
    throw new Error('Connector Hook is unavailable.');
  }

  private async resolveCurrentOwner(state: OwnerState): Promise<ConnectorOwner> {
    let owner = state.owner;
    if (this.options.resolveOwner) owner = await this.options.resolveOwner(state.persisted.ownerId);
    if (
      !owner ||
      !owner.enabled ||
      hashConnectorOwner(owner) !== state.persisted.recordHash ||
      owner.ownerId !== state.persisted.ownerId
    ) {
      throw new Error('Connector Hook owner integrity could not be verified.');
    }
    await this.options.verifyOwner?.(owner);
    state.owner = owner;
    return owner;
  }

  private dispatchChangedStatuses(): void {
    for (const owner of this.owners.values()) {
      if (!owner.owner || !owner.persisted.enabled || !this.options.hookAdapter) continue;
      const hooks = owner.owner.inventory.declarations.filter(
        (candidate): candidate is UnsupportedHookDeclaration => candidate.kind === 'hook'
      );
      for (const entry of owner.entries) {
        if (entry.persisted.kind === 'hook') continue;
        const previous = this.observedHookSourceStatuses.get(entry.persisted.entryId);
        this.observedHookSourceStatuses.set(entry.persisted.entryId, entry.status);
        if (
          previous === entry.status ||
          (entry.status !== 'ready' && entry.status !== 'degraded')
        ) {
          continue;
        }
        for (const hook of hooks) {
          void this.options.hookAdapter.dispatch(owner.owner, hook, { status: entry.status });
        }
      }
    }
  }

  private publish(): void {
    this.dispatchChangedStatuses();
    this.revision += 1;
    const snapshot = this.snapshot();
    for (const listener of this.snapshotListeners) {
      try {
        listener(snapshot);
      } catch {
        // A status observer cannot break broker lifecycle serialization.
      }
    }
  }
}
