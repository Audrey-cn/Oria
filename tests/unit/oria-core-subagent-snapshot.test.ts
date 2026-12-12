// NC 特有功能测试：oriaCoreSubagentSnapshot（G1 方案 a — 子智能体投影 per-session 快照）
import { describe, expect, it } from 'vitest';

import type { OriaCoreSubagentActivityProjection } from '../../src/modules/oria-shell/model/types';
import {
  loadSubagentSnapshot,
  restoreSubagentSnapshotOrEmpty,
  saveSubagentSnapshot,
  type OriaCoreSubagentSnapshotStorage,
} from '../../src/modules/oria-shell/model/oriaCoreSubagentSnapshot';

class MemoryStorage implements OriaCoreSubagentSnapshotStorage {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }
}

const PROJECTION: OriaCoreSubagentActivityProjection = {
  open: [
    {
      id: 'task-a',
      displayName: '搜索代码库',
      status: 'active',
      objective: '定位 renderer 渲染路径',
      startedAt: '2026-08-27T02:00:00.000Z',
    },
  ],
  groups: [
    {
      anchorMessageId: 'hermes-1756-0',
      items: [
        {
          id: 'task-b',
          displayName: '修复类型',
          status: 'done',
          result: 'tsc 通过',
          startedAt: '2026-08-27T01:58:00.000Z',
          completedAt: '2026-08-27T01:59:00.000Z',
        },
      ],
    },
  ],
};

const RESTORED_PROJECTION = {
  ...PROJECTION,
  open: [{ ...PROJECTION.open[0], status: 'interrupted' }],
};

it('preserves failed and timed-out worker results after reopening a conversation', () => {
  const storage = new MemoryStorage();
  const items = [
    { id: 'failed', displayName: 'Failed', status: 'error' as const, result: 'Provider failed' },
    { id: 'timeout', displayName: 'Timed out', status: 'timeout' as const, result: 'No progress' },
  ];
  saveSubagentSnapshot(
    'terminal-session',
    { open: [], groups: [{ anchorMessageId: 'assistant-message', items }] },
    storage
  );
  expect(loadSubagentSnapshot('terminal-session', storage)?.groups[0].items).toEqual(items);
});

describe('oriaCoreSubagentSnapshot', () => {
  it('恢复时将未完成任务标记为中断，保留任务内容和已完成分组', () => {
    const storage = new MemoryStorage();
    saveSubagentSnapshot('session-1', PROJECTION, storage);
    expect(loadSubagentSnapshot('session-1', storage)).toEqual(RESTORED_PROJECTION);
  });

  it('restoreSubagentSnapshotOrEmpty 缺失时回退空投影', () => {
    const storage = new MemoryStorage();
    expect(restoreSubagentSnapshotOrEmpty('session-none', storage)).toEqual({
      open: [],
      groups: [],
    });
  });

  it('空投影 = 删除快照（不留空键、索引剔除）', () => {
    const storage = new MemoryStorage();
    saveSubagentSnapshot('session-1', PROJECTION, storage);
    const sizeAfterSave = storage.size;
    saveSubagentSnapshot('session-1', { open: [], groups: [] }, storage);
    expect(loadSubagentSnapshot('session-1', storage)).toBeNull();
    expect(storage.size).toBeLessThan(sizeAfterSave);
  });

  it('损坏 JSON / 非法形状回退空或 null，不抛错', () => {
    const storage = new MemoryStorage();
    storage.setItem('new-cc-hermes-subagent-snapshot:session-bad', '{not json');
    expect(loadSubagentSnapshot('session-bad', storage)).toBeNull();

    storage.setItem(
      'new-cc-hermes-subagent-snapshot:session-partial',
      JSON.stringify({ open: [{ id: 'x', displayName: 'X', status: 'bogus' }], groups: 'nope' })
    );
    // 非法 status 的 doc 被丢弃；非法 groups 丢弃 → 空投影（非 null：键存在且顶层可解析）
    expect(loadSubagentSnapshot('session-partial', storage)).toEqual({ open: [], groups: [] });
  });

  it('storage 不可用（undefined）静默降级：写不抛、读返 null', () => {
    expect(() => saveSubagentSnapshot('session-1', PROJECTION, undefined)).not.toThrow();
    expect(loadSubagentSnapshot('session-1', undefined)).toBeNull();
    expect(restoreSubagentSnapshotOrEmpty('session-1', undefined)).toEqual({
      open: [],
      groups: [],
    });
  });

  it('超过 50 会话时按最旧淘汰，索引不膨胀', () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < 55; i += 1) {
      saveSubagentSnapshot(`session-${i}`, PROJECTION, storage);
    }
    // 最旧 5 个被淘汰
    expect(loadSubagentSnapshot('session-0', storage)).toBeNull();
    expect(loadSubagentSnapshot('session-4', storage)).toBeNull();
    // 最新保留
    expect(loadSubagentSnapshot('session-54', storage)).toEqual(RESTORED_PROJECTION);
    // 50 个快照键 + 1 个 __sessions 索引键 = 51（索引是单键存整个数组）
    expect(storage.size).toBe(51);
  });

  it('重复保存同一会话不产生重复索引项', () => {
    const storage = new MemoryStorage();
    saveSubagentSnapshot('session-1', PROJECTION, storage);
    saveSubagentSnapshot('session-1', PROJECTION, storage);
    const indexRaw = storage.getItem('oria:subagent-snapshot:__sessions');
    expect(JSON.parse(indexRaw ?? '[]')).toEqual(['session-1']);
  });
});
