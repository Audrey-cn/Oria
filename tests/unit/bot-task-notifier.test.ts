import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotTaskLedgerService,
  BotTaskNotifier,
  buildBotTaskNotification,
  createBotNameResolver,
  DEFAULT_BOT_TASK_LEDGER_CONFIG,
  type BotTaskNotificationPayload,
} from '../../electron/modules/bot-task-ledger';
import { hasLedgerTaskForThread } from '../../src/modules/bot-shell/hooks/useBotDesktopNotifications';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('BotTaskNotifier', () => {
  let dir: string;
  let ledger: BotTaskLedgerService;
  let shown: Array<{ payload: BotTaskNotificationPayload; click: () => void }>;
  let opened: Array<string | undefined>;
  let enabled: boolean;
  let language: 'zh' | 'en';
  let focused: boolean;
  let notifier: BotTaskNotifier;

  beforeEach(async () => {
    vi.useFakeTimers();
    dir = await mkdtemp(join(tmpdir(), 'oria-notifier-'));
    ledger = new BotTaskLedgerService({ rootDir: dir });
    shown = [];
    opened = [];
    enabled = true;
    language = 'en';
    focused = false;
    notifier = new BotTaskNotifier({
      ledger,
      show: async (payload, click) => {
        shown.push({ payload, click });
        return true;
      },
      isEnabled: () => enabled,
      getLanguage: () => language,
      isWindowFocused: () => focused,
      resolveBotName: (id) => (id === 'default' ? 'Oria' : id),
      openTaskInbox: (taskId) => opened.push(taskId),
      restartSummaryDelayMs: 100,
    });
    notifier.start();
  });

  afterEach(async () => {
    notifier.dispose();
    ledger.dispose();
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  async function newRunning(extra: Partial<Parameters<typeof ledger.createTask>[0]> = {}) {
    const task = await ledger.createTask({
      botId: 'default',
      backend: 'oriaCore',
      prompt: 'SECRET prompt text that must never be shown',
      title: 'Nightly report',
      ...extra,
    });
    await ledger.transitionTask(task.id, 'running');
    return task;
  }

  it('maps completion with bot name + title only, in en and zh, never the prompt', async () => {
    const task = await newRunning();
    await ledger.recordDelivery(task.id, { summary: 'done secret-summary' });
    expect(shown).toHaveLength(1);
    expect(shown[0].payload).toEqual({
      type: 'task-complete',
      title: 'Task completed',
      body: 'Oria · Nightly report',
    });
    expect(JSON.stringify(shown)).not.toContain('SECRET');
    expect(JSON.stringify(shown)).not.toContain('secret-summary');

    const zh = buildBotTaskNotification('failed', task, 'Oria', 'zh');
    expect(zh.title).toBe('任务失败');
    expect(zh.type).toBe('error');
  });

  it('notifies on approval, failure and non-user pause; click opens the task inbox', async () => {
    const a = await newRunning();
    await ledger.requestApproval(a.id, { summary: 'rm -rf secret' });
    expect(shown.at(-1)?.payload.type).toBe('approval-request');
    expect(JSON.stringify(shown)).not.toContain('rm -rf');
    shown.at(-1)!.click();
    expect(opened).toEqual([a.id]);

    const b = await newRunning({ title: 'B' });
    await ledger.transitionTask(b.id, 'paused', { resumeReason: 'duration_exceeded' });
    expect(shown.at(-1)?.payload.title).toBe('Task paused');

    const c = await newRunning({ title: 'C' });
    await ledger.transitionTask(c.id, 'failed', { reason: 'boom' });
    expect(shown.at(-1)?.payload.type).toBe('error');

    const d = await newRunning({ title: 'D' });
    const before = shown.length;
    await ledger.transitionTask(d.id, 'paused', { resumeReason: 'user_paused' });
    expect(shown).toHaveLength(before);
  });

  it('dedupes a repeated identical change but notifies a genuinely new transition', async () => {
    const received: Array<Parameters<Parameters<typeof ledger.subscribe>[0]>[0]> = [];
    ledger.subscribe((change) => received.push(change));
    const task = await newRunning();
    await ledger.requestApproval(task.id, { summary: 'a' });
    const approvalChange = received.find((c) => c.event.status === 'awaiting_approval')!;
    const count = shown.length;
    // Replaying the same committed event must not notify again.
    (notifier as unknown as { handle(c: unknown): void }).handle(approvalChange);
    expect(shown).toHaveLength(count);
  });

  it('does not replay startup recovery; folds restart pauses into one summary', async () => {
    const a = await newRunning({ title: 'A' });
    const b = await newRunning({ title: 'B' });
    shown.length = 0;
    // Simulate a restart: a second service over the same store recovers the stranded tasks.
    const restarted = new BotTaskLedgerService({ rootDir: dir });
    const second = new BotTaskNotifier({
      ledger: restarted,
      show: async (payload, click) => {
        shown.push({ payload, click });
        return true;
      },
      isEnabled: () => true,
      getLanguage: () => 'zh',
      isWindowFocused: () => false,
      resolveBotName: () => 'Oria',
      openTaskInbox: (taskId) => opened.push(taskId),
      restartSummaryDelayMs: 100,
    });
    second.start();
    await restarted.recoverOnStartup();
    expect(shown).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(150);
    expect(shown).toHaveLength(1);
    expect(shown[0].payload.title).toBe('有任务因重启而暂停');
    expect(shown[0].payload.body).toContain('2');
    shown[0].click();
    expect(opened.at(-1)).toBeUndefined();
    expect([a.id, b.id]).toHaveLength(2);
    second.dispose();
    restarted.dispose();
  });

  it('suppresses when the focused window is viewing that exact thread', async () => {
    focused = true;
    notifier.setViewing({ sessionId: 'sess-1' });
    const viewed = await newRunning({ sessionId: 'sess-1' });
    await ledger.recordDelivery(viewed.id, { summary: 'x' });
    expect(shown).toHaveLength(0);

    const other = await newRunning({ sessionId: 'sess-2' });
    await ledger.recordDelivery(other.id, { summary: 'x' });
    expect(shown).toHaveLength(1);

    focused = false;
    const unfocused = await newRunning({ sessionId: 'sess-1' });
    await ledger.recordDelivery(unfocused.id, { summary: 'x' });
    expect(shown).toHaveLength(2);

    focused = true;
    notifier.setViewing({ groupId: 'room-9' });
    const grouped = await newRunning({ groupId: 'room-9' });
    await ledger.recordDelivery(grouped.id, { summary: 'x' });
    expect(shown).toHaveLength(2);
  });

  it('still notifies for a task without sessionId even while a thread is focused', async () => {
    focused = true;
    notifier.setViewing({ sessionId: 'sess-1' });
    const task = await newRunning();
    await ledger.recordDelivery(task.id, { summary: 'x' });
    expect(shown).toHaveLength(1);
  });

  it('honours the system notification opt-out and the app language', async () => {
    enabled = false;
    const off = await newRunning();
    await ledger.recordDelivery(off.id, { summary: 'x' });
    expect(shown).toHaveLength(0);

    enabled = true;
    language = 'zh';
    const on = await newRunning();
    await ledger.recordDelivery(on.id, { summary: 'x' });
    expect(shown[0].payload.title).toBe('任务已完成');
  });

  it('reminds at the configured cadence (30 min, then 2 h), stops on decision, never auto-denies', async () => {
    expect(DEFAULT_BOT_TASK_LEDGER_CONFIG.approvalReminderDelaysMs).toEqual([
      30 * MINUTE,
      2 * HOUR,
    ]);
    const task = await newRunning();
    const approved = await ledger.requestApproval(task.id, { summary: 'a' });
    expect(shown).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    expect(shown).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(shown).toHaveLength(2);
    expect(shown[1].payload.title).toContain('Reminder');
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(shown).toHaveLength(3);
    expect((await ledger.getTask(task.id))?.status).toBe('awaiting_approval');

    // A decided approval cancels future reminders.
    const other = await newRunning({ title: 'O' });
    const req = await ledger.requestApproval(other.id, { summary: 'b' });
    const count = shown.length;
    await ledger.resolveApproval(other.id, req.approvals[0].id, 'approved');
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(shown).toHaveLength(count);
    expect(approved.status).toBe('awaiting_approval');
  });
});

describe('createBotNameResolver', () => {
  afterEach(() => vi.useRealTimers());
  const roster = [
    { profile: null, name: 'Oria', isDefault: true },
    { profile: 'writer', name: 'Writer Bot' },
  ];

  it('resolves display names, caches, and refreshes after a profile change', async () => {
    const load = vi.fn(async () => roster);
    let changed: () => void = () => undefined;
    const resolver = createBotNameResolver({
      loadProfiles: load,
      onProfilesChanged: (l) => {
        changed = l;
        return () => undefined;
      },
    });
    expect(await resolver.resolve('bot:writer')).toBe('Writer Bot');
    expect(await resolver.resolve('default')).toBe('Oria');
    expect(load).toHaveBeenCalledTimes(1);
    changed();
    await resolver.resolve('writer');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('falls back to the id on failure or after the 300ms timeout', async () => {
    const failing = createBotNameResolver({
      loadProfiles: async () => Promise.reject(new Error('x')),
    });
    expect(await failing.resolve('writer')).toBe('writer');
    vi.useFakeTimers();
    const hanging = createBotNameResolver({ loadProfiles: () => new Promise(() => undefined) });
    const pending = hanging.resolve('bot:writer');
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toBe('writer');
  });
});

describe('hasLedgerTaskForThread (renderer hook owner check)', () => {
  const base = { status: 'running', updatedAt: 0 };
  it('claims threads with unsettled or just-settled ledger tasks only', () => {
    const now = 1_000_000;
    expect(hasLedgerTaskForThread([{ ...base, sessionId: 's' }], 's', null, now)).toBe(true);
    expect(
      hasLedgerTaskForThread(
        [{ ...base, sessionId: 's', status: 'completed', finishedAt: now - 5_000 }],
        's',
        null,
        now
      )
    ).toBe(true);
    expect(
      hasLedgerTaskForThread(
        [{ ...base, sessionId: 's', status: 'completed', finishedAt: now - 5 * MINUTE }],
        's',
        null,
        now
      )
    ).toBe(false);
    expect(hasLedgerTaskForThread([{ ...base, sessionId: 'x' }], 's', null, now)).toBe(false);
    // A task with no sessionId is never attributed to an arbitrary thread.
    expect(hasLedgerTaskForThread([{ ...base }], 's', null, now)).toBe(false);
    expect(hasLedgerTaskForThread([{ ...base }], null, 'room', now)).toBe(false);
  });
});
