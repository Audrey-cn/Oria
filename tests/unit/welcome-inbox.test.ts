import { describe, expect, it } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type {
  OriaCoreApprovalView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';
import {
  buildInboxFollowUpPrompt,
  buildWelcomeInbox,
  formatInboxRelativeTime,
  INBOX_DELIVERY_DROP_TTL_MS,
  INBOX_DELIVERY_HOME_TTL_MS,
} from '../../src/modules/oria-shell/model/welcomeInbox';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-14T10:00:00Z');

function makeSession(overrides: Partial<OriaCoreSessionView> = {}): OriaCoreSessionView {
  return {
    sessionId: 'sess-1',
    storedSessionId: 'sess-1',
    parentSessionId: null,
    title: 'Release notes review',
    cwd: '/repos/Oria',
    projectId: 'proj-oria',
    workspaceKind: 'project',
    profile: null,
    pinned: false,
    updatedAt: new Date(NOW - 10 * 60_000).toISOString(),
    semanticArchive: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 'task-1',
    botId: 'bot:default',
    title: 'Morning workspace brief',
    prompt: 'Summarize overnight changes',
    tier: 'overnight',
    backend: 'oriaCore',
    status: 'completed',
    approvals: [],
    budget: { maxDurationMs: 60_000, maxRetries: 1, checkpointIntervalMs: 5_000 },
    tokenUsage: { input: 100, output: 50, total: 150 },
    createdAt: NOW - 2 * HOUR,
    updatedAt: NOW - HOUR,
    retryCount: 0,
    eventSeq: 2,
    ...overrides,
  };
}

function makeDeliveryTask(
  id: string,
  deliveredAt: number,
  extra: Partial<BotTaskRecord> = {}
): BotTaskRecord {
  return makeTask({
    id,
    updatedAt: deliveredAt,
    delivery: {
      summary: `Summary for ${id}`,
      artifacts: ['morning-brief.md'],
      durationMs: 2_000,
      tokenUsage: { input: 100, output: 50, total: 150 },
      deliveredAt,
      acknowledgedAt: null,
      pendingApprovals: [],
    },
    ...extra,
  });
}

describe('buildWelcomeInbox', () => {
  it('ranks blocking confirmations ahead of deliveries and sorts each group newest-first', () => {
    const olderSession = makeSession({
      sessionId: 'sess-old',
      title: 'Older prompt',
      updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
    });
    const newerSession = makeSession({
      sessionId: 'sess-new',
      title: 'Newer approval',
      updatedAt: new Date(NOW - 5 * 60_000).toISOString(),
    });
    const liveApproval: OriaCoreApprovalView = {
      approvalId: 'appr-1',
      sessionId: 'sess-new',
      command: 'git apply fix.patch',
      description: 'Apply fix.patch?',
      choices: ['once', 'deny'],
      createdAt: NOW - 3 * 60_000,
      expiresAt: (NOW + 10 * 60_000) / 1000,
      status: 'pending',
    };
    const taskApproval = makeTask({
      id: 'task-appr',
      title: 'Overnight build patch',
      status: 'awaiting_approval',
      updatedAt: NOW - 15 * 60_000,
      approvals: [
        {
          id: 'ta-1',
          kind: 'write',
          summary: 'Write patch to repo?',
          requestedAt: NOW - 15 * 60_000,
          risk: 'normal',
        },
      ],
    });
    const olderDelivery = makeDeliveryTask('deliv-old', NOW - 4 * HOUR, {
      title: 'Old brief',
      tier: 'interactive',
    });
    const newerDelivery = makeDeliveryTask('deliv-new', NOW - 1 * HOUR, {
      title: 'Fresh brief',
      tier: 'interactive',
    });

    const snapshot = buildWelcomeInbox({
      language: 'en',
      now: NOW,
      sessions: [olderSession, newerSession],
      approvals: { 'sess-new': { 'appr-1': liveApproval } },
      prompts: {
        'sess-old': {
          sessionId: 'sess-old',
          requestId: 'req-1',
          kind: 'clarify',
          payload: { question: 'Which tag should receive this note?' },
        },
      },
      tasks: [olderDelivery, taskApproval, newerDelivery],
    });

    expect(snapshot.items.map((i) => i.title)).toEqual([
      'Newer approval',
      'Overnight build patch',
      'Older prompt',
      'Fresh brief',
      'Old brief',
    ]);
    expect(snapshot.primary?.title).toBe('Newer approval');
    expect(snapshot.homeCount).toBe(5);
  });

  it('cools deliveries off the homepage at 48h and silently drops them at 7d while never cooling blocking approvals', () => {
    const fresh = makeDeliveryTask('fresh', NOW - 47 * HOUR, {
      title: 'Fresh delivery',
      tier: 'interactive',
    });
    const cooled = makeDeliveryTask('cooled', NOW - INBOX_DELIVERY_HOME_TTL_MS, {
      title: 'Cooled delivery',
      tier: 'interactive',
    });
    const expired = makeDeliveryTask('expired', NOW - INBOX_DELIVERY_DROP_TTL_MS, {
      title: 'Expired delivery',
      tier: 'interactive',
    });
    const oldBlocking = makeTask({
      id: 'old-approval',
      title: 'Old pending approval',
      status: 'awaiting_approval',
      updatedAt: NOW - 10 * DAY,
      approvals: [
        {
          id: 'a1',
          kind: 'write',
          summary: 'Still waiting',
          requestedAt: NOW - 10 * DAY,
          risk: 'normal',
        },
      ],
    });

    const snapshot = buildWelcomeInbox({
      language: 'zh',
      now: NOW,
      sessions: [],
      tasks: [fresh, cooled, expired, oldBlocking],
    });

    expect(snapshot.items.map((i) => i.title)).toEqual([
      'Old pending approval',
      'Fresh delivery',
      'Cooled delivery',
    ]);
    expect(snapshot.homeItems.map((i) => i.title)).toEqual([
      'Old pending approval',
      'Fresh delivery',
    ]);
    expect(snapshot.homeCount).toBe(2);
    expect(snapshot.nextTransitionAt).toBe(NOW - 47 * HOUR + INBOX_DELIVERY_HOME_TTL_MS);
  });

  it('replaces older unacknowledged runs from the same recurring routine or overnight source while keeping distinct deliveries', () => {
    const oldRoutine = makeDeliveryTask('r-1', NOW - 26 * HOUR, {
      title: 'Daily digest',
      metadata: { routineId: 'routine-morning' },
    });
    const newRoutine = makeDeliveryTask('r-2', NOW - 2 * HOUR, {
      title: 'Daily digest (updated)',
      metadata: { routineId: 'routine-morning' },
    });
    const oldOvernightSameTitle = makeDeliveryTask('o-1', NOW - 25 * HOUR, {
      title: 'Morning workspace brief',
      tier: 'overnight',
    });
    const newOvernightSameTitle = makeDeliveryTask('o-2', NOW - 1 * HOUR, {
      title: 'Morning workspace brief',
      tier: 'overnight',
    });
    const distinctDelivery = makeDeliveryTask('d-1', NOW - 3 * HOUR, {
      title: 'One-off security scan',
      tier: 'interactive',
    });

    const snapshot = buildWelcomeInbox({
      language: 'zh',
      now: NOW,
      sessions: [],
      tasks: [
        oldRoutine,
        newRoutine,
        oldOvernightSameTitle,
        newOvernightSameTitle,
        distinctDelivery,
      ],
    });

    expect(snapshot.items.map((i) => i.id)).toEqual(['task:o-2', 'task:r-2', 'task:d-1']);
  });

  it('attaches project workspace target when available and leaves projectless deliveries unbound', () => {
    const bound = makeDeliveryTask('bound', NOW - HOUR, {
      title: 'Repo brief',
      cwd: '/repos/Oria',
      tier: 'interactive',
    });
    const projectless = makeDeliveryTask('unbound', NOW - 2 * HOUR, {
      title: 'General note summary',
      cwd: undefined,
      tier: 'interactive',
    });

    const snapshot = buildWelcomeInbox({
      language: 'zh',
      now: NOW,
      sessions: [],
      tasks: [bound, projectless],
    });

    expect(snapshot.items[0].workspace).toEqual({
      projectId: undefined,
      workspacePath: '/repos/Oria',
      workspaceName: 'Oria',
      title: 'Repo brief',
    });
    expect(snapshot.items[1].workspace).toBeUndefined();
    expect(buildInboxFollowUpPrompt(snapshot.items[0], 'zh')).toContain('morning-brief.md');
    expect(formatInboxRelativeTime(NOW - 3 * 60_000, NOW, 'zh')).toBe('3 分钟前');
    expect(formatInboxRelativeTime(NOW - 2 * HOUR, NOW, 'en')).toBe('2h ago');
  });
});
