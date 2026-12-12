import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { renameSyncWithRetry } from '../../shared/durable-fs';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import { workspaceDotfileRelativePath } from '../../shared/workspace-dotfiles';
import type { MemoryItem } from './types';

export { WORKSPACE_MEMORY_RELATIVE_PATH } from '../../shared/workspace-dotfiles';

interface LegacyMemoryFile {
  version?: number;
  items?: MemoryItem[];
}

export interface LegacyMemoryMigrationResult {
  migratedCount: number;
  remainingCount: number;
  /** Legacy globals are intentionally inert until a user assigns a workspace. */
  unassignedGlobalCount: number;
}

export function workspaceMemoryPath(workspaceRoot: string): string {
  return join(resolve(workspaceRoot), workspaceDotfileRelativePath(workspaceRoot, 'memory.md'));
}

function writeFileAtomically(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, content, 'utf-8');
    renameSyncWithRetry(tempPath, filePath);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export function appendWorkspaceMemory(workspaceRoot: string, markdown: string): string {
  return appendMemoryFile(workspaceMemoryPath(workspaceRoot), markdown);
}

function appendMemoryFile(target: string, markdown: string): string {
  const current = existsSync(target) ? readFileSync(target, 'utf-8').trimEnd() : '';
  const addition = markdown.trim();
  if (!addition) return target;
  writeFileAtomically(target, [current, addition].filter(Boolean).join('\n\n') + '\n');
  return target;
}

function migrationMarker(item: MemoryItem): string {
  const identity = item.id || createHash('sha256').update(item.text).digest('hex').slice(0, 24);
  const safeIdentity = identity.replace(/[^a-zA-Z0-9._:-]/g, '-');
  return `<!-- newcc-legacy-memory:${safeIdentity} -->`;
}

function isMatchingProjectItem(item: unknown, workspaceRoot: string): item is MemoryItem {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Partial<MemoryItem>;
  if (typeof candidate.text !== 'string' || !candidate.text.trim()) return false;
  return (
    candidate.scope === 'project' &&
    typeof candidate.projectId === 'string' &&
    pathsReferToSameLocation(resolve(candidate.projectId), resolve(workspaceRoot))
  );
}

/**
 * One-way compatibility import from the pre-workspace JSON store. Items belonging
 * to this workspace are appended to the canonical workspace Markdown file, then
 * removed from the JSON file. Other workspaces stay in the legacy file until that
 * workspace is opened. Legacy globals remain inert until a user explicitly assigns
 * them to a workspace; guessing would contaminate the first workspace opened.
 */
export function migrateLegacyMemory(
  workspaceRoot: string,
  legacyFilePath: string
): LegacyMemoryMigrationResult {
  if (!existsSync(legacyFilePath)) {
    return { migratedCount: 0, remainingCount: 0, unassignedGlobalCount: 0 };
  }

  let legacy: LegacyMemoryFile;
  try {
    legacy = JSON.parse(readFileSync(legacyFilePath, 'utf-8')) as LegacyMemoryFile;
  } catch {
    return { migratedCount: 0, remainingCount: 0, unassignedGlobalCount: 0 };
  }

  const items = Array.isArray(legacy.items) ? legacy.items : [];
  const unassignedGlobalCount = items.filter((item) => item?.scope === 'global').length;
  const migrating = items.filter((item) => isMatchingProjectItem(item, workspaceRoot));
  if (migrating.length === 0) {
    return { migratedCount: 0, remainingCount: items.length, unassignedGlobalCount };
  }

  const target = workspaceMemoryPath(workspaceRoot);
  const existing = existsSync(target) ? readFileSync(target, 'utf-8') : '';
  const additions = migrating
    .filter((item) => !existing.includes(migrationMarker(item)))
    .map((item) => [migrationMarker(item), `- (${item.kind}) ${item.text.trim()}`].join('\n'));
  if (additions.length > 0) {
    appendMemoryFile(target, ['## Migrated memory', '', ...additions].join('\n'));
  }

  const migratingSet = new Set(migrating);
  const remaining = items.filter((item) => !migratingSet.has(item));
  if (remaining.length === 0) {
    unlinkSync(legacyFilePath);
  } else {
    writeFileAtomically(
      legacyFilePath,
      JSON.stringify({ ...legacy, version: 3, items: remaining }, null, 2)
    );
  }

  return {
    migratedCount: migrating.length,
    remainingCount: remaining.length,
    unassignedGlobalCount,
  };
}

export function readWorkspaceMemoryFile(workspaceRoot: string, legacyFilePath?: string) {
  if (legacyFilePath) {
    try {
      migrateLegacyMemory(workspaceRoot, legacyFilePath);
    } catch {
      // Compatibility migration must not make memory a runtime dependency. The
      // legacy file is left untouched unless the canonical write succeeds.
    }
  }
  const relativePath = workspaceDotfileRelativePath(workspaceRoot, 'memory.md');
  try {
    return { relativePath, content: readFileSync(join(workspaceRoot, relativePath), 'utf-8') };
  } catch {
    return { relativePath, content: '' };
  }
}

export function readWorkspaceMemory(workspaceRoot: string, legacyFilePath?: string): string {
  return readWorkspaceMemoryFile(workspaceRoot, legacyFilePath).content;
}
