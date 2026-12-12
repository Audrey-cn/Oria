import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCompanionBubbleScheduler,
  createDreamScheduler,
  normalizeCompanionBubbleDailyLimit,
  runDreamBriefPipeline,
  selectCompanionBubbleCandidate,
  type DreamBriefPipelineResult,
} from '../../electron/modules/memory/dream-scheduler';
import {
  DreamBriefStatusStore,
  getDreamBriefStatus,
  markDreamBriefAdopted,
  resetDreamBriefStatus,
} from '../../electron/modules/memory/dream-brief-engine';

const minute = 60_000;
const hour = 60 * minute;

function spark(id: string, title = `Spark ${id}`) {
  return {
    id,
    title,
    insight: `${title} insight`,
    linkedNodeIds: ['n1', 'n2'],
    actionPrompt: `follow up ${id}`,
  };
}

describe('Dream v2 scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 6, 9, 0, 0));
    resetDreamBriefStatus();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetDreamBriefStatus();
  });

  it.each([undefined, 'off', 'local-rules'] as const)(
    'keeps Dream disabled for %s without scheduling',
    async (mode) => {
      const runDream = vi.fn(async () => ({ sparks: [spark('local')] }));
      const refine = vi.fn(async () => ({ insight: 'refined' }));
      const search = vi.fn(async () => []);
      const onBriefsReady = vi.fn();
      const onSkipped = vi.fn();

      const scheduler = createDreamScheduler({
        getEnabled: () => true,
        runDream,
        idleMs: 100,
        getSettings: () => ({ dreamConsolidationMode: mode }),
        countNewMemories: () => 0,
        refineWithLightModel: refine,
        searchWeb: search,
        onBriefsReady,
        onSkipped,
      });

      await vi.advanceTimersByTimeAsync(100);

      expect(vi.getTimerCount()).toBe(0);
      expect(runDream).not.toHaveBeenCalled();
      expect(refine).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
      expect(onBriefsReady).not.toHaveBeenCalled();
      expect(onSkipped).not.toHaveBeenCalled();
      scheduler.dispose();
    }
  );

  it('gates light-model on 5 new memories, one run per calendar day, and idle time', async () => {
    let newMemories = 4;
    const runDream = vi.fn(async () => ({ sparks: [spark('light')] }));
    const refine = vi.fn(async () => ({ insight: 'refined by light model' }));
    const onBriefsReady = vi.fn<(result: DreamBriefPipelineResult) => void>();
    const onSkipped = vi.fn();

    const scheduler = createDreamScheduler({
      getEnabled: () => true,
      runDream,
      idleMs: 100,
      minIntervalMs: 1_000,
      gateRetryMs: 1_000,
      getSettings: () => ({
        dreamConsolidationMode: 'light-model',
        dreamLightModelId: 'deepseek-chat',
      }),
      countNewMemories: () => newMemories,
      refineWithLightModel: refine,
      onBriefsReady,
      onSkipped,
    });

    // Idle but only 4 new memories.
    await vi.advanceTimersByTimeAsync(100);
    expect(runDream).not.toHaveBeenCalled();
    expect(onSkipped).toHaveBeenLastCalledWith('insufficient_new_memories');

    newMemories = 5;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runDream).toHaveBeenCalledTimes(1);
    expect(runDream.mock.calls[0][1]).toEqual({
      mode: 'light-model',
      lightModelId: 'deepseek-chat',
    });
    expect(refine).toHaveBeenCalledTimes(1);
    expect(onBriefsReady).toHaveBeenCalledTimes(1);
    expect(onBriefsReady.mock.calls[0][0].briefs[0]).toMatchObject({
      insight: 'refined by light model',
    });

    // Same calendar day: the min interval elapsed but the daily gate holds.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(runDream).toHaveBeenCalledTimes(1);
    expect(onSkipped).toHaveBeenLastCalledWith('daily_once');

    // Next calendar day runs again.
    await vi.advanceTimersByTimeAsync(15 * hour);
    expect(runDream).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });

  it('only research-brief opt-in performs sanitized web cross-research', async () => {
    const queries: string[] = [];
    const search = vi.fn(async (query: string) => {
      queries.push(query);
      return [{ title: 'External lead', url: 'https://example.com/paper' }];
    });
    const privateSpark = {
      id: 'research',
      title: 'acme-org/private-repo harness repair',
      insight: `Fixed ${['/Users', 'dev', 'private', 'secret.ts'].join('/')} with token sk-live1234567890`,
      actionPrompt: 'look into it',
    };

    const researched = await runDreamBriefPipeline({
      mode: 'research-brief',
      sparks: [privateSpark],
      searchWeb: search,
      privateTerms: ['private-repo'],
    });

    expect(search).toHaveBeenCalledTimes(1);
    const query = queries[0];
    expect(query).not.toContain('acme-org');
    expect(query).not.toContain('/Users/');
    expect(query).not.toContain('secret.ts');
    expect(query).not.toContain('sk-live');
    expect(query).not.toContain('private-repo');
    expect(query).toContain('harness');
    expect(researched.externalResearchUsed).toBe(true);
    expect(researched.briefs[0]).toMatchObject({
      sanitizedQuery: expect.not.stringContaining('/Users/'),
      externalSources: [{ domain: 'example.com' }],
    });

    search.mockClear();
    const light = await runDreamBriefPipeline({
      mode: 'light-model',
      sparks: [privateSpark],
      searchWeb: search,
    });
    expect(search).not.toHaveBeenCalled();
    expect(light.externalResearchUsed).toBe(false);

    const local = await runDreamBriefPipeline({
      mode: 'local-rules',
      sparks: [privateSpark],
      searchWeb: search,
      refineWithLightModel: async () => ({ insight: 'should not run' }),
    });
    expect(search).not.toHaveBeenCalled();
    expect(local).toEqual({ mode: 'off', briefs: [], externalResearchUsed: false });
  });

  it('research-brief scheduler wiring is opt-in via settings', async () => {
    const search = vi.fn(async () => [{ title: 'Lead', url: 'https://example.com/a' }]);
    const runDream = vi.fn(async () => ({ sparks: [spark('research')] }));

    const scheduler = createDreamScheduler({
      getEnabled: () => true,
      runDream,
      idleMs: 100,
      getSettings: () => ({ dreamConsolidationMode: 'research-brief' }),
      countNewMemories: () => 5,
      searchWeb: search,
      onBriefsReady: (result) => {
        expect(result.externalResearchUsed).toBe(true);
      },
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(search).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });
});

describe('Dream brief adoption ledger', () => {
  beforeEach(() => resetDreamBriefStatus());
  afterEach(() => resetDreamBriefStatus());

  it('tracks read/adopted status and survives a JSON round-trip', () => {
    const store = new DreamBriefStatusStore();
    expect(store.status('brief-1')).toBe('unread');

    store.markRead('brief-1');
    expect(store.status('brief-1')).toBe('read');
    expect(store.isRead('brief-1')).toBe(true);
    expect(store.isAdopted('brief-1')).toBe(false);

    store.markAdopted('brief-1');
    expect(store.status('brief-1')).toBe('adopted');
    expect(store.isRead('brief-1')).toBe(true);

    const restored = new DreamBriefStatusStore(store.toJSON());
    expect(restored.isAdopted('brief-1')).toBe(true);
    expect(restored.snapshot()).toEqual({ read: ['brief-1'], adopted: ['brief-1'] });
  });

  it('exposes module-level adoption read-back so adopted briefs stop nagging', () => {
    markDreamBriefAdopted('brief-module');
    expect(getDreamBriefStatus('brief-module')).toBe('adopted');

    const bubble = selectCompanionBubbleCandidate({
      sparks: [spark('brief-module'), spark('fresh')],
      idleMinutes: 10,
      briefStatus: new DreamBriefStatusStore({ adopted: ['brief-module'] }),
    });
    expect(bubble?.sparkId).toBe('fresh');
  });

  it('excludes adopted brief ids from Companion candidates', () => {
    const sparks = [spark('a'), spark('b')];
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 10, adoptedBriefIds: ['a'] })?.sparkId
    ).toBe('b');
    expect(
      selectCompanionBubbleCandidate({
        sparks,
        idleMinutes: 10,
        adoptedBriefIds: ['a', 'b'],
      })
    ).toBeNull();
  });
});

describe('Companion bubble guardrails', () => {
  const sparks = [spark('s1'), spark('s2'), spark('s3')];

  it('is 100% silent under DND, fullscreen, typing, and under 5 idle minutes', () => {
    expect(
      selectCompanionBubbleCandidate({ sparks, doNotDisturb: true, idleMinutes: 10 })
    ).toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, isFullscreen: true, idleMinutes: 10 })
    ).toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, isUserTyping: true, idleMinutes: 10 })
    ).toBeNull();
    expect(selectCompanionBubbleCandidate({ sparks, idleMinutes: 4.99 })).toBeNull();
    expect(selectCompanionBubbleCandidate({ sparks, enabled: false, idleMinutes: 10 })).toBeNull();
    expect(
      selectCompanionBubbleCandidate({
        sparks,
        policy: { doNotDisturb: true },
        idleMinutes: 10,
      })
    ).toBeNull();
  });

  it('emits at exactly 5 idle minutes with 8-10s auto-dismiss', () => {
    const bubble = selectCompanionBubbleCandidate({ sparks, idleMinutes: 5 });
    expect(bubble?.sparkId).toBe('s1');
    expect(bubble?.autoDismissMs).toBeGreaterThanOrEqual(8_000);
    expect(bubble?.autoDismissMs).toBeLessThanOrEqual(10_000);
  });

  it('enforces the daily cap (default 2, clamped 1..3) and dismiss-today', () => {
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 0 })
    ).not.toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 1 })
    ).not.toBeNull();
    expect(selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 2 })).toBeNull();

    expect(normalizeCompanionBubbleDailyLimit(undefined)).toBe(2);
    expect(normalizeCompanionBubbleDailyLimit(0)).toBe(1);
    expect(normalizeCompanionBubbleDailyLimit(2.9)).toBe(2);
    expect(normalizeCompanionBubbleDailyLimit(99)).toBe(3);

    // Clamped up to 3 and down to 1.
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 2, dailyLimit: 99 })
    ).not.toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 3, dailyLimit: 99 })
    ).toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 0, dailyLimit: 0 })
    ).not.toBeNull();
    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, shownToday: 1, dailyLimit: 0 })
    ).toBeNull();

    expect(
      selectCompanionBubbleCandidate({ sparks, idleMinutes: 5, dismissedForToday: true })
    ).toBeNull();
    expect(selectCompanionBubbleCandidate({ sparks: [], idleMinutes: 5 })).toBeNull();
  });

  it('tracks the daily cap across selections and dismisses for today', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 6, 9, 0, 0));
    const onChange = vi.fn();
    const scheduler = createCompanionBubbleScheduler({ onChange });

    expect(scheduler.select({ sparks, idleMinutes: 5 })?.sparkId).toBe('s1');
    expect(scheduler.select({ sparks, idleMinutes: 5 })?.sparkId).toBe('s2');
    // Default cap 2.
    expect(scheduler.select({ sparks, idleMinutes: 5 })).toBeNull();

    // A new calendar day resets the cap and the shown-spark ledger.
    vi.setSystemTime(new Date(2026, 11, 7, 9, 0, 0));
    expect(scheduler.select({ sparks, idleMinutes: 5 })).not.toBeNull();

    // Dismiss for today silences the rest of the day.
    scheduler.dismissForToday();
    vi.setSystemTime(new Date(2026, 11, 7, 18, 0, 0));
    expect(scheduler.select({ sparks, idleMinutes: 5 })).toBeNull();

    // Tomorrow is allowed again.
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));
    expect(scheduler.select({ sparks, idleMinutes: 5 })?.sparkId).toBe('s1');
    expect(onChange).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
