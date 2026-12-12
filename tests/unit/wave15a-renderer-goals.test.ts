import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupGoalRecord } from '../../src/modules/bot-shell/model/groupGoalState';

const storageKey = 'new-cc-bot-group-goals:v1';
const changeEvent = 'new-cc-bot-group-goals-changed';
let goals: typeof import('../../src/modules/bot-shell/model/groupGoalState');

function goal(roomId = 'room-a', patch: Partial<GroupGoalRecord> = {}): GroupGoalRecord {
  return {
    version: 0,
    goalId: `goal-${roomId}`,
    roomId,
    title: 'Release the prototype',
    criteria: ['Review evidence'],
    stages: [],
    status: 'aligning',
    stagnationCount: 0,
    lastProgressAt: 10,
    updatedAt: 10,
    ...patch,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// This boundary fake implements the host's CAS/version contract and keeps real
// persisted records, so assertions cover data loss and operation order.
function host(records: GroupGoalRecord[] = []) {
  const stored = new Map(records.map((record) => [record.roomId, structuredClone(record)]));
  const api = {
    list: vi.fn(async () => structuredClone([...stored.values()])),
    save: vi.fn(async (roomId: string, record: GroupGoalRecord, expectedVersion?: number) => {
      const current = stored.get(roomId);
      if (expectedVersion !== undefined && expectedVersion !== (current?.version ?? 0))
        return { ok: false as const, conflict: true as const, current: structuredClone(current) };
      const saved = structuredClone({ ...record, version: (current?.version ?? 0) + 1 });
      stored.set(roomId, saved);
      return { ok: true as const, goal: structuredClone(saved) };
    }),
    remove: vi.fn(async (roomId: string) => {
      stored.delete(roomId);
    }),
  };
  Object.defineProperty(window, 'electronAPI', { value: { botGoals: api }, configurable: true });
  return { api, stored };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  });
}

beforeEach(async () => {
  vi.resetModules();
  localStorage.removeItem(storageKey);
  Object.defineProperty(window, 'electronAPI', { value: undefined, configurable: true });
  goals = await import('../../src/modules/bot-shell/model/groupGoalState');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'electronAPI', { value: undefined, configurable: true });
  localStorage.removeItem(storageKey);
});

describe('host-backed renderer group goals', () => {
  it('restores host goals after a local reset and refreshes existing listeners', async () => {
    const remote = goal('room-a', { version: 6 });
    host([remote]);
    const changed = vi.fn();
    window.addEventListener(changeEvent, changed);
    try {
      await goals.hydrateGroupGoalsFromHost();
      expect(goals.readGroupGoal('room-a')).toEqual(remote);
      expect(changed).toHaveBeenCalledOnce();
      goals.resetGroupGoalStorage();
      expect(goals.readGroupGoal('room-a')).toBeNull();
      await goals.hydrateGroupGoalsFromHost();
      expect(goals.readGroupGoal('room-a')).toEqual(remote);
    } finally {
      window.removeEventListener(changeEvent, changed);
    }
  });

  it('merges and migrates local-only rooms without borrowing their local CAS versions', async () => {
    const local = goal('room-local', { version: 12, title: 'Only in the renderer' });
    localStorage.setItem(storageKey, JSON.stringify({ 'room-local': local }));
    const remote = goal('room-host', { version: 4, title: 'Only on the host' });
    const backend = host([remote]);
    await goals.hydrateGroupGoalsFromHost();
    await flush();
    expect(goals.readGroupGoal('room-host')).toEqual(remote);
    expect(goals.readGroupGoal('room-local')).toEqual(local);
    expect(backend.stored.get('room-local')).toMatchObject({ version: 1, title: local.title });

    const saved = goals.saveGroupGoal({ ...local, title: 'Edited locally', updatedAt: 20 });
    expect(saved).toMatchObject({ status: 'saved', goal: { version: 13 } });
    await flush();
    expect(backend.stored.get('room-local')).toMatchObject({ version: 2, title: 'Edited locally' });
    expect(goals.readGroupGoal('room-local')?.version).toBe(13);
  });

  it('keeps and syncs a newer pre-existing local edit of a host room', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        'room-a': goal('room-a', { version: 8, title: 'Offline edit', updatedAt: 30 }),
      })
    );
    const backend = host([goal('room-a', { version: 3, updatedAt: 20 })]);
    await goals.hydrateGroupGoalsFromHost();
    await flush();
    expect(goals.readGroupGoal('room-a')).toMatchObject({ version: 8, title: 'Offline edit' });
    expect(backend.stored.get('room-a')).toMatchObject({ version: 4, title: 'Offline edit' });
  });

  it('fences a delayed hydration behind a newer synchronous renderer edit', async () => {
    const remote = goal('room-a', { version: 5, title: 'Old host snapshot' });
    const backend = host([remote]);
    const listing = deferred<GroupGoalRecord[]>();
    backend.api.list.mockReturnValueOnce(listing.promise);
    const hydration = goals.hydrateGroupGoalsFromHost();
    const saved = goals.saveGroupGoal(
      goal('room-a', { title: 'New renderer edit', updatedAt: 40 })
    );
    expect(saved).toMatchObject({
      status: 'saved',
      goal: { title: 'New renderer edit', version: 1 },
    });
    listing.resolve([remote]);
    await hydration;
    await flush();
    expect(goals.readGroupGoal('room-a')).toMatchObject({ title: 'New renderer edit', version: 1 });
    expect(backend.stored.get('room-a')).toMatchObject({ title: 'New renderer edit', version: 6 });
  });

  it('does not resurrect a room removed before delayed hydration returns', async () => {
    const remote = goal('room-a', { version: 5 });
    const backend = host([remote]);
    const listing = deferred<GroupGoalRecord[]>();
    backend.api.list.mockReturnValueOnce(listing.promise);
    const hydration = goals.hydrateGroupGoalsFromHost();
    expect(goals.removeGroupGoal('room-a')).toEqual({ status: 'saved', goal: null });
    listing.resolve([remote]);
    await hydration;
    await flush();
    expect(goals.readGroupGoal('room-a')).toBeNull();
    expect(backend.stored.has('room-a')).toBe(false);
  });

  it('does not replace a cross-renderer storage edit made while host listing was pending', async () => {
    const remote = goal('room-a', { version: 5, title: 'Host before edit' });
    const backend = host([remote]);
    const listing = deferred<GroupGoalRecord[]>();
    backend.api.list.mockReturnValueOnce(listing.promise);
    const hydration = goals.hydrateGroupGoalsFromHost();
    localStorage.setItem(
      storageKey,
      JSON.stringify({ 'room-a': goal('room-a', { version: 9, title: 'Another renderer' }) })
    );
    listing.resolve([remote]);
    await hydration;
    expect(goals.readGroupGoal('room-a')).toMatchObject({ version: 9, title: 'Another renderer' });
  });

  it('serializes host saves and leaves the newest synchronous edit in both stores', async () => {
    const backend = host();
    await goals.hydrateGroupGoalsFromHost();
    const gate = deferred<void>();
    const save = backend.api.save.getMockImplementation()!;
    backend.api.save.mockImplementationOnce(async (...args) => {
      await gate.promise;
      return save(...args);
    });
    const first = goals.saveGroupGoal(goal()).goal!;
    await flush();
    const second = goals.saveGroupGoal({ ...first, title: 'Latest edit', updatedAt: 20 }).goal!;
    expect(second.version).toBe(2);
    expect(goals.readGroupGoal('room-a')?.title).toBe('Latest edit');
    expect(backend.stored.has('room-a')).toBe(false);
    gate.resolve();
    await flush();
    expect(backend.stored.get('room-a')).toMatchObject({ version: 2, title: 'Latest edit' });
    expect(goals.readGroupGoal('room-a')?.version).toBe(2);
  });

  it('orders removal after an in-flight save without late replies resurrecting the goal', async () => {
    const backend = host();
    await goals.hydrateGroupGoalsFromHost();
    const gate = deferred<void>();
    const save = backend.api.save.getMockImplementation()!;
    backend.api.save.mockImplementationOnce(async (...args) => {
      await gate.promise;
      return save(...args);
    });
    const saved = goals.saveGroupGoal(goal()).goal!;
    await flush();
    expect(goals.removeGroupGoal('room-a', saved)).toEqual({ status: 'saved', goal: null });
    gate.resolve();
    await flush();
    expect(backend.stored.has('room-a')).toBe(false);
    expect(goals.readGroupGoal('room-a')).toBeNull();
  });

  it('ignores a stale hydration snapshot taken while a host save was in flight', async () => {
    const old = goal('room-a', { version: 1, title: 'Before the edit', updatedAt: 10 });
    const backend = host([old]);
    await goals.hydrateGroupGoalsFromHost();
    const saving = deferred<void>();
    const save = backend.api.save.getMockImplementation()!;
    backend.api.save.mockImplementationOnce(async (...args) => {
      await saving.promise;
      return save(...args);
    });
    goals.saveGroupGoal({ ...goals.readGroupGoal('room-a')!, title: 'Latest edit', updatedAt: 10 });
    await flush();
    const listing = deferred<GroupGoalRecord[]>();
    backend.api.list.mockReturnValueOnce(listing.promise);
    const hydration = goals.hydrateGroupGoalsFromHost();
    saving.resolve();
    await flush();
    listing.resolve([old]);
    await hydration;
    expect(goals.readGroupGoal('room-a')?.title).toBe('Latest edit');
    expect(backend.stored.get('room-a')).toMatchObject({ version: 2, title: 'Latest edit' });
  });

  it('retries a failed removal on later hydration without restoring the deleted goal', async () => {
    const backend = host([goal('room-a', { version: 2 })]);
    await goals.hydrateGroupGoalsFromHost();
    backend.api.remove.mockRejectedValueOnce(new Error('offline'));
    goals.removeGroupGoal('room-a');
    await flush();
    expect(backend.stored.has('room-a')).toBe(true);
    await goals.hydrateGroupGoalsFromHost();
    await flush();
    expect(goals.readGroupGoal('room-a')).toBeNull();
    expect(backend.stored.has('room-a')).toBe(false);
  });

  it('retries an unsynced local edit on hydration without replacing it with the older host record', async () => {
    const backend = host([goal('room-a', { version: 2, title: 'Old host goal', updatedAt: 100 })]);
    await goals.hydrateGroupGoalsFromHost();
    backend.api.save.mockRejectedValueOnce(new Error('offline'));
    goals.saveGroupGoal({
      ...goals.readGroupGoal('room-a')!,
      title: 'Unsynced edit',
      updatedAt: 20,
    });
    await flush();
    await goals.hydrateGroupGoalsFromHost();
    await flush();
    expect(goals.readGroupGoal('room-a')?.title).toBe('Unsynced edit');
    expect(backend.stored.get('room-a')).toMatchObject({ version: 3, title: 'Unsynced edit' });
  });

  it('preserves an unsynced local edit when retry hydration discovers a new host conflict', async () => {
    const backend = host([goal('room-a', { version: 1 })]);
    await goals.hydrateGroupGoalsFromHost();
    backend.api.save.mockRejectedValueOnce(new Error('offline'));
    goals.saveGroupGoal({
      ...goals.readGroupGoal('room-a')!,
      title: 'My offline edit',
      updatedAt: 20,
    });
    await flush();
    backend.stored.set(
      'room-a',
      goal('room-a', { version: 2, title: 'Other window edit', updatedAt: 30 })
    );
    await goals.hydrateGroupGoalsFromHost();
    await flush();
    expect(goals.readGroupGoal('room-a')?.title).toBe('My offline edit');
    expect(backend.stored.get('room-a')?.title).toBe('Other window edit');

    // A subsequent explicit reload resolves the already-visible conflict and
    // lets edits based on the reviewed host goal synchronize again.
    await goals.hydrateGroupGoalsFromHost();
    expect(goals.readGroupGoal('room-a')?.title).toBe('Other window edit');
    goals.saveGroupGoal({
      ...goals.readGroupGoal('room-a')!,
      title: 'Reviewed edit',
      updatedAt: 40,
    });
    await flush();
    expect(backend.stored.get('room-a')).toMatchObject({ version: 3, title: 'Reviewed edit' });
  });

  it('keeps conflicting edits local and surfaces conflict without clobbering the host winner', async () => {
    const backend = host([goal('room-a', { version: 1 })]);
    await goals.hydrateGroupGoalsFromHost();
    backend.stored.set('room-a', goal('room-a', { version: 2, title: 'Other window won' }));
    const changes: unknown[] = [];
    const onChange = (event: Event) => changes.push((event as CustomEvent).detail);
    window.addEventListener(changeEvent, onChange);
    try {
      const current = goals.readGroupGoal('room-a')!;
      const first = goals.saveGroupGoal({ ...current, title: 'My edit', updatedAt: 20 }).goal!;
      goals.saveGroupGoal({ ...first, title: 'My newer edit', updatedAt: 30 });
      await flush();
      expect(backend.stored.get('room-a')).toMatchObject({ version: 2, title: 'Other window won' });
      expect(goals.readGroupGoal('room-a')?.title).toBe('My newer edit');
      expect(changes).toContainEqual({ roomId: 'room-a', conflict: true });
    } finally {
      window.removeEventListener(changeEvent, onChange);
    }
  });

  it.each(['list', 'save', 'remove'] as const)(
    'absorbs host %s rejection while synchronous local edits remain usable',
    async (method) => {
      const backend = host();
      if (method === 'list') backend.api.list.mockRejectedValue(new Error('offline'));
      else await goals.hydrateGroupGoalsFromHost();
      if (method === 'save') backend.api.save.mockRejectedValue(new Error('offline'));
      if (method === 'remove') backend.api.remove.mockRejectedValue(new Error('offline'));
      const saved = goals.saveGroupGoal(goal());
      expect(saved.status).toBe('saved');
      expect(goals.readGroupGoal('room-a')?.version).toBe(1);
      if (method === 'list')
        await expect(goals.hydrateGroupGoalsFromHost()).resolves.toBeUndefined();
      await flush();
      expect(goals.readGroupGoal('room-a')?.title).toBe('Release the prototype');
      expect(goals.removeGroupGoal('room-a', saved.goal).status).toBe('saved');
      await flush();
      expect(goals.readGroupGoal('room-a')).toBeNull();
    }
  );

  it('ignores invalid host records and safely runs without an Electron host', async () => {
    await expect(goals.hydrateGroupGoalsFromHost()).resolves.toBeUndefined();
    const backend = host();
    backend.api.list.mockResolvedValueOnce([
      goal('valid'),
      goal('invalid', { title: '' }),
      null as unknown as GroupGoalRecord,
    ]);
    await goals.hydrateGroupGoalsFromHost();
    expect(goals.readGroupGoal('valid')?.title).toBe('Release the prototype');
    expect(goals.readGroupGoal('invalid')).toBeNull();
    vi.stubGlobal('window', undefined);
    await expect(goals.hydrateGroupGoalsFromHost()).resolves.toBeUndefined();
  });

  it('hydrates on the actual groups hook startup and refreshes a cached selected goal', async () => {
    const remote = goal('room-a', { version: 6, title: 'Durable group goal' });
    const backend = host([remote]);
    const listing = deferred<GroupGoalRecord[]>();
    backend.api.list.mockReturnValueOnce(listing.promise);
    const { useBotGroups } = await import('../../src/modules/bot-shell/hooks/useBotGroups');
    const view = renderHook(() => useBotGroups());
    act(() => view.result.current.selectGroup('room-a'));
    expect(view.result.current.goalController.goal).toBeNull();
    listing.resolve([remote]);
    await flush();
    expect(view.result.current.goalController.goal).toMatchObject({ title: 'Durable group goal' });
  });

  it('surfaces an asynchronous host CAS conflict in the groups hook', async () => {
    const backend = host([goal('room-a', { version: 1 })]);
    const { useBotGroups } = await import('../../src/modules/bot-shell/hooks/useBotGroups');
    const view = renderHook(() => useBotGroups());
    await flush();
    act(() => view.result.current.selectGroup('room-a'));
    await flush();
    backend.stored.set('room-a', goal('room-a', { version: 2, title: 'Host winner' }));
    act(() => view.result.current.goalController.setCriteria(['My criteria']));
    await flush();
    expect(view.result.current.goalController.conflict).toBe(true);
    expect(view.result.current.goalController.goal?.criteria).toEqual(['My criteria']);
    expect(backend.stored.get('room-a')?.title).toBe('Host winner');
    act(() => view.result.current.goalController.setCriteria(['Second local edit']));
    await flush();
    expect(view.result.current.goalController.conflict).toBe(true);
    expect(backend.stored.get('room-a')?.criteria).toEqual(['Review evidence']);
    act(() => view.result.current.selectGroup('room-a'));
    await flush();
    expect(view.result.current.goalController.goal?.title).toBe('Host winner');
    expect(view.result.current.goalController.conflict).toBe(false);
    act(() => view.result.current.goalController.setCriteria(['Reviewed edit']));
    await flush();
    expect(backend.stored.get('room-a')).toMatchObject({ version: 3, criteria: ['Reviewed edit'] });
  });
});
