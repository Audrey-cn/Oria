import { createHash, randomUUID } from 'crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises';
import path from 'path';
import {
  assertWorkspaceMetadataBoundary,
  requireWorkspaceMetadataDir,
  resolveInsideWorkspace,
  workspaceMetadataDir,
} from './persistence';

/**
 * Filesystem snapshot capture & restore logic.
 * Used when git is unavailable or as a fallback mechanism.
 */

const SNAPSHOT_DIR = '.oria-snapshots';
const LEGACY_SNAPSHOT_DIR = '.newcc-snapshots';
const MAX_SNAPSHOT_FILES = 800;
const MAX_FILE_BYTES = 512 * 1024;

const IGNORED_DIRS = new Set([
  '.git',
  SNAPSHOT_DIR,
  LEGACY_SNAPSHOT_DIR,
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.vite',
  '.turbo',
  'coverage',
]);

export { SNAPSHOT_DIR, LEGACY_SNAPSHOT_DIR, MAX_SNAPSHOT_FILES, MAX_FILE_BYTES, IGNORED_DIRS };

// ── capture ────────────────────────────────────────────────────────

/**
 * Walk the filesystem and return a Map<relativePath, hash> of file contents.
 */
export async function captureFilesystem(rootPath: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  await walk(rootPath, rootPath, files);
  return files;
}

// ── snapshot persistence ───────────────────────────────────────────

/**
 * Persist tracked files to an on-disk snapshot directory.
 * Returns the snapshot directory path.
 */
export async function saveSnapshotFiles(
  rootPath: string,
  trackedFiles: Map<string, string>
): Promise<string> {
  const finalDir = snapshotDir(rootPath);
  const snapshotRoot = path.dirname(finalDir);
  const stagingDir = path.join(snapshotRoot, `.${path.basename(finalDir)}-${randomUUID()}.tmp`);
  assertWorkspaceMetadataBoundary(rootPath, stagingDir);
  await mkdir(stagingDir, { recursive: true });
  assertWorkspaceMetadataBoundary(rootPath, stagingDir);
  const entry = path.join(stagingDir, 'index.json');

  const entries: Array<{ relativePath: string; hash: string }> = [];
  try {
    for (const [relativePath, hash] of trackedFiles) {
      const absolutePath = resolveInsideWorkspace(rootPath, relativePath);
      if (!absolutePath) continue;
      const snapshotFile = path.join(stagingDir, Buffer.from(relativePath).toString('base64url'));
      try {
        const sourceInfo = await lstat(absolutePath);
        if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) continue;
        const content = await readFile(absolutePath);
        await writeFile(snapshotFile, content);
        entries.push({ relativePath, hash });
      } catch {
        // Skip files that can't be read or written during snapshotting.
      }
    }

    await writeFile(entry, JSON.stringify(entries, null, 2));
    assertWorkspaceMetadataBoundary(rootPath, finalDir);
    await rename(stagingDir, finalDir);
    return finalDir;
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

// ── restore ────────────────────────────────────────────────────────

/**
 * Restore a single file from the latest available snapshot.
 * Throws if no snapshot content can be found.
 */
export async function restoreSnapshotFile(
  rootPath: string,
  absoluteFile: string,
  relativePath: string
): Promise<void> {
  const expectedFile = resolveInsideWorkspace(rootPath, relativePath);
  if (!expectedFile || path.resolve(absoluteFile) !== expectedFile) {
    throw new Error('Snapshot target is outside the selected workspace.');
  }

  // New userData snapshots take precedence, while repository-local snapshots
  // remain available as a read-only compatibility source.
  const snapshots = await listSnapshotDirectories(rootPath);
  if (snapshots.length === 0) {
    throw new Error('No snapshot found for this workspace.');
  }

  // Try each snapshot directory (newest first)
  for (const snapshot of snapshots) {
    try {
      const content = await readSnapshotPayload(snapshot, relativePath);
      await mkdir(path.dirname(absoluteFile), { recursive: true });
      await writeFile(absoluteFile, content);
      return; // Success
    } catch {
      continue; // Try next snapshot
    }
  }

  throw new Error(`No snapshot content found for "${relativePath}".`);
}

/**
 * Read a file's baseline content from the latest available snapshot (newest
 * first), without writing anything. Returns undefined if no snapshot content
 * exists for the path (e.g. a newly-added file). Used to synthesize a real
 * unified diff for the non-git backend.
 */
export async function readSnapshotFileContent(
  rootPath: string,
  relativePath: string
): Promise<string | undefined> {
  if (!resolveInsideWorkspace(rootPath, relativePath)) return undefined;
  const snapshots = await listSnapshotDirectories(rootPath);
  for (const snapshot of snapshots) {
    try {
      const buffer = await readSnapshotPayload(snapshot, relativePath);
      return buffer.toString('utf8');
      // Unreadable snapshot file is skipped for this path.
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Garbage-collect old snapshot directories, keeping only the newest `keep`.
 * Best-effort; errors are swallowed.
 */
export async function pruneSnapshots(rootPath: string, keep = 3): Promise<void> {
  const workspaceDir = workspaceMetadataDir(rootPath);
  if (!workspaceDir) return;
  const snapRoot = path.join(workspaceDir, 'snapshots');
  try {
    assertWorkspaceMetadataBoundary(rootPath, snapRoot);
    const dirs = (await readdir(snapRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, timestamp: parseSnapshotTimestamp(entry.name) }))
      .filter((entry): entry is { name: string; timestamp: number } => entry.timestamp !== null)
      .sort(
        (left, right) => right.timestamp - left.timestamp || right.name.localeCompare(left.name)
      )
      .map((entry) => entry.name);
    for (const stale of dirs.slice(keep)) {
      const stalePath = path.join(snapRoot, stale);
      assertWorkspaceMetadataBoundary(rootPath, stalePath);
      await rm(stalePath, { recursive: true, force: true }).catch(() => {
        // Best-effort cleanup: stale snapshot may already be gone or locked.
        console.debug('[change-tracker] failed to prune snapshot dir:', stale);
      });
    }
  } catch {
    // No snapshot root yet — nothing to prune.
  }
}

// ── internal helpers ────────────────────────────────────────────────

function snapshotDir(rootPath: string): string {
  return path.join(
    requireWorkspaceMetadataDir(rootPath),
    'snapshots',
    `snap-${Date.now()}-${randomUUID()}`
  );
}

interface SnapshotDirectory {
  root: string;
  name: string;
  priority: number;
  timestamp: number;
  files: Set<string>;
}

async function listSnapshotDirectories(rootPath: string): Promise<SnapshotDirectory[]> {
  const workspaceDir = workspaceMetadataDir(rootPath);
  const roots: Array<{ root: string; priority: number }> = [];
  if (workspaceDir) {
    const primaryRoot = path.join(workspaceDir, 'snapshots');
    assertWorkspaceMetadataBoundary(rootPath, primaryRoot);
    roots.push({ root: primaryRoot, priority: 0 });
  }
  for (const [index, name] of [SNAPSHOT_DIR, LEGACY_SNAPSHOT_DIR].entries()) {
    const root = resolveInsideWorkspace(rootPath, name);
    if (root) roots.push({ root, priority: index + 1 });
  }

  const snapshots: SnapshotDirectory[] = [];
  for (const location of roots) {
    try {
      const entries = await readdir(location.root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const timestamp = parseSnapshotTimestamp(entry.name);
        if (timestamp === null) continue;
        const snapshotDirectory = resolveInsideWorkspace(location.root, entry.name);
        if (!snapshotDirectory) continue;
        const files = await readSnapshotIndex(snapshotDirectory);
        if (!files) continue;
        snapshots.push({
          root: location.root,
          name: entry.name,
          priority: location.priority,
          timestamp,
          files,
        });
      }
    } catch {
      // Missing/corrupt snapshot roots are treated as empty.
    }
  }

  return snapshots.sort((left, right) => {
    const byStoragePriority = left.priority - right.priority;
    return (
      byStoragePriority || right.timestamp - left.timestamp || right.name.localeCompare(left.name)
    );
  });
}

async function readSnapshotPayload(
  snapshot: SnapshotDirectory,
  relativePath: string
): Promise<Buffer> {
  if (!snapshot.files.has(relativePath)) {
    throw new Error('Snapshot index does not contain the requested file.');
  }
  const snapshotDirectory = resolveInsideWorkspace(snapshot.root, snapshot.name);
  if (!snapshotDirectory) throw new Error('Snapshot directory is outside its storage root.');
  const encodedPath = Buffer.from(relativePath).toString('base64url');
  const snapshotFile = resolveInsideWorkspace(snapshotDirectory, encodedPath);
  if (!snapshotFile) throw new Error('Snapshot payload is outside its storage directory.');
  const info = await lstat(snapshotFile);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Snapshot payload must be a regular file.');
  }
  return readFile(snapshotFile);
}

async function readSnapshotIndex(snapshotDirectory: string): Promise<Set<string> | null> {
  const indexFile = resolveInsideWorkspace(snapshotDirectory, 'index.json');
  if (!indexFile) return null;
  try {
    const info = await lstat(indexFile);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const value: unknown = JSON.parse(await readFile(indexFile, 'utf8'));
    if (!Array.isArray(value)) return null;
    const files = new Set<string>();
    for (const item of value) {
      if (!item || typeof item !== 'object') return null;
      const entry = item as Record<string, unknown>;
      if (typeof entry.relativePath !== 'string' || typeof entry.hash !== 'string') return null;
      if (!entry.relativePath || entry.relativePath.includes('\0')) return null;
      files.add(entry.relativePath);
    }
    return files;
    // Malformed snapshot manifest is treated as empty.
  } catch {
    return null;
  }
}

function parseSnapshotTimestamp(name: string): number | null {
  const match = /^snap-(\d+)(?:-[a-zA-Z0-9-]+)?$/.exec(name);
  if (!match) return null;
  const timestamp = Number(match[1]);
  return Number.isSafeInteger(timestamp) ? timestamp : null;
}

async function walk(
  rootPath: string,
  currentPath: string,
  files: Map<string, string>
): Promise<void> {
  if (files.size >= MAX_SNAPSHOT_FILES) return;

  let entries;
  try {
    entries = await readdir(currentPath, { withFileTypes: true });
    // Unreadable snapshot directory is skipped.
  } catch {
    return;
  }

  for (const entry of entries) {
    if (files.size >= MAX_SNAPSHOT_FILES) return;
    if (entry.name.startsWith('.') && entry.name !== '.env') continue;
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;

    const absolutePath = path.join(currentPath, entry.name);
    const relativePath = path.relative(rootPath, absolutePath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      await walk(rootPath, absolutePath, files);
      continue;
    }

    if (!entry.isFile()) continue;

    try {
      const info = await stat(absolutePath);
      if (info.size > MAX_FILE_BYTES) {
        files.set(relativePath, `large:${info.size}:${info.mtimeMs}`);
        continue;
      }
      const buffer = await readFile(absolutePath);
      files.set(relativePath, createHash('sha1').update(buffer).digest('hex'));
    } catch {
      // Ignore files that are removed or locked during snapshotting.
    }
  }
}
