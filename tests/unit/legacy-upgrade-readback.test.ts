import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BotTaskLedgerStore,
  type BotTaskEvent,
  type BotTaskRecord,
} from '../../electron/modules/bot-task-ledger';

const T0 = 1_760_000_000_000;

function legacyRecord(id: string, overrides: Partial<BotTaskRecord>): BotTaskRecord {
  return {
    id,
    botId: 'bot-legacy',
    title: `Legacy ${id}`,
    prompt: `prompt for ${id}`,
    tier: 'long-running',
    backend: 'oriaCore',
    status: 'queued',
    budget: { maxDurationMs: 3_600_000, maxRetries: 2, checkpointIntervalMs: 60_000 },
    createdAt: T0,
    updatedAt: T0,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 10, output: 5, total: 15 },
    eventSeq: 0,
    ...overrides,
  };
}

function event(
  taskId: string,
  seq: number,
  type: BotTaskEvent['type'],
  status: BotTaskRecord['status']
) {
  return JSON.stringify({ seq, taskId, type, at: T0 + seq, status });
}

describe('legacy task ledger upgrade readback', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'oria-legacy-ledger-'));
    await mkdir(join(root, 'events'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeLegacyDisk() {
    const approval = {
      id: 'ap-1',
      kind: 'command',
      summary: 'Run migration',
      risk: 'high' as const,
      requestedAt: T0 + 2,
    };
    const tasks = {
      'legacy-approval': legacyRecord('legacy-approval', {
        status: 'awaiting_approval',
        approvals: [approval],
        eventSeq: 3,
        interruptedByRestart: true,
      }),
      'legacy-delivered': legacyRecord('legacy-delivered', {
        status: 'completed',
        finishedAt: T0 + 50,
        eventSeq: 2,
        delivery: {
          summary: 'All done',
          artifacts: ['/tmp/report.md'],
          pendingApprovals: [],
          deliveredAt: T0 + 50,
          durationMs: 50,
          acknowledgedAt: null,
          tokenUsage: { input: 10, output: 5, total: 15 },
        },
      }),
      'legacy-torn': legacyRecord('legacy-torn', { status: 'running', eventSeq: 2 }),
    };
    await writeFile(join(root, 'tasks.json'), JSON.stringify({ version: 1, tasks }), 'utf8');
    await writeFile(
      join(root, 'events', 'legacy-approval.jsonl'),
      [
        event('legacy-approval', 1, 'task.created', 'queued'),
        event('legacy-approval', 2, 'task.approval_requested', 'awaiting_approval'),
        event('legacy-approval', 3, 'task.transitioned', 'awaiting_approval'),
      ].join('\n') + '\n',
      'utf8'
    );
    await writeFile(
      join(root, 'events', 'legacy-delivered.jsonl'),
      [
        event('legacy-delivered', 1, 'task.created', 'queued'),
        event('legacy-delivered', 2, 'task.delivered', 'completed'),
      ].join('\n') + '\n',
      'utf8'
    );
    // Older releases could leave a torn final line and a stale temp file after a crash.
    await writeFile(
      join(root, 'events', 'legacy-torn.jsonl'),
      [
        event('legacy-torn', 1, 'task.created', 'queued'),
        event('legacy-torn', 2, 'task.transitioned', 'running'),
      ].join('\n') + '\n{"seq":3,"taskId":"legacy-torn","ty',
      'utf8'
    );
    await writeFile(join(root, 'tasks.json.4242.1.tmp'), 'leftover', 'utf8');
  }

  it('reads every legacy task, approval and delivery back with no loss', async () => {
    await writeLegacyDisk();
    const store = new BotTaskLedgerStore(root);

    const tasks = await store.list();
    expect(tasks.map((task) => task.id).sort()).toEqual([
      'legacy-approval',
      'legacy-delivered',
      'legacy-torn',
    ]);
    expect(store.recoveryBackupPath).toBeNull();

    const approval = await store.get('legacy-approval');
    expect(approval?.approvals).toHaveLength(1);
    expect(approval?.approvals[0]).toMatchObject({ id: 'ap-1', risk: 'high' });
    expect(approval?.status).toBe('awaiting_approval');

    const delivered = await store.get('legacy-delivered');
    expect(delivered?.delivery).toMatchObject({ summary: 'All done', acknowledgedAt: null });
    expect(await store.list({ unacknowledgedOnly: true })).toHaveLength(1);

    const logs = await Promise.all(
      ['legacy-approval', 'legacy-delivered', 'legacy-torn'].map((id) => store.readEvents(id))
    );
    expect(logs.map((log) => log.events.map((entry) => entry.seq))).toEqual([
      [1, 2, 3],
      [1, 2],
      [1, 2],
    ]);
    expect(logs[2].corruptLines).toBe(1);
  });

  it('keeps sequences unique after reopening and writing new events', async () => {
    await writeLegacyDisk();
    const first = new BotTaskLedgerStore(root);
    await first.update('legacy-torn', (current) => ({
      record: { ...current, status: 'completed', finishedAt: T0 + 99, updatedAt: T0 + 99 },
      events: [{ type: 'task.transitioned', at: T0 + 99, fromStatus: 'running' }],
    }));
    await first.flush();

    // A second store simulates the next app launch reading the same directory.
    const reopened = new BotTaskLedgerStore(root);
    const task = await reopened.get('legacy-torn');
    expect(task).toMatchObject({ status: 'completed', eventSeq: 3 });
    const { events } = await reopened.readEvents('legacy-torn');
    expect(events.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(new Set(events.map((entry) => entry.seq)).size).toBe(events.length);

    const untouched = await reopened.get('legacy-approval');
    expect(untouched?.approvals).toHaveLength(1);
    const files = await readdir(root);
    expect(files.some((name) => name.includes('.corrupt-'))).toBe(false);
    const snapshot = JSON.parse(await readFile(join(root, 'tasks.json'), 'utf8'));
    expect(snapshot.version).toBe(1);
    expect(Object.keys(snapshot.tasks)).toHaveLength(3);
  });

  it('refuses an unknown future format instead of overwriting it', async () => {
    await writeFile(join(root, 'tasks.json'), JSON.stringify({ version: 2, tasks: {} }), 'utf8');
    const store = new BotTaskLedgerStore(root);
    await expect(store.list()).rejects.toThrow(/Unsupported or malformed task ledger format/);
    expect(JSON.parse(await readFile(join(root, 'tasks.json'), 'utf8')).version).toBe(2);
  });
});
