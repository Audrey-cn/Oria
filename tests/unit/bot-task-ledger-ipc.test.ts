import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotGoalStore } from '../../electron/modules/bot-task-ledger/goal-store';
import type { GroupGoalRecord } from '../../electron/shared/bot-goals';
import type {
  BotTaskLedgerChange,
  BotTaskRecord,
} from '../../electron/modules/bot-task-ledger/types';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  entries: new Map<number, { type: string; webContentsId: number }>(),
  contents: new Map<
    number,
    { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  >(),
  windows: new Map<number, { isDestroyed: () => boolean }>(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) =>
      harness.handlers.set(channel, handler),
    removeHandler: (channel: string) => harness.handlers.delete(channel),
  },
  webContents: { fromId: (id: number) => harness.contents.get(id) },
  BrowserWindow: { fromWebContents: (wc: { id: number }) => harness.windows.get(wc.id) },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => harness.entries.get(id),
    getAll: () => [...harness.entries.values()],
  },
}));

import {
  configureBotTaskLedgerIpc,
  checkBotReceipt,
  getBotTaskForReview,
  registerBotTaskLedgerIpc,
} from '../../electron/modules/bot-task-ledger/ipc';
import {
  createBotGoalsApi,
  createBotTaskLedgerApi,
} from '../../electron/preload-api/bot-task-ledger';

function fixture() {
  const listeners = new Set<(change: BotTaskLedgerChange) => void>();
  const task = { id: 'task-1', status: 'queued' } as BotTaskRecord;
  const ledger = {
    getTask: vi.fn(async () => task),
    getOverview: vi.fn(async () => ({ tasks: [task], recoveryBackupPath: null })),
    listTasks: vi.fn(async () => [task]),
    getTaskEvents: vi.fn(async () => [{ seq: 1 }]),
    acknowledgeDelivery: vi.fn(async () => task),
    subscribe: vi.fn((listener: (change: BotTaskLedgerChange) => void) => {
      listeners.add(listener);
      return vi.fn(() => listeners.delete(listener));
    }),
  };
  const runner = {
    submitAndRun: vi.fn(async () => task),
    cancelTask: vi.fn(async () => task),
    pauseTask: vi.fn(async () => task),
    resumeTask: vi.fn(async () => task),
    steerTask: vi.fn(async () => ({ task, deliveredLive: true })),
    resolveApproval: vi.fn(async () => task),
  };
  return { ledger, runner, listeners, task };
}
function mainWindow(id: number, type = 'main', destroyed = false, windowDestroyed = false) {
  harness.entries.set(id, { type, webContentsId: id });
  const wc = { id, isDestroyed: () => destroyed, send: vi.fn() };
  harness.contents.set(id, wc);
  harness.windows.set(id, { isDestroyed: () => windowDestroyed });
  return wc;
}
const channels = [
  'create',
  'list',
  'overview',
  'get',
  'events',
  'cancel',
  'pause',
  'resume',
  'steer',
  'resolve-approval',
  'acknowledge',
];
let dispose: (() => void) | undefined;
beforeEach(() => {
  harness.handlers.clear();
  harness.entries.clear();
  harness.contents.clear();
  harness.windows.clear();
  mainWindow(1);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

describe('bot task IPC request boundary', () => {
  it('restricts Bot handoff lookups and receipt checks to a live main window and bound task', async () => {
    const { ledger, runner, task } = fixture();
    const refreshClaimReceipt = vi.fn();
    dispose = registerBotTaskLedgerIpc(ledger as never, { ...runner, refreshClaimReceipt });
    const main = { sender: harness.contents.get(1) } as never;
    const thread = { sender: mainWindow(3, 'thread') } as never;
    await expect(getBotTaskForReview(thread, 'task-1')).rejects.toThrow('Main window access');
    await expect(checkBotReceipt(thread, 'task-1')).rejects.toThrow('Main window access');
    await expect(getBotTaskForReview(main, 'missing')).rejects.toThrow();
    await expect(checkBotReceipt(main, 'task-1')).rejects.toThrow();
    expect(refreshClaimReceipt).not.toHaveBeenCalled();
    Object.assign(task, {
      sessionId: 's',
      backend: 'oriaCore',
      status: 'completed',
      delivery: { oracleCheck: { session: { sessionId: 's' } } },
    });
    await checkBotReceipt(main, 'task-1');
    expect(refreshClaimReceipt).toHaveBeenCalledExactlyOnceWith('task-1');
  });

  it('preserves a direct IPC approval note string as runner options', async () => {
    const { ledger, runner } = fixture();
    dispose = registerBotTaskLedgerIpc(ledger as never, runner);
    await harness.handlers.get('bot-task:resolve-approval')!(
      { sender: harness.contents.get(1) },
      'task-1',
      'approval-3',
      'rejected',
      'Needs review'
    );
    expect(runner.resolveApproval).toHaveBeenCalledWith('task-1', 'approval-3', 'rejected', {
      note: 'Needs review',
    });
  });

  it('forwards all requests to the ledger or execution runner with their complete arguments', async () => {
    const { ledger, runner, task } = fixture();
    dispose = registerBotTaskLedgerIpc(ledger as never, runner);
    const event = { sender: harness.contents.get(1) };
    const input = { botId: 'bot-1', backend: 'oriaCore', prompt: 'Do the work' };
    const filter = { unacknowledgedOnly: true };
    const requests = [
      ['create', [input], runner.submitAndRun, task],
      ['overview', [], ledger.getOverview, { tasks: [task], recoveryBackupPath: null }],
      ['list', [filter], ledger.listTasks, [task]],
      ['get', ['task-1'], ledger.getTask, task],
      ['events', ['task-1'], ledger.getTaskEvents, [{ seq: 1 }]],
      ['cancel', ['task-1', 'user cancelled'], runner.cancelTask, task],
      ['pause', ['task-1', 'wait for review'], runner.pauseTask, task],
      ['resume', ['task-1'], runner.resumeTask, task],
      [
        'steer',
        ['task-1', 'prioritize auth tests'],
        runner.steerTask,
        { task, deliveredLive: true },
      ],
      [
        'resolve-approval',
        ['task-1', 'approval-9', 'rejected', { note: 'Review', onReject: 'pause' }],
        runner.resolveApproval,
        task,
      ],
      ['acknowledge', ['task-1'], ledger.acknowledgeDelivery, task],
    ] as const;
    for (const [name, args, target, result] of requests) {
      expect(await harness.handlers.get(`bot-task:${name}`)!(event, ...args)).toEqual(result);
      expect(target).toHaveBeenCalledWith(...args);
    }
    expect(harness.handlers.size).toBe(channels.length + 5);
  });

  it.each(channels)(
    'rejects every %s request from an unregistered, secondary, or destroyed sender',
    async (name) => {
      const { ledger, runner } = fixture();
      dispose = registerBotTaskLedgerIpc(ledger as never, runner);
      const thread = mainWindow(2, 'thread');
      const destroyed = mainWindow(3, 'main', true);
      const closedWindow = mainWindow(4, 'main', false, true);
      const unregistered = { id: 99, isDestroyed: () => false };
      for (const sender of [thread, destroyed, closedWindow, unregistered]) {
        await expect(harness.handlers.get(`bot-task:${name}`)!({ sender })).rejects.toThrow(
          'Main window access required'
        );
      }
      for (const method of Object.values(runner)) expect(method).not.toHaveBeenCalled();
      expect(ledger.getTask).not.toHaveBeenCalled();
      expect(ledger.listTasks).not.toHaveBeenCalled();
      expect(ledger.getOverview).not.toHaveBeenCalled();
      expect(ledger.getTaskEvents).not.toHaveBeenCalled();
      expect(ledger.acknowledgeDelivery).not.toHaveBeenCalled();
    }
  );

  it('registers before lifecycle composition and resolves the latest configuration on demand', async () => {
    dispose = registerBotTaskLedgerIpc();
    const event = { sender: harness.contents.get(1) };
    await expect(harness.handlers.get('bot-task:list')!(event)).rejects.toThrow('not configured');
    const first = fixture();
    const cleanupFirst = configureBotTaskLedgerIpc(first.ledger as never, first.runner);
    expect(first.listeners.size).toBe(1);
    const second = fixture();
    const cleanupSecond = configureBotTaskLedgerIpc(second.ledger as never, second.runner);
    expect(first.listeners.size).toBe(0);
    cleanupFirst();
    expect(second.listeners.size).toBe(1);
    await harness.handlers.get('bot-task:get')!(event, 'task-2');
    expect(first.ledger.getTask).not.toHaveBeenCalled();
    expect(second.ledger.getTask).toHaveBeenCalledWith('task-2');
    cleanupSecond();
    expect(second.listeners.size).toBe(0);
    await expect(harness.handlers.get('bot-task:list')!(event)).rejects.toThrow('not configured');
  });

  it('broadcasts only to live registered main windows and isolates send failures', () => {
    const { ledger, runner, listeners } = fixture();
    const thread = mainWindow(2, 'thread');
    const destroyed = mainWindow(3, 'main', true);
    const closed = mainWindow(4, 'main', false, true);
    const racing = mainWindow(5);
    racing.send.mockImplementation(() => {
      throw new Error('closed while sending');
    });
    const surviving = mainWindow(6);
    harness.entries.set(7, { type: 'main', webContentsId: 7 });
    dispose = registerBotTaskLedgerIpc(ledger as never, runner);
    const change = { event: { seq: 1 }, task: { id: 'task-1' } } as BotTaskLedgerChange;
    expect(() => [...listeners].forEach((listener) => listener(change))).not.toThrow();
    expect(harness.contents.get(1)!.send).toHaveBeenCalledWith('bot-task:changed', change);
    expect(surviving.send).toHaveBeenCalledWith('bot-task:changed', change);
    expect(thread.send).not.toHaveBeenCalled();
    expect(destroyed.send).not.toHaveBeenCalled();
    expect(closed.send).not.toHaveBeenCalled();
    dispose();
    expect(listeners.size).toBe(0);
    expect(harness.handlers.size).toBe(0);
  });
});

describe('bot goals IPC boundary', () => {
  const goal: GroupGoalRecord = {
    version: 0,
    goalId: 'goal-1',
    roomId: 'group-1',
    title: 'Ship importer',
    criteria: ['Tests pass'],
    stages: [],
    status: 'aligning',
    stagnationCount: 0,
    lastProgressAt: 100,
    updatedAt: 100,
  };

  it('registers goal handlers before lifecycle setup and releases all of them on cleanup', async () => {
    dispose = registerBotTaskLedgerIpc();
    for (const action of ['list', 'save', 'remove']) {
      const handler = harness.handlers.get(`bot-goals:${action}`);
      expect(handler).toBeTypeOf('function');
      await expect(handler!({ sender: harness.contents.get(1) })).rejects.toThrow('not configured');
    }
    dispose();
    expect(harness.handlers.size).toBe(0);
  });

  it('saves, lists, rejects a stale update, and removes via the real durable store', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'newcc-goals-ipc-'));
    try {
      const { ledger, runner } = fixture();
      dispose = registerBotTaskLedgerIpc(ledger as never, runner, new BotGoalStore(rootDir));
      const event = { sender: harness.contents.get(1) };
      const save = harness.handlers.get('bot-goals:save');
      expect(save).toBeTypeOf('function');
      expect(await save!(event, 'group-1', goal, 0)).toEqual({
        ok: true,
        goal: { ...goal, version: 1 },
      });
      expect(await save!(event, 'group-1', { ...goal, title: 'Stale' }, 0)).toEqual({
        ok: false,
        conflict: true,
        current: { ...goal, version: 1 },
      });
      expect(await harness.handlers.get('bot-goals:list')!(event)).toEqual([
        { ...goal, version: 1 },
      ]);
      await expect(save!(event, 'other-room', goal, 0)).rejects.toThrow();
      await harness.handlers.get('bot-goals:remove')!(event, 'group-1');
      expect(await new BotGoalStore(rootDir).list()).toEqual([]);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it.each(['list', 'save', 'remove'])(
    'rejects %s from secondary, unregistered, and destroyed senders',
    async (action) => {
      dispose = registerBotTaskLedgerIpc();
      const handler = harness.handlers.get(`bot-goals:${action}`);
      expect(handler).toBeTypeOf('function');
      for (const sender of [
        mainWindow(2, 'thread'),
        mainWindow(3, 'main', true),
        mainWindow(4, 'main', false, true),
        { id: 99, isDestroyed: () => false },
      ]) {
        await expect(handler!({ sender }, 'group-1', goal, 0)).rejects.toThrow(
          'Main window access required'
        );
      }
    }
  );

  it('preserves goal save version arguments through preload', async () => {
    const invoke = vi.fn(async () => undefined);
    expect(createBotGoalsApi).toBeTypeOf('function');
    const api = createBotGoalsApi({ invoke } as never);
    await api.list();
    await api.save('group-1', goal, 7);
    await api.remove('group-1');
    expect(invoke.mock.calls).toEqual([
      ['bot-goals:list'],
      ['bot-goals:save', 'group-1', goal, 7],
      ['bot-goals:remove', 'group-1'],
    ]);
  });
});

describe('bot task preload contract', () => {
  it('exposes typed requests and normalizes optional approval notes and rejection policy', async () => {
    const invoke = vi.fn(async () => undefined);
    const api = createBotTaskLedgerApi({ invoke } as never);
    const input = { botId: 'bot-1', backend: 'oriaCore' as const, prompt: 'Work' };
    await api.create(input);
    await api.list({ botId: 'bot-1' });
    await api.overview!();
    await api.get('task-1');
    await api.events('task-1');
    await api.cancel('task-1', 'stop');
    await api.pause('task-1', 'review');
    await api.resume('task-1');
    await api.resolveApproval('task-1', 'approval-1', 'approved', 'Looks good');
    await api.resolveApproval('task-1', 'approval-2', 'rejected', {
      note: 'Later',
      onReject: 'pause',
    });
    await api.acknowledge('task-1');
    expect(invoke.mock.calls).toEqual([
      ['bot-task:create', input],
      ['bot-task:list', { botId: 'bot-1' }],
      ['bot-task:overview'],
      ['bot-task:get', 'task-1'],
      ['bot-task:events', 'task-1'],
      ['bot-task:cancel', 'task-1', 'stop'],
      ['bot-task:pause', 'task-1', 'review'],
      ['bot-task:resume', 'task-1'],
      ['bot-task:resolve-approval', 'task-1', 'approval-1', 'approved', { note: 'Looks good' }],
      [
        'bot-task:resolve-approval',
        'task-1',
        'approval-2',
        'rejected',
        { note: 'Later', onReject: 'pause' },
      ],
      ['bot-task:acknowledge', 'task-1'],
    ]);
  });

  it('removes precisely its changed-event listener on unsubscribe', () => {
    const on = vi.fn();
    const removeListener = vi.fn();
    const callback = vi.fn();
    const api = createBotTaskLedgerApi({ on, removeListener } as never);
    const unsubscribe = api.onChanged(callback);
    const handler = on.mock.calls[0][1];
    const change = { task: { id: 'task-1' } };
    handler({ sender: 'internal' }, change);
    expect(callback).toHaveBeenCalledWith(change);
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('bot-task:changed', handler);
  });
});
