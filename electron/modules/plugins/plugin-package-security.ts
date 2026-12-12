import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { open as openZip } from 'yauzl';

/** Conservative limits for third-party plugin packages installed by Oria. */
export const PLUGIN_PACKAGE_LIMITS = Object.freeze({
  maxArchiveBytes: 128 * 1024 * 1024,
  maxEntries: 5_000,
  maxExpandedBytes: 256 * 1024 * 1024,
  maxExpandedFileBytes: 64 * 1024 * 1024,
});

export interface PluginArchiveEntry {
  fileName: string;
  uncompressedSize: number;
  compressedSize: number;
  externalFileAttributes: number;
  versionMadeBy: number;
  generalPurposeBitFlag: number;
}

export interface PluginPackageValidationState {
  entryCount: number;
  expandedBytes: number;
}

export class PluginPackageSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginPackageSecurityError';
  }
}

export interface ManagedPluginStorageRoot {
  logicalPath: string;
  canonicalPath: string;
  device: number;
  inode: number;
}

interface ManagedPluginStoragePathOptions {
  allowMissing?: boolean;
  allowLeafSymbolicLink?: boolean;
  requireDirectory?: boolean;
}

function errno(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

function lstatIfPresent(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw error;
  }
}

function assertOwnedRealDirectory(path: string, stat: Stats): void {
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage must be a real directory, not a link or special file: ${path}`
    );
  }
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage is not owned by the current user: ${path}`
    );
  }
}

/**
 * Establish a stable identity for a Oria-owned plugin storage root. The root
 * itself must be a real, current-user-owned directory; parent OS aliases are
 * tolerated only when the root resolves to the same direct child canonically.
 */
export function prepareManagedPluginStorageRoot(rootPath: string): ManagedPluginStorageRoot {
  const logicalPath = resolve(rootPath);
  const parentPath = dirname(logicalPath);
  const parentStat = lstatIfPresent(parentPath);
  if (!parentStat || !parentStat.isDirectory()) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage parent must be an existing directory: ${parentPath}`
    );
  }

  let rootStat = lstatIfPresent(logicalPath);
  if (!rootStat) {
    try {
      mkdirSync(logicalPath, { mode: 0o700, recursive: false });
    } catch (error) {
      if (errno(error) !== 'EEXIST') throw error;
    }
    rootStat = lstatSync(logicalPath);
  }
  assertOwnedRealDirectory(logicalPath, rootStat);

  const canonicalParent = realpathSync(parentPath);
  const canonicalPath = realpathSync(logicalPath);
  if (resolve(canonicalPath) !== resolve(canonicalParent, basename(logicalPath))) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage escapes its canonical parent: ${logicalPath}`
    );
  }

  return {
    logicalPath,
    canonicalPath,
    device: rootStat.dev,
    inode: rootStat.ino,
  };
}

/** Revalidate that a captured managed root is still the same directory. */
export function assertManagedPluginStorageRoot(root: ManagedPluginStorageRoot): Stats {
  const stat = lstatSync(root.logicalPath);
  assertOwnedRealDirectory(root.logicalPath, stat);
  if (stat.dev !== root.device || stat.ino !== root.inode) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage changed during the operation: ${root.logicalPath}`
    );
  }
  if (resolve(realpathSync(root.logicalPath)) !== resolve(root.canonicalPath)) {
    throw new PluginPackageSecurityError(
      `Managed plugin storage changed its canonical location: ${root.logicalPath}`
    );
  }
  return stat;
}

/**
 * Validate a managed entry lexically and canonically. Every existing parent
 * below the captured root must remain a real, current-user-owned directory.
 * A leaf link is allowed only for rename/unlink operations, which never follow
 * the link target.
 */
export function assertManagedPluginStoragePath(
  root: ManagedPluginStorageRoot,
  candidatePath: string,
  options: ManagedPluginStoragePathOptions = {}
): Stats | null {
  assertManagedPluginStorageRoot(root);
  const candidate = resolve(candidatePath);
  const pathFromRoot = relative(root.logicalPath, candidate);
  if (
    !pathFromRoot ||
    pathFromRoot === '..' ||
    pathFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new PluginPackageSecurityError(
      `Managed plugin path escapes its storage root: ${candidatePath}`
    );
  }

  const segments = pathFromRoot.split(sep).filter(Boolean);
  let current = root.logicalPath;
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]);
    const isLeaf = index === segments.length - 1;
    const stat = lstatIfPresent(current);
    if (!stat) {
      if (!isLeaf || !options.allowMissing) {
        throw new PluginPackageSecurityError(`Managed plugin path is missing: ${current}`);
      }
      return null;
    }
    if (stat.isSymbolicLink()) {
      if (isLeaf && options.allowLeafSymbolicLink) return stat;
      throw new PluginPackageSecurityError(`Managed plugin path contains a link: ${current}`);
    }
    if (!isLeaf || stat.isDirectory()) {
      assertOwnedRealDirectory(current, stat);
    } else if (!stat.isFile()) {
      throw new PluginPackageSecurityError(
        `Managed plugin path contains a special file: ${current}`
      );
    }
    if (isLeaf && options.requireDirectory && !stat.isDirectory()) {
      throw new PluginPackageSecurityError(`Managed plugin path must be a directory: ${current}`);
    }

    const expectedCanonicalPath = resolve(root.canonicalPath, ...segments.slice(0, index + 1));
    if (resolve(realpathSync(current)) !== expectedCanonicalPath) {
      throw new PluginPackageSecurityError(
        `Managed plugin path escapes its canonical storage root: ${current}`
      );
    }
    if (isLeaf) return stat;
  }
  throw new PluginPackageSecurityError(`Managed plugin path is invalid: ${candidatePath}`);
}

export function createManagedPluginStorageTempDirectory(
  root: ManagedPluginStorageRoot,
  prefix: string
): string {
  if (!prefix || basename(prefix) !== prefix || prefix.includes('\0')) {
    throw new PluginPackageSecurityError(`Managed plugin transaction prefix is unsafe: ${prefix}`);
  }
  assertManagedPluginStorageRoot(root);
  const transactionPath = mkdtempSync(join(root.logicalPath, prefix));
  assertManagedPluginStoragePath(root, transactionPath, { requireDirectory: true });
  return transactionPath;
}

export function createManagedPluginStorageDirectory(
  root: ManagedPluginStorageRoot,
  name: string
): string {
  if (!name || basename(name) !== name || name.includes('\0')) {
    throw new PluginPackageSecurityError(`Managed plugin transaction name is unsafe: ${name}`);
  }
  assertManagedPluginStorageRoot(root);
  const transactionPath = join(root.logicalPath, name);
  if (lstatIfPresent(transactionPath)) {
    throw new PluginPackageSecurityError(
      `Managed plugin transaction directory already exists: ${transactionPath}`
    );
  }
  mkdirSync(transactionPath, { mode: 0o700 });
  assertManagedPluginStoragePath(root, transactionPath, { requireDirectory: true });
  return transactionPath;
}

export function renameManagedPluginStorageEntry(
  root: ManagedPluginStorageRoot,
  sourcePath: string,
  destinationPath: string
): void {
  assertManagedPluginStoragePath(root, sourcePath, { allowLeafSymbolicLink: true });
  const destination = assertManagedPluginStoragePath(root, destinationPath, {
    allowMissing: true,
    allowLeafSymbolicLink: true,
  });
  if (destination) {
    throw new PluginPackageSecurityError(
      `Managed plugin rename destination already exists: ${destinationPath}`
    );
  }
  assertManagedPluginStorageRoot(root);
  renameSync(sourcePath, destinationPath);
  assertManagedPluginStoragePath(root, destinationPath, { allowLeafSymbolicLink: true });
}

export function removeManagedPluginStorageEntry(
  root: ManagedPluginStorageRoot,
  targetPath: string
): void {
  const stat = assertManagedPluginStoragePath(root, targetPath, {
    allowMissing: true,
    allowLeafSymbolicLink: true,
  });
  if (!stat) return;
  assertManagedPluginStorageRoot(root);
  if (stat.isSymbolicLink() || stat.isFile()) {
    unlinkSync(targetPath);
  } else {
    rmSync(targetPath, { recursive: true, force: false });
  }
  assertManagedPluginStorageRoot(root);
  if (lstatIfPresent(targetPath)) {
    throw new PluginPackageSecurityError(`Managed plugin path was not removed: ${targetPath}`);
  }
}

export function createPluginPackageValidationState(): PluginPackageValidationState {
  return { entryCount: 0, expandedBytes: 0 };
}

function recordEntrySize(
  state: PluginPackageValidationState,
  expandedBytes: number,
  label: string
): void {
  state.entryCount += 1;
  if (state.entryCount > PLUGIN_PACKAGE_LIMITS.maxEntries) {
    throw new PluginPackageSecurityError(
      `Plugin package contains more than ${PLUGIN_PACKAGE_LIMITS.maxEntries} entries.`
    );
  }
  if (!Number.isSafeInteger(expandedBytes) || expandedBytes < 0) {
    throw new PluginPackageSecurityError(`Plugin package entry has an invalid size: ${label}`);
  }
  if (expandedBytes > PLUGIN_PACKAGE_LIMITS.maxExpandedFileBytes) {
    throw new PluginPackageSecurityError(`Plugin package entry is too large: ${label}`);
  }
  if (state.expandedBytes > PLUGIN_PACKAGE_LIMITS.maxExpandedBytes - expandedBytes) {
    throw new PluginPackageSecurityError('Plugin package exceeds the expanded-size limit.');
  }
  state.expandedBytes += expandedBytes;
}

function assertSafeArchivePath(fileName: string): void {
  if (
    !fileName ||
    fileName.includes('\0') ||
    fileName.includes('\\') ||
    fileName.startsWith('/') ||
    /^[a-z]:/i.test(fileName)
  ) {
    throw new PluginPackageSecurityError(`Plugin ZIP contains an unsafe path: ${fileName}`);
  }

  const pathWithoutTrailingSlash = fileName.endsWith('/') ? fileName.slice(0, -1) : fileName;
  const segments = pathWithoutTrailingSlash.split('/');
  if (
    !pathWithoutTrailingSlash ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new PluginPackageSecurityError(`Plugin ZIP contains an unsafe path: ${fileName}`);
  }
}

export function validatePluginArchiveEntry(
  entry: PluginArchiveEntry,
  state: PluginPackageValidationState
): void {
  assertSafeArchivePath(entry.fileName);
  if (!Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0) {
    throw new PluginPackageSecurityError(
      `Plugin ZIP entry has an invalid compressed size: ${entry.fileName}`
    );
  }
  if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
    throw new PluginPackageSecurityError(
      `Plugin ZIP contains an encrypted entry: ${entry.fileName}`
    );
  }

  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const fileType = mode & 0o170000;
  if (fileType === 0o120000) {
    throw new PluginPackageSecurityError(
      `Plugin ZIP contains a symbolic-link entry: ${entry.fileName}`
    );
  }
  if (fileType !== 0 && fileType !== 0o040000 && fileType !== 0o100000) {
    throw new PluginPackageSecurityError(
      `Plugin ZIP contains an unsupported special entry: ${entry.fileName}`
    );
  }

  recordEntrySize(state, entry.uncompressedSize, entry.fileName);
}

/**
 * Scan the complete ZIP central directory before an extraction directory is
 * created. The extractor repeats the same checks through `onEntry` so a
 * changed archive still fails closed during extraction.
 */
export async function preflightPluginArchive(archivePath: string): Promise<void> {
  const archiveStat = assertSafePluginPackageEntry(archivePath);
  if (!archiveStat.isFile()) {
    throw new PluginPackageSecurityError('Plugin ZIP path must be a regular file.');
  }
  if (archiveStat.size > PLUGIN_PACKAGE_LIMITS.maxArchiveBytes) {
    throw new PluginPackageSecurityError(
      `Plugin ZIP exceeds the ${PLUGIN_PACKAGE_LIMITS.maxArchiveBytes}-byte archive limit.`
    );
  }

  await new Promise<void>((resolve, reject) => {
    openZip(
      archivePath,
      {
        autoClose: true,
        decodeStrings: true,
        lazyEntries: true,
        strictFileNames: true,
        validateEntrySizes: true,
      },
      (openError, zipFile) => {
        if (openError) {
          reject(openError);
          return;
        }

        let settled = false;
        const state = createPluginPackageValidationState();
        const fail = (error: unknown): void => {
          if (settled) return;
          settled = true;
          zipFile.close();
          reject(error);
        };
        zipFile.once('error', fail);
        zipFile.once('end', () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        zipFile.on('entry', (entry) => {
          try {
            validatePluginArchiveEntry(entry, state);
            zipFile.readEntry();
          } catch (error) {
            fail(error);
          }
        });

        if (zipFile.entryCount > PLUGIN_PACKAGE_LIMITS.maxEntries) {
          fail(
            new PluginPackageSecurityError(
              `Plugin package contains more than ${PLUGIN_PACKAGE_LIMITS.maxEntries} entries.`
            )
          );
          return;
        }
        zipFile.readEntry();
      }
    );
  });
}

export function assertSafePluginPackageEntry(path: string): Stats {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    throw new PluginPackageSecurityError(`Plugin package contains a symbolic link: ${path}`);
  }
  if (!stat.isDirectory() && !stat.isFile()) {
    throw new PluginPackageSecurityError(`Plugin package contains a special file: ${path}`);
  }
  return stat;
}

export function assertSafePluginPackageTree(root: string): void {
  const state = createPluginPackageValidationState();

  const visit = (path: string): void => {
    const stat = assertSafePluginPackageEntry(path);
    recordEntrySize(state, stat.isFile() ? stat.size : 0, path);
    if (!stat.isDirectory()) return;
    for (const entry of readdirSync(path)) {
      visit(join(path, entry));
    }
  };

  visit(root);
}

export function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
