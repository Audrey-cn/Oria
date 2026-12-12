import path from 'node:path';

/**
 * Strip Windows Win32 extended-length path prefixes (`\\?\` and `\\?\UNC\`)
 * so paths returned by `fs.realpathSync` or junctions compare cleanly against
 * normal resolved paths.
 */
export function stripWindowsExtendedPrefix(filePath: string): string {
  if (filePath.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${filePath.slice('\\\\?\\UNC\\'.length)}`;
  }
  if (filePath.startsWith('\\\\?\\')) {
    return filePath.slice('\\\\?\\'.length);
  }
  return filePath;
}

/**
 * Normalize a filesystem path into a canonical comparison key for the target
 * platform. On Windows (`win32`), drive letters and path segments are folded
 * case-insensitively and slashes are normalized to backslashes; on POSIX
 * (`darwin`/`linux`), exact case is preserved.
 */
export function normalizePathForComparison(
  filePath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const cleaned = stripWindowsExtendedPrefix(filePath);
  if (platform === 'win32') {
    const normalized = path.win32.normalize(cleaned);
    const trimmed = normalized.replace(/[\\/]+$/u, (match, offset: number) => {
      if (offset === 0) return match;
      if (offset === 2 && normalized[1] === ':') return match;
      return '';
    });
    return trimmed.toLowerCase();
  }
  const normalized = path.posix.normalize(cleaned);
  return normalized.length > 1 ? normalized.replace(/\/+$/u, '') : normalized;
}

/**
 * Compare two filesystem paths for location equality using platform-native
 * casing and separator semantics.
 */
export function pathsReferToSameLocation(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return normalizePathForComparison(left, platform) === normalizePathForComparison(right, platform);
}

/**
 * Check whether `targetPath` is equal to or strictly inside `rootPath` using
 * platform-native casing and separator semantics.
 */
export function isPathWithinRoot(
  rootPath: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const normalizedRoot = normalizePathForComparison(rootPath, platform);
  const normalizedTarget = normalizePathForComparison(targetPath, platform);
  if (normalizedTarget === normalizedRoot) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const rootPrefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedTarget.startsWith(rootPrefix);
}
