import { describe, expect, it } from 'vitest';

import { parseOriaCoreCronJobPayload } from '../../electron/modules/oria-engine/capability-hub-automation';
import {
  botActivityCaption,
  matchesBotActivity,
  projectBotActivityFeed,
} from '../../src/modules/bot-shell/model/botActivityFeed';
import type { BotRoutineSummary } from '../../src/modules/bot-shell/model/types';
import { cronRunAction, cronRunView } from '../../src/shared/lib/cronRunStatus';

const routine = (overrides: Partial<BotRoutineSummary> = {}): BotRoutineSummary => ({
  id: 'morning-report',
  profile: null,
  name: '早报',
  detail: '每天 09:00',
  updatedAt: '2026-12-12T01:00:00Z',
  enabled: true,
  state: 'scheduled',
  nextRunAt: '2026-12-13T01:00:00Z',
  lastStatus: 'ok',
  lastError: null,
  lastDeliveryError: null,
  deliver: 'feishu',
  ...overrides,
});

const runInput = (target: BotRoutineSummary) => ({
  enabled: target.enabled,
  state: target.state,
  lastRunAt: target.updatedAt,
  lastStatus: target.lastStatus,
  lastError: target.lastError,
  lastDeliveryError: target.lastDeliveryError,
  nextRunAt: target.nextRunAt,
  deliver: target.deliver,
});

function feedItem(target: BotRoutineSummary) {
  const selectedBot = {
    id: 'bot:default',
    profile: null,
    displayName: 'Default',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 1,
    kind: 'direct' as const,
  };
  return projectBotActivityFeed(
    {
      selectedBot,
      selectedProfile: null,
      allCards: [],
      info: {
        loading: false,
        memory: null,
        memories: null,
        routines: [target],
        errors: {},
      },
      activeSessionId: null,
      taskRecoveries: [],
    },
    []
  )[0]!;
}

describe('cron run status', () => {
  it('counts a delivery failure as an error without claiming delivery', () => {
    const target = routine({
      lastStatus: 'delivery_failed',
      lastDeliveryError: 'channel rejected',
    });
    const view = cronRunView(runInput(target), 'zh');
    expect(view.kind).toBe('delivery_failed');
    expect(view.activityStatus).toBe('delivery_failed');
    expect(view.deliveryFailed).toBe(true);
    expect(view.errorText).toBe('channel rejected');

    const item = feedItem(target);
    expect(item.status).toBe('delivery_failed');
    expect(matchesBotActivity(item, 'error', '', 'zh')).toBe(true);
    const caption = botActivityCaption(item, 'zh');
    expect(caption.match(/投递失败/g)).toHaveLength(1);
    expect(caption).toContain('下次');
    expect(caption).not.toContain('已送达');
  });

  it('keeps channel acceptance explicitly unknown and shows the next plan', () => {
    const target = routine();
    const view = cronRunView(runInput(target), 'zh');
    expect(view.kind).toBe('generated');
    expect(view.runLabel).toBe('本次已生成');
    expect(view.deliveryLabel).toContain('投递状态不明');
    expect(view.nextLabel).toContain('下次');

    const item = feedItem(target);
    expect(item.status).toBe('generated');
    const caption = botActivityCaption(item, 'zh');
    expect(caption).toContain('本次已生成');
    expect(caption).toContain('投递状态不明');
    expect(caption).not.toContain('已送达');
    expect(caption).not.toContain('监控中');
    expect(matchesBotActivity(item, 'error', '', 'zh')).toBe(false);
  });

  it('separates unknown results, never-run jobs, and paused schedules', () => {
    expect(cronRunView(runInput(routine({ lastStatus: null })), 'zh').kind).toBe('unknown');
    expect(feedItem(routine({ lastStatus: null })).status).toBe('unknown');
    expect(
      cronRunView(runInput(routine({ updatedAt: null, lastStatus: null })), 'zh').runLabel
    ).toBe('尚未运行');
    expect(cronRunView(runInput(routine({ enabled: false })), 'zh').nextLabel).toContain('已暂停');
  });

  it('blocks runs with unsaved edits and spells out a paused resume', () => {
    expect(cronRunAction({ enabled: true }, true, 'zh')).toMatchObject({
      blocked: true,
      consequence: expect.stringContaining('未保存'),
    });
    const paused = cronRunAction({ enabled: false }, false, 'zh');
    expect(paused.blocked).toBe(false);
    expect(paused.label).toBe('恢复定时并立即运行');
    expect(paused.consequence).toContain('恢复定时计划');
    expect(cronRunAction({ enabled: true }, false, 'zh').consequence).toContain('定时计划不变');
  });
});

describe('cron delivery payload parse', () => {
  it('carries last_delivery_error from the runtime record', () => {
    const parsed = parseOriaCoreCronJobPayload({
      id: 'morning-report',
      last_status: 'delivery_failed',
      last_delivery_error: 'channel rejected',
    });
    expect(parsed.lastStatus).toBe('delivery_failed');
    expect(parsed.lastDeliveryError).toBe('channel rejected');
  });
});
