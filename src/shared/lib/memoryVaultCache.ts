import type { MemoryVaultApi, VaultListing } from '../../types/electron-api-features';

const TTL_MS = 15_000;

let cached:
  { vault: MemoryVaultApi; promise: Promise<VaultListing>; expiresAt: number } | undefined;

export function getCachedMemoryVaultList(): Promise<VaultListing | undefined> {
  const vault = typeof window === 'undefined' ? undefined : window.electronAPI?.memoryVault;
  if (!vault?.list) return Promise.resolve(undefined);

  if (cached?.vault === vault && Date.now() < cached.expiresAt) return cached.promise;

  const promise = Promise.resolve()
    .then(() => vault.list())
    .then(
      (listing) => {
        if (cached?.promise === promise) cached.expiresAt = Date.now() + TTL_MS;
        return listing;
      },
      (error: unknown) => {
        if (cached?.promise === promise) invalidateMemoryVaultListCache();
        throw error;
      }
    );
  cached = { vault, promise, expiresAt: Infinity };
  return promise;
}

export function invalidateMemoryVaultListCache() {
  cached = undefined;
}
