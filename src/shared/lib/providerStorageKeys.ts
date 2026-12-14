/**
 * Model-provider localStorage keys. Canonical `oria-*` keys are written; legacy
 * `new-cc-*` keys are read once, migrated in place, then removed.
 */

export const PROVIDER_IDS_STORAGE_KEY = 'oria-provider-ids';
export const LEGACY_PROVIDER_IDS_STORAGE_KEY = 'new-cc-provider-ids';

export const providerConfigStorageKey = (providerId: string) => `oria-provider-${providerId}`;
export const legacyProviderConfigStorageKey = (providerId: string) =>
  `new-cc-provider-${providerId}`;
export const providerHealthStorageKey = (providerId: string) =>
  `oria-provider-health-${providerId}`;
export const legacyProviderHealthStorageKey = (providerId: string) =>
  `new-cc-provider-health-${providerId}`;

/** Reads a value at `canonicalKey`, migrating a legacy value into it on first read. */
export function readMigratedValue(canonicalKey: string, legacyKey: string): string | null {
  try {
    const current = localStorage.getItem(canonicalKey);
    if (current !== null) return current;
    const legacy = localStorage.getItem(legacyKey);
    if (legacy === null) return null;
    try {
      localStorage.setItem(canonicalKey, legacy);
      localStorage.removeItem(legacyKey);
    } catch {
      /* keep legacy readable when storage quota or write fails */
    }
    return legacy;
  } catch {
    return null;
  }
}

export function readStoredProviderIds(): string[] {
  const raw = readMigratedValue(PROVIDER_IDS_STORAGE_KEY, LEGACY_PROVIDER_IDS_STORAGE_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function writeStoredProviderIds(ids: string[]): void {
  try {
    localStorage.setItem(PROVIDER_IDS_STORAGE_KEY, JSON.stringify(ids));
    localStorage.removeItem(LEGACY_PROVIDER_IDS_STORAGE_KEY);
  } catch {
    /* storage unavailable — non-fatal */
  }
}

export function readStoredProviderConfig<T = Record<string, unknown>>(
  providerId: string
): T | null {
  const raw = readMigratedValue(
    providerConfigStorageKey(providerId),
    legacyProviderConfigStorageKey(providerId)
  );
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeStoredProviderConfig(providerId: string, value: unknown): void {
  try {
    localStorage.setItem(providerConfigStorageKey(providerId), JSON.stringify(value));
    localStorage.removeItem(legacyProviderConfigStorageKey(providerId));
  } catch {
    /* storage unavailable — non-fatal */
  }
}

export function removeStoredProviderConfig(providerId: string): void {
  try {
    localStorage.removeItem(providerConfigStorageKey(providerId));
    localStorage.removeItem(legacyProviderConfigStorageKey(providerId));
  } catch {
    /* ignore */
  }
}
