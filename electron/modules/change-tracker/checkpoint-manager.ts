/**
 * Named workspace checkpoints + rollback (gap closed vs Reasonix's checkpoint
 * feature). The existing snapshot layer keeps anonymous `snap-<ts>` baselines for
 * diffing/single-file revert; this adds **named** checkpoints with a manifest and a
 * whole-workspace ROLLBACK — the agent's safety net ("roll back files to a named
 * checkpoint"). Built on top of `captureFilesystem` and the same base64url file
 * encoding. New data lives in the app userData workspace bucket. Repository-local
 * checkpoints under `.oria-snapshots` and `.newcc-snapshots` are read-only.
 */

import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'fs/promises';
import path from 'path';
import { randomBytes } from 'crypto';
import { captureFilesystem, LEGACY_SNAPSHOT_DIR, SNAPSHOT_DIR } from './snapshot-manager';
import {
  assertWorkspaceMetadataBoundary,
  requireWorkspaceMetadataDir,
  resolveInsideWorkspace,
  workspaceMetadataDir,
} from './persistence';

const CHECKPOINTS_DIR = 'checkpoints';
const MANIFEST = 'manifest.json';

export interface CheckpointManifest {
  id: string;
  /** User/agent-given label. */
  name: string;
  createdAt: number;
  fileCount: number;
  /** Relative paths captured (content stored alongside). */
  files: string[];
}

export interface RestoreCheckpointResult {
  /** Files written back to their checkpointed content. */
  restored: string[];
  /** Checkpointed files whose content could not be written. */
  failed: string[];
  /** Files present now but not in the checkpoint (added since). */
  addedSince: string[];
  /** Added-since files removed (only when `deleteAdded` was requested). */
  deleted: string[];
}

function checkpointsRoot(rootPath: string): string {
  return path.join(requireWorkspaceMetadataDir(rootPath), CHECKPOINTS_DIR);
}

function checkpointDir(rootPath: string, id: string): string {
  return path.join(checkpointsRoot(rootPath), id);
}

function assertCheckpointId(id: string): void {
  if (!id.startsWith('cp-') || !/^[a-zA-Z0-9._-]+$/.test(id)) {
    throw new Error('Invalid checkpoint id.');
  }
}

function encodeRel(relativePath: string): string {
  return Buffer.from(relativePath).toString('base64url');
}

/** Capture the workspace into a new named checkpoint. */
export async function createCheckpoint(
  rootPath: string,
  name: string,
  now = Date.now()
): Promise<CheckpointManifest> {
  const id = `cp-${now}-${randomBytes(3).toString('hex')}`;
  const finalDir = checkpointDir(rootPath, id);
  const stagingDir = path.join(
    checkpointsRoot(rootPath),
    `.${id}-${randomBytes(3).toString('hex')}.tmp`
  );
  assertWorkspaceMetadataBoundary(rootPath, stagingDir);
  await mkdir(stagingDir, { recursive: true });
  assertWorkspaceMetadataBoundary(rootPath, stagingDir);

  try {
    const tracked = await captureFilesystem(rootPath);
    const files: string[] = [];
    for (const [relativePath, hash] of tracked) {
      if (hash.startsWith('large:')) continue; // skip oversized/binary files
      const absolutePath = resolveInsideWorkspace(rootPath, relativePath);
      if (!absolutePath) continue;
      try {
        const content = await readFile(absolutePath);
        await writeFile(path.join(stagingDir, encodeRel(relativePath)), content);
        files.push(relativePath);
      } catch {
        // unreadable file — skip
      }
    }

    const manifest: CheckpointManifest = {
      id,
      name: name.trim() || id,
      createdAt: now,
      fileCount: files.length,
      files,
    };
    await writeFile(path.join(stagingDir, MANIFEST), JSON.stringify(manifest, null, 2));
    assertWorkspaceMetadataBoundary(rootPath, finalDir);
    await rename(stagingDir, finalDir);
    return manifest;
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** List checkpoints, newest first. */
export async function listCheckpoints(rootPath: string): Promise<CheckpointManifest[]> {
  const locations = checkpointRoots(rootPath);
  const manifests: CheckpointManifest[] = [];
  const seen = new Set<string>();
  for (const location of locations) {
    let ids: string[];
    try {
      ids = (await readdir(location, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('cp-'))
        .map((entry) => entry.name);
      // Unreadable checkpoint location is skipped.
    } catch {
      continue;
    }
    for (const id of ids) {
      if (seen.has(id)) continue;
      try {
        assertCheckpointId(id);
        const directory = resolveInsideWorkspace(location, id);
        if (!directory) continue;
        const raw = (await readRegularFileWithin(directory, MANIFEST)).toString('utf8');
        const manifest = parseManifest(raw, id);
        if (!manifest) continue;
        manifests.push(manifest);
        seen.add(id);
      } catch {
        // Ignore corrupt or unsafe checkpoints.
      }
    }
  }
  return manifests.sort((a, b) => b.createdAt - a.createdAt);
}

interface StoredCheckpoint {
  directory: string;
  manifest: CheckpointManifest;
}

async function readManifest(rootPath: string, id: string): Promise<StoredCheckpoint | null> {
  assertCheckpointId(id);
  for (const root of checkpointRoots(rootPath)) {
    try {
      const directory = resolveInsideWorkspace(root, id);
      if (!directory) continue;
      const raw = (await readRegularFileWithin(directory, MANIFEST)).toString('utf8');
      const manifest = parseManifest(raw, id);
      if (!manifest) continue;
      return { directory, manifest };
    } catch {
      // Try the read-only legacy location next.
    }
  }
  return null;
}

/**
 * Roll the workspace back to a checkpoint: rewrite every checkpointed file to its
 * saved content. Files added AFTER the checkpoint are reported (and only deleted
 * when `deleteAdded` is explicitly requested — deletion is destructive).
 */
export async function restoreCheckpoint(
  rootPath: string,
  id: string,
  options: { deleteAdded?: boolean } = {}
): Promise<RestoreCheckpointResult> {
  const stored = await readManifest(rootPath, id);
  if (!stored) throw new Error(`Checkpoint "${id}" not found.`);
  const { manifest, directory: dir } = stored;

  const restored: string[] = [];
  const failed: string[] = [];
  for (const relativePath of manifest.files) {
    const absolutePath = resolveInsideWorkspace(rootPath, relativePath);
    if (!absolutePath) {
      failed.push(relativePath);
      continue;
    }
    try {
      const content = await readRegularFileWithin(dir, encodeRel(relativePath));
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, content);
      restored.push(relativePath);
    } catch {
      failed.push(relativePath);
    }
  }

  const current = await captureFilesystem(rootPath);
  const checkpointed = new Set(manifest.files);
  const addedSince = [...current.keys()].filter((rel) => !checkpointed.has(rel));

  const deleted: string[] = [];
  if (options.deleteAdded) {
    for (const rel of addedSince) {
      try {
        await rm(path.resolve(rootPath, rel), { force: true });
        deleted.push(rel);
      } catch {
        // ignore
      }
    }
  }

  return {
    restored,
    failed,
    addedSince: options.deleteAdded ? [] : addedSince,
    deleted,
  };
}

export async function deleteCheckpoint(rootPath: string, id: string): Promise<boolean> {
  assertCheckpointId(id);
  const workspaceDir = workspaceMetadataDir(rootPath);
  if (!workspaceDir) return false;
  const directory = path.join(workspaceDir, CHECKPOINTS_DIR, id);
  try {
    assertWorkspaceMetadataBoundary(rootPath, directory);
    const info = await stat(directory);
    if (!info.isDirectory()) return false;
    await rm(directory, { recursive: true, force: true });
    return true;
    // Checkpoint removal failure is reported as not removed.
  } catch {
    return false;
  }
}

function checkpointRoots(rootPath: string): string[] {
  const workspaceDir = workspaceMetadataDir(rootPath);
  const roots: string[] = [];
  if (workspaceDir) {
    const primaryRoot = path.join(workspaceDir, CHECKPOINTS_DIR);
    assertWorkspaceMetadataBoundary(rootPath, primaryRoot);
    roots.push(primaryRoot);
  }
  for (const name of [SNAPSHOT_DIR, LEGACY_SNAPSHOT_DIR]) {
    const root = resolveInsideWorkspace(rootPath, path.join(name, CHECKPOINTS_DIR));
    if (root) roots.push(root);
  }
  return roots;
}

function parseManifest(raw: string, expectedId: string): CheckpointManifest | null {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') return null;
  const manifest = value as Record<string, unknown>;
  if (
    manifest.id !== expectedId ||
    typeof manifest.name !== 'string' ||
    typeof manifest.createdAt !== 'number' ||
    !Number.isFinite(manifest.createdAt) ||
    typeof manifest.fileCount !== 'number' ||
    !Number.isInteger(manifest.fileCount) ||
    manifest.fileCount < 0 ||
    !Array.isArray(manifest.files) ||
    !manifest.files.every((file) => typeof file === 'string') ||
    manifest.fileCount !== manifest.files.length
  ) {
    return null;
  }
  return manifest as unknown as CheckpointManifest;
}

async function readRegularFileWithin(directory: string, fileName: string): Promise<Buffer> {
  const filePath = resolveInsideWorkspace(directory, fileName);
  if (!filePath) throw new Error('Checkpoint metadata path is outside its storage directory.');
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Checkpoint metadata must be a regular file.');
  }
  return readFile(filePath);
}
