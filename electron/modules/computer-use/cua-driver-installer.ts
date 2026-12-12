import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
} from 'node:fs';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  realpath,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { safeExtractZip } from '../../shared/safe-zip-extract';
import { open as openZipFile, type Entry as ZipEntry } from 'yauzl';
import {
  CUA_DRIVER_RELEASE_LIMITS,
  buildCuaDriverReleasePlan,
  selectLatestCuaDriverRelease,
  validateCuaArchiveEntries,
  verifyCuaDriverDownload,
  type CuaArchiveEntry,
  type CuaDriverDownloadedAsset,
  type CuaDriverRelease,
  type CuaDriverReleaseAsset,
  type CuaDriverReleasePlan,
} from './cua-driver-release';
import { probeCuaDriverRuntime, type CuaDriverRuntime } from './cua-driver-runtime';

export {
  buildCuaDriverReleasePlan,
  selectLatestCuaDriverRelease,
  validateCuaArchiveEntries,
  verifyCuaDriverDownload,
};
export type { CuaDriverDownloadedAsset, CuaDriverReleasePlan };

type ChildProcessModule = typeof import('node:child_process');

export interface CuaDriverProcessPorts {
  execFile: ChildProcessModule['execFile'];
  execFileSync: ChildProcessModule['execFileSync'];
}

const defaultProcessPorts: CuaDriverProcessPorts = { execFile, execFileSync };
let processPorts = defaultProcessPorts;
const RELEASES_API = 'https://api.github.com/repos/trycua/cua/releases?per_page=100';
const USER_AGENT = 'Oria-CuaDriver-Installer/1.0';
const MAC_BUNDLE_ID = 'com.trycua.driver';
const MAC_TEAM_ID = 'YCK386LBJ7';
const MAX_RELEASES_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
const MAX_EXTRACTED_FILE_BYTES = 512 * 1024 * 1024;
const INSTALL_LOCK_DIRECTORY = '.install.lock';
const INSTALL_LOCK_OWNER_GRACE_MS = 5_000;
const INSTALL_LOCK_STALE_MS = 15 * 60_000;
const INSTALL_LOCK_TIMEOUT_MS = 10 * 60_000;
const INSTALL_LOCK_RETRY_MS = 25;

export type CuaDriverInstallPhase =
  'resolving-release' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'failed';

export interface CuaDriverInstallState {
  phase: CuaDriverInstallPhase;
  version?: string;
  completedBytes?: number;
  totalBytes?: number;
  error?: string;
  errorCode?: string;
}

export interface CuaDriverInstallerDependencies {
  listReleases: () => Promise<unknown>;
  loadManifest: (release: CuaDriverRelease) => Promise<unknown>;
  downloadAsset: (
    plan: CuaDriverReleasePlan,
    onProgress?: (completedBytes: number, totalBytes: number) => void
  ) => Promise<CuaDriverDownloadedAsset>;
  installArchive: (
    plan: CuaDriverReleasePlan,
    archivePath: string
  ) => Promise<CuaDriverArchiveInstallation>;
  probeRuntime: (candidate: string) => CuaDriverRuntime;
  cleanup: (download?: CuaDriverDownloadedAsset) => Promise<void>;
}

export interface CuaDriverArchiveInstallation {
  binaryPath: string;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}

export interface CuaDriverActivation {
  rollback: () => Promise<void>;
}

export interface InstallCuaDriverRuntimeOptions {
  platform?: string;
  arch?: string;
  installRoot?: string;
  forceReinstall?: boolean;
  currentRuntime?: CuaDriverRuntime;
  onState?: (state: CuaDriverInstallState) => void;
  dependencies?: CuaDriverInstallerDependencies;
  processPorts?: CuaDriverProcessPorts;
  activate?: (runtime: CuaDriverRuntime) => Promise<CuaDriverActivation | void>;
}

class CuaDriverInstallError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'CuaDriverInstallError';
  }
}

export interface CuaDriverManagedReleaseIdentity {
  installRoot: string;
  releasesRoot: string;
  releaseRoot: string;
  appBundlePath?: string;
  binaryPath?: string;
}

/**
 * Resolves paths owned by Oria for one verified CUA Driver release. The
 * install root, rather than a discovered executable, is the only uninstall
 * authority; callers must never derive a deletion target from binaryPath.
 */
export function resolveCuaDriverManagedReleaseIdentity(
  installRoot: string,
  version: string,
  platform: string = process.platform
): CuaDriverManagedReleaseIdentity {
  if (!isAbsolute(installRoot)) {
    throw new CuaDriverInstallError(
      'invalid-install-root',
      'CUA Driver install root must be an absolute path.'
    );
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new CuaDriverInstallError(
      'invalid-version',
      'CUA Driver managed release version is invalid.'
    );
  }
  const releasesRoot = join(installRoot, 'releases');
  const releaseRoot = join(releasesRoot, version);
  if (platform !== 'darwin') return { installRoot, releasesRoot, releaseRoot };
  const appBundlePath = join(releaseRoot, 'CuaDriver.app');
  return {
    installRoot,
    releasesRoot,
    releaseRoot,
    appBundlePath,
    binaryPath: join(appBundlePath, 'Contents', 'MacOS', 'cua-driver'),
  };
}

export function isCuaDriverManagedRuntime(
  runtime: Pick<CuaDriverRuntime, 'binaryPath'>,
  installRoot: string
): boolean {
  if (!runtime.binaryPath || !isAbsolute(runtime.binaryPath) || !isAbsolute(installRoot)) {
    return false;
  }
  return isInside(join(installRoot, 'releases'), runtime.binaryPath);
}

interface CuaDriverInstallLockOwner {
  pid: number;
  token: string;
  createdAt: number;
}

function errno(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

function assertOwnedDirectoryStat(path: string, value: Awaited<ReturnType<typeof lstat>>): void {
  if (value.isSymbolicLink()) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed path must not be a symbolic link: ${path}`
    );
  }
  if (!value.isDirectory()) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed path must be a directory: ${path}`
    );
  }
  const uid = process.getuid?.();
  if (uid !== undefined && value.uid !== uid) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed directory is not owned by the current user: ${path}`
    );
  }
}

async function lstatIfPresent(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw error;
  }
}

async function assertCanonicalManagedChild(root: string, candidate: string): Promise<void> {
  const [canonicalRoot, canonicalCandidate] = await Promise.all([
    realpath(root),
    realpath(candidate),
  ]);
  if (!isInside(canonicalRoot, canonicalCandidate)) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed path escapes its ownership root: ${candidate}`
    );
  }
}

async function ensureOwnedManagedDirectory(
  root: string,
  path: string,
  options: { create: boolean }
): Promise<boolean> {
  let pathStat = await lstatIfPresent(path);
  if (!pathStat) {
    if (!options.create) return false;
    await mkdir(path, { mode: 0o700, recursive: false });
    pathStat = await lstat(path);
  }
  assertOwnedDirectoryStat(path, pathStat);
  await assertCanonicalManagedChild(root, path);
  return true;
}

async function removeOwnedManagedDirectory(root: string, path: string): Promise<void> {
  if (!(await ensureOwnedManagedDirectory(root, path, { create: false }))) return;
  await rm(path, { recursive: true, force: false });
}

/**
 * Establishes an owned, link-free directory chain below the install root's
 * ownership directory. Ancestors above that boundary may be OS aliases (for
 * example /var -> /private/var on macOS), but userData and every managed
 * component below it must be a real directory owned by the current user.
 */
async function prepareCuaDriverManagedRoot(installRoot: string): Promise<void> {
  if (!isAbsolute(installRoot)) {
    throw new CuaDriverInstallError(
      'invalid-install-root',
      'CUA Driver install root must be an absolute path.'
    );
  }
  const ownershipRoot = dirname(dirname(installRoot));
  const ownershipParent = dirname(ownershipRoot);
  const parentStat = await lstatIfPresent(ownershipParent);
  if (!parentStat) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver managed ownership parent does not exist.'
    );
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver managed ownership parent must be a real directory.'
    );
  }

  let ownershipStat = await lstatIfPresent(ownershipRoot);
  if (!ownershipStat) {
    await mkdir(ownershipRoot, { mode: 0o700, recursive: false });
    ownershipStat = await lstat(ownershipRoot);
  }
  assertOwnedDirectoryStat(ownershipRoot, ownershipStat);

  const pathFromOwnershipRoot = relative(ownershipRoot, installRoot);
  if (
    pathFromOwnershipRoot === '..' ||
    pathFromOwnershipRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromOwnershipRoot)
  ) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver install root escapes its ownership directory.'
    );
  }
  let current = ownershipRoot;
  for (const segment of pathFromOwnershipRoot.split(sep).filter(Boolean)) {
    current = join(current, segment);
    await ensureOwnedManagedDirectory(ownershipRoot, current, { create: true });
  }
  await assertCanonicalManagedChild(ownershipRoot, installRoot);
}

async function assertManagedPathMissing(path: string): Promise<void> {
  if (await lstatIfPresent(path)) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver transaction path already exists: ${path}`
    );
  }
}

function assertOwnedDirectoryStatSync(path: string, value: Stats): void {
  if (value.isSymbolicLink()) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed path must not be a symbolic link: ${path}`
    );
  }
  if (!value.isDirectory()) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed path must be a directory: ${path}`
    );
  }
  const uid = process.getuid?.();
  if (uid !== undefined && value.uid !== uid) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      `CUA Driver managed directory is not owned by the current user: ${path}`
    );
  }
}

function lstatSyncIfPresent(path: string): Stats | null {
  try {
    return lstatSync(path) as Stats;
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw error;
  }
}

interface ValidatedCuaDriverManagedRoot {
  canonicalRoot: string;
  canonicalParent: string;
  rootDevice: number;
  rootInode: number;
  parentDevice: number;
  parentInode: number;
}

function sameFileIdentity(
  value: Stats,
  expected: Pick<ValidatedCuaDriverManagedRoot, 'rootDevice' | 'rootInode'>
): boolean {
  return value.dev === expected.rootDevice && value.ino === expected.rootInode;
}

function validateCuaDriverManagedRoot(installRoot: string): ValidatedCuaDriverManagedRoot | null {
  if (!isAbsolute(installRoot)) {
    throw new CuaDriverInstallError(
      'invalid-install-root',
      'CUA Driver install root must be an absolute path.'
    );
  }
  const ownershipRoot = dirname(dirname(installRoot));
  const ownershipParent = dirname(ownershipRoot);
  const ownershipParentStat = lstatSyncIfPresent(ownershipParent);
  if (
    !ownershipParentStat ||
    ownershipParentStat.isSymbolicLink() ||
    !ownershipParentStat.isDirectory()
  ) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver managed ownership parent must be a real directory.'
    );
  }
  const ownershipStat = lstatSyncIfPresent(ownershipRoot);
  if (!ownershipStat) return null;
  assertOwnedDirectoryStatSync(ownershipRoot, ownershipStat);

  const pathFromOwnershipRoot = relative(ownershipRoot, installRoot);
  if (
    pathFromOwnershipRoot === '..' ||
    pathFromOwnershipRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromOwnershipRoot)
  ) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver install root escapes its ownership directory.'
    );
  }
  const canonicalOwnershipRoot = realpathSync(ownershipRoot);
  let current = ownershipRoot;
  for (const segment of pathFromOwnershipRoot.split(sep).filter(Boolean)) {
    current = join(current, segment);
    const currentStat = lstatSyncIfPresent(current);
    if (!currentStat) return null;
    assertOwnedDirectoryStatSync(current, currentStat);
    if (!isInside(canonicalOwnershipRoot, realpathSync(current))) {
      throw new CuaDriverInstallError(
        'unsafe-install-path',
        `CUA Driver managed path escapes its ownership root: ${current}`
      );
    }
  }

  const releasesRoot = join(installRoot, 'releases');
  const releasesStat = lstatSyncIfPresent(releasesRoot);
  if (releasesStat) {
    assertOwnedDirectoryStatSync(releasesRoot, releasesStat);
    if (!isInside(realpathSync(installRoot), realpathSync(releasesRoot))) {
      throw new CuaDriverInstallError(
        'unsafe-install-path',
        'CUA Driver releases directory escapes the managed install root.'
      );
    }
    for (const release of readdirSync(releasesRoot, { withFileTypes: true })) {
      const releasePath = join(releasesRoot, release.name);
      const releaseStat = lstatSync(releasePath);
      assertOwnedDirectoryStatSync(releasePath, releaseStat);
      if (!isInside(realpathSync(releasesRoot), realpathSync(releasePath))) {
        throw new CuaDriverInstallError(
          'unsafe-install-path',
          `CUA Driver release escapes the managed releases root: ${releasePath}`
        );
      }
      const appBundle = join(releasePath, 'CuaDriver.app');
      const appStat = lstatSyncIfPresent(appBundle);
      if (appStat) assertOwnedDirectoryStatSync(appBundle, appStat);
    }
  }

  const canonicalRoot = realpathSync(installRoot);
  const canonicalParent = realpathSync(dirname(installRoot));
  if (!isInside(canonicalParent, canonicalRoot)) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver managed root escapes its parent directory.'
    );
  }
  const rootStat = lstatSync(canonicalRoot) as Stats;
  const parentStat = lstatSync(canonicalParent) as Stats;
  assertOwnedDirectoryStatSync(canonicalRoot, rootStat);
  assertOwnedDirectoryStatSync(canonicalParent, parentStat);
  return {
    canonicalRoot,
    canonicalParent,
    rootDevice: rootStat.dev,
    rootInode: rootStat.ino,
    parentDevice: parentStat.dev,
    parentInode: parentStat.ino,
  };
}

function assertManagedRootIdentity(
  path: string,
  expected: ValidatedCuaDriverManagedRoot
): ValidatedCuaDriverManagedRoot {
  const current = validateCuaDriverManagedRoot(path);
  if (
    !current ||
    current.canonicalParent !== expected.canonicalParent ||
    current.parentDevice !== expected.parentDevice ||
    current.parentInode !== expected.parentInode ||
    current.rootDevice !== expected.rootDevice ||
    current.rootInode !== expected.rootInode
  ) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver managed root identity changed during the removal transaction.'
    );
  }
  return current;
}

/**
 * Removes only a validated Oria-owned managed root. This intentionally does
 * not accept a binary path, so an external /Applications runtime can never
 * become an uninstall target.
 */
export function uninstallCuaDriverManagedRuntime(installRoot: string): void {
  const validated = validateCuaDriverManagedRoot(installRoot);
  if (!validated) return;
  assertManagedRootIdentity(validated.canonicalRoot, validated);
  rmSync(validated.canonicalRoot, { recursive: true, force: false });
}

export interface CuaDriverManagedRemovalTransaction {
  readonly originalRoot: string;
  readonly quarantineRoot?: string;
  readonly quarantined: boolean;
  commit: () => void;
  rollback: () => void;
}

/**
 * Atomically moves a validated managed root to a same-parent quarantine and
 * returns an explicit commit/rollback handle. All filesystem mutations use the
 * already-canonical parent, so replacing a lexical userData/runtimes ancestor
 * cannot redirect the rename into an external runtime.
 */
export function beginCuaDriverManagedRemoval(
  installRoot: string
): CuaDriverManagedRemovalTransaction {
  const initial = validateCuaDriverManagedRoot(installRoot);
  if (!initial) {
    return {
      originalRoot: installRoot,
      quarantined: false,
      commit: () => undefined,
      rollback: () => undefined,
    };
  }

  const quarantineRoot = join(
    initial.canonicalParent,
    `${basename(initial.canonicalRoot)}.remove-${randomUUID()}`
  );
  if (lstatSyncIfPresent(quarantineRoot)) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver quarantine path already exists.'
    );
  }

  // Revalidate the complete ancestor and inode identity immediately before the
  // first mutating operation.
  const beforeRename = assertManagedRootIdentity(installRoot, initial);
  if (lstatSyncIfPresent(quarantineRoot)) {
    throw new CuaDriverInstallError(
      'unsafe-install-path',
      'CUA Driver quarantine path changed before removal.'
    );
  }
  renameSync(beforeRename.canonicalRoot, quarantineRoot);

  let quarantinedIdentity: ValidatedCuaDriverManagedRoot;
  try {
    quarantinedIdentity = assertManagedRootIdentity(quarantineRoot, {
      ...beforeRename,
      canonicalRoot: quarantineRoot,
    });
    if (lstatSyncIfPresent(beforeRename.canonicalRoot)) {
      throw new CuaDriverInstallError(
        'unsafe-install-path',
        'CUA Driver original root still exists after quarantine.'
      );
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    try {
      const quarantineStat = lstatSyncIfPresent(quarantineRoot);
      if (
        quarantineStat &&
        !quarantineStat.isSymbolicLink() &&
        quarantineStat.isDirectory() &&
        sameFileIdentity(quarantineStat, beforeRename) &&
        !lstatSyncIfPresent(beforeRename.canonicalRoot)
      ) {
        renameSync(quarantineRoot, beforeRename.canonicalRoot);
      }
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        'CUA Driver quarantine validation and rollback both failed.'
      );
    }
    throw error;
  }

  let settled = false;
  const validateQuarantine = () => assertManagedRootIdentity(quarantineRoot, quarantinedIdentity);
  return {
    originalRoot: beforeRename.canonicalRoot,
    quarantineRoot,
    quarantined: true,
    commit: () => {
      if (settled) return;
      const current = validateQuarantine();
      uninstallCuaDriverManagedRuntime(current.canonicalRoot);
      settled = true;
    },
    rollback: () => {
      if (settled) return;
      const current = validateQuarantine();
      if (lstatSyncIfPresent(beforeRename.canonicalRoot)) {
        throw new CuaDriverInstallError(
          'unsafe-install-path',
          'CUA Driver original root was recreated before rollback.'
        );
      }
      renameSync(current.canonicalRoot, beforeRename.canonicalRoot);
      assertManagedRootIdentity(beforeRename.canonicalRoot, beforeRename);
      settled = true;
    },
  };
}

function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errno(error) === 'EPERM';
  }
}

async function installLockIsRecoverable(lockDirectory: string): Promise<boolean> {
  try {
    const owner = JSON.parse(
      await readFile(join(lockDirectory, 'owner.json'), 'utf8')
    ) as Partial<CuaDriverInstallLockOwner>;
    if (
      typeof owner.pid !== 'number' ||
      typeof owner.token !== 'string' ||
      typeof owner.createdAt !== 'number'
    ) {
      throw new Error('invalid lock owner');
    }
    return Date.now() - owner.createdAt > INSTALL_LOCK_STALE_MS || !processIsAlive(owner.pid);
  } catch {
    try {
      const lockStat = await stat(lockDirectory);
      return Date.now() - lockStat.mtimeMs > INSTALL_LOCK_OWNER_GRACE_MS;
    } catch (error) {
      return errno(error) === 'ENOENT';
    }
  }
}

async function quarantineRecoverableInstallLock(lockDirectory: string): Promise<boolean> {
  if (!(await installLockIsRecoverable(lockDirectory))) return false;
  const quarantine = `${lockDirectory}.stale-${randomUUID()}`;
  try {
    await rename(lockDirectory, quarantine);
  } catch (error) {
    if (errno(error) === 'ENOENT') return true;
    return false;
  }
  await rm(quarantine, { recursive: true, force: true });
  return true;
}

async function acquireCuaDriverInstallLock(installRoot: string): Promise<() => Promise<void>> {
  await prepareCuaDriverManagedRoot(installRoot);
  const lockDirectory = join(installRoot, INSTALL_LOCK_DIRECTORY);
  const owner: CuaDriverInstallLockOwner = {
    pid: process.pid,
    token: randomUUID(),
    createdAt: Date.now(),
  };
  const startedAt = Date.now();

  for (;;) {
    await prepareCuaDriverManagedRoot(installRoot);
    try {
      await mkdir(lockDirectory, { mode: 0o700 });
      try {
        await prepareCuaDriverManagedRoot(installRoot);
        await ensureOwnedManagedDirectory(installRoot, lockDirectory, { create: false });
        await writeFile(join(lockDirectory, 'owner.json'), JSON.stringify(owner), {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        await rm(lockDirectory, { recursive: true, force: true });
        throw error;
      }
      return async () => {
        try {
          await prepareCuaDriverManagedRoot(installRoot);
          if (!(await ensureOwnedManagedDirectory(installRoot, lockDirectory, { create: false }))) {
            return;
          }
          const current = JSON.parse(
            await readFile(join(lockDirectory, 'owner.json'), 'utf8')
          ) as Partial<CuaDriverInstallLockOwner>;
          if (current.token !== owner.token) return;
          const releaseDirectory = `${lockDirectory}.release-${owner.token}`;
          await rename(lockDirectory, releaseDirectory);
          await rm(releaseDirectory, { recursive: true, force: true });
        } catch (error) {
          if (errno(error) !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if (errno(error) !== 'EEXIST') throw error;
      await ensureOwnedManagedDirectory(installRoot, lockDirectory, { create: false });
      if (await quarantineRecoverableInstallLock(lockDirectory)) continue;
      if (Date.now() - startedAt >= INSTALL_LOCK_TIMEOUT_MS) {
        throw new CuaDriverInstallError(
          'install-busy',
          'Another Oria process is still installing CUA Driver.'
        );
      }
      await new Promise((resolve) => setTimeout(resolve, INSTALL_LOCK_RETRY_MS));
    }
  }
}

function trustedDownloadResponseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'github.com' ||
        url.hostname === 'release-assets.githubusercontent.com' ||
        url.hostname === 'objects.githubusercontent.com' ||
        url.hostname.endsWith('.githubusercontent.com'))
    );
  } catch {
    return false;
  }
}

function trustedResponseUrl(requestUrl: string, responseUrl: string): boolean {
  try {
    const request = new URL(requestUrl);
    const response = new URL(responseUrl);
    if (request.protocol !== 'https:' || response.protocol !== 'https:') return false;
    if (request.hostname === 'api.github.com') {
      return response.hostname === 'api.github.com';
    }
    return trustedDownloadResponseUrl(response.toString());
  } catch {
    return false;
  }
}

async function fetchBytes(
  url: string,
  maximumBytes: number,
  expectedBytes?: number,
  timeoutMs = 30_000
): Promise<Buffer> {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const code =
      response.status === 403 || response.status === 429 ? 'rate-limited' : 'download-failed';
    throw new CuaDriverInstallError(code, `CUA Driver request failed (${response.status}).`);
  }
  if (!trustedResponseUrl(url, response.url || url)) {
    throw new CuaDriverInstallError(
      'untrusted-redirect',
      'CUA Driver download redirected to an untrusted host.'
    );
  }
  const declaredLength = Number(response.headers.get('content-length') ?? 0);
  if (
    declaredLength > maximumBytes ||
    (expectedBytes && declaredLength && declaredLength !== expectedBytes)
  ) {
    throw new CuaDriverInstallError('size-mismatch', 'CUA Driver response has an unexpected size.');
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maximumBytes || (expectedBytes && bytes.length !== expectedBytes)) {
    throw new CuaDriverInstallError('size-mismatch', 'CUA Driver response has an unexpected size.');
  }
  return bytes;
}

async function fetchJson(url: string, maximumBytes: number): Promise<unknown> {
  const bytes = await fetchBytes(url, maximumBytes);
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw new CuaDriverInstallError(
      'invalid-response',
      'CUA Driver release service returned invalid JSON.'
    );
  }
}

function verifyDownloadedBytes(asset: CuaDriverReleaseAsset, bytes: Buffer): void {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== asset.bytes || digest !== asset.sha256) {
    throw new CuaDriverInstallError(
      'checksum-mismatch',
      `CUA Driver ${asset.name} failed size or checksum verification.`
    );
  }
}

async function defaultListReleases(): Promise<unknown> {
  return fetchJson(RELEASES_API, MAX_RELEASES_RESPONSE_BYTES);
}

async function defaultLoadManifest(release: CuaDriverRelease): Promise<unknown> {
  const bytes = await fetchBytes(
    release.manifestAsset.url,
    CUA_DRIVER_RELEASE_LIMITS.maxManifestBytes,
    release.manifestAsset.bytes
  );
  verifyDownloadedBytes(release.manifestAsset, bytes);
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw new CuaDriverInstallError(
      'invalid-manifest',
      'CUA Driver release manifest is invalid JSON.'
    );
  }
}

async function defaultDownloadAsset(
  plan: CuaDriverReleasePlan,
  onProgress?: (completedBytes: number, totalBytes: number) => void
): Promise<CuaDriverDownloadedAsset> {
  const response = await fetch(plan.asset.url, {
    headers: { Accept: 'application/octet-stream', 'User-Agent': USER_AGENT },
    redirect: 'follow',
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (!response.ok) {
    const code =
      response.status === 403 || response.status === 429 ? 'rate-limited' : 'download-failed';
    throw new CuaDriverInstallError(code, `CUA Driver download failed (${response.status}).`);
  }
  if (!trustedDownloadResponseUrl(response.url || plan.asset.url)) {
    throw new CuaDriverInstallError(
      'untrusted-redirect',
      'CUA Driver download redirected to an untrusted host.'
    );
  }
  const declaredLength = Number(response.headers.get('content-length') ?? 0);
  if (declaredLength && declaredLength !== plan.asset.bytes) {
    throw new CuaDriverInstallError('size-mismatch', 'CUA Driver download has an unexpected size.');
  }
  if (!response.body) {
    throw new CuaDriverInstallError('download-failed', 'CUA Driver download returned no body.');
  }

  const temporaryRoot = await mkdtemp(join(tmpdir(), 'newcc-cua-driver-download-'));
  const archivePath = join(temporaryRoot, plan.asset.name);
  const file = await open(archivePath, 'wx', 0o600);
  const hash = createHash('sha256');
  const reader = response.body.getReader();
  let completedBytes = 0;
  try {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        completedBytes += chunk.value.byteLength;
        if (
          completedBytes > plan.asset.bytes ||
          completedBytes > CUA_DRIVER_RELEASE_LIMITS.maxAssetBytes
        ) {
          throw new CuaDriverInstallError(
            'size-mismatch',
            'CUA Driver download exceeded its declared size.'
          );
        }
        hash.update(chunk.value);
        let offset = 0;
        while (offset < chunk.value.byteLength) {
          const { bytesWritten } = await file.write(
            chunk.value,
            offset,
            chunk.value.byteLength - offset,
            null
          );
          if (bytesWritten <= 0) {
            throw new CuaDriverInstallError(
              'download-failed',
              'CUA Driver download could not be written completely.'
            );
          }
          offset += bytesWritten;
        }
        onProgress?.(completedBytes, plan.asset.bytes);
      }
    } finally {
      await file.close();
      reader.releaseLock();
    }

    return {
      path: archivePath,
      bytes: completedBytes,
      sha256: hash.digest('hex'),
      temporaryRoot,
    };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    await rm(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

async function run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const result = await promisify(processPorts.execFile)(command, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 60_000,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

function tarType(value: string): CuaArchiveEntry['type'] {
  if (value === 'l') return 'symlink';
  if (value === 'h') return 'hardlink';
  if (value === 'd') return 'directory';
  if (value === '-' || value === '0') return 'file';
  throw new CuaDriverInstallError(
    'unsafe-archive',
    `CUA Driver archive contains an unsupported special entry (${value || 'unknown'}).`
  );
}

function tarEntrySize(row: string, type: CuaArchiveEntry['type']): number {
  if (type === 'directory' || type === 'symlink' || type === 'hardlink') return 0;
  const bsdMatch = /^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+/.exec(row);
  const gnuMatch = /^\S+\s+\S+\s+(\d+)\s+/.exec(row);
  const value = Number(bsdMatch?.[1] ?? gnuMatch?.[1]);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CuaDriverInstallError(
      'unsafe-archive',
      'CUA Driver archive contains an entry with an unknown expanded size.'
    );
  }
  return value;
}

async function listTarEntries(archivePath: string, tarCommand: string): Promise<CuaArchiveEntry[]> {
  const [{ stdout: namesOutput }, { stdout: verboseOutput }] = await Promise.all([
    run(tarCommand, ['-tzf', archivePath]),
    run(tarCommand, ['-tvzf', archivePath]),
  ]);
  const names = namesOutput.split(/\r?\n/).filter(Boolean);
  const verbose = verboseOutput.split(/\r?\n/).filter(Boolean);
  if (names.length === 0 || names.length > MAX_ARCHIVE_ENTRIES || names.length !== verbose.length) {
    throw new CuaDriverInstallError(
      'unsafe-archive',
      'CUA Driver archive has an invalid entry catalog.'
    );
  }
  let expandedBytes = 0;
  const entries = names.map((path, index): CuaArchiveEntry => {
    const row = verbose[index] ?? '';
    const type = tarType(row[0] ?? '-');
    const entryBytes = tarEntrySize(row, type);
    if (entryBytes > MAX_EXTRACTED_FILE_BYTES) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver archive contains an oversized expanded file.'
      );
    }
    expandedBytes += entryBytes;
    if (expandedBytes > MAX_EXTRACTED_BYTES) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver archive exceeds the expanded-size limit.'
      );
    }
    const marker = type === 'symlink' ? ' -> ' : type === 'hardlink' ? ' link to ' : null;
    return {
      path,
      type,
      ...(marker && row.includes(marker)
        ? { linkTarget: row.slice(row.lastIndexOf(marker) + marker.length) }
        : {}),
    };
  });
  validateCuaArchiveEntries(entries);
  return entries;
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

async function validateExtractedTree(root: string): Promise<void> {
  const canonicalRoot = await realpath(root);
  let entryCount = 0;
  let expandedBytes = 0;
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      entryCount += 1;
      if (entryCount > MAX_ARCHIVE_ENTRIES) {
        throw new CuaDriverInstallError(
          'unsafe-archive',
          'CUA Driver archive contains too many files.'
        );
      }
      const path = join(directory, entry.name);
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) {
        await readlink(path);
        const target = await realpath(path);
        if (!isInside(canonicalRoot, target)) {
          throw new CuaDriverInstallError(
            'unsafe-archive',
            `CUA Driver archive link escapes staging: ${path}`
          );
        }
      } else if (stat.isDirectory()) {
        await visit(path);
      } else if (stat.isFile()) {
        if (stat.size > MAX_EXTRACTED_FILE_BYTES) {
          throw new CuaDriverInstallError(
            'unsafe-archive',
            'CUA Driver archive contains an oversized expanded file.'
          );
        }
        expandedBytes += stat.size;
        if (expandedBytes > MAX_EXTRACTED_BYTES) {
          throw new CuaDriverInstallError(
            'unsafe-archive',
            'CUA Driver archive exceeds the expanded-size limit.'
          );
        }
      } else {
        throw new CuaDriverInstallError(
          'unsafe-archive',
          'CUA Driver archive contains an unsupported special file.'
        );
      }
    }
  };
  await visit(canonicalRoot);
}

interface CuaZipEntryMetadata {
  fileName: string;
  uncompressedSize: number;
  externalFileAttributes: number;
}

/** Shared by the pre-extraction scan and extract-zip's own onEntry hook. */
function createCuaZipEntryGuard(): (entry: CuaZipEntryMetadata) => void {
  let entries = 0;
  let expandedBytes = 0;
  return (entry) => {
    entries += 1;
    if (entries > MAX_ARCHIVE_ENTRIES) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver archive contains too many files.'
      );
    }
    validateCuaArchiveEntries([{ path: entry.fileName, type: 'file' }]);
    const entryBytes = entry.uncompressedSize;
    if (
      !Number.isSafeInteger(entryBytes) ||
      entryBytes < 0 ||
      entryBytes > MAX_EXTRACTED_FILE_BYTES
    ) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver Windows archive contains an invalid expanded file size.'
      );
    }
    expandedBytes += entryBytes;
    if (expandedBytes > MAX_EXTRACTED_BYTES) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver Windows archive exceeds the expanded-size limit.'
      );
    }
    const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
    if ((mode & 0o170000) === 0o120000) {
      throw new CuaDriverInstallError(
        'unsafe-archive',
        'CUA Driver Windows archive contains a link.'
      );
    }
  };
}

/** Scan every entry before extract-zip writes anything to disk. */
export function preflightCuaZipArchive(archivePath: string): Promise<void> {
  return new Promise((resolvePreflight, rejectPreflight) => {
    openZipFile(
      archivePath,
      {
        autoClose: true,
        lazyEntries: true,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
      (openError, zipFile) => {
        if (openError || !zipFile) {
          rejectPreflight(
            openError ??
              new CuaDriverInstallError('unsafe-archive', 'Unable to open CUA Driver archive.')
          );
          return;
        }
        const guard = createCuaZipEntryGuard();
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          zipFile.close();
          rejectPreflight(error);
        };
        zipFile.on('error', fail);
        zipFile.on('entry', (entry: ZipEntry) => {
          try {
            guard(entry);
            zipFile.readEntry();
          } catch (error) {
            fail(error);
          }
        });
        zipFile.on('end', () => {
          if (settled) return;
          settled = true;
          resolvePreflight();
        });
        zipFile.readEntry();
      }
    );
  });
}

async function extractArchive(plan: CuaDriverReleasePlan, archivePath: string): Promise<string> {
  const extractionRoot = await mkdtemp(join(tmpdir(), 'newcc-cua-driver-extract-'));
  try {
    if (plan.platform === 'win32') {
      await preflightCuaZipArchive(archivePath);
      await safeExtractZip(archivePath, {
        dir: extractionRoot,
        onEntry: createCuaZipEntryGuard(),
      });
    } else {
      const tarCommand = plan.platform === 'darwin' ? '/usr/bin/tar' : 'tar';
      await listTarEntries(archivePath, tarCommand);
      await run(tarCommand, ['-xzf', archivePath, '-C', extractionRoot, '--no-same-owner']);
    }
    await validateExtractedTree(extractionRoot);
    return extractionRoot;
  } catch (error) {
    await rm(extractionRoot, { recursive: true, force: true });
    throw error;
  }
}

async function findBinary(root: string, name: string): Promise<string | null> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) {
      const nested = await findBinary(path, name);
      if (nested) return nested;
    }
  }
  return null;
}

async function macBundleValue(bundlePath: string, key: string): Promise<string> {
  const { stdout } = await run('/usr/libexec/PlistBuddy', [
    '-c',
    `Print :${key}`,
    join(bundlePath, 'Contents', 'Info.plist'),
  ]);
  return stdout.trim();
}

async function verifyMacBundle(bundlePath: string, expectedVersion?: string): Promise<void> {
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundlePath]);
  const { stderr } = await run('/usr/bin/codesign', ['-dv', '--verbose=4', bundlePath]);
  const bundleId = await macBundleValue(bundlePath, 'CFBundleIdentifier');
  const bundleVersion = await macBundleValue(bundlePath, 'CFBundleShortVersionString');
  if (bundleId !== MAC_BUNDLE_ID || !stderr.includes(`TeamIdentifier=${MAC_TEAM_ID}`)) {
    throw new CuaDriverInstallError(
      'signature-invalid',
      'CUA Driver has an unexpected macOS signing identity.'
    );
  }
  if (expectedVersion && bundleVersion !== expectedVersion) {
    throw new CuaDriverInstallError(
      'version-mismatch',
      'CUA Driver app version does not match its release.'
    );
  }
  await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', bundlePath]);
}

async function installMacBundle(
  plan: CuaDriverReleasePlan,
  extractionRoot: string,
  installRoot: string
): Promise<CuaDriverArchiveInstallation> {
  const majorVersion = Number(
    (await run('/usr/bin/sw_vers', ['-productVersion'])).stdout.split('.')[0]
  );
  if (!Number.isFinite(majorVersion) || majorVersion < 14) {
    throw new CuaDriverInstallError(
      'unsupported-platform',
      'CUA Driver requires macOS 14 or newer.'
    );
  }
  const sourceBundle = join(
    extractionRoot,
    `cua-driver-rs-${plan.version}-darwin-universal`,
    'CuaDriver.app'
  );
  await verifyMacBundle(sourceBundle, plan.version);
  await prepareCuaDriverManagedRoot(installRoot);
  const identity = resolveCuaDriverManagedReleaseIdentity(installRoot, plan.version, 'darwin');
  const destination = identity.appBundlePath!;
  const binaryPath = identity.binaryPath!;
  const stagingRoot = join(identity.releasesRoot, `.staging-${plan.version}-${randomUUID()}`);
  const stagingBundle = join(stagingRoot, 'CuaDriver.app');
  const backupRoot = join(identity.releasesRoot, `.backup-${plan.version}-${randomUUID()}`);
  await ensureOwnedManagedDirectory(installRoot, identity.releasesRoot, { create: true });
  const hadExistingRelease = await ensureOwnedManagedDirectory(
    identity.releasesRoot,
    identity.releaseRoot,
    { create: false }
  );
  if (hadExistingRelease) {
    await ensureOwnedManagedDirectory(identity.releaseRoot, destination, { create: false });
  }
  await assertManagedPathMissing(stagingRoot);
  await assertManagedPathMissing(backupRoot);
  await mkdir(stagingRoot, { recursive: false });
  await ensureOwnedManagedDirectory(identity.releasesRoot, stagingRoot, { create: false });
  let movedExisting = false;
  let placedDestination = false;
  let settled = false;
  try {
    await prepareCuaDriverManagedRoot(installRoot);
    await run('/usr/bin/ditto', [sourceBundle, stagingBundle]);
    await ensureOwnedManagedDirectory(stagingRoot, stagingBundle, { create: false });
    await verifyMacBundle(stagingBundle, plan.version);
    if (hadExistingRelease) {
      await prepareCuaDriverManagedRoot(installRoot);
      await ensureOwnedManagedDirectory(identity.releasesRoot, identity.releaseRoot, {
        create: false,
      });
      const hasExistingBundle = await ensureOwnedManagedDirectory(
        identity.releaseRoot,
        destination,
        { create: false }
      );
      if (hasExistingBundle) {
        try {
          const [canonicalReleasesRoot, canonicalBundle, canonicalBinary] = await Promise.all([
            realpath(identity.releasesRoot),
            realpath(destination),
            realpath(binaryPath),
          ]);
          if (
            isInside(canonicalReleasesRoot, canonicalBundle) &&
            isInside(canonicalBundle, canonicalBinary)
          ) {
            // Stop only a signed runtime whose canonical identity remains inside
            // Oria's managed root. External system/user apps are never touched.
            await verifyMacBundle(destination);
            await run(binaryPath, ['stop']).catch(() => undefined);
          }
        } catch {
          // A corrupt managed release is replaceable, but it is never executed.
        }
      }
      await assertManagedPathMissing(backupRoot);
      await rename(identity.releaseRoot, backupRoot);
      movedExisting = true;
      await ensureOwnedManagedDirectory(identity.releasesRoot, backupRoot, { create: false });
    }
    await prepareCuaDriverManagedRoot(installRoot);
    await ensureOwnedManagedDirectory(identity.releasesRoot, stagingRoot, { create: false });
    await assertManagedPathMissing(identity.releaseRoot);
    await rename(stagingRoot, identity.releaseRoot);
    placedDestination = true;
    await ensureOwnedManagedDirectory(identity.releasesRoot, identity.releaseRoot, {
      create: false,
    });
    await ensureOwnedManagedDirectory(identity.releaseRoot, destination, { create: false });
    await verifyMacBundle(destination, plan.version);
  } catch (error) {
    await prepareCuaDriverManagedRoot(installRoot);
    await removeOwnedManagedDirectory(identity.releasesRoot, stagingRoot);
    if (placedDestination) {
      await removeOwnedManagedDirectory(identity.releasesRoot, identity.releaseRoot);
    }
    if (movedExisting) {
      await ensureOwnedManagedDirectory(identity.releasesRoot, backupRoot, { create: false });
      await assertManagedPathMissing(identity.releaseRoot);
      await rename(backupRoot, identity.releaseRoot);
    }
    throw error;
  }

  return {
    binaryPath,
    commit: async () => {
      if (settled) return;
      await prepareCuaDriverManagedRoot(installRoot);
      // A leftover backup is safer than failing an otherwise valid installation.
      if (movedExisting) {
        await removeOwnedManagedDirectory(identity.releasesRoot, backupRoot).catch(() => undefined);
      }
      settled = true;
    },
    rollback: async () => {
      if (settled) return;
      await prepareCuaDriverManagedRoot(installRoot);
      await removeOwnedManagedDirectory(identity.releasesRoot, identity.releaseRoot);
      if (movedExisting) {
        await ensureOwnedManagedDirectory(identity.releasesRoot, backupRoot, { create: false });
        await assertManagedPathMissing(identity.releaseRoot);
        await rename(backupRoot, identity.releaseRoot);
      }
      settled = true;
    },
  };
}

async function installManagedRuntime(
  plan: CuaDriverReleasePlan,
  extractionRoot: string,
  installRoot: string
): Promise<CuaDriverArchiveInstallation> {
  const binaryName = plan.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
  const sourceBinary = await findBinary(extractionRoot, binaryName);
  if (!sourceBinary) {
    throw new CuaDriverInstallError(
      'invalid-archive',
      `CUA Driver archive does not contain ${binaryName}.`
    );
  }
  await prepareCuaDriverManagedRoot(installRoot);
  const identity = resolveCuaDriverManagedReleaseIdentity(installRoot, plan.version, plan.platform);
  const releasesRoot = identity.releasesRoot;
  const destination = identity.releaseRoot;
  const staging = join(releasesRoot, `.staging-${plan.version}-${randomUUID()}`);
  const backup = join(releasesRoot, `.backup-${plan.version}-${randomUUID()}`);
  const binaryRelativePath = relative(extractionRoot, sourceBinary);
  await ensureOwnedManagedDirectory(installRoot, releasesRoot, { create: true });
  const hadExistingRelease = await ensureOwnedManagedDirectory(releasesRoot, destination, {
    create: false,
  });
  await assertManagedPathMissing(staging);
  await assertManagedPathMissing(backup);
  let movedExisting = false;
  let placedDestination = false;
  let settled = false;
  const binaryPath = join(destination, binaryRelativePath);
  try {
    await prepareCuaDriverManagedRoot(installRoot);
    await cp(extractionRoot, staging, { recursive: true, preserveTimestamps: true });
    await ensureOwnedManagedDirectory(releasesRoot, staging, { create: false });
    if (hadExistingRelease) {
      await prepareCuaDriverManagedRoot(installRoot);
      await ensureOwnedManagedDirectory(releasesRoot, destination, { create: false });
      await assertManagedPathMissing(backup);
      await rename(destination, backup);
      movedExisting = true;
      await ensureOwnedManagedDirectory(releasesRoot, backup, { create: false });
    }
    await prepareCuaDriverManagedRoot(installRoot);
    await ensureOwnedManagedDirectory(releasesRoot, staging, { create: false });
    await assertManagedPathMissing(destination);
    await rename(staging, destination);
    placedDestination = true;
    await ensureOwnedManagedDirectory(releasesRoot, destination, { create: false });
    if (plan.platform !== 'win32') await chmod(binaryPath, 0o755);
  } catch (error) {
    await prepareCuaDriverManagedRoot(installRoot);
    await removeOwnedManagedDirectory(releasesRoot, staging);
    if (placedDestination) await removeOwnedManagedDirectory(releasesRoot, destination);
    if (movedExisting) {
      await ensureOwnedManagedDirectory(releasesRoot, backup, { create: false });
      await assertManagedPathMissing(destination);
      await rename(backup, destination);
    }
    throw error;
  }
  return {
    binaryPath,
    commit: async () => {
      if (settled) return;
      await prepareCuaDriverManagedRoot(installRoot);
      if (movedExisting) {
        await removeOwnedManagedDirectory(releasesRoot, backup).catch(() => undefined);
      }
      settled = true;
    },
    rollback: async () => {
      if (settled) return;
      await prepareCuaDriverManagedRoot(installRoot);
      await removeOwnedManagedDirectory(releasesRoot, destination);
      if (movedExisting) {
        await ensureOwnedManagedDirectory(releasesRoot, backup, { create: false });
        await assertManagedPathMissing(destination);
        await rename(backup, destination);
      }
      settled = true;
    },
  };
}

async function defaultInstallArchive(
  plan: CuaDriverReleasePlan,
  archivePath: string,
  installRoot: string
): Promise<CuaDriverArchiveInstallation> {
  const extractionRoot = await extractArchive(plan, archivePath);
  try {
    return plan.platform === 'darwin'
      ? await installMacBundle(plan, extractionRoot, installRoot)
      : await installManagedRuntime(plan, extractionRoot, installRoot);
  } finally {
    await rm(extractionRoot, { recursive: true, force: true });
  }
}

function synchronousProbeRuntime(candidate: string): CuaDriverRuntime {
  // Keep the probe contract synchronous because the rest of the runtime detector is synchronous.
  const runtime = probeCuaDriverRuntime({
    candidates: [candidate],
    execute: (command, args) =>
      processPorts
        .execFileSync(command, args, {
          encoding: 'utf8',
          timeout: 5_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        .trim(),
    pathExists: existsSync,
  });
  return runtime.installed
    ? { ...runtime, trusted: true, provenance: 'verified-release' }
    : runtime;
}

function defaultDependencies(
  options: Required<Pick<InstallCuaDriverRuntimeOptions, 'platform' | 'installRoot'>> &
    Pick<InstallCuaDriverRuntimeOptions, 'processPorts'>
): CuaDriverInstallerDependencies {
  return {
    listReleases: defaultListReleases,
    loadManifest: defaultLoadManifest,
    downloadAsset: defaultDownloadAsset,
    installArchive: (plan, archivePath) =>
      defaultInstallArchive(plan, archivePath, options.installRoot),
    probeRuntime: synchronousProbeRuntime,
    cleanup: async (download) => {
      if (download?.temporaryRoot) {
        await rm(download.temporaryRoot, { recursive: true, force: true });
      }
    },
  };
}

function errorCode(error: unknown): string {
  if (error instanceof CuaDriverInstallError) return error.code;
  const message = error instanceof Error ? error.message : String(error);
  if (/checksum|digest/i.test(message)) return 'checksum-mismatch';
  if (/unsupported/i.test(message)) return 'unsupported-platform';
  if (/permission|write|EACCES|EPERM/i.test(message)) return 'write-denied';
  return 'install-failed';
}

function compareVersions(left?: string, right?: string): number {
  const parse = (value?: string) => (value ?? '').split('.').map((part) => Number(part));
  const a = parse(left);
  const b = parse(right);
  if (a.length !== 3 || b.length !== 3 || [...a, ...b].some((part) => !Number.isInteger(part)))
    return -1;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

let activeInstall: Promise<CuaDriverRuntime> | null = null;

export function installCuaDriverRuntime(
  options: InstallCuaDriverRuntimeOptions = {}
): Promise<CuaDriverRuntime> {
  if (activeInstall) return activeInstall;
  processPorts = options.processPorts ?? defaultProcessPorts;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const installRoot = options.installRoot ?? join(homedir(), '.newcc', 'runtimes', 'cua-driver');
  const dependencies =
    options.dependencies ??
    defaultDependencies({ platform, installRoot, processPorts: options.processPorts });
  let downloaded: CuaDriverDownloadedAsset | undefined;
  let installation: CuaDriverArchiveInstallation | undefined;
  let activation: CuaDriverActivation | void = undefined;
  let releaseInstallLock: (() => Promise<void>) | undefined;
  const emit = (state: CuaDriverInstallState) => options.onState?.(state);

  activeInstall = (async () => {
    try {
      if (options.dependencies === undefined || options.installRoot !== undefined) {
        releaseInstallLock = await acquireCuaDriverInstallLock(installRoot);
      }
      emit({ phase: 'resolving-release' });
      const release = selectLatestCuaDriverRelease(await dependencies.listReleases());
      const explicitManagedCopyRequired =
        options.installRoot !== undefined &&
        options.currentRuntime?.installed === true &&
        !isCuaDriverManagedRuntime(options.currentRuntime, installRoot);
      if (
        options.forceReinstall !== true &&
        !explicitManagedCopyRequired &&
        options.currentRuntime?.installed &&
        options.currentRuntime.trusted === true &&
        compareVersions(options.currentRuntime.version, release.version) >= 0
      ) {
        activation = await options.activate?.(options.currentRuntime);
        emit({ phase: 'ready', version: options.currentRuntime.version });
        return options.currentRuntime;
      }
      const manifest = await dependencies.loadManifest(release);
      const plan = buildCuaDriverReleasePlan({ release, manifest, platform, arch });
      emit({
        phase: 'downloading',
        version: plan.version,
        completedBytes: 0,
        totalBytes: plan.asset.bytes,
      });
      downloaded = await dependencies.downloadAsset(plan, (completedBytes, totalBytes) => {
        emit({ phase: 'downloading', version: plan.version, completedBytes, totalBytes });
      });
      emit({ phase: 'verifying', version: plan.version });
      verifyCuaDriverDownload(plan, downloaded);
      emit({ phase: 'installing', version: plan.version });
      installation = await dependencies.installArchive(plan, downloaded.path);
      const runtime = dependencies.probeRuntime(installation.binaryPath);
      if (!runtime.installed || runtime.version !== plan.version) {
        throw new CuaDriverInstallError(
          'runtime-probe-failed',
          'Installed CUA Driver did not expose the expected versioned MCP manifest.'
        );
      }
      const verifiedRuntime: CuaDriverRuntime = {
        ...runtime,
        trusted: true,
        provenance: 'verified-release',
      };
      activation = await options.activate?.(verifiedRuntime);
      await installation.commit();
      emit({ phase: 'ready', version: verifiedRuntime.version });
      return verifiedRuntime;
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try {
        await activation?.rollback();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        await installation?.rollback();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      const failure =
        rollbackErrors.length === 0
          ? error
          : new AggregateError(
              [error, ...rollbackErrors],
              `${error instanceof Error ? error.message : String(error)} Rollback also failed.`
            );
      emit({
        phase: 'failed',
        error: failure instanceof Error ? failure.message : String(failure),
        errorCode: rollbackErrors.length === 0 ? errorCode(error) : 'rollback-failed',
      });
      throw failure;
    } finally {
      await dependencies.cleanup(downloaded).catch(() => undefined);
      try {
        await releaseInstallLock?.();
      } catch (error) {
        console.warn('[CUA Driver] Failed to release the installer lock:', error);
      }
    }
  })().finally(() => {
    activeInstall = null;
  });
  return activeInstall;
}
