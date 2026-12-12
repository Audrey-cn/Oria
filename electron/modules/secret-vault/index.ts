import type { SecretVaultContext } from '../../shared/secret-vault';
import { createSecretVaultService, type SecretVaultService } from './service';

export {
  createSecretVaultService,
  type SecretVaultService,
  type SecretVaultDependencies,
  type SecretVaultCrypto,
} from './service';

let service: SecretVaultService | undefined;

export function getSecretVaultService(): SecretVaultService {
  return (service ??= createSecretVaultService());
}

export function resolveAuthorizedSecretsForExecution(
  context: SecretVaultContext
): Record<string, string> {
  return getSecretVaultService().resolveAuthorizedSecretsForExecution(context);
}

export function redactVaultSecrets(text: string): string {
  return getSecretVaultService().redactVaultSecrets(text);
}
