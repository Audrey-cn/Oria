/** Main-process-only connector declaration contracts. */

export type InternalConnectorOwnerId = string & {
  readonly __owner: unique symbol;
};

export type InternalDeclarationId = string & {
  readonly __declaration: unique symbol;
};

export type DeclarationKind = 'mcp' | 'app' | 'hook';

export type PluginDeclarationSourceKind = 'local' | 'marketplace';
export type PluginInstallationKind = 'local-path' | 'marketplace';

export interface DeclarationProvenance {
  ownerId: InternalConnectorOwnerId;
  pluginId: string;
  installedVersion: string;
  packageDigest: string;
  declarationDigest: string;
  sourceKind: PluginDeclarationSourceKind;
  installationKind: PluginInstallationKind;
  marketplaceSourceId?: string;
  sourceRevision?: string;
}

export interface PackageInventoryEntry {
  path: string;
  kind: 'regular-file';
  executable: boolean;
  byteLength: number;
  byteDigest: string;
}

export interface ApprovedStdioDeclaration {
  kind: 'mcp';
  key: string;
  transport: 'stdio';
  runtime: {
    executable: 'managed-package';
    relativeExecutable: string;
    args: readonly string[];
  };
  requiredComponents: readonly string[];
}

export interface UnsupportedAppDeclaration {
  kind: 'app';
  key: string;
  support: 'unsupported';
}

export interface UnsupportedHookDeclaration {
  kind: 'hook';
  key: string;
  event: 'connector.status.changed';
  scopes: readonly ['connector.status.read', 'ui.notice.write'];
  action: {
    type: 'show-status-notice';
    code: 'connector-ready' | 'connector-degraded';
  };
  support: 'unsupported';
}

export type VerifiedPluginDeclaration =
  ApprovedStdioDeclaration | UnsupportedAppDeclaration | UnsupportedHookDeclaration;

export interface DeclarationInventory {
  schemaVersion: 1;
  provenance: DeclarationProvenance;
  packageEntries: readonly PackageInventoryEntry[];
  declarations: readonly VerifiedPluginDeclaration[];
}

/** Main-process-only verified owner material. It must never cross connector IPC. */
export interface ConnectorOwner {
  ownerId: InternalConnectorOwnerId;
  pluginId: string;
  packageRoot: string;
  packageDigest: string;
  declarationDigest: string;
  enabled: boolean;
  inventory: DeclarationInventory;
}
