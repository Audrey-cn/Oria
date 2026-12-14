import { promises as fs, type Dirent } from 'fs';
import path from 'path';
import {
  REPO_MAP_CACHE_TTL_MS,
  REPO_MAP_FILES_WALK_LIMIT,
  REPO_MAP_MAX_FILE_BYTES,
} from './constants';
import type { RepoMapFileInput } from './repo-map';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  'references',
  '.log',
  'tmp',
  'test-results',
  'output',
  '.oria-snapshots',
  '.newcc-snapshots',
  '.reasonix',
  '.vscode',
  '.idea',
  '__pycache__',
  'venv',
  '.venv',
  'target',
]);

const MAX_WALK_DEPTH = 8;

interface CacheEntry {
  expiresAt: number;
  files: RepoMapFileInput[];
}

const cache = new Map<string, CacheEntry>();

/** Monotonic-ish clock; Date.now is unavailable in some sandboxes' workflow VMs
 * but the Electron main process has it. Guard defensively. */
function now(): number {
  try {
    return Date.now();
  } catch {
    return 0;
  }
}

/**
 * Gather a bounded set of source files under `rootPath` for the repo map.
 * Breadth-first, skips heavy/generated dirs, caps file count and per-file size,
 * and caches per root for a short TTL so it is not re-walked on every turn.
 */
export async function gatherRepoMapFiles(rootPath: string): Promise<RepoMapFileInput[]> {
  const cached = cache.get(rootPath);
  const ts = now();
  if (cached && cached.expiresAt > ts) return cached.files;

  const files: RepoMapFileInput[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];

  while (queue.length > 0 && files.length < REPO_MAP_FILES_WALK_LIMIT) {
    const { dir, depth } = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
      // Unreadable directory is skipped during repo-map walking.
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= REPO_MAP_FILES_WALK_LIMIT) break;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        if (depth < MAX_WALK_DEPTH) queue.push({ dir: fullPath, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SOURCE_EXTENSIONS.has(ext)) continue;
      if (entry.name.endsWith('.d.ts')) continue; // declaration files add little to a map
      try {
        const stat = await fs.stat(fullPath);
        if (stat.size > REPO_MAP_MAX_FILE_BYTES) continue;
        const content = await fs.readFile(fullPath, 'utf8');
        files.push({ relPath: path.relative(rootPath, fullPath), content });
      } catch {
        /* unreadable file — skip */
      }
    }
  }

  cache.set(rootPath, { expiresAt: ts + REPO_MAP_CACHE_TTL_MS, files });
  return files;
}

/** Test/maintenance hook: drop the walk cache. */
export function clearRepoMapCache(): void {
  cache.clear();
}
