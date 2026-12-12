export interface VaultOutputRedactor {
  redactVaultSecrets(text: string): string;
  withOutputRedactor?<T>(scan: (mask: (text: string) => string) => T): T;
}

/** Tool payloads can contain JSON encoded inside another frame (including quoted credentials). */
export function redactVaultOutput(value: unknown, vault: VaultOutputRedactor): unknown {
  const scan = (mask: (text: string) => string) => {
    function visit(item: unknown, depth: number): unknown {
      if (depth > 64) return '[REDACTED]';
      if (typeof item === 'string') {
        const masked = mask(item);
        if (masked !== item || !item.includes('\\') || !/^\s*[[{"]/.test(item)) return masked;
        let decoded: unknown;
        try {
          decoded = JSON.parse(item);
        } catch {
          return masked;
        }
        const safe = visit(decoded, depth + 1);
        return JSON.stringify(safe) === JSON.stringify(decoded) ? masked : JSON.stringify(safe);
      }
      if (typeof item === 'number') {
        const masked = mask(String(item));
        return masked === String(item) ? item : masked;
      }
      if (Array.isArray(item)) return item.map((part) => visit(part, depth + 1));
      if (item && typeof item === 'object') {
        return Object.fromEntries(
          Object.entries(item).map(([key, part]) => [mask(key), visit(part, depth + 1)])
        );
      }
      return item;
    }
    return visit(value, 0);
  };
  try {
    return vault.withOutputRedactor
      ? vault.withOutputRedactor(scan)
      : scan((text) => vault.redactVaultSecrets(text));
  } catch {
    return '[REDACTED]';
  }
}
