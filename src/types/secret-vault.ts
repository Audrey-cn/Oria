import type { SecretVaultApi } from '../../electron/shared/secret-vault';

export type {
  SecretVaultApi,
  SecretVaultAuthorize,
  SecretVaultContext,
  SecretVaultEntrySummary,
  SecretVaultLookup,
  SecretVaultLookupResult,
  SecretVaultScope,
  SecretVaultStore,
  SecretVaultTarget,
} from '../../electron/shared/secret-vault';

declare global {
  interface ElectronAPI {
    vault: SecretVaultApi;
  }
}
