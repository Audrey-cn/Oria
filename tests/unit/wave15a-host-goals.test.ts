import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupGoalRecord } from '../../electron/shared/bot-goals';

const disk = vi.hoisted(() => ({ failRename: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) => {
      if (disk.failRename) return Promise.reject(new Error('Simulated atomic rename failure'));
      return actual.rename(...args);
    },
  };
});

function goal(roomId = 'group-1', patch: Partial<GroupGoalRecord> = {}): GroupGoalRecord {
  return {
    version: 0,
    goalId: 'goal-1',
    roomId,
    title: 'Ship the importer',
    criteria: ['Tests pass', 'Review complete'],
    stages: [
      {
        id: 'stage-1',
        title: 'Implement',
        status: 'in_progress',
        ownerBot: 'bot-a',
        note: 'Working',
        updatedAt: 100,
      },
    ],
    status: 'stagnated',
    stagnationCount: 2,
    lastProgressAt: 100,
    stagnationReason: {
      code: 'attempts_without_progress',
      params: { count: 2, latestResult: 'Needs review' },
    },
    logProgress: {
      goalBoundarySeq: 1,
      lastConsumedSeq: 4,
      lastAttemptId: 'attempt-1',
      stageRevision: 2,
      consumedStageRevision: 1,
      attemptStageRevisions: { 'attempt-1': 1 },
    },
    updatedAt: 200,
    ...patch,
  };
}

// Dynamic loading makes the initial red explicitly identify the missing constructor.
async function createStore(rootDir: string) {
  const module = await import('../../electron/modules/bot-task-ledger/goal-store').catch(() => ({
    BotGoalStore: undefined,
  }));
  expect(module.BotGoalStore, 'The main process must expose BotGoalStore').toBeTypeOf('function');
  return new module.BotGoalStore!(rootDir);
}

let rootDir: string;
beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'newcc-goals-'));
  disk.failRename = false;
});
afterEach(async () => {
  disk.failRename = false;
  await rm(rootDir, { recursive: true, force: true });
});

describe('main-process group goal store', () => {
  it('persists the complete goal, increments versions, and survives a new instance', async () => {
    const store = await createStore(rootDir);
    expect(await store.list()).toEqual([]);
    expect(await store.get('group-1')).toBeUndefined();
    const input = goal();
    const saved = await store.save('group-1', input, 0);
    expect(saved).toEqual({ ok: true, goal: { ...input, version: 1 } });
    expect(await (await createStore(rootDir)).list()).toEqual([{ ...input, version: 1 }]);
    expect(await store.save('group-1', { ...input, title: 'Ship v2', version: 999 })).toEqual({
      ok: true,
      goal: { ...input, title: 'Ship v2', version: 2 },
    });
    expect(input.version).toBe(0);
    expect(await readdir(rootDir)).toEqual(['group-goals.json']);
  });

  it('rejects stale versions after reloading disk and preserves other rooms', async () => {
    const first = await createStore(rootDir);
    const second = await createStore(rootDir);
    await first.list();
    const current = { ...goal(), title: 'Newest', version: 1 };
    await second.save('group-1', current, 0);
    expect(await first.save('group-1', goal(), 0)).toEqual({ ok: false, conflict: true, current });
    await first.save('group-2', goal('group-2'), 0);
    expect(await second.list()).toHaveLength(2);
    expect(await first.save('missing', goal('missing'), 1)).toEqual({
      ok: false,
      conflict: true,
      current: undefined,
    });
  });

  it('serializes simultaneous writers across instances with equivalent directory paths', async () => {
    const first = await createStore(rootDir);
    const second = await createStore(join(rootDir, '.'));
    const results = await Promise.all([
      first.save('group-1', goal(), 0),
      second.save('group-1', goal('group-1', { title: 'Other editor' }), 0),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 ? first : second).save(`group-${index + 2}`, goal(`group-${index + 2}`), 0)
      )
    );
    expect(await first.list()).toHaveLength(13);
  });

  it('isolates nested returned values and captures input before waiting for other writes', async () => {
    const store = await createStore(rootDir);
    const input = goal();
    const pending = store.save('group-1', input, 0);
    input.stages[0].title = 'Mutated caller';
    await pending;
    const read = (await store.get('group-1'))!;
    expect(read.stages[0].title).toBe('Implement');
    read.criteria.push('Mutated read');
    read.logProgress!.attemptStageRevisions!['attempt-1'] = 99;
    expect((await store.get('group-1'))!.criteria).toHaveLength(2);
    expect((await store.get('group-1'))!.logProgress!.attemptStageRevisions!['attempt-1']).toBe(1);
  });

  it('supports reserved object-property room ids without inherited records or prototype changes', async () => {
    const store = await createStore(rootDir);
    expect(await store.get('constructor')).toBeUndefined();
    await store.save('__proto__', goal('__proto__'), 0);
    await store.save('constructor', goal('constructor'), 0);
    expect((await store.get('__proto__'))?.roomId).toBe('__proto__');
    expect((await store.get('constructor'))?.version).toBe(1);
    await store.remove('__proto__');
    expect(await store.get('__proto__')).toBeUndefined();
    expect(await store.list()).toHaveLength(1);
    expect(({} as Record<string, unknown>).goalId).toBeUndefined();
  });

  it('removes durably, is idempotent, and lets a deleted room restart at version one', async () => {
    const store = await createStore(rootDir);
    await store.save('group-1', goal(), 0);
    await store.save('group-2', goal('group-2'), 0);
    await store.remove('group-1');
    await store.remove('group-1');
    expect(await (await createStore(rootDir)).list()).toEqual([{ ...goal('group-2'), version: 1 }]);
    expect(await store.save('group-1', goal(), 0)).toMatchObject({
      ok: true,
      goal: { version: 1 },
    });
  });

  it.each([
    ['invalid room', '', goal()],
    ['room mismatch', 'group-1', goal('group-2')],
    ['missing title', 'group-1', goal('group-1', { title: ' ' })],
    ['invalid status', 'group-1', goal('group-1', { status: 'invalid' as never })],
    ['negative count', 'group-1', goal('group-1', { stagnationCount: -1 })],
    ['invalid timestamp', 'group-1', goal('group-1', { updatedAt: NaN })],
    ['missing version', 'group-1', { ...goal(), version: undefined }],
    ['invalid criteria', 'group-1', goal('group-1', { criteria: [123] as never })],
    [
      'duplicate stage ids',
      'group-1',
      goal('group-1', { stages: [goal().stages[0], goal().stages[0]] }),
    ],
    [
      'invalid log sequence',
      'group-1',
      goal('group-1', { logProgress: { ...goal().logProgress!, lastConsumedSeq: -1 } }),
    ],
    [
      'invalid stagnation reason',
      'group-1',
      goal('group-1', { stagnationReason: { code: 'bad' } as never }),
    ],
  ])('rejects %s without writing', async (_name, roomId, input) => {
    const store = await createStore(rootDir);
    await expect(store.save(roomId, input as GroupGoalRecord, 0)).rejects.toThrow();
    expect(await readdir(rootDir)).toEqual([]);
  });

  it.each([-1, 1.5, NaN, '0', null])(
    'rejects invalid expected version %s',
    async (expectedVersion) => {
      const store = await createStore(rootDir);
      await expect(store.save('group-1', goal(), expectedVersion as number)).rejects.toThrow();
      expect(await store.list()).toEqual([]);
    }
  );

  it.each([
    '{broken',
    'null',
    '[]',
    '{"version":1,"goals":{"group-1":{"title":"incomplete"}}}',
    '{"version":999,"goals":{}}',
  ])('refuses to overwrite malformed store data: %s', async (raw) => {
    const store = await createStore(rootDir);
    await writeFile(join(rootDir, 'group-goals.json'), raw);
    await expect(store.list()).rejects.toThrow();
    await expect(store.save('group-1', goal(), 0)).rejects.toThrow();
    await expect(store.remove('group-1')).rejects.toThrow();
    expect(await readFile(join(rootDir, 'group-goals.json'), 'utf8')).toBe(raw);
  });

  it('cleans a failed atomic replacement and keeps the previous snapshot readable', async () => {
    const store = await createStore(rootDir);
    await store.save('group-1', goal(), 0);
    const previous = await readFile(join(rootDir, 'group-goals.json'), 'utf8');
    disk.failRename = true;
    await expect(
      store.save('group-1', goal('group-1', { title: 'Failed update' }), 1)
    ).rejects.toThrow('rename failure');
    expect(await readdir(rootDir)).toEqual(['group-goals.json']);
    expect(await readFile(join(rootDir, 'group-goals.json'), 'utf8')).toBe(previous);
    disk.failRename = false;
    expect(await store.save('group-1', goal(), 1)).toMatchObject({
      ok: true,
      goal: { version: 2 },
    });
  });

  it('rejects invalid read and remove ids', async () => {
    const store = await createStore(rootDir);
    await expect(store.get(undefined as never)).rejects.toThrow();
    await expect(store.remove(' ')).rejects.toThrow();
  });
});
