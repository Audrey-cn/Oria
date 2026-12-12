import { describe, it, expect } from 'vitest';
import {
  CompanionDreamScheduler,
  enrichSparkWithResearchBrief,
  extractSanitizedTopicKeywords,
} from '../../electron/modules/memory/dream-brief-engine';

describe('Dream v2 brief engine & Companion scheduler', () => {
  it('strips local paths, URLs, repo slugs, and tokens when extracting topic keywords', () => {
    const keywords = extractSanitizedTopicKeywords(
      'acme-org/private-repo harness tool-call repair',
      'Fixed /home/developer/workspace/secret.ts with token sk-secret123456 and https://internal.corp/x for Model-Agnostic routing'
    );
    const joined = keywords.join(' ');
    expect(joined).not.toContain('acme-org');
    expect(joined).not.toContain('/home/');
    expect(joined).not.toContain('sk-secret');
    expect(joined).not.toContain('internal.corp');
    expect(keywords).toEqual(expect.arrayContaining(['harness', 'tool-call', 'repair']));
  });

  it('enforces Do Not Disturb silence, idle gate, cooldown, and daily cap (1-3)', () => {
    const scheduler = new CompanionDreamScheduler();
    const sparks = [
      {
        id: 's1',
        title: 'Harness 自愈',
        insight: 'insight 1',
        linkedNodeIds: ['n1', 'n2'],
        actionPrompt: 'p1',
      },
      {
        id: 's2',
        title: '星图检索',
        insight: 'insight 2',
        linkedNodeIds: ['n3'],
        actionPrompt: 'p2',
      },
      {
        id: 's3',
        title: '视觉子代理',
        insight: 'insight 3',
        linkedNodeIds: ['n4'],
        actionPrompt: 'p3',
      },
    ];
    const baseTime = Date.parse('2026-12-06T09:00:00Z');

    // Do Not Disturb silences everything
    expect(
      scheduler.evaluate({
        policy: { enabled: true, doNotDisturb: true, dailyCap: 2 },
        idleMs: 600_000,
        nowMs: baseTime,
        sparks,
      })
    ).toEqual({ shouldShow: false, reason: 'do_not_disturb' });

    // Not idle enough
    expect(
      scheduler.evaluate({
        policy: { enabled: true, doNotDisturb: false, dailyCap: 2 },
        idleMs: 60_000,
        nowMs: baseTime,
        sparks,
      })
    ).toEqual({ shouldShow: false, reason: 'not_idle' });

    // First valid playful bubble
    const first = scheduler.evaluate({
      policy: { enabled: true, doNotDisturb: false, dailyCap: 2 },
      idleMs: 600_000,
      nowMs: baseTime,
      sparks,
    });
    expect(first.shouldShow).toBe(true);
    if (first.shouldShow) {
      expect(first.bubble.message).toContain('Harness 自愈');
      expect(first.bubble.autoDismissMs).toBeGreaterThanOrEqual(8000);
      expect(first.bubble.autoDismissMs).toBeLessThanOrEqual(10000);
    }

    // Immediate retry hits cooldown
    expect(
      scheduler.evaluate({
        policy: { enabled: true, doNotDisturb: false, dailyCap: 2 },
        idleMs: 600_000,
        nowMs: baseTime + 5 * 60 * 1000,
        sparks,
      })
    ).toEqual({ shouldShow: false, reason: 'cooldown' });

    // After cooldown -> second bubble succeeds
    const second = scheduler.evaluate({
      policy: { enabled: true, doNotDisturb: false, dailyCap: 2 },
      idleMs: 600_000,
      nowMs: baseTime + 2 * 60 * 60 * 1000,
      sparks,
    });
    expect(second.shouldShow).toBe(true);

    // Third attempt same day hits dailyCap=2
    expect(
      scheduler.evaluate({
        policy: { enabled: true, doNotDisturb: false, dailyCap: 2 },
        idleMs: 600_000,
        nowMs: baseTime + 5 * 60 * 60 * 1000,
        sparks,
      })
    ).toEqual({ shouldShow: false, reason: 'daily_cap_reached' });
  });

  it('enriches a spark with deduplicated external research sources via sanitized query', async () => {
    const queries: string[] = [];
    const enriched = await enrichSparkWithResearchBrief(
      {
        id: 's1',
        title: 'System-One Fast Router',
        insight: 'Exploring non-generative decision routing in /home/developer/private/app.ts',
        actionPrompt: 'discuss',
      },
      async (q) => {
        queries.push(q);
        return [
          { title: 'JEV Paper', url: 'https://arxiv.org/abs/2601.00001', snippet: 'Fast judge' },
          { title: 'Duplicate', url: 'https://arxiv.org/abs/2601.00001' },
          { title: 'Bad Proto', url: 'javascript:alert(1)' },
        ];
      }
    );

    expect(queries[0]).not.toContain('/home/');
    expect(enriched.externalSources).toEqual([
      {
        title: 'JEV Paper',
        url: 'https://arxiv.org/abs/2601.00001',
        domain: 'arxiv.org',
        snippet: 'Fast judge',
      },
    ]);
    expect(enriched.crossSynthesis).toContain('arxiv.org');
  });
});
