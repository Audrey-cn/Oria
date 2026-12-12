function isCanonicalUncPath(value: string): boolean {
  return /^\/\/[^/]+\/[^/]+(?:\/|$)/.test(value);
}

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || isCanonicalUncPath(value);
}

/**
 * Normalizes a workspace path lexically, without consulting the filesystem.
 * POSIX path case is deliberately preserved; only Windows drive letters are normalized.
 * A forward-slash UNC path requires exactly two leading separators plus an authority and share;
 * shorter or longer POSIX separator runs retain POSIX semantics.
 */
export function canonicalWorkspaceRoot(value: string): string {
  const windows = isWindowsPath(value);
  const normalized = windows ? value.replace(/\\/g, '/') : value;
  const drive = windows && /^[A-Za-z]:/.test(normalized) ? `${normalized[0]!.toUpperCase()}:` : '';
  const unc = windows && normalized.startsWith('//');
  const withoutPrefix = drive ? normalized.slice(2) : unc ? normalized.slice(2) : normalized;
  const absolute = unc || withoutPrefix.startsWith('/');
  const popFloor = unc ? 2 : 0;
  const parts: string[] = [];

  for (const part of withoutPrefix.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length > popFloor && parts[parts.length - 1] !== '..') parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }

  const prefix = drive ? `${drive}${absolute ? '/' : ''}` : unc ? '//' : absolute ? '/' : '';
  const root = `${prefix}${parts.join('/')}`;
  return root || (unc ? '//' : absolute ? '/' : drive ? `${drive}/` : '.');
}
