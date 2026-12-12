import type { ConnectorAccountRecord } from './account-store';

const SAFE_ID = /^[a-z0-9][a-z0-9.-]{0,127}$/;
const SCOPE_ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/;

export interface TrustedProviderDefinition {
  readonly providerKey: string;
  readonly resource: string;
  readonly issuer: string;
  readonly requiredScopes: readonly string[];
}

export type ProviderBindingValidation =
  | Readonly<{ valid: true; accountState: 'authorized' }>
  | Readonly<{ valid: false; accountState: 'required' | 'expired' }>;

/** Main-process-only host adapter. Plugin declarations cannot construct or override this object. */
export interface ConnectorProviderAdapter {
  readonly definition: TrustedProviderDefinition;
  validateBinding(account: ConnectorAccountRecord): ProviderBindingValidation;
}

function canonicalHttpsUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('Trusted provider URL is invalid.');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !url.hostname
  ) {
    throw new TypeError('Trusted provider URL is invalid.');
  }
  return url.toString();
}

function normalizeDefinition(input: TrustedProviderDefinition): TrustedProviderDefinition {
  if (!SAFE_ID.test(input.providerKey)) throw new TypeError('Trusted provider key is invalid.');
  if (
    !Array.isArray(input.requiredScopes) ||
    input.requiredScopes.length === 0 ||
    input.requiredScopes.length > 64 ||
    input.requiredScopes.some((scope) => typeof scope !== 'string' || !SCOPE_ID.test(scope))
  ) {
    throw new TypeError('Trusted provider scopes are invalid.');
  }
  return Object.freeze({
    providerKey: input.providerKey,
    resource: canonicalHttpsUrl(input.resource),
    issuer: canonicalHttpsUrl(input.issuer),
    requiredScopes: Object.freeze([...new Set(input.requiredScopes)].sort()),
  });
}

/**
 * Build the smallest fixed provider validator. The definition is trusted host input;
 * no manifest field participates in account validation.
 */
export function createFixedProviderAdapter(
  input: TrustedProviderDefinition
): ConnectorProviderAdapter {
  const definition = normalizeDefinition(input);
  return Object.freeze({
    definition,
    validateBinding(account: ConnectorAccountRecord): ProviderBindingValidation {
      const granted = new Set(account.grantedScopes);
      if (
        account.providerKey !== definition.providerKey ||
        account.resource !== definition.resource ||
        account.issuer !== definition.issuer ||
        definition.requiredScopes.some((scope) => !granted.has(scope))
      ) {
        return { valid: false, accountState: 'required' };
      }
      if (account.state === 'expired') return { valid: false, accountState: 'expired' };
      if (account.state !== 'authorized') return { valid: false, accountState: 'required' };
      return { valid: true, accountState: 'authorized' };
    },
  });
}
