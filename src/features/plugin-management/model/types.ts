export interface PluginItem {
  id: string;
  name: string;
  description: string;
  source: 'bundled-reference' | 'local';
  enabled: boolean;
  status: 'available' | 'missing' | 'disabled';
  path?: string;
  version?: string;
  marketplaceSourceId?: string;
  updatedAt: string;
  manifest?: {
    name?: string;
    version?: string;
    permissions: string[];
    tools: string[];
    skills: { name: string; description: string }[];
  };
  error?: { code: 'manifest_unavailable'; message: string };
}

export interface PluginCapability {
  id: string;
  name: string;
  kind: 'tool' | 'skill' | 'command';
  source: 'core' | 'plugin';
  enabled: boolean;
  permissions: string[];
  pluginId?: string;
  pluginName?: string;
  manifestVersion?: string;
}

export interface PluginFormState {
  id: string;
  name: string;
  description: string;
  path: string;
}

export type PluginCategory =
  | 'browser'
  | 'editor'
  | 'terminal'
  | 'code-quality'
  | 'data'
  | 'automation'
  | 'communication'
  | 'productivity';

export interface MarketplacePlugin {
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
  compatibility?: 'supported' | 'needs-adapter';
  unsupportedCapabilities?: Array<
    | 'agents'
    | 'apps'
    | 'browserExtensions'
    | 'commands'
    | 'hooks'
    | 'mcpServers'
    | 'manifest'
    | 'unknown'
  >;
}

export type SkillMarketplaceItem = Awaited<
  ReturnType<NonNullable<NonNullable<Window['electronAPI']['skill']>['listMarketplace']>>
>['skills'][number];

export interface MarketplaceSource {
  id: string;
  name: string;
  kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
  pluginCount: number;
  canUpgrade: boolean;
  canRemove: boolean;
  addedAt?: string;
  lastRefreshAt?: string;
  error?: { code: 'marketplace_unavailable'; message: string };
}

// getPluginDetails（plugins:get-details）返回形状；此前渲染层零消费，
// 详情分区批（登记册 R6-1）开始消费。
export interface PluginDetailsInfo {
  id: string;
  name: string;
  description: string;
  source: 'bundled-reference' | 'local';
  enabled: boolean;
  status: 'available' | 'missing' | 'disabled';
  path?: string;
  version?: string;
  updatedAt: string;
  manifest?: {
    name?: string;
    version?: string;
    permissions: string[];
    tools: string[];
    skills: Array<{ name: string; description: string }>;
  };
  error?: { code: 'manifest_unavailable'; message: string };
  tools: string[];
  skills: Array<{ name: string; description: string }>;
  executionStats: { totalCalls: number; lastCalledAt?: string };
}

export interface AddMarketplaceSourceRequest {
  source: string;
  refName?: string;
  sparsePaths?: string;
}

export interface InstallLocalPluginPackageRequest {
  path: string;
}

export interface BuiltinPluginInfo {
  id: string;
  name: string;
  description: string;
  kind: 'tool-group' | 'skills-package' | 'local-bundle' | 'external-mcp';
  enabled: boolean;
  status: 'available' | 'not-installed';
  installed: boolean;
  installable: boolean;
  canUninstall: boolean;
  installationSource: 'builtin' | 'bundled' | 'verified-release' | 'system' | 'git';
  version?: string;
  repository?: string;
  homepage?: string;
  canUpdate: boolean;
  approvedVersion?: string;
  releaseChannel?: 'stable' | 'prerelease';
  updateAvailable?: boolean;
  canRepair?: boolean;
  canRepairIntegration?: boolean;
  canInstallManaged?: boolean;
  updatePolicy?: 'application';
  path?: string;
  skills?: Array<{ name: string; description: string; directory: string }>;
  runtimeHealth?: {
    status: 'missing' | 'available' | 'connecting' | 'ready' | 'degraded' | 'external' | 'error';
    toolCount: number;
    permissionStatus?: 'ready' | 'required' | 'unknown' | 'not-applicable';
    accessibility?: boolean;
    screenRecording?: boolean;
    message?: string;
  };
}
