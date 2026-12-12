import type {
  ConnectorSnapshotRow,
  MarketplacePlugin,
  PluginItem,
} from '../../../../features/plugin-management';
import type { BrandIconKey } from '../../../../shared/ui/BrandServiceIcons';

export type CodexPluginSource =
  { kind: 'installed'; plugin: PluginItem } | { kind: 'marketplace'; plugin: MarketplacePlugin };

export type CodexPluginIconTone = 'blue' | 'green' | 'purple' | 'orange' | 'gray';
export type CodexPluginIconBrand =
  | BrandIconKey
  | 'computer-use'
  | 'vscode'
  | 'terminal'
  | 'database'
  | 'docker'
  | 'csv'
  | 'testing'
  | 'latex';

export interface CodexPluginIconView {
  kind: 'known-app' | 'connector' | 'plugin';
  label: string;
  initials: string;
  tone: CodexPluginIconTone;
  brand?: CodexPluginIconBrand;
}

export interface CodexPluginRuntimeHealth {
  status: 'missing' | 'available' | 'connecting' | 'ready' | 'degraded' | 'external' | 'error';
  toolCount: number;
  permissionStatus?: 'ready' | 'required' | 'unknown' | 'not-applicable';
  accessibility?: boolean;
  screenRecording?: boolean;
  message?: string;
}

export type PluginCatalogState =
  | 'listing'
  | 'installed'
  | 'connecting'
  | 'connected'
  | 'ready'
  | 'external'
  | 'disabled'
  | 'offline'
  | 'needs-setup';

export interface CodexPluginCardView {
  id: string;
  title: string;
  icon: CodexPluginIconView;
  description: string;
  developer: string;
  category: string;
  statusLabel: string;
  primaryAction: 'Try in chat' | 'Install' | 'Update' | 'Enable' | 'Disable' | 'Needs adapter';
  menuActions: string[];
  installed: boolean;
  enabled: boolean;
  catalogState: PluginCatalogState;
  updateAvailable?: boolean;
  repairAvailable?: boolean;
  repairIntegrationAvailable?: boolean;
  managedInstallAvailable?: boolean;
  updatePolicy?: 'application';
  approvedVersion?: string;
  releaseChannel?: 'stable' | 'prerelease';
  runtimeHealth?: CodexPluginRuntimeHealth;
}

export type CodexPluginHeroSlideView =
  | { kind: 'create-plugin'; id: 'create-plugin' }
  | { kind: 'plugin'; id: string; plugin: CodexPluginCardView };

export interface CodexPluginDetailSection {
  title: 'Description' | 'Information' | 'Includes' | 'Setup';
}

export interface CodexPluginDetailView {
  id: string;
  title: string;
  icon: CodexPluginIconView;
  description: string;
  developer: string;
  installed: boolean;
  enabled: boolean;
  primaryAction: 'Install' | 'Try in chat' | 'Enable' | 'Needs adapter';
  unavailableCapabilities?: string[];
  menuActions: string[];
  sections: CodexPluginDetailSection[];
  information: Array<{ label: string; value: string }>;
  includes: Array<{ label: string; value: string }>;
  includeGroups: Array<{
    title: 'Skills' | 'Tools' | 'Commands' | 'Apps' | 'Browser extensions' | 'MCP servers';
    items: string[];
  }>;
  includeItems: CodexPluginIncludeItemView[];
}

export interface CodexPluginIncludeItemView {
  id: string;
  pluginId: string;
  kind: 'app' | 'mcp' | 'skill' | 'tool' | 'command' | 'browser-extension';
  title: string;
  icon: CodexPluginIconView;
  description: string;
  statusLabel: 'Ready' | 'Enabled' | 'Disabled' | 'Not installed' | 'Included';
  actionLabel: 'Open' | 'Install' | 'Enable' | 'Included';
  row?: CodexMarketplaceRow;
}

export interface CodexMarketplaceRow {
  id: string;
  pluginId: string;
  kind: 'plugin' | 'skill';
  title: string;
  icon: CodexPluginIconView;
  description: string;
  developer: string;
  category: string;
  installed: boolean;
  enabled: boolean;
  actionLabel: 'Install' | 'Remove' | 'Upgrade' | 'Open';
}

export type CodexSkillManageRow = CodexMarketplaceRow & { kind: 'skill' };

export function isCodexSkillManageRow(row: unknown): row is CodexSkillManageRow {
  return (
    typeof row === 'object' &&
    row !== null &&
    'kind' in row &&
    row.kind === 'skill' &&
    (!('source' in row) || row.source !== 'connector-snapshot')
  );
}

export interface CodexConnectorManageRow extends ConnectorSnapshotRow {
  kind: 'app' | 'mcp';
  title: string;
  icon: CodexPluginIconView;
  description: string;
  developer: string;
  category: string;
}

export type CodexManageRow = CodexMarketplaceRow | CodexConnectorManageRow;

export function isCodexConnectorManageRow(row: CodexManageRow): row is CodexConnectorManageRow {
  return 'source' in row && row.source === 'connector-snapshot';
}

export interface CodexManageItemDetailView {
  id: string;
  pluginId: string;
  kind: 'app' | 'mcp' | 'skill';
  title: string;
  icon: CodexPluginIconView;
  description: string;
  developer: string;
  category: string;
  parentPluginName: string;
  installed: boolean;
  enabled: boolean;
  statusLabel: 'Enabled' | 'Ready' | 'Disabled' | 'Not installed';
  statusTone: 'ready' | 'available' | 'disabled' | 'required';
  primaryAction: 'Open' | 'Install' | 'Enable';
  menuActions: Array<
    'Open parent plugin' | 'Install' | 'Copy link' | 'Enable' | 'Disable' | 'Uninstall'
  >;
  information: Array<{ label: string; value: string }>;
  includes: Array<{ label: string; value: string }>;
  setupItems: string[];
}

export interface CodexMarketplaceFilterOption {
  id: string;
  label: string;
  count: number;
}

export interface CodexBrowseFilterOption {
  id: string;
  label: string;
  count?: number;
}

export interface CodexPluginInstallDialogView {
  id: string;
  title: string;
  pluginName: string;
  developerLine: string;
  primaryAction: 'Install' | 'Finish setup';
  sections: Array<{
    title: 'About' | 'Capabilities' | 'Includes' | 'Required apps and extensions';
    items: string[];
  }>;
  requiredConnections: Array<{
    id: string;
    label: string;
    actionLabel: 'Connect' | 'Open';
    status: 'required' | 'ready';
    kind: 'app' | 'browser-extension' | 'connector';
  }>;
  personalizationToggle: { label: string; defaultEnabled: boolean } | null;
}

export interface CodexAddMarketplaceDialogView {
  title: 'Add marketplace';
  subtitle: 'Add a plugin marketplace from a GitHub repo, Git URL, or local folder';
  fields: Array<{
    id: 'source' | 'refName' | 'sparsePaths';
    label: 'Source' | 'Git ref' | 'Sparse paths';
    placeholder: string;
    required: boolean;
    multiline: boolean;
  }>;
  cancelLabel: 'Cancel';
  submitLabel: 'Add marketplace';
  sourceRequiredMessage: 'Enter a marketplace source';
}

export type CodexPluginManageTabId = 'plugins' | 'apps' | 'mcps' | 'marketplace';
export type CodexCreationKind = 'plugin' | 'skill';

export interface CodexPluginManageTab {
  id: CodexPluginManageTabId;
  label: string;
  count: number;
}

export interface CodexSkillEntryView {
  id: string;
  name: string;
  description?: string;
  filePath: string;
  enabled: boolean;
  tags: string[];
}

export interface CodexSkillGroupView {
  id: 'installed' | 'recommended';
  title: 'Installed' | 'Recommended';
  skills: CodexSkillEntryView[];
}
