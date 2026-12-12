type StorageItems = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readMigratedStorageItem(
  oriaKey: string,
  legacyKey: string,
  storage: Pick<StorageItems, 'getItem' | 'setItem'> = localStorage
): string | null {
  const current = storage.getItem(oriaKey);
  if (current !== null) return current;

  const legacy = storage.getItem(legacyKey);
  if (legacy !== null) {
    try {
      storage.setItem(oriaKey, legacy);
    } catch {
      // A failed copy (for example, quota exhaustion) must not hide the preference.
    }
  }
  return legacy;
}

export function writeMigratedStorageItem(
  oriaKey: string,
  value: string,
  legacyKey?: string,
  storage: Pick<StorageItems, 'setItem' | 'removeItem'> = localStorage
): void {
  storage.setItem(oriaKey, value);
  if (legacyKey !== undefined && legacyKey !== oriaKey) storage.removeItem(legacyKey);
}
