export type SecretVaultScope = 'session' | 'project' | 'global';

export interface SecretVaultEntrySummary {
  envVar: string;
  maskedHint: string;
  scope: SecretVaultScope;
  projectPath?: string | null;
  trustedBots: string[];
  autoTrustAllBots: boolean;
  updatedAt: string;
}

export interface SecretVaultContext {
  profile?: string | null;
  projectPath?: string | null;
}

export interface SecretVaultLookup extends SecretVaultContext {
  envVar: string;
}

export interface SecretVaultStore extends SecretVaultLookup {
  value: string;
  scope: SecretVaultScope;
  autoTrustAllBots?: boolean;
}

export interface SecretVaultTarget {
  expectedUpdatedAt?: string;
  envVar: string;
  scope?: SecretVaultScope;
  projectPath?: string | null;
}

export interface SecretVaultAuthorize extends SecretVaultTarget {
  profile: string | null;
  autoTrustAllBots?: boolean;
}

export interface SecretVaultLookupResult {
  found: boolean;
  summary: SecretVaultEntrySummary | null;
  alreadyAuthorized: boolean;
}

export interface SecretVaultApi {
  lookupSecret(input: SecretVaultLookup): Promise<SecretVaultLookupResult>;
  storeSecret(input: SecretVaultStore): Promise<SecretVaultEntrySummary>;
  authorizeBot(input: SecretVaultAuthorize): Promise<SecretVaultEntrySummary>;
  revokeSecret(input: SecretVaultTarget): Promise<void>;
  listSecrets(): Promise<SecretVaultEntrySummary[]>;
}

export function vaultMaskedHint(value: string): string {
  const characters = Array.from(value);
  return characters.length >= 8 ? `••••${characters.slice(-4).join('')}` : '••••••••';
}

export function assertVaultReceiptCurrent(
  summary: SecretVaultEntrySummary,
  target: SecretVaultTarget
): void {
  if (target.expectedUpdatedAt !== undefined && target.expectedUpdatedAt !== summary.updatedAt) {
    throw new Error('Vault entry has changed. Refresh before continuing.');
  }
}
