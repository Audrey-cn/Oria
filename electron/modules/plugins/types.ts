export type PluginSource = 'bundled-reference' | 'local';
export type PluginStatus = 'available' | 'missing' | 'disabled';
export type PluginCapability = 'Interactive' | 'Read' | 'Write';
export type PluginCategory =
  | 'browser'
  | 'editor'
  | 'terminal'
  | 'code-quality'
  | 'data'
  | 'automation'
  | 'communication'
  | 'productivity';

export interface DefaultPromptItem {
  title: string;
  description: string;
}

export interface PluginPolicy {
  installation: 'AVAILABLE' | 'ON_REQUEST' | 'NOT_AVAILABLE';
  authentication: 'NONE' | 'ON_INSTALL' | 'ON_USE';
}

export interface SkillDefinition {
  name: string;
  description: string;
  directory: string;
}

export interface PluginToolContract {
  name: string;
  description?: string;
  inputSchema?: import('@oria/agent-core').JsonSchema;
}

export interface PluginManifest {
  name?: string;
  version?: string;
  displayName?: string;
  shortDescription?: string;
  longDescription?: string;
  capabilities: PluginCapability[];
  category?: PluginCategory;
  brandColor?: string;
  defaultPrompt: DefaultPromptItem[];
  permissions: string[];
  tools: string[];
  toolContracts: PluginToolContract[];
  skills: SkillDefinition[];
  commands: string[];
}

export interface PluginItem {
  id: string;
  name: string;
  description: string;
  source: PluginSource;
  enabled: boolean;
  status: PluginStatus;
  path?: string;
  version?: string;
  marketplaceSourceId?: string;
  updatedAt: string;
  policy?: PluginPolicy;
  manifest?: PluginManifest;
  manifestError?: string;
}

export interface RendererPluginError {
  code: 'manifest_unavailable' | 'marketplace_unavailable';
  message: string;
}

export interface RendererSkillDefinition {
  name: string;
  description: string;
}

export interface RendererPluginManifest {
  name?: string;
  version?: string;
  displayName?: string;
  shortDescription?: string;
  longDescription?: string;
  capabilities: PluginCapability[];
  category?: PluginCategory;
  brandColor?: string;
  defaultPrompt: DefaultPromptItem[];
  permissions: string[];
  tools: string[];
  skills: RendererSkillDefinition[];
}

/** Explicit cross-IPC allowlist. Internal persisted records must never implement this by spreading. */
export interface RendererPluginItem {
  id: string;
  name: string;
  description: string;
  source: PluginSource;
  enabled: boolean;
  status: PluginStatus;
  path?: string;
  version?: string;
  marketplaceSourceId?: string;
  updatedAt: string;
  policy?: PluginPolicy;
  manifest?: RendererPluginManifest;
  error?: RendererPluginError;
}

export interface RendererPluginDetails extends RendererPluginItem {
  tools: string[];
  skills: RendererSkillDefinition[];
  executionStats: { totalCalls: number; lastCalledAt?: string };
}

export interface PersistedVerifiedPluginRecordV2 {
  schemaVersion: 2;
  integrity: 'verified';
  plugin: PluginItem;
  provenance: import('../connectors/types').DeclarationProvenance;
  inventory: import('../connectors/types').DeclarationInventory;
}

export interface PersistedUnverifiedPluginRecordV2 {
  schemaVersion: 2;
  integrity: 'unverified';
  plugin: PluginItem;
  inventory: {
    schemaVersion: 1;
    packageEntries: readonly [];
    declarations: readonly [];
  };
}

export type PersistedPluginRecordV2 =
  PersistedVerifiedPluginRecordV2 | PersistedUnverifiedPluginRecordV2;

export interface MainPluginRegistry {
  plugins: PluginItem[];
  persistedRecords: PersistedPluginRecordV2[];
  marketplaceSources?: MarketplaceSource[];
  needsMigration?: boolean;
}

export interface MarketplaceSource {
  id: string;
  name: string;
  source: string;
  kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
  refName?: string;
  sparsePaths?: string;
  localPath?: string;
  pluginCount: number;
  canUpgrade: boolean;
  canRemove: boolean;
  addedAt?: string;
  lastRefreshAt?: string;
  lastCommit?: string;
  remoteCommit?: string;
  error?: string;
}

export interface RendererMarketplaceSource {
  id: string;
  name: string;
  kind?: MarketplaceSource['kind'];
  pluginCount: number;
  canUpgrade: boolean;
  canRemove: boolean;
  addedAt?: string;
  lastRefreshAt?: string;
  error?: RendererPluginError;
}

export type RendererMarketplaceUnsupportedCapability =
  | 'agents'
  | 'apps'
  | 'browserExtensions'
  | 'commands'
  | 'hooks'
  | 'mcpServers'
  | 'manifest'
  | 'unknown';

export interface RendererMarketplacePluginEntry {
  id: string;
  name: string;
  description: string;
  category: PluginCategory;
  version: string;
  author: string;
  installation: 'AVAILABLE' | 'ON_REQUEST' | 'NOT_AVAILABLE';
  authentication: 'NONE' | 'ON_INSTALL' | 'ON_USE';
  installed: boolean;
  downloads: number;
  rating: number;
  tags: string[];
  sourceId?: string;
  sourceName?: string;
  tools?: string[];
  skills?: string[];
  compatibility: PluginCompatibility;
  unsupportedCapabilities?: RendererMarketplaceUnsupportedCapability[];
}

export interface PluginIpcFailure {
  ok: false;
  code: 'plugin_access_denied' | 'plugin_operation_failed';
  error: 'Main window access required.' | 'Plugin operation failed.';
}

export type PluginCompatibility = 'supported' | 'needs-adapter';

export interface PluginRegistry {
  builtinPlugins?: import('./builtin-plugins').BuiltinPluginInfo[];
  plugins: RendererPluginItem[];
  marketplaceSources?: RendererMarketplaceSource[];
}

export interface AddLocalPluginRequest {
  id: string;
  name: string;
  description?: string;
  path?: string;
}

export interface InstallLocalPluginPackageRequest {
  path: string;
}

export interface AddMarketplaceSourceRequest {
  source: string;
  refName?: string;
  sparsePaths?: string;
}
