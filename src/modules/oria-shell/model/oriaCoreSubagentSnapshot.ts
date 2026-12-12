import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
// NC 特有功能（不参与镜像对账）：子智能体投影的 per-session localStorage 快照。
// G1 方案 a（2026-08-27 裁决）：Codex 子智能体历史来自其 Rust 侧会话存储，Oria 以
// 渲染层快照达成「切会话/重启恢复」的等价体验 —— 不动 hermes gateway 协议（方案 b
// 的跨进程桥接维持不做，见缺口登记册）。诚实边界：仅本机本渲染端、会话数有界。
import type {
  OriaCoreSubagentActivityDoc,
  OriaCoreSubagentActivityGroup,
  OriaCoreSubagentActivityProjection,
  OriaCoreSubagentActivityStatus,
} from './types';
import {
  emptyOriaCoreSubagentActivityProjection,
  interruptOriaCoreSubagentActivity,
} from './projectOriaCoreSubagentActivity';

export interface OriaCoreSubagentSnapshotStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const SNAPSHOT_PREFIX = 'oria:subagent-snapshot:';
const LEGACY_SNAPSHOT_PREFIX = 'new-cc-hermes-subagent-snapshot:';
const SNAPSHOT_INDEX_KEY = `${SNAPSHOT_PREFIX}__sessions`;
const LEGACY_SNAPSHOT_INDEX_KEY = `${LEGACY_SNAPSHOT_PREFIX}__sessions`;
/** 保留快照的会话数上限：超出时按最旧淘汰（索引数组维护，不扫全量 storage）。 */
const MAX_SNAPSHOT_SESSIONS = 50;

const VALID_STATUSES: readonly OriaCoreSubagentActivityStatus[] = [
  'active',
  'updated',
  'done',
  'interrupted',
  'error',
  'timeout',
];

function defaultStorage(): OriaCoreSubagentSnapshotStorage | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.localStorage;
}

function resolveStorage(
  storage: OriaCoreSubagentSnapshotStorage | undefined,
  hasExplicitStorage: boolean
): OriaCoreSubagentSnapshotStorage | undefined {
  return hasExplicitStorage ? storage : defaultStorage();
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseDoc(value: unknown): OriaCoreSubagentActivityDoc | null {
  const doc = record(value);
  if (!doc) return null;
  if (typeof doc.id !== 'string' || doc.id.length === 0) return null;
  if (typeof doc.displayName !== 'string') return null;
  const status = doc.status;
  if (
    typeof status !== 'string' ||
    !VALID_STATUSES.includes(status as OriaCoreSubagentActivityStatus)
  ) {
    return null;
  }
  return {
    id: doc.id,
    displayName: doc.displayName,
    status: status as OriaCoreSubagentActivityStatus,
    objective: optionalString(doc.objective),
    result: optionalString(doc.result),
    startedAt: optionalString(doc.startedAt),
    completedAt: optionalString(doc.completedAt),
    ...(Array.isArray(doc.toolCalls)
      ? {
          toolCalls: doc.toolCalls.slice(-100).flatMap((value) => {
            const tool = record(value);
            return typeof tool?.name === 'string' && tool.name.trim()
              ? [
                  {
                    name: tool.name.slice(0, 256),
                    preview: optionalString(tool.preview)?.slice(0, 4000),
                  },
                ]
              : [];
          }),
        }
      : {}),
  };
}

function parseGroup(value: unknown): OriaCoreSubagentActivityGroup | null {
  const group = record(value);
  if (!group) return null;
  if (typeof group.anchorMessageId !== 'string' || !Array.isArray(group.items)) return null;
  const items = group.items
    .map(parseDoc)
    .filter((doc): doc is OriaCoreSubagentActivityDoc => doc !== null);
  return { anchorMessageId: group.anchorMessageId, items };
}

function readIndex(storage: OriaCoreSubagentSnapshotStorage): string[] {
  try {
    const raw = readMigratedStorageItem(SNAPSHOT_INDEX_KEY, LEGACY_SNAPSHOT_INDEX_KEY, storage);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

/**
 * 保存一个会话的子智能体投影快照。空投影 = 删除该会话快照（不留空键）。
 * storage 不可用或抛错时静默降级 —— 快照缺失只影响恢复面，不影响实时投影。
 */
export function saveSubagentSnapshot(
  sessionId: string,
  projection: OriaCoreSubagentActivityProjection,
  storage?: OriaCoreSubagentSnapshotStorage
): void {
  const activeStorage = resolveStorage(storage, arguments.length >= 3);
  if (!activeStorage || sessionId.length === 0) return;
  const isEmpty = projection.open.length === 0 && projection.groups.length === 0;
  try {
    const key = SNAPSHOT_PREFIX + sessionId;
    if (isEmpty) {
      activeStorage.removeItem(LEGACY_SNAPSHOT_PREFIX + sessionId);
      activeStorage.removeItem(key);
      const remaining = readIndex(activeStorage).filter((id) => id !== sessionId);
      writeMigratedStorageItem(
        SNAPSHOT_INDEX_KEY,
        JSON.stringify(remaining),
        LEGACY_SNAPSHOT_INDEX_KEY,
        activeStorage
      );
      return;
    }
    writeMigratedStorageItem(
      key,
      JSON.stringify(projection),
      LEGACY_SNAPSHOT_PREFIX + sessionId,
      activeStorage
    );
    const index = readIndex(activeStorage).filter((id) => id !== sessionId);
    index.push(sessionId);
    while (index.length > MAX_SNAPSHOT_SESSIONS) {
      const evicted = index.shift();
      if (evicted) {
        activeStorage.removeItem(LEGACY_SNAPSHOT_PREFIX + evicted);
        activeStorage.removeItem(SNAPSHOT_PREFIX + evicted);
      }
    }
    writeMigratedStorageItem(
      SNAPSHOT_INDEX_KEY,
      JSON.stringify(index),
      LEGACY_SNAPSHOT_INDEX_KEY,
      activeStorage
    );
  } catch {
    // localStorage 不可用（隐私模式/配额）—— 实时投影不受影响。
  }
}

/**
 * 读取一个会话的子智能体投影快照；缺失或损坏返回 null（调用方回退空投影）。
 */
export function loadSubagentSnapshot(
  sessionId: string,
  storage?: OriaCoreSubagentSnapshotStorage
): OriaCoreSubagentActivityProjection | null {
  const activeStorage = resolveStorage(storage, arguments.length >= 2);
  if (!activeStorage || sessionId.length === 0) return null;
  try {
    const raw = readMigratedStorageItem(
      SNAPSHOT_PREFIX + sessionId,
      LEGACY_SNAPSHOT_PREFIX + sessionId,
      activeStorage
    );
    if (!raw) return null;
    const parsed = record(JSON.parse(raw));
    if (!parsed) return null;
    const open = Array.isArray(parsed.open)
      ? parsed.open.map(parseDoc).filter((doc): doc is OriaCoreSubagentActivityDoc => doc !== null)
      : [];
    const groups = Array.isArray(parsed.groups)
      ? parsed.groups
          .map(parseGroup)
          .filter((group): group is OriaCoreSubagentActivityGroup => group !== null)
      : [];
    return interruptOriaCoreSubagentActivity({ open, groups });
  } catch {
    return null;
  }
}

/** hydrate/重置点的便捷形态：恢复快照或回退空投影。 */
export function restoreSubagentSnapshotOrEmpty(
  sessionId: string,
  storage?: OriaCoreSubagentSnapshotStorage | undefined
): OriaCoreSubagentActivityProjection {
  const activeStorage = resolveStorage(storage, arguments.length >= 2);
  return (
    loadSubagentSnapshot(sessionId, activeStorage) ?? emptyOriaCoreSubagentActivityProjection()
  );
}
