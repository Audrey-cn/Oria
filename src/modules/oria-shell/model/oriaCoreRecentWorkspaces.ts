import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import {
  canonicalOriaCoreWorkspaceRoot,
  oriaCoreLogicalProjectKey,
  type OriaCoreLogicalProject,
} from './oriaCoreLogicalProjects';

export interface OriaCoreRecentWorkspace {
  logicalRootKey: string;
  rootPath: string;
  profile: string | null;
  logicalProjectId: string | null;
  lastSelectedAt: string;
}

export const ORIA_CORE_RECENT_WORKSPACES_KEY = 'oria:recent-workspaces:v1';
const LEGACY_ORIA_CORE_RECENT_WORKSPACES_KEY = 'new-cc:hermes-recent-workspaces:v1';
export const ORIA_CORE_RECENT_WORKSPACES_LIMIT = 20;

interface StoredRecentWorkspaceEnvelope {
  version: 1;
  entries: OriaCoreRecentWorkspace[];
}

function resolveStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function removeStoredValue(storage: Storage): void {
  try {
    storage.removeItem(LEGACY_ORIA_CORE_RECENT_WORKSPACES_KEY);
    storage.removeItem(ORIA_CORE_RECENT_WORKSPACES_KEY);
  } catch {
    // Storage can be unavailable or read-only (for example in private mode).
  }
}

function isAbsoluteRoot(rootPath: string): boolean {
  return rootPath.startsWith('/') || /^[A-Za-z]:\//.test(rootPath) || rootPath.startsWith('//');
}

function isExactIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function isStoredRecentWorkspace(value: unknown): value is OriaCoreRecentWorkspace {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<OriaCoreRecentWorkspace>;
  if (
    typeof entry.rootPath !== 'string' ||
    entry.rootPath.length === 0 ||
    !isAbsoluteRoot(entry.rootPath) ||
    canonicalOriaCoreWorkspaceRoot(entry.rootPath) !== entry.rootPath ||
    entry.logicalRootKey !== oriaCoreLogicalProjectKey(entry.rootPath) ||
    (entry.profile !== null && typeof entry.profile !== 'string') ||
    (entry.logicalProjectId !== null && typeof entry.logicalProjectId !== 'string') ||
    !isExactIsoTimestamp(entry.lastSelectedAt)
  ) {
    return false;
  }
  return true;
}

function sortNewestFirst(entries: readonly OriaCoreRecentWorkspace[]): OriaCoreRecentWorkspace[] {
  return [...entries].sort(
    (left, right) => Date.parse(right.lastSelectedAt) - Date.parse(left.lastSelectedAt)
  );
}

function normalizeEntries(entries: readonly OriaCoreRecentWorkspace[]): OriaCoreRecentWorkspace[] {
  const newestByRoot = new Map<string, OriaCoreRecentWorkspace>();
  for (const entry of sortNewestFirst(entries)) {
    if (!newestByRoot.has(entry.logicalRootKey)) newestByRoot.set(entry.logicalRootKey, entry);
  }
  return [...newestByRoot.values()].slice(0, ORIA_CORE_RECENT_WORKSPACES_LIMIT);
}

export function readOriaCoreRecentWorkspaces(storage?: Storage): OriaCoreRecentWorkspace[] {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) return [];

  let raw: string | null;
  try {
    raw = readMigratedStorageItem(
      ORIA_CORE_RECENT_WORKSPACES_KEY,
      LEGACY_ORIA_CORE_RECENT_WORKSPACES_KEY,
      resolvedStorage
    );
  } catch {
    return [];
  }
  if (raw === null) return [];

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as { version?: unknown }).version !== 1 ||
      !Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      throw new Error('Invalid recent workspace envelope');
    }
    const entries = (parsed as { entries: unknown[] }).entries;
    if (!entries.every(isStoredRecentWorkspace)) throw new Error('Invalid recent workspace entry');
    return normalizeEntries(entries);
  } catch {
    removeStoredValue(resolvedStorage);
    return [];
  }
}

export function recordOriaCoreRecentWorkspace(
  input: Omit<OriaCoreRecentWorkspace, 'logicalRootKey' | 'lastSelectedAt'> & {
    selectedAt?: Date;
  },
  storage?: Storage
): OriaCoreRecentWorkspace[] {
  if (typeof input.rootPath !== 'string') {
    throw new TypeError('Oria Core recent workspace root must be an absolute non-empty path');
  }
  const rootPath = canonicalOriaCoreWorkspaceRoot(input.rootPath);
  if (!isAbsoluteRoot(rootPath)) {
    throw new TypeError('Oria Core recent workspace root must be an absolute non-empty path');
  }
  if (
    (input.profile !== null && typeof input.profile !== 'string') ||
    (input.logicalProjectId !== null && typeof input.logicalProjectId !== 'string')
  ) {
    throw new TypeError('Oria Core recent workspace fields must be nullable strings');
  }

  const selectedAt = input.selectedAt ?? new Date();
  if (!(selectedAt instanceof Date) || Number.isNaN(selectedAt.getTime())) {
    throw new TypeError('Oria Core recent workspace selection time must be valid');
  }
  const next: OriaCoreRecentWorkspace = {
    logicalRootKey: oriaCoreLogicalProjectKey(rootPath),
    rootPath,
    profile: input.profile,
    logicalProjectId: input.logicalProjectId,
    lastSelectedAt: selectedAt.toISOString(),
  };
  const current = readOriaCoreRecentWorkspaces(storage);
  const entries = normalizeEntries([
    next,
    ...current.filter((entry) => entry.logicalRootKey !== next.logicalRootKey),
  ]);
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) return entries;
  try {
    const envelope: StoredRecentWorkspaceEnvelope = { version: 1, entries };
    writeMigratedStorageItem(
      ORIA_CORE_RECENT_WORKSPACES_KEY,
      JSON.stringify(envelope),
      LEGACY_ORIA_CORE_RECENT_WORKSPACES_KEY,
      resolvedStorage
    );
  } catch {
    // Return the computed MRU even when persistence is unavailable.
  }
  return entries;
}

export function orderOriaCoreLogicalProjectsByRecent(
  projects: readonly OriaCoreLogicalProject[],
  recent: readonly OriaCoreRecentWorkspace[]
): OriaCoreLogicalProject[] {
  const rankByRoot = new Map<string, number>();
  const validRecent = recent.filter((entry) => isExactIsoTimestamp(entry.lastSelectedAt));
  for (const [rank, entry] of sortNewestFirst(validRecent).entries()) {
    if (!rankByRoot.has(entry.logicalRootKey)) rankByRoot.set(entry.logicalRootKey, rank);
  }

  return projects
    .map((project, index) => ({ project, index, rank: rankByRoot.get(project.logicalRootKey) }))
    .sort((left, right) => {
      const leftRank = left.rank ?? Number.POSITIVE_INFINITY;
      const rightRank = right.rank ?? Number.POSITIVE_INFINITY;
      return leftRank - rightRank || left.index - right.index;
    })
    .map(({ project }) => project);
}
