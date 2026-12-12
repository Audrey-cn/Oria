import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import * as chokidar from 'chokidar';
import { loggerService } from '../logger';
import { mcpOAuthManager } from './oauth-manager';
import { McpRuntimeRegistry, type McpToolCallOptions } from './runtime-registry';
import { mcpStaticCredentialStore } from './static-credential-store';
import type {
  DiscoveryResult,
  McpConnection,
  McpServerConfig,
  McpSettingsFile,
  McpTool,
  RuntimeKey,
  RuntimeObservation,
  RuntimeToolLease,
} from './types';
import {
  getMcpSettingsPath,
  McpSettingsReadError,
  mutateMcpSettingsFile,
  readMcpSettingsFile,
} from './settings-store';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';
import { fingerprintMcpServerConfig } from './agent-config-import';

const log = loggerService.createModuleLogger('mcp');

type TrustedCuaRuntimeOwnership = Readonly<{
  sourceId: string;
  config: McpServerConfig;
}>;

let trustedCuaRuntimeOwnership: TrustedCuaRuntimeOwnership | undefined;

/**
 * Main-lifecycle seam for the built-in CUA ownership service. Merely naming a
 * user server (or requesting a registry role) cannot grant trusted semantics;
 * the active built-in ownership record must provide the exact managed config.
 */
export function configureTrustedCuaRuntimeOwnership(
  ownership: TrustedCuaRuntimeOwnership | undefined
): void {
  trustedCuaRuntimeOwnership = ownership
    ? { sourceId: ownership.sourceId, config: structuredClone(ownership.config) }
    : undefined;
  void runtimeRegistry.refreshTrustedRoles().catch((error) => {
    log.warn('MCP trusted CUA role refresh failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

const runtimeRegistry = new McpRuntimeRegistry({
  isTrustedCuaSource: (key, config) =>
    key.sourceKind === 'user-settings' &&
    trustedCuaRuntimeOwnership?.sourceId === key.sourceId &&
    isDeepStrictEqual(trustedCuaRuntimeOwnership.config, config),
  resolveTransportConfig: (key, config) => {
    const hasSecretMaterial =
      config.credentials !== undefined ||
      (config.type === 'stdio' ? config.env !== undefined : config.headers !== undefined);
    return key.sourceKind === 'user-settings' && hasSecretMaterial
      ? mcpStaticCredentialStore.materializeConfig(config)
      : config;
  },
});

function requiresStaticCredentialMigration(settings: McpSettingsFile): boolean {
  return Object.values(settings.mcpServers).some((config) => {
    if (config.credentials?.migration === 'pending') return true;
    if (config.credentials) return false;
    return config.type === 'stdio' ? config.env !== undefined : config.headers !== undefined;
  });
}

function userRuntimeKey(name: string): RuntimeKey {
  return { sourceKind: 'user-settings', sourceId: name };
}

function hasRuntimeConfigChanged(current: McpServerConfig, next: McpServerConfig): boolean {
  return !isDeepStrictEqual({ ...current, disabled: undefined }, { ...next, disabled: undefined });
}

export interface UserMcpToolBinding {
  observation: RuntimeObservation;
  tool: McpTool;
  lease: RuntimeToolLease;
}

class McpHostService {
  private readonly connectionChangeListeners = new Set<() => void>();
  private watcher: chokidar.FSWatcher | null = null;
  private reloadQueue: Promise<void> = Promise.resolve();
  private isShuttingDown = false;
  private userStorageReady = false;

  constructor() {
    runtimeRegistry.onChanged((key) => {
      if (key.sourceKind === 'user-settings') this.notifyConnectionsChanged();
    });
    mcpOAuthManager.onStatusChanged((credentialRef, authState) => {
      for (const observation of runtimeRegistry.list('user-settings')) {
        const config = observation.connection.server.config;
        if (config.type !== 'stdio' && config.auth?.credentialRef === credentialRef) {
          runtimeRegistry.updateAuthState(observation.key, credentialRef, authState);
        }
      }
    });
  }

  getRuntimeRegistry(): McpRuntimeRegistry {
    return runtimeRegistry;
  }

  onConnectionsChanged(listener: () => void): () => void {
    this.connectionChangeListeners.add(listener);
    return () => this.connectionChangeListeners.delete(listener);
  }

  private notifyConnectionsChanged(): void {
    emitCapabilityStateInvalidation('mcp');
    for (const listener of this.connectionChangeListeners) {
      try {
        listener();
      } catch (error) {
        log.warn('MCP connection status listener failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // 启动迁移失败后禁止再次迁移；materializeConfig 仍拒绝明文和 pending 凭据。
  async initialize(options: { migrateCredentials?: boolean } = {}): Promise<void> {
    this.isShuttingDown = false;
    this.userStorageReady = false;
    let settings: McpSettingsFile;
    try {
      settings = this.readSettings();
      if (options.migrateCredentials !== false && requiresStaticCredentialMigration(settings)) {
        try {
          settings = await this.migrateSettings(settings);
        } catch (error) {
          log.error('MCP credential migration failed closed for affected servers', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      if (!(error instanceof McpSettingsReadError)) throw error;
      log.error('MCP settings are unreadable; starting with the live registry unchanged', {
        settingsPath: error.settingsPath,
        error: error.message,
      });
      this.watchSettings();
      return;
    }

    await Promise.allSettled(
      Object.entries(settings.mcpServers).map(([name, config]) =>
        this.upsertUserRuntime(name, config, true)
      )
    );
    this.watchSettings();
    this.userStorageReady = true;
  }

  isUserStorageReady(): boolean {
    return this.userStorageReady;
  }

  async migrateStoredCredentials(): Promise<void> {
    let settings = this.readSettings();
    if (requiresStaticCredentialMigration(settings))
      settings = await this.migrateSettings(settings);
    await mcpStaticCredentialStore.seedMigrationBindings(Object.values(settings.mcpServers));
  }

  private readSettings(): McpSettingsFile {
    return readMcpSettingsFile(getMcpSettingsPath());
  }

  private async migrateSettings(settings: McpSettingsFile): Promise<McpSettingsFile> {
    let expectedServers = structuredClone(settings.mcpServers);
    const mcpServers = await mcpStaticCredentialStore.migrateConfigMap(
      settings.mcpServers,
      async (nextServers) => {
        mutateMcpSettingsFile(getMcpSettingsPath(), (current) => {
          if (!isDeepStrictEqual(current.mcpServers, expectedServers)) {
            throw new Error('MCP settings changed during credential migration.');
          }
          return { ...current, mcpServers: structuredClone(nextServers) };
        });
        expectedServers = structuredClone(nextServers);
      }
    );
    return { ...settings, mcpServers };
  }

  private watchSettings(): void {
    if (this.watcher) return;
    this.watcher = chokidar.watch(getMcpSettingsPath(), {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 500 },
    });
    this.watcher.on('change', () => {
      if (!this.isShuttingDown) this.enqueueSettingsReload();
    });
    this.watcher.on('add', () => {
      if (!this.isShuttingDown) this.enqueueSettingsReload();
    });
  }

  private enqueueSettingsReload(): void {
    this.reloadQueue = this.reloadQueue
      .catch(() => undefined)
      .then(async () => {
        if (!this.isShuttingDown) await this.reloadFromSettings();
      })
      .catch((error) => {
        log.warn('MCP settings reload failed; preserving live connections', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async reloadFromSettings(): Promise<void> {
    let settings = this.readSettings();
    if (requiresStaticCredentialMigration(settings)) {
      settings = await this.migrateSettings(settings);
    }
    const existingNames = new Set(
      runtimeRegistry.list('user-settings').map((entry) => entry.key.sourceId)
    );
    const settingsNames = new Set(Object.keys(settings.mcpServers));

    for (const name of existingNames) {
      if (!settingsNames.has(name)) await runtimeRegistry.remove(userRuntimeKey(name));
    }

    for (const [name, config] of Object.entries(settings.mcpServers)) {
      const existing = runtimeRegistry.observe(userRuntimeKey(name));
      if (!existing) {
        await this.upsertUserRuntime(name, config, false);
        continue;
      }

      const currentConfig = existing.connection.server.config;
      const runtimeChanged = hasRuntimeConfigChanged(currentConfig, config);
      const disabledChanged = Boolean(currentConfig.disabled) !== Boolean(config.disabled);
      if (runtimeChanged || disabledChanged) {
        await this.upsertUserRuntime(name, config, false);
        continue;
      }

      // Settings write echoes must not reconnect servers awaiting interactive authorization.
      if (
        !config.disabled &&
        (existing.connectionState === 'disconnected' || existing.connectionState === 'error') &&
        existing.connection.auth?.state !== 'auth-required'
      ) {
        await runtimeRegistry.connect(existing.key);
      }
    }
  }

  addServer(name: string, config: McpServerConfig): string {
    if (this.getConnection(name)) throw this.duplicateServerError(name);
    mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => {
      if (Object.hasOwn(settings.mcpServers, name)) throw this.duplicateServerError(name);
      return { ...settings, mcpServers: { ...settings.mcpServers, [name]: config } };
    });
    return this.addServerRuntime(name, config);
  }

  private addServerRuntime(name: string, config: McpServerConfig): string {
    if (this.getConnection(name)) throw this.duplicateServerError(name);
    const id = randomUUID();
    void this.upsertUserRuntime(name, config, false).catch((error) => {
      log.warn('MCP initial connect failed', {
        serverName: name,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return id;
  }

  private async upsertUserRuntime(
    name: string,
    config: McpServerConfig,
    awaitDiscovery: boolean
  ): Promise<void> {
    const key = userRuntimeKey(name);
    await runtimeRegistry.upsert(key, config, {
      displayName: name,
      role: 'trusted-cua-built-in',
    });
    if (!config.disabled) {
      const connection = runtimeRegistry.connect(key);
      if (awaitDiscovery) await connection;
      else void connection;
    }
  }

  importServers(servers: Record<string, McpServerConfig>): { imported: number; skipped: number } {
    const accepted: Array<[string, McpServerConfig]> = [];
    let skipped = 0;
    mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => {
      const nextServers = { ...settings.mcpServers };
      const fingerprints = new Set(
        Object.values(nextServers).map((config) => fingerprintMcpServerConfig(config))
      );
      for (const [name, config] of Object.entries(servers)) {
        const fingerprint = fingerprintMcpServerConfig(config);
        if (
          this.getConnection(name) ||
          Object.hasOwn(nextServers, name) ||
          fingerprints.has(fingerprint)
        ) {
          skipped += 1;
          continue;
        }
        nextServers[name] = config;
        fingerprints.add(fingerprint);
        accepted.push([name, config]);
      }
      return { ...settings, mcpServers: nextServers };
    });
    for (const [name, config] of accepted) this.addServerRuntime(name, config);
    return { imported: accepted.length, skipped };
  }

  async updateServer(name: string, config: McpServerConfig, nextName = name): Promise<string> {
    if (nextName !== name) {
      this.renamePersistedServer(name, nextName, config);
      await runtimeRegistry.remove(userRuntimeKey(name));
      return this.addServerRuntime(nextName, config);
    }

    if (!this.getConnection(name)) return this.addServer(name, config);
    this.persistServer(name, config);
    await this.upsertUserRuntime(name, config, true);
    return name;
  }

  async removeServer(name: string): Promise<void> {
    this.removeServerFromSettings(name);
    await runtimeRegistry.remove(userRuntimeKey(name));
  }

  async disconnectServer(name: string): Promise<void> {
    await runtimeRegistry.disconnect(userRuntimeKey(name));
  }

  async restartServer(name: string): Promise<void> {
    const observation = runtimeRegistry.observe(userRuntimeKey(name));
    if (!observation) return;
    await runtimeRegistry.disconnect(observation.key);
    if (!observation.connection.server.disabled) await runtimeRegistry.connect(observation.key);
  }

  async fetchToolsList(name: string): Promise<McpTool[]> {
    const observation = runtimeRegistry.observe(userRuntimeKey(name));
    if (!observation || observation.connectionState !== 'connected') {
      throw new Error(`MCP server "${name}" is not connected.`);
    }
    const result = await runtimeRegistry.discover(observation.key, observation.generation);
    if (!result.ok) throw new Error(`MCP tool discovery failed (${result.errorCode}).`);
    return [...result.tools];
  }

  async discoverTools(name: string): Promise<McpTool[]> {
    try {
      return await this.fetchToolsList(name);
    } catch (error) {
      console.error(`[McpHost] Failed to discover tools for "${name}":`, error);
      return [];
    }
  }

  async discoverRuntime(key: RuntimeKey, generation: number): Promise<DiscoveryResult> {
    return runtimeRegistry.discover(key, generation);
  }

  async discoverAllTools(): Promise<void> {
    for (const observation of runtimeRegistry.list('user-settings')) {
      if (observation.connectionState === 'connected') {
        await runtimeRegistry.discover(observation.key, observation.generation);
      }
    }
  }

  async callTool(
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options: McpToolCallOptions = {}
  ): Promise<unknown> {
    const lease = runtimeRegistry.leaseTool(userRuntimeKey(serverName), toolName);
    if (!lease) throw new Error(`MCP server "${serverName}" is not connected.`);
    return runtimeRegistry.callLease(lease, args ?? {}, options);
  }

  toggleServerDisabled(name: string, disabled: boolean): Promise<void> | void {
    const persisted = this.getPersistedServerConfig(name);
    if (!persisted) throw new Error(`MCP server "${name}" not found.`);
    const nextConfig = { ...persisted, disabled };
    this.persistServer(name, nextConfig);
    return this.upsertUserRuntime(name, nextConfig, true);
  }

  toggleToolAutoApprove(
    serverName: string,
    toolNames: string[],
    shouldAllow: boolean
  ): Promise<void> {
    const persisted = this.getPersistedServerConfig(serverName);
    if (!persisted) return Promise.resolve();
    const existing = persisted.autoApprove ?? [];
    const updated = shouldAllow
      ? [...new Set([...existing, ...toolNames])]
      : existing.filter((name) => !toolNames.includes(name));
    const nextConfig = { ...persisted, autoApprove: updated };
    this.persistServer(serverName, nextConfig);
    return this.upsertUserRuntime(serverName, nextConfig, true);
  }

  getConnections(): McpConnection[] {
    return runtimeRegistry.list('user-settings').map((entry) => entry.connection);
  }

  getConnection(name: string): McpConnection | undefined {
    return runtimeRegistry.observe(userRuntimeKey(name))?.connection;
  }

  getPersistedServerConfig(name: string): McpServerConfig | undefined {
    return this.readSettings().mcpServers[name];
  }

  getPersistedServerConfigs(): Record<string, McpServerConfig> {
    return structuredClone(this.readSettings().mcpServers);
  }

  getPersistedStaticCredentialRefs(): Set<string> {
    return new Set(
      Object.values(this.readSettings().mcpServers).flatMap((config) =>
        config.credentials?.credentialRef ? [config.credentials.credentialRef] : []
      )
    );
  }

  getTrustedCuaConnection(): McpConnection | undefined {
    return runtimeRegistry
      .list('user-settings')
      .find((entry) => entry.role === 'trusted-cua-built-in')?.connection;
  }

  getTools(): McpTool[] {
    return runtimeRegistry
      .list('user-settings')
      .filter((entry) => entry.connectionState === 'connected' && entry.discovery === 'succeeded')
      .flatMap((entry) => entry.connection.server.tools ?? []);
  }

  getUserToolBindings(): UserMcpToolBinding[] {
    const bindings: UserMcpToolBinding[] = [];
    for (const observation of runtimeRegistry.list('user-settings')) {
      if (observation.connectionState !== 'connected' || observation.discovery !== 'succeeded') {
        continue;
      }
      for (const tool of observation.connection.server.tools ?? []) {
        const lease = runtimeRegistry.leaseTool(observation.key, tool.name);
        if (lease) bindings.push({ observation, tool, lease });
      }
    }
    return bindings;
  }

  private persistServer(name: string, config: McpServerConfig): void {
    mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => ({
      ...settings,
      mcpServers: { ...settings.mcpServers, [name]: config },
    }));
  }

  private removeServerFromSettings(name: string): void {
    mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => {
      const nextServers = { ...settings.mcpServers };
      delete nextServers[name];
      return { ...settings, mcpServers: nextServers };
    });
  }

  private renamePersistedServer(name: string, nextName: string, config: McpServerConfig): void {
    mutateMcpSettingsFile(getMcpSettingsPath(), (settings) => {
      if (this.getConnection(nextName) || Object.hasOwn(settings.mcpServers, nextName)) {
        throw this.duplicateServerError(nextName);
      }
      const nextServers = { ...settings.mcpServers };
      delete nextServers[name];
      nextServers[nextName] = config;
      return { ...settings, mcpServers: nextServers };
    });
  }

  private duplicateServerError(name: string): Error {
    return new Error(`MCP server "${name}" already exists.`);
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    this.userStorageReady = false;
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
    await this.reloadQueue;
    await runtimeRegistry.shutdown();
    this.notifyConnectionsChanged();
  }
}

export const mcpHostService = new McpHostService();
