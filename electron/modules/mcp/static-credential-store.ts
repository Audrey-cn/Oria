import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mcpOAuthVault, type McpStaticCredentialRecord, type OAuthVault } from './oauth-vault';
import type { McpServerConfig, McpStaticCredentialBinding } from './types';

const MIGRATION_FINGERPRINT_KEY = randomBytes(32);

interface McpStaticCredentialStoreOptions {
  vault?: OAuthVault;
  createCredentialRef?: () => string;
  now?: () => string;
}

export interface PreparedMcpCredentialMutation {
  config: McpServerConfig;
  createdCredentialRef?: string;
  previousCredentialRef?: string;
}

function secretPayload(
  config: McpServerConfig
): Pick<McpStaticCredentialRecord, 'env' | 'headers'> {
  return config.type === 'stdio'
    ? config.env && Object.keys(config.env).length > 0
      ? { env: structuredClone(config.env) }
      : {}
    : config.headers && Object.keys(config.headers).length > 0
      ? { headers: structuredClone(config.headers) }
      : {};
}

function withoutSecretMaterial(config: McpServerConfig): McpServerConfig {
  if (config.type === 'stdio') {
    const { env: _env, credentials: _credentials, ...publicConfig } = config;
    return publicConfig;
  }
  const { headers: _headers, credentials: _credentials, ...publicConfig } = config;
  return publicConfig;
}

function withoutCredentialBinding(config: McpServerConfig): McpServerConfig {
  const { credentials: _credentials, ...legacyConfig } = config;
  return structuredClone(legacyConfig) as McpServerConfig;
}

function canonicalFingerprintInput(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const entries = Array.from({ length: value.length }, (_, index) =>
      Object.prototype.hasOwnProperty.call(value, index)
        ? `present:${canonicalFingerprintInput(value[index])}`
        : 'hole'
    );
    return `array:${value.length}:[${entries.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalFingerprintInput(record[key])}`);
    return `object:{${fields.join(',')}}`;
  }
  if (typeof value === 'number' && Object.is(value, -0)) return 'number:-0';
  if (typeof value === 'number') return `number:${String(value)}`;
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`;
  if (typeof value === 'boolean') return `boolean:${String(value)}`;
  if (typeof value === 'undefined') return 'undefined';
  throw new Error('MCP migration fingerprint received a non-serializable value.');
}

function migrationFingerprint(config: McpServerConfig): string {
  return createHmac('sha256', MIGRATION_FINGERPRINT_KEY)
    .update(canonicalFingerprintInput(config))
    .digest('hex');
}

function withCredentials(
  config: McpServerConfig,
  credentials: McpStaticCredentialBinding
): McpServerConfig {
  return { ...withoutSecretMaterial(config), credentials } as McpServerConfig;
}

function runtimeIdentity(config: McpServerConfig): unknown {
  if (config.type === 'stdio') {
    return {
      type: config.type,
      command: config.command,
      args: config.args ?? [],
      cwd: config.cwd,
    };
  }
  let url = config.url;
  try {
    url = new URL(config.url).toString();
  } catch {
    // Validation owns malformed URL errors; identity comparison remains conservative.
  }
  return { type: config.type, url };
}

function activeBinding(
  config: McpServerConfig | undefined
): McpStaticCredentialBinding | undefined {
  const binding = config?.credentials;
  return binding && binding.migration !== 'pending' ? binding : undefined;
}

export class McpStaticCredentialStore {
  private readonly vault: OAuthVault;
  private readonly createCredentialRef: () => string;
  private readonly now: () => string;
  private additionalReferenceProvider: () => Iterable<string> = () => [];
  private readonly migrationBindings: Array<{
    fingerprint: string;
    credentialRef: string;
  }> = [];
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(options: McpStaticCredentialStoreOptions = {}) {
    this.vault = options.vault ?? mcpOAuthVault;
    this.createCredentialRef = options.createCredentialRef ?? randomUUID;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  setAdditionalReferenceProvider(provider: () => Iterable<string>): void {
    this.additionalReferenceProvider = provider;
  }

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation);
    this.mutationQueue = result.catch(() => undefined);
    return result;
  }

  private rememberMigrationBinding(fingerprint: string, credentialRef: string): void {
    if (this.migrationBindings.some((candidate) => candidate.fingerprint === fingerprint)) {
      return;
    }
    this.migrationBindings.push({ fingerprint, credentialRef });
  }

  stageLegacyConfig(config: McpServerConfig): McpServerConfig {
    const payload = secretPayload(config);
    if (!payload.env && !payload.headers) return structuredClone(config);
    const legacyConfig = withoutCredentialBinding(config);
    const fingerprint = migrationFingerprint(legacyConfig);
    const reused = this.migrationBindings.find(
      (candidate) => candidate.fingerprint === fingerprint
    );
    if (config.credentials) {
      if (config.credentials.migration !== 'pending') return structuredClone(config);
      const credentialRef = reused?.credentialRef ?? config.credentials.credentialRef;
      this.rememberMigrationBinding(fingerprint, credentialRef);
      return {
        ...structuredClone(config),
        credentials: {
          ...structuredClone(config.credentials),
          credentialRef,
        },
      } as McpServerConfig;
    }
    const credentialRef = reused?.credentialRef ?? this.createCredentialRef();
    this.rememberMigrationBinding(fingerprint, credentialRef);
    return {
      ...structuredClone(config),
      credentials: {
        kind: 'mcp-static',
        credentialRef,
        migration: 'pending',
      },
    } as McpServerConfig;
  }

  async migrateConfigMap(
    configs: Record<string, McpServerConfig>,
    persist: (configs: Record<string, McpServerConfig>) => Promise<void> | void
  ): Promise<Record<string, McpServerConfig>> {
    return this.runExclusive(() => this.migrateConfigMapUnlocked(configs, persist));
  }

  private async migrateConfigMapUnlocked(
    configs: Record<string, McpServerConfig>,
    persist: (configs: Record<string, McpServerConfig>) => Promise<void> | void
  ): Promise<Record<string, McpServerConfig>> {
    const staged = Object.fromEntries(
      Object.entries(configs).map(([name, config]) => [name, this.stageLegacyConfig(config)])
    );
    const supersededPendingRefs = Object.entries(configs).flatMap(([name, config]) => {
      const binding = config.credentials;
      const stagedRef = staged[name]?.credentials?.credentialRef;
      return binding?.migration === 'pending' && stagedRef !== binding.credentialRef
        ? [binding.credentialRef]
        : [];
    });
    const pending = Object.values(staged).some(
      (config) => config.credentials?.migration === 'pending'
    );
    if (!pending) return structuredClone(staged);

    await this.vault.assertAvailable();
    if (!isDeepStrictEqual(staged, configs)) await persist(structuredClone(staged));

    const active: Record<string, McpServerConfig> = Object.fromEntries(
      await Promise.all(
        Object.entries(staged).map(
          async ([name, config]) => [name, await this.commitStagedConfig(config)] as const
        )
      )
    );
    await persist(structuredClone(active));
    const activeRefs = new Set(
      Object.values(active).flatMap((config) =>
        config.credentials?.credentialRef ? [config.credentials.credentialRef] : []
      )
    );
    for (const credentialRef of supersededPendingRefs) {
      await this.deleteIfUnreferenced(credentialRef, activeRefs);
    }
    return active;
  }

  async seedMigrationBindings(configs: Iterable<McpServerConfig>): Promise<void> {
    for (const config of configs) {
      const binding = activeBinding(config);
      if (!binding) continue;
      const legacyConfig = await this.materializeConfig(config);
      this.rememberMigrationBinding(migrationFingerprint(legacyConfig), binding.credentialRef);
    }
  }

  async commitStagedConfig(config: McpServerConfig): Promise<McpServerConfig> {
    const binding = config.credentials;
    if (!binding || binding.migration !== 'pending') return structuredClone(config);
    const payload = secretPayload(config);
    if (!payload.env && !payload.headers) {
      throw new Error('MCP static credential migration is missing its recoverable plaintext.');
    }
    const record: McpStaticCredentialRecord = {
      version: 1,
      kind: 'mcp-static',
      credentialRef: binding.credentialRef,
      ...payload,
      updatedAt: this.now(),
    };
    await this.vault.writeStaticCredentials(record);
    const verified = await this.vault.readStaticCredentials(binding.credentialRef);
    if (!verified || !isDeepStrictEqual(verified, record)) {
      throw new Error('MCP static credential migration verification failed.');
    }
    return withCredentials(config, {
      kind: 'mcp-static',
      credentialRef: binding.credentialRef,
    });
  }

  async materializeConfig(config: McpServerConfig): Promise<McpServerConfig> {
    const binding = activeBinding(config);
    if (!binding) {
      if (
        config.credentials?.migration === 'pending' ||
        secretPayload(config).env ||
        secretPayload(config).headers
      ) {
        throw new Error('MCP credentials are not available from secure storage.');
      }
      return structuredClone(config);
    }
    const record = await this.vault.readStaticCredentials(binding.credentialRef);
    if (!record) throw new Error('MCP credentials are unavailable from secure storage.');
    const publicConfig = withoutSecretMaterial(config);
    if (publicConfig.type === 'stdio') {
      if (record.headers)
        throw new Error('MCP credential kind does not match the stdio transport.');
      return { ...publicConfig, ...(record.env ? { env: structuredClone(record.env) } : {}) };
    }
    if (record.env) throw new Error('MCP credential kind does not match the HTTP transport.');
    return {
      ...publicConfig,
      ...(record.headers ? { headers: structuredClone(record.headers) } : {}),
    } as McpServerConfig;
  }

  async prepareMutation(
    next: McpServerConfig,
    current?: McpServerConfig,
    options: { operation?: 'preserve' | 'replace' | 'clear' } = {}
  ): Promise<PreparedMcpCredentialMutation> {
    const payload = secretPayload(next);
    const previous = activeBinding(current);
    if (options.operation === 'clear') {
      return {
        config: withoutSecretMaterial(next),
        ...(previous ? { previousCredentialRef: previous.credentialRef } : {}),
      };
    }
    if (next.type !== 'stdio' && next.auth) {
      return {
        config: withoutSecretMaterial(next),
        ...(previous ? { previousCredentialRef: previous.credentialRef } : {}),
      };
    }
    if (payload.env || payload.headers) {
      const credentialRef = this.createCredentialRef();
      const record: McpStaticCredentialRecord = {
        version: 1,
        kind: 'mcp-static',
        credentialRef,
        ...payload,
        updatedAt: this.now(),
      };
      try {
        await this.vault.writeStaticCredentials(record);
        const verified = await this.vault.readStaticCredentials(credentialRef);
        if (!verified || !isDeepStrictEqual(verified, record)) {
          throw new Error('MCP static credential write verification failed.');
        }
      } catch (error) {
        await this.vault.delete(credentialRef).catch(() => undefined);
        throw error;
      }
      return {
        config: withCredentials(next, { kind: 'mcp-static', credentialRef }),
        createdCredentialRef: credentialRef,
        ...(previous ? { previousCredentialRef: previous.credentialRef } : {}),
      };
    }

    if (previous && isDeepStrictEqual(runtimeIdentity(current!), runtimeIdentity(next))) {
      return {
        config: withCredentials(next, structuredClone(previous)),
      };
    }

    return {
      config: withoutSecretMaterial(next),
      ...(previous ? { previousCredentialRef: previous.credentialRef } : {}),
    };
  }

  async discardPreparedCredential(credentialRef: string | undefined): Promise<void> {
    if (credentialRef) await this.vault.delete(credentialRef);
  }

  async deleteIfUnreferenced(
    credentialRef: string,
    activeReferences: ReadonlySet<string>
  ): Promise<boolean> {
    if (activeReferences.has(credentialRef)) return false;
    for (const referenced of this.additionalReferenceProvider()) {
      if (referenced === credentialRef) return false;
    }
    const record = await this.vault.readStaticCredentials(credentialRef);
    if (!record) return false;
    const deleted = await this.vault.delete(credentialRef);
    if (!deleted) return false;
    for (let index = this.migrationBindings.length - 1; index >= 0; index -= 1) {
      if (this.migrationBindings[index].credentialRef === credentialRef) {
        this.migrationBindings.splice(index, 1);
      }
    }
    return true;
  }

  snapshotEncrypted(credentialRef: string) {
    return this.vault.snapshotEncrypted(credentialRef);
  }

  restoreEncrypted(
    credentialRef: string,
    snapshot: NonNullable<Awaited<ReturnType<OAuthVault['snapshotEncrypted']>>>
  ): Promise<void> {
    return this.vault.restoreEncrypted(credentialRef, snapshot);
  }
}

export const mcpStaticCredentialStore = new McpStaticCredentialStore();
