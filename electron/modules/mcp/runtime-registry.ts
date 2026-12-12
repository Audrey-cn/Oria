import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  Client,
  SdkError,
  SdkErrorCode,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { loggerService } from '../logger';
import { mcpOAuthManager } from './oauth-manager';
import type {
  DiscoveryErrorCode,
  DiscoveryResult,
  McpConnection,
  McpServerConfig,
  SanitizedMcpAuthState,
  RuntimeKey,
  RuntimeObservation,
  RuntimeRole,
  RuntimeSourceKind,
  RuntimeToolLease,
} from './types';

const log = loggerService.createModuleLogger('mcp-runtime');

const DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
const MAX_RECONNECT_ATTEMPTS = 3;
const RECONNECT_BASE_DELAY_MS = 250;

type McpTransport = Transport;

type RuntimeClient = Pick<Client, 'close' | 'connect' | 'request' | 'onclose' | 'onerror'>;

interface RuntimeRecord {
  key: RuntimeKey;
  displayName: string;
  requestedRole: RuntimeRole;
  role: RuntimeRole;
  ownerGeneration: number;
  generation: number;
  connection: McpConnection;
  discovery: RuntimeObservation['discovery'];
  discoveryGeneration: number;
  discoveryErrorCode?: RuntimeObservation['discoveryErrorCode'];
  revoked: boolean;
  verifyBeforeTransport?: () => void;
}

interface LeaseMetadata {
  record: RuntimeRecord;
  keyId: string;
  runtimeGeneration: number;
  discoveryGeneration: number;
  ownerGeneration: number;
  discoveredToolId: string;
}

export interface McpRuntimeUpsertOptions {
  displayName?: string;
  ownerGeneration?: number;
  role?: RuntimeRole;
  verifyBeforeTransport?: () => void;
}

export interface McpToolCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface McpRuntimeRegistryOptions {
  createClient?: () => RuntimeClient;
  createTransport?: (config: McpServerConfig) => McpTransport;
  resolveTransportConfig?: (
    key: RuntimeKey,
    config: McpServerConfig
  ) => McpServerConfig | Promise<McpServerConfig>;
  isTrustedCuaSource?: (key: RuntimeKey, config: McpServerConfig) => boolean;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
}

function keyId(key: RuntimeKey): string {
  return `${key.sourceKind}\0${key.sourceId}`;
}

function cloneKey(key: RuntimeKey): RuntimeKey {
  return Object.freeze({ sourceKind: key.sourceKind, sourceId: key.sourceId });
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  return Object.freeze(value);
}

function internalConfig(config: McpServerConfig): McpServerConfig {
  return deepFreeze(structuredClone(config));
}

function cloneConfig(config: McpServerConfig): McpServerConfig {
  return structuredClone(config);
}

class TransportStartVerificationError extends Error {
  constructor(readonly verificationCause: unknown) {
    super('MCP transport launch verification failed.');
    this.name = 'TransportStartVerificationError';
  }
}

function verifyAtTransportStart(transport: McpTransport, verify: () => void): McpTransport {
  return new Proxy(transport, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === 'start' && typeof value === 'function') {
        return (...args: unknown[]) => {
          try {
            verify();
          } catch (error) {
            throw new TransportStartVerificationError(error);
          }
          return Reflect.apply(value, target, args);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
}

function assertRuntimeKey(key: RuntimeKey): void {
  if (!['user-settings', 'connector'].includes(key.sourceKind) || !key.sourceId) {
    throw new Error('Invalid MCP runtime key.');
  }
}

function normalizedToolCallTimeout(timeoutMs?: number): number {
  return timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS;
}

function uncertainOutcomeError(
  displayName: string,
  toolName: string,
  reason: 'cancelled' | 'timed out',
  timeoutMs: number
): Error {
  const timing = reason === 'timed out' ? ` after ${timeoutMs}ms` : '';
  return new Error(
    `MCP tool "${toolName}" on "${displayName}" was ${reason}${timing}. ` +
      'Its outcome may be unknown; observe current state before retrying and do not replay the action blindly.'
  );
}

function toolNamePart(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]+/g, '-');
}

function sourceNamePart(key: RuntimeKey): string {
  return createHash('sha256')
    .update(`${key.sourceKind}\0${key.sourceId}`)
    .digest('hex')
    .slice(0, 20);
}

function boundedAgentToolName(prefix: string, toolId: string): string {
  const normalized = toolNamePart(toolId) || 'tool';
  const candidate = `${prefix}_${normalized}`;
  if (candidate.length <= 128) return candidate;
  const digest = createHash('sha256').update(toolId).digest('hex').slice(0, 16);
  return `${prefix}_${normalized.slice(0, Math.max(1, 128 - prefix.length - digest.length - 2))}_${digest}`;
}

function classifyDiscoveryError(error: unknown): DiscoveryErrorCode {
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    return 'timed_out';
  }
  if (error instanceof Error && error.name === 'AbortError') return 'cancelled';
  return 'discovery_failed';
}

export class McpRuntimeRegistry {
  private readonly runtimes = new Map<string, RuntimeRecord>();
  private readonly connectionAttempts = new Map<string, Promise<RuntimeObservation>>();
  private readonly reconnectAttempts = new Map<string, number>();
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly generationCounters = new Map<string, number>();
  private readonly revokedOwnerGenerations = new Set<number>();
  private readonly closedClients = new WeakSet<object>();
  private readonly closedTransports = new WeakSet<object>();
  private readonly leaseMetadata = new WeakMap<object, LeaseMetadata>();
  private readonly agentNameClaims = new Map<string, LeaseMetadata>();
  private readonly listeners = new Set<(key: RuntimeKey) => void>();
  private readonly createClient: () => RuntimeClient;
  private readonly createTransport: (config: McpServerConfig) => McpTransport;
  private readonly resolveTransportConfig?: McpRuntimeRegistryOptions['resolveTransportConfig'];
  private readonly isTrustedCuaSource: (key: RuntimeKey, config: McpServerConfig) => boolean;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;
  private isShuttingDown = false;
  private shutdownWaiter: Promise<void> | undefined;

  constructor(options: McpRuntimeRegistryOptions = {}) {
    this.createClient =
      options.createClient ??
      (() => new Client({ name: 'oria', version: '1.0.0' }, { capabilities: {} }));
    this.createTransport =
      options.createTransport ?? ((config) => this.createDefaultTransport(config));
    this.resolveTransportConfig = options.resolveTransportConfig;
    this.isTrustedCuaSource = options.isTrustedCuaSource ?? (() => false);
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? RECONNECT_BASE_DELAY_MS;
  }

  onChanged(listener: (key: RuntimeKey) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async upsert(
    key: RuntimeKey,
    config: McpServerConfig,
    options: McpRuntimeUpsertOptions = {}
  ): Promise<RuntimeObservation> {
    assertRuntimeKey(key);
    if (this.isShuttingDown) throw new Error('MCP runtime registry is shutting down.');
    const id = keyId(key);
    const existing = this.runtimes.get(id);
    const displayName = options.displayName ?? key.sourceId;
    const ownerGeneration = options.ownerGeneration ?? 0;
    const requestedRole = options.role ?? 'normal';
    const stableConfig = internalConfig(config);
    const role = this.resolveRole(key, stableConfig, requestedRole);

    if (existing) {
      const unchanged =
        isDeepStrictEqual(existing.connection.server.config, stableConfig) &&
        existing.displayName === displayName &&
        existing.ownerGeneration === ownerGeneration &&
        existing.requestedRole === requestedRole &&
        existing.role === role &&
        !existing.revoked;
      if (unchanged) {
        existing.verifyBeforeTransport = options.verifyBeforeTransport;
        return this.snapshot(existing);
      }

      // Detach the stale attempt from the key immediately. Its generation
      // checks still close its own resources, while the replacement may start
      // without accidentally awaiting/routing through that attempt.
      this.connectionAttempts.delete(id);
      this.invalidateRecord(existing);
      existing.connection.server.config = stableConfig;
      existing.connection.server.disabled = stableConfig.disabled;
      existing.displayName = displayName;
      existing.connection.server.name = displayName;
      existing.ownerGeneration = ownerGeneration;
      existing.requestedRole = requestedRole;
      existing.role = role;
      existing.revoked = this.isOwnerRevoked(ownerGeneration);
      existing.verifyBeforeTransport = options.verifyBeforeTransport;
      existing.connection.server.error = undefined;
      this.notify(existing.key);
      await this.detachRuntime(existing);
      return this.snapshot(existing);
    }

    const stableKey = cloneKey(key);
    const generation = this.nextGeneration(id);
    const connection: McpConnection = {
      server: {
        name: displayName,
        config: stableConfig,
        status: 'disconnected',
        disabled: stableConfig.disabled,
        tools: [],
        resources: [],
        prompts: [],
      },
      client: null,
      transport: null,
      status: 'disconnected',
      ...(stableConfig.type !== 'stdio' && stableConfig.auth
        ? { auth: mcpOAuthManager.getSanitizedState(stableConfig.auth.credentialRef) }
        : {}),
    };
    const record: RuntimeRecord = {
      key: stableKey,
      displayName,
      requestedRole,
      role,
      ownerGeneration,
      generation,
      connection,
      discovery: 'not-run',
      discoveryGeneration: 0,
      revoked: this.isOwnerRevoked(ownerGeneration),
      verifyBeforeTransport: options.verifyBeforeTransport,
    };
    this.runtimes.set(id, record);
    this.notify(stableKey);
    return this.snapshot(record);
  }

  async connect(key: RuntimeKey): Promise<RuntimeObservation> {
    assertRuntimeKey(key);
    const id = keyId(key);
    const pending = this.connectionAttempts.get(id);
    if (pending) return pending;

    const attempt = this.connectRecord(id).finally(() => {
      if (this.connectionAttempts.get(id) === attempt) this.connectionAttempts.delete(id);
    });
    this.connectionAttempts.set(id, attempt);
    return attempt;
  }

  private async connectRecord(id: string): Promise<RuntimeObservation> {
    const record = this.requireRecord(id);
    if (this.isShuttingDown || record.connection.server.config.disabled || record.revoked) {
      return this.snapshot(record);
    }

    if (record.connection.client || record.connection.transport) {
      this.invalidateRecord(record);
      await this.detachRuntime(record);
    } else {
      record.generation = this.nextGeneration(id);
      this.clearDiscovery(record);
    }

    const generation = record.generation;
    record.connection.status = 'connecting';
    record.connection.server.status = 'connecting';
    record.connection.server.error = undefined;
    this.notify(record.key);

    const persistedConfig = record.connection.server.config;
    let attemptConfig = persistedConfig;
    let client: RuntimeClient | undefined;
    let transport: McpTransport | undefined;
    let credentialResolutionFailed = false;

    try {
      try {
        const resolved = this.resolveTransportConfig?.(record.key, persistedConfig);
        if (resolved) {
          attemptConfig =
            typeof (resolved as Promise<McpServerConfig>).then === 'function'
              ? await (resolved as Promise<McpServerConfig>)
              : (resolved as McpServerConfig);
        }
      } catch (error) {
        credentialResolutionFailed = true;
        throw error;
      }
      if (
        this.runtimes.get(id) !== record ||
        record.generation !== generation ||
        record.revoked ||
        this.isShuttingDown
      ) {
        return this.snapshot(this.runtimes.get(id) ?? record);
      }
      client = this.createClient();
      const createdTransport = this.createTransport(attemptConfig);
      transport = record.verifyBeforeTransport
        ? verifyAtTransportStart(createdTransport, record.verifyBeforeTransport)
        : createdTransport;
      record.connection.client = client as Client;
      record.connection.transport = transport;
      client.onclose = () => {
        void this.handleUnexpectedDisconnect(id, record, generation, client!, transport!);
      };
      client.onerror = (error) => {
        void this.handleUnexpectedDisconnect(id, record, generation, client!, transport!, error);
      };
      await client.connect(transport);
      if (!this.ownsRuntime(id, record, generation, client, transport)) {
        await this.closeRuntime(client, transport, record.displayName);
        return this.snapshot(this.runtimes.get(id) ?? record);
      }

      record.connection.status = 'connected';
      record.connection.server.status = 'connected';
      record.connection.server.error = undefined;
      this.resetReconnect(id);
      if (attemptConfig.type !== 'stdio' && attemptConfig.auth) {
        mcpOAuthManager.markAuthorized(attemptConfig.auth.credentialRef);
      }
      this.notify(record.key);
      await this.discover(record.key, generation);
      log.info('MCP runtime connected', {
        sourceKind: record.key.sourceKind,
        sourceId: record.key.sourceId,
      });
      return this.snapshot(record);
    } catch (error) {
      const owns =
        client && transport
          ? this.ownsRuntime(id, record, generation, client, transport)
          : this.runtimes.get(id) === record && record.generation === generation && !record.revoked;
      if (owns) {
        record.connection.client = null;
        record.connection.transport = null;
        record.connection.status =
          record.connection.server.config.disabled || this.isShuttingDown
            ? 'disconnected'
            : 'error';
        record.connection.server.status = record.connection.status;
        const oauthConfig = attemptConfig.type !== 'stdio' ? attemptConfig.auth : undefined;
        record.connection.server.error =
          record.connection.status === 'error'
            ? credentialResolutionFailed
              ? 'MCP credentials are unavailable from secure storage.'
              : oauthConfig
                ? 'MCP OAuth authorization is required or unavailable.'
                : error instanceof Error
                  ? error.message
                  : String(error)
            : undefined;
        this.failDiscovery(record, 'discovery_failed');
        this.notify(record.key);
      }
      if (client && transport) await this.closeRuntime(client, transport, record.displayName);
      if (owns) this.updateOAuthFailure(attemptConfig, error);
      if (error instanceof TransportStartVerificationError) {
        throw error.verificationCause;
      }
      if (
        owns &&
        !credentialResolutionFailed &&
        !record.connection.server.config.disabled &&
        !this.isShuttingDown &&
        !record.revoked
      ) {
        const runtimeConfig = record.connection.server.config;
        const oauthConfig = runtimeConfig.type !== 'stdio' ? runtimeConfig.auth : undefined;
        if (
          !oauthConfig ||
          mcpOAuthManager.getSanitizedState(oauthConfig.credentialRef).state !== 'auth-required'
        ) {
          this.scheduleReconnect(id, record);
        }
      }
      return this.snapshot(record);
    }
  }

  async discover(key: RuntimeKey, generation: number): Promise<DiscoveryResult> {
    const id = keyId(key);
    const record = this.runtimes.get(id);
    if (!record || record.generation !== generation || record.revoked) {
      return { ok: false, runtimeGeneration: generation, errorCode: 'stale' };
    }
    const client = record.connection.client;
    if (!client || record.connection.status !== 'connected') {
      this.failDiscovery(record, 'discovery_failed');
      this.notify(record.key);
      return { ok: false, runtimeGeneration: generation, errorCode: 'discovery_failed' };
    }

    const discoveryGeneration = ++record.discoveryGeneration;
    record.discovery = 'not-run';
    record.discoveryErrorCode = undefined;
    record.connection.server.tools = [];
    this.notify(record.key);
    try {
      const result = await client.request({ method: 'tools/list' as const });
      const current = this.runtimes.get(id);
      if (
        current !== record ||
        record.generation !== generation ||
        record.connection.client !== client ||
        record.discoveryGeneration !== discoveryGeneration ||
        record.revoked
      ) {
        return { ok: false, runtimeGeneration: generation, errorCode: 'stale' };
      }
      const tools = (result.tools ?? []).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
        autoApprove: record.connection.server.config.autoApprove?.includes(tool.name),
      }));
      record.connection.server.tools = tools;
      record.discovery = 'succeeded';
      record.discoveryErrorCode = undefined;
      this.notify(record.key);
      return { ok: true, runtimeGeneration: generation, tools };
    } catch (error) {
      const current = this.runtimes.get(id);
      if (
        current !== record ||
        record.generation !== generation ||
        record.discoveryGeneration !== discoveryGeneration ||
        record.revoked
      ) {
        return { ok: false, runtimeGeneration: generation, errorCode: 'stale' };
      }
      const errorCode = classifyDiscoveryError(error);
      this.failDiscovery(record, errorCode);
      this.notify(record.key);
      return { ok: false, runtimeGeneration: generation, errorCode };
    }
  }

  leaseTool(key: RuntimeKey, toolId: string): RuntimeToolLease | undefined {
    const id = keyId(key);
    const record = this.runtimes.get(id);
    if (
      !record ||
      record.revoked ||
      record.connection.status !== 'connected' ||
      record.discovery !== 'succeeded' ||
      !record.connection.server.tools?.some((tool) => tool.name === toolId)
    ) {
      return undefined;
    }

    const lease = Object.freeze({
      runtimeKey: cloneKey(record.key),
      runtimeGeneration: record.generation,
      discoveryGeneration: record.discoveryGeneration,
      ownerGeneration: record.ownerGeneration,
      discoveredToolId: toolId,
    }) as RuntimeToolLease;
    this.leaseMetadata.set(lease, {
      record,
      keyId: id,
      runtimeGeneration: record.generation,
      discoveryGeneration: record.discoveryGeneration,
      ownerGeneration: record.ownerGeneration,
      discoveredToolId: toolId,
    });
    return lease;
  }

  async callLease(
    lease: RuntimeToolLease,
    args: Record<string, unknown> = {},
    options: McpToolCallOptions = {}
  ): Promise<unknown> {
    const metadata = this.leaseMetadata.get(lease as object);
    if (!metadata) throw new Error('MCP runtime lease is invalid or forged.');
    const record = this.runtimes.get(metadata.keyId);
    if (
      record !== metadata.record ||
      record.revoked ||
      this.isOwnerRevoked(metadata.ownerGeneration) ||
      record.generation !== metadata.runtimeGeneration ||
      record.discoveryGeneration !== metadata.discoveryGeneration ||
      record.ownerGeneration !== metadata.ownerGeneration ||
      record.discovery !== 'succeeded' ||
      record.connection.status !== 'connected' ||
      !record.connection.client ||
      !record.connection.server.tools?.some((tool) => tool.name === metadata.discoveredToolId)
    ) {
      throw new Error('MCP runtime lease is stale or revoked.');
    }

    const timeoutMs = normalizedToolCallTimeout(options.timeoutMs);
    try {
      return await record.connection.client.request(
        {
          method: 'tools/call' as const,
          params: { name: metadata.discoveredToolId, arguments: args },
        },
        { signal: options.signal, timeout: timeoutMs, maxTotalTimeout: timeoutMs }
      );
    } catch (error) {
      if (options.signal?.aborted) {
        throw uncertainOutcomeError(
          record.displayName,
          metadata.discoveredToolId,
          'cancelled',
          timeoutMs
        );
      }
      if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
        throw uncertainOutcomeError(
          record.displayName,
          metadata.discoveredToolId,
          'timed out',
          timeoutMs
        );
      }
      throw error;
    }
  }

  agentToolName(lease: RuntimeToolLease): string {
    const metadata = this.leaseMetadata.get(lease as object);
    if (!metadata) throw new Error('MCP runtime lease is invalid or forged.');
    const record = this.runtimes.get(metadata.keyId);
    if (
      record !== metadata.record ||
      record.generation !== metadata.runtimeGeneration ||
      record.discoveryGeneration !== metadata.discoveryGeneration
    ) {
      throw new Error('MCP runtime lease is stale or revoked.');
    }
    const prefix =
      record.role === 'trusted-cua-built-in'
        ? 'cua'
        : `mcp_${record.key.sourceKind === 'user-settings' ? 'user' : 'connector'}_${sourceNamePart(record.key)}`;
    const name = boundedAgentToolName(prefix, metadata.discoveredToolId);
    const claim = this.agentNameClaims.get(name);
    if (claim && !this.isLiveClaim(claim) && claim !== metadata) this.agentNameClaims.delete(name);
    const liveClaim = this.agentNameClaims.get(name);
    if (liveClaim && liveClaim !== metadata && !this.isSameToolClaim(liveClaim, metadata)) {
      throw new Error(`MCP agent tool name collision: ${name}`);
    }
    this.agentNameClaims.set(name, metadata);
    return name;
  }

  revokeOwner(ownerGeneration: number): void {
    if (ownerGeneration === 0) return;
    this.revokedOwnerGenerations.add(ownerGeneration);
    for (const record of this.runtimes.values()) {
      if (record.ownerGeneration !== ownerGeneration) continue;
      record.revoked = true;
      this.invalidateRecord(record);
      this.notify(record.key);
    }
  }

  /**
   * Re-evaluates host-owned role evidence. Generation invalidation happens
   * before the first await so cached run closures are revoked synchronously.
   */
  refreshTrustedRoles(): Promise<void> {
    const refreshes: Promise<void>[] = [];
    for (const record of this.runtimes.values()) {
      const nextRole = this.resolveRole(
        record.key,
        record.connection.server.config,
        record.requestedRole
      );
      if (nextRole === record.role) continue;
      const id = keyId(record.key);
      this.connectionAttempts.delete(id);
      this.invalidateRecord(record);
      record.role = nextRole;
      this.notify(record.key);
      const reconnect = !record.connection.server.config.disabled && !record.revoked;
      refreshes.push(
        this.detachRuntime(record).then(async () => {
          this.notify(record.key);
          if (reconnect) await this.connect(record.key);
        })
      );
    }
    return Promise.all(refreshes).then(() => undefined);
  }

  async remove(key: RuntimeKey): Promise<void> {
    const id = keyId(key);
    const record = this.runtimes.get(id);
    if (!record) return;
    this.connectionAttempts.delete(id);
    this.invalidateRecord(record);
    this.runtimes.delete(id);
    this.resetReconnect(id);
    await this.detachRuntime(record);
    this.notify(record.key);
  }

  observe(key: RuntimeKey): RuntimeObservation | undefined {
    const record = this.runtimes.get(keyId(key));
    return record ? this.snapshot(record) : undefined;
  }

  /** Updates auth only for the source owner identified by the exact runtime key. */
  updateAuthState(
    key: RuntimeKey,
    credentialRef: string,
    authState: SanitizedMcpAuthState
  ): boolean {
    const record = this.runtimes.get(keyId(key));
    const config = record?.connection.server.config;
    if (
      !record ||
      !config ||
      config.type === 'stdio' ||
      config.auth?.credentialRef !== credentialRef
    ) {
      return false;
    }
    record.connection.auth = structuredClone(authState);
    this.notify(record.key);
    return true;
  }

  list(sourceKind?: RuntimeSourceKind): RuntimeObservation[] {
    return [...this.runtimes.values()]
      .filter((record) => sourceKind === undefined || record.key.sourceKind === sourceKind)
      .map((record) => this.snapshot(record));
  }

  async disconnect(key: RuntimeKey): Promise<void> {
    const record = this.runtimes.get(keyId(key));
    if (!record) return;
    this.connectionAttempts.delete(keyId(key));
    this.invalidateRecord(record);
    await this.detachRuntime(record);
    this.notify(record.key);
  }

  async closeSource(sourceKind: RuntimeSourceKind): Promise<void> {
    const keys = [...this.runtimes.values()]
      .filter((record) => record.key.sourceKind === sourceKind)
      .map((record) => record.key);
    await Promise.all(keys.map((key) => this.remove(key)));
  }

  async shutdown(): Promise<void> {
    if (this.shutdownWaiter) return this.shutdownWaiter;
    this.isShuttingDown = true;
    const shutdown = (async () => {
      for (const id of [...this.reconnectTimers.keys()]) this.resetReconnect(id);
      const records = [...this.runtimes.values()];
      for (const record of records) this.invalidateRecord(record);
      this.runtimes.clear();
      await Promise.all(records.map((record) => this.detachRuntime(record)));
      await Promise.allSettled([...this.connectionAttempts.values()]);
      this.connectionAttempts.clear();
      this.reconnectAttempts.clear();
      this.agentNameClaims.clear();
    })();
    this.shutdownWaiter = shutdown;
    try {
      await shutdown;
    } finally {
      this.isShuttingDown = false;
      this.shutdownWaiter = undefined;
    }
  }

  private resolveRole(
    key: RuntimeKey,
    config: McpServerConfig,
    requestedRole: RuntimeRole | undefined
  ): RuntimeRole {
    return requestedRole === 'trusted-cua-built-in' &&
      key.sourceKind === 'user-settings' &&
      this.isTrustedCuaSource(key, config)
      ? 'trusted-cua-built-in'
      : 'normal';
  }

  private snapshot(record: RuntimeRecord): RuntimeObservation {
    return {
      key: record.key,
      displayName: record.displayName,
      generation: record.generation,
      ownerGeneration: record.ownerGeneration,
      connectionState: record.connection.status,
      discovery: record.discovery,
      discoveryGeneration: record.discoveryGeneration,
      ...(record.discoveryErrorCode ? { discoveryErrorCode: record.discoveryErrorCode } : {}),
      role: record.role,
      connection: {
        server: {
          ...record.connection.server,
          config: cloneConfig(record.connection.server.config),
          ...(record.connection.server.tools
            ? { tools: structuredClone(record.connection.server.tools) }
            : {}),
          ...(record.connection.server.resources
            ? { resources: structuredClone(record.connection.server.resources) }
            : {}),
          ...(record.connection.server.prompts
            ? { prompts: structuredClone(record.connection.server.prompts) }
            : {}),
        },
        client: null,
        transport: null,
        status: record.connection.status,
        ...(record.connection.auth ? { auth: structuredClone(record.connection.auth) } : {}),
      },
    };
  }

  private notify(key: RuntimeKey): void {
    for (const listener of this.listeners) {
      try {
        listener(key);
      } catch (error) {
        log.warn('MCP runtime listener failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private nextGeneration(id: string): number {
    const next = (this.generationCounters.get(id) ?? 0) + 1;
    this.generationCounters.set(id, next);
    return next;
  }

  private requireRecord(id: string): RuntimeRecord {
    const record = this.runtimes.get(id);
    if (!record) throw new Error('MCP runtime not found.');
    return record;
  }

  private ownsRuntime(
    id: string,
    record: RuntimeRecord,
    generation: number,
    client: RuntimeClient,
    transport: McpTransport
  ): boolean {
    return (
      this.runtimes.get(id) === record &&
      record.generation === generation &&
      record.connection.client === client &&
      record.connection.transport === transport &&
      !record.connection.server.config.disabled &&
      !record.revoked &&
      !this.isShuttingDown
    );
  }

  private clearDiscovery(record: RuntimeRecord): void {
    record.discoveryGeneration += 1;
    record.discovery = 'not-run';
    record.discoveryErrorCode = undefined;
    record.connection.server.tools = [];
    record.connection.server.resources = [];
    record.connection.server.prompts = [];
  }

  private failDiscovery(
    record: RuntimeRecord,
    errorCode: NonNullable<RuntimeObservation['discoveryErrorCode']>
  ): void {
    record.discovery = 'failed';
    record.discoveryErrorCode = errorCode;
    record.connection.server.tools = [];
    record.connection.server.resources = [];
    record.connection.server.prompts = [];
  }

  private invalidateRecord(record: RuntimeRecord): void {
    record.generation = this.nextGeneration(keyId(record.key));
    this.clearDiscovery(record);
  }

  private async detachRuntime(record: RuntimeRecord): Promise<void> {
    const id = keyId(record.key);
    this.resetReconnect(id);
    const client = record.connection.client as RuntimeClient | null;
    const transport = record.connection.transport as McpTransport | null;
    record.connection.client = null;
    record.connection.transport = null;
    record.connection.status = 'disconnected';
    record.connection.server.status = 'disconnected';
    record.connection.server.error = undefined;
    this.clearDiscovery(record);
    await this.closeRuntime(client, transport, record.displayName);
  }

  private async closeRuntime(
    client: RuntimeClient | null,
    transport: McpTransport | null,
    displayName: string
  ): Promise<void> {
    if (transport && !this.closedTransports.has(transport as object)) {
      this.closedTransports.add(transport as object);
      try {
        await transport.close();
      } catch (error) {
        log.warn('MCP transport close failed', {
          serverName: displayName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (client && !this.closedClients.has(client as object)) {
      this.closedClients.add(client as object);
      try {
        await client.close();
      } catch (error) {
        log.warn('MCP client close failed', {
          serverName: displayName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async handleUnexpectedDisconnect(
    id: string,
    record: RuntimeRecord,
    generation: number,
    client: RuntimeClient,
    transport: McpTransport,
    error?: Error
  ): Promise<void> {
    if (!this.ownsRuntime(id, record, generation, client, transport)) return;
    this.invalidateRecord(record);
    record.connection.client = null;
    record.connection.transport = null;
    record.connection.status = error ? 'error' : 'disconnected';
    record.connection.server.status = record.connection.status;
    const runtimeConfig = record.connection.server.config;
    const oauthConfig = runtimeConfig.type !== 'stdio' ? runtimeConfig.auth : undefined;
    record.connection.server.error = error
      ? oauthConfig
        ? 'MCP OAuth connection was interrupted.'
        : error.message
      : undefined;
    this.failDiscovery(record, 'discovery_failed');
    this.notify(record.key);
    await this.closeRuntime(client, transport, record.displayName);
    if (!runtimeConfig.disabled && !this.isShuttingDown && !record.revoked) {
      if (
        !oauthConfig ||
        mcpOAuthManager.getSanitizedState(oauthConfig.credentialRef).state !== 'auth-required'
      ) {
        this.scheduleReconnect(id, record);
      }
    }
  }

  private scheduleReconnect(id: string, record: RuntimeRecord): void {
    if (
      this.isShuttingDown ||
      record.connection.server.config.disabled ||
      record.revoked ||
      this.runtimes.get(id) !== record ||
      this.reconnectTimers.has(id)
    ) {
      return;
    }
    const attempt = this.reconnectAttempts.get(id) ?? 0;
    if (attempt >= this.maxReconnectAttempts) return;
    this.reconnectAttempts.set(id, attempt + 1);
    const delay = this.reconnectBaseDelayMs * 2 ** attempt;
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(id);
      if (
        this.isShuttingDown ||
        record.connection.server.config.disabled ||
        record.revoked ||
        this.runtimes.get(id) !== record
      ) {
        return;
      }
      void this.connect(record.key);
    }, delay);
    this.reconnectTimers.set(id, timer);
  }

  private resetReconnect(id: string): void {
    const timer = this.reconnectTimers.get(id);
    if (timer) clearTimeout(timer);
    this.reconnectTimers.delete(id);
    this.reconnectAttempts.delete(id);
  }

  private updateOAuthFailure(runtimeConfig: McpServerConfig, error: unknown): void {
    const oauthConfig = runtimeConfig.type !== 'stdio' ? runtimeConfig.auth : undefined;
    if (!oauthConfig) return;
    const alreadyRequired =
      mcpOAuthManager.getSanitizedState(oauthConfig.credentialRef).state === 'auth-required';
    if (mcpOAuthManager.isInteractionRequired(error) || alreadyRequired) {
      mcpOAuthManager.markAuthRequired(oauthConfig.credentialRef);
    } else {
      mcpOAuthManager.markError(oauthConfig.credentialRef);
    }
  }

  private isOwnerRevoked(ownerGeneration: number): boolean {
    return ownerGeneration !== 0 && this.revokedOwnerGenerations.has(ownerGeneration);
  }

  private isLiveClaim(claim: LeaseMetadata): boolean {
    const record = this.runtimes.get(claim.keyId);
    return (
      record === claim.record &&
      !record.revoked &&
      record.generation === claim.runtimeGeneration &&
      record.discoveryGeneration === claim.discoveryGeneration &&
      record.discovery === 'succeeded'
    );
  }

  private isSameToolClaim(left: LeaseMetadata, right: LeaseMetadata): boolean {
    return (
      left.record === right.record &&
      left.keyId === right.keyId &&
      left.runtimeGeneration === right.runtimeGeneration &&
      left.discoveryGeneration === right.discoveryGeneration &&
      left.ownerGeneration === right.ownerGeneration &&
      left.discoveredToolId === right.discoveredToolId
    );
  }

  private createDefaultTransport(config: McpServerConfig): McpTransport {
    switch (config.type) {
      case 'stdio':
        return new StdioClientTransport({
          command: config.command,
          args: config.args,
          cwd: config.cwd,
          env: config.env,
          stderr: 'pipe',
        });
      case 'sse': {
        const options: Record<string, unknown> = {};
        if (config.auth) {
          options.authProvider = mcpOAuthManager.createBackgroundAuthProvider(
            config.auth.credentialRef,
            config.url
          );
        } else if (config.headers) {
          options.eventSourceInit = { headers: config.headers };
        }
        return new SSEClientTransport(new URL(config.url), options);
      }
      case 'streamableHttp': {
        const options: Record<string, unknown> = {};
        if (config.auth) {
          options.authProvider = mcpOAuthManager.createBackgroundAuthProvider(
            config.auth.credentialRef,
            config.url
          );
          options.onInsufficientScope = 'throw';
        } else if (config.headers) {
          options.requestInit = { headers: config.headers };
        }
        return new StreamableHTTPClientTransport(new URL(config.url), options);
      }
    }
  }
}
