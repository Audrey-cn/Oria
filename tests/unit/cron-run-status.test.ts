import { describe, expect, it } from 'vitest';
import { cronRunFacts, cronRunView } from '../../src/shared/lib/cronRunStatus';
import { projectBotActivityFeed } from '../../src/modules/bot-shell/model/botActivityFeed';

const ranAt = '2026-12-12T09:00:00.000Z';

describe('cronRunFacts state distinction', () => {
  it('reports a failed generation as failed even when a delivery error is also recorded', () => {
    // last_status=error means the run produced nothing; a delivery error on the
    // same record must not fold it into "generated, delivery failed".
    const facts = cronRunFacts({
      enabled: true,
      lastRunAt: ranAt,
      lastStatus: 'error',
      lastError: 'model timeout',
      lastDeliveryError: 'channel unreachable',
    });
    expect(facts.kind).toBe('failed');
    expect(facts.activityStatus).toBe('failed');
    expect(facts.deliveryFailed).toBe(true);
    expect(facts.errorText).toContain('model timeout');
    expect(facts.errorText).toContain('channel unreachable');
  });

  it('keeps the zh/en run label free of any generation claim for that case', () => {
    const input = {
      lastRunAt: ranAt,
      lastStatus: 'error',
      lastError: 'boom',
      lastDeliveryError: 'down',
    };
    for (const language of ['zh', 'en'] as const) {
      const view = cronRunView(input, language);
      expect(view.runLabel).toBe(language === 'zh' ? '本次运行失败' : 'This run failed');
      expect(view.runLabel).not.toContain(language === 'zh' ? '已生成' : 'Generated');
      expect(view.deliveryLabel).toBe(language === 'zh' ? '投递失败' : 'Delivery failed');
    }
  });

  it('reports pure delivery failure as generated-but-undelivered', () => {
    const facts = cronRunFacts({
      enabled: true,
      lastRunAt: ranAt,
      lastStatus: 'ok',
      lastDeliveryError: 'channel unreachable',
      deliver: 'prep-group',
    });
    expect(facts.kind).toBe('delivery_failed');
    expect(facts.activityStatus).toBe('delivery_failed');
    expect(facts.errorText).toBe('channel unreachable');
    const view = cronRunView(
      { lastRunAt: ranAt, lastStatus: 'ok', lastDeliveryError: 'channel unreachable' },
      'zh'
    );
    expect(view.runLabel).toBe('本次已生成，投递失败');
  });

  it('treats last_status=delivery_failed as generation succeeded, delivery failed', () => {
    const facts = cronRunFacts({
      lastRunAt: ranAt,
      lastStatus: 'delivery_failed',
      lastDeliveryError: 'channel unreachable',
    });
    expect(facts.kind).toBe('delivery_failed');
    expect(cronRunView({ lastRunAt: ranAt, lastStatus: 'delivery_failed' }, 'en').runLabel).toBe(
      'Generated, delivery failed'
    );
  });

  it('reports a generation failure without delivery noise', () => {
    const facts = cronRunFacts({
      enabled: true,
      lastRunAt: ranAt,
      lastStatus: 'error',
      lastError: 'boom',
    });
    expect(facts.kind).toBe('failed');
    expect(facts.deliveryFailed).toBe(false);
    expect(facts.errorText).toBe('boom');
    expect(cronRunView({ lastRunAt: ranAt, lastStatus: 'error' }, 'en').deliveryLabel).toBeNull();
  });

  it('still fails on status-only errors with no message text', () => {
    const facts = cronRunFacts({ lastRunAt: ranAt, lastStatus: 'error' });
    expect(facts.kind).toBe('failed');
    expect(facts.activityStatus).toBe('failed');
    expect(facts.errorText).toBeNull();
  });

  it('marks unrecognized outcomes as unknown, not monitoring or generated', () => {
    const facts = cronRunFacts({ lastRunAt: ranAt, lastStatus: 'blocked_config' });
    expect(facts.kind).toBe('unknown');
    expect(facts.activityStatus).toBe('unknown');
    expect(cronRunView({ lastRunAt: ranAt, lastStatus: 'blocked_config' }, 'zh').runLabel).toBe(
      '本次结果不明'
    );
  });

  it('never ran is monitoring/never and distinct from unknown', () => {
    const facts = cronRunFacts({ enabled: true, nextRunAt: ranAt });
    expect(facts.kind).toBe('never');
    expect(facts.activityStatus).toBe('monitoring');
  });

  it('keeps a clean successful run generated', () => {
    const facts = cronRunFacts({ lastRunAt: ranAt, lastStatus: 'ok', deliver: 'local' });
    expect(facts.kind).toBe('generated');
    expect(facts.activityStatus).toBe('generated');
    expect(
      cronRunView({ lastRunAt: ranAt, lastStatus: 'ok', deliver: 'local' }, 'zh').deliveryLabel
    ).toBe('仅保存在本地');
  });

  it('lets the recorded status win over a stale leftover error message', () => {
    const facts = cronRunFacts({ lastRunAt: ranAt, lastStatus: 'ok', lastError: 'old noise' });
    expect(facts.kind).toBe('generated');
    expect(facts.errorText).toBeNull();
  });

  it('reports cancellation distinctly from failure', () => {
    const facts = cronRunFacts({ lastRunAt: ranAt, lastStatus: 'cancelled' });
    expect(facts.kind).toBe('cancelled');
    expect(cronRunView({ lastRunAt: ranAt, lastStatus: 'cancelled' }, 'en').runLabel).toBe(
      'This run was cancelled'
    );
  });
});

describe('cronRunFacts disabled schedule', () => {
  it('pauses a disabled schedule and says the schedule is paused', () => {
    const facts = cronRunFacts({ enabled: false, nextRunAt: ranAt });
    expect(facts.activityStatus).toBe('paused');
    expect(cronRunView({ enabled: false, nextRunAt: ranAt }, 'zh').nextLabel).toBe(
      '已暂停，恢复定时后重新排期'
    );
    expect(cronRunView({ enabled: false, nextRunAt: ranAt }, 'en').nextLabel).toBe(
      'Paused; the schedule resumes when re-enabled'
    );
  });

  it('keeps a failed run visible on a disabled schedule instead of hiding it as paused', () => {
    const facts = cronRunFacts({
      enabled: false,
      lastRunAt: ranAt,
      lastStatus: 'error',
      lastError: 'boom',
    });
    expect(facts.activityStatus).toBe('failed');
  });

  it('keeps a delivery failure visible on a disabled schedule', () => {
    const facts = cronRunFacts({
      enabled: false,
      lastRunAt: ranAt,
      lastStatus: 'ok',
      lastDeliveryError: 'down',
    });
    expect(facts.activityStatus).toBe('delivery_failed');
    // Paused must still be reachable through the schedule line.
    expect(
      cronRunView(
        { enabled: false, lastRunAt: ranAt, lastStatus: 'ok', lastDeliveryError: 'down' },
        'zh'
      ).nextLabel
    ).toContain('已暂停');
  });

  it('shows unknown run outcome on a disabled schedule without calling it paused', () => {
    const facts = cronRunFacts({ enabled: false, lastRunAt: ranAt, lastStatus: 'blocked_config' });
    expect(facts.activityStatus).toBe('unknown');
  });
});

function feedController(routines: unknown[]) {
  return {
    selectedBot: null,
    selectedProfile: null,
    info: { routines },
  } as unknown as Parameters<typeof projectBotActivityFeed>[0];
}

describe('projectBotActivityFeed routine rows', () => {
  it('projects every run state without a locale and keeps both error messages', () => {
    // Regression: the projection used to call cronRunView with an unbound
    // `language`, throwing ReferenceError before any row was built.
    const rows = projectBotActivityFeed(
      feedController([
        {
          id: 'gen-fail',
          profile: null,
          name: 'Generation failed',
          updatedAt: ranAt,
          lastStatus: 'error',
          lastError: 'model timeout',
          lastDeliveryError: 'channel unreachable',
        },
        {
          id: 'deliv-fail',
          profile: null,
          name: 'Delivery failed',
          updatedAt: ranAt,
          lastStatus: 'ok',
          lastDeliveryError: 'channel unreachable',
        },
        {
          id: 'unknown',
          profile: null,
          name: 'Unresolved',
          updatedAt: ranAt,
          lastStatus: 'blocked_config',
        },
        {
          id: 'disabled',
          profile: null,
          name: 'Paused routine',
          enabled: false,
        },
        {
          id: 'generated',
          profile: null,
          name: 'Generated',
          updatedAt: ranAt,
          lastStatus: 'ok',
          deliver: 'local',
        },
      ]),
      []
    );
    const byTitle = new Map(rows.map((row) => [row.title, row]));
    expect(byTitle.get('Generation failed')?.status).toBe('failed');
    expect(byTitle.get('Generation failed')?.detail).toContain('model timeout');
    expect(byTitle.get('Generation failed')?.detail).toContain('channel unreachable');
    expect(byTitle.get('Delivery failed')?.status).toBe('delivery_failed');
    expect(byTitle.get('Delivery failed')?.detail).toBe('channel unreachable');
    expect(byTitle.get('Unresolved')?.status).toBe('unknown');
    expect(byTitle.get('Paused routine')?.status).toBe('paused');
    expect(byTitle.get('Generated')?.status).toBe('generated');
  });
});
