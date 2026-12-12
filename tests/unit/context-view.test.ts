import { describe, expect, it } from 'vitest';
import type { AgentRunEvent, RunContextPack } from '../../src/entities/run';
import type { RendererThreadSnapshot } from '../../src/entities/thread-runtime';
import {
  buildContextView,
  resolveCurrentModelContext,
  resolveLatestContextRunEvidence,
  resolveContextBudgetDisplay,
  resolveContextUsagePercent,
  resolveContextSelection,
} from '../../src/features/run-activity/model/context-view';

function event(id: string, contextPack?: RunContextPack): AgentRunEvent {
  return {
    id,
    sessionId: 'session-1',
    kind: 'context',
    title: 'Context',
    status: 'complete',
    timestamp: new Date(`2026-07-30T10:00:0${id === 'old' ? '0' : '1'}.000Z`),
    contextPack,
  };
}

function pack(createdAt: string, itemId: string): RunContextPack {
  return {
    version: 1,
    createdAt,
    summary: 'Authorization: Bearer super-secret-token context ready',
    budget: {
      budgetTokens: 10_000,
      estimatedTokens: 7_500,
      remainingTokens: 2_500,
      usageRatio: 0.75,
      warningThreshold: 0.7,
      compactThreshold: 0.9,
      pressure: 'warning',
      itemCount: 1,
      truncatedItemCount: 1,
      byKind: { history: 1 },
      byBucket: {
        history: {
          label: 'History',
          budgetTokens: 6_000,
          usedTokens: 5_000,
          ratio: 5 / 6,
          overBudget: false,
        },
      },
    },
    items: [
      {
        id: itemId,
        kind: 'history',
        title: 'Earlier conversation',
        source: 'session:current',
        target: { type: 'session', sessionId: 'session-1' },
        estimatedTokens: 5_000,
        truncated: true,
        control: { pinned: true, locked: true, reason: 'Required by the active request' },
      },
    ],
    compaction: {
      status: 'created',
      reason: 'budget pressure',
      compressedMessageCount: 12,
      tokensBefore: 8_000,
      tokensAfter: 5_000,
    },
  };
}

describe('context explorer model', () => {
  it('matches Codex context usage semantics and caps over-limit usage', () => {
    expect(resolveContextUsagePercent(700, 950_000)).toBeCloseTo(700 / 950_000, 8);
    expect(resolveContextUsagePercent(600, 1_000)).toBe(0.6);
    expect(resolveContextUsagePercent(0, 1_000)).toBe(0);
    expect(resolveContextUsagePercent(1_100, 1_000)).toBe(1);
  });

  it('uses the active model budget instead of a stale historical denominator', () => {
    const historicalPack = pack('2026-07-23T07:09:44.735Z', 'old-item');
    historicalPack.budget.budgetTokens = 78_643;
    historicalPack.model = {
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 78_643,
      contextWindowSource: 'fallback',
    };

    expect(
      resolveContextBudgetDisplay(historicalPack, {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        contextWindowTokens: 1_000_000,
        budgetTokens: 950_000,
        contextWindowSource: 'built-in-catalog',
      })
    ).toMatchObject({
      budgetTokens: 950_000,
      estimatedTokens: 7_500,
      remainingTokens: 942_500,
      isHistoricalSnapshot: true,
    });
  });

  it('prefers provider-reported usage for the same run and marks its provenance', () => {
    const contextEvent = event('new', pack('2026-07-30T10:00:00.000Z', 'stable-item'));
    contextEvent.runId = 'run-1';
    const usageEvent: AgentRunEvent = {
      ...event('usage'),
      runId: 'run-1',
      tokenUsage: {
        inputTokens: 640,
        outputTokens: 110,
        totalTokens: 750,
        cachedInputTokens: 320,
        cacheWriteInputTokens: 40,
        modelContextWindow: 10_000,
        source: 'provider',
      },
    };

    const evidence = resolveLatestContextRunEvidence([contextEvent, usageEvent]);
    const display = resolveContextBudgetDisplay(
      evidence!.contextPack,
      undefined,
      evidence!.tokenUsage
    );

    expect(evidence?.tokenUsage?.totalTokens).toBe(750);
    expect(display).toMatchObject({
      estimatedTokens: 750,
      remainingTokens: 9_250,
      measurement: 'provider-reported',
    });
  });

  it('uses only the latest context snapshot and preserves its explainability metadata', () => {
    const view = buildContextView([
      event('old', pack('2026-07-30T09:59:00.000Z', 'old-item')),
      event('new', pack('2026-07-30T10:00:00.000Z', 'stable-item')),
    ]);

    expect(view).toMatchObject({
      id: 'context:2026-07-30T10:00:00.000Z',
      summary: 'Authorization: Bearer [REDACTED] context ready',
      budget: {
        pressure: 'warning',
        estimatedTokens: 7_500,
        budgetTokens: 10_000,
        truncatedItemCount: 1,
      },
      buckets: [{ id: 'history', label: 'History', usedTokens: 5_000 }],
      compaction: { status: 'created', compressedMessageCount: 12 },
      items: [
        {
          id: 'stable-item',
          truncated: true,
          control: { pinned: true, locked: true },
        },
      ],
    });
    expect(view?.items.map((item) => item.id)).not.toContain('old-item');
    expect(view?.items[0]).not.toHaveProperty('content');
  });

  it('resolves selection only by the original stable context item id', () => {
    const view = buildContextView([event('new', pack('2026-07-30T10:00:00.000Z', 'stable-item'))]);

    expect(resolveContextSelection(view, 'stable-item')).toBe('stable-item');
    expect(resolveContextSelection(view, 'context-item:stable-item')).toBeUndefined();
    expect(resolveContextSelection(view, 'missing')).toBeUndefined();
  });

  it('uses authoritative snapshot usage while retaining event-derived context items', () => {
    const threadSnapshot = {
      schemaVersion: 1,
      id: 'session-1',
      title: 'Thread',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-02T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      status: { type: 'active', activeFlags: [] },
      pendingApprovalCount: 0,
      subagents: [],
      model: {
        providerId: 'openai',
        modelId: 'gpt-5',
        contextWindowTokens: 128_000,
        budgetTokens: 120_000,
        contextWindowSource: 'provider-metadata',
      },
      context: {
        estimatedTokens: 32_000,
        budgetTokens: 120_000,
        contextWindowTokens: 128_000,
        remainingTokens: 88_000,
        usageRatio: 32_000 / 120_000,
        source: 'live',
        measurement: 'provider-reported',
      },
    } satisfies RendererThreadSnapshot;

    const view = buildContextView(
      [event('new', pack('2026-07-30T10:00:00.000Z', 'stable-item'))],
      threadSnapshot
    );

    expect(view).toMatchObject({
      budget: {
        estimatedTokens: 32_000,
        budgetTokens: 120_000,
        remainingTokens: 88_000,
      },
      items: [{ id: 'stable-item' }],
    });
  });

  it('keeps idle snapshot model and usage as history while using the configured next-run budget', () => {
    const historicalPack = pack('2026-07-30T10:00:00.000Z', 'stable-item');
    historicalPack.budget.budgetTokens = 78_643;
    historicalPack.model = {
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 78_643,
      contextWindowSource: 'fallback',
    };
    const configuredModel = {
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 1_000_000,
      budgetTokens: 950_000,
      contextWindowSource: 'built-in-catalog' as const,
    };
    const idleSnapshot = {
      schemaVersion: 1,
      id: 'session-1',
      title: 'Thread',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-02T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      status: { type: 'idle' },
      latestTurn: { id: 'previous-run', status: 'completed' },
      pendingApprovalCount: 0,
      subagents: [],
      model: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        contextWindowTokens: 78_643,
        budgetTokens: 78_643,
        contextWindowSource: 'fallback',
      },
      context: {
        estimatedTokens: 750,
        budgetTokens: 78_643,
        contextWindowTokens: 78_643,
        remainingTokens: 77_893,
        usageRatio: 750 / 78_643,
        source: 'history',
        measurement: 'provider-reported',
      },
    } satisfies RendererThreadSnapshot;

    const activeModel = resolveCurrentModelContext(configuredModel, idleSnapshot);
    const view = buildContextView([event('new', historicalPack)], idleSnapshot);
    const display = resolveContextBudgetDisplay(historicalPack, activeModel, view?.tokenUsage);

    expect(activeModel).toEqual(configuredModel);
    expect(view).toMatchObject({
      model: historicalPack.model,
      budget: { budgetTokens: 78_643 },
      items: [{ id: 'stable-item' }],
    });
    expect(display).toMatchObject({
      budgetTokens: 950_000,
      estimatedTokens: 7_500,
      remainingTokens: 942_500,
      isHistoricalSnapshot: true,
    });
  });

  it('uses a snapshot model for an in-progress turn only when that run has a bound model', () => {
    const configuredModel = {
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 1_000_000,
      budgetTokens: 950_000,
      contextWindowSource: 'built-in-catalog' as const,
    };
    const baseSnapshot = {
      schemaVersion: 1,
      id: 'session-1',
      title: 'Thread',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-02T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      status: { type: 'idle' },
      latestTurn: { id: 'current-run', status: 'inProgress' },
      pendingApprovalCount: 0,
      subagents: [],
    } satisfies RendererThreadSnapshot;
    const boundModel = {
      providerId: 'openai',
      modelId: 'gpt-5',
      contextWindowTokens: 128_000,
      budgetTokens: 120_000,
      contextWindowSource: 'provider-metadata' as const,
    };

    expect(resolveCurrentModelContext(configuredModel, baseSnapshot)).toEqual(configuredModel);
    expect(
      resolveCurrentModelContext(configuredModel, { ...baseSnapshot, model: boundModel })
    ).toEqual(boundModel);
  });

  it('builds a truthful usage-only context view before narrative context events arrive', () => {
    const view = buildContextView([], {
      schemaVersion: 1,
      id: 'session-1',
      title: 'Thread',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-02T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      status: { type: 'active', activeFlags: [] },
      pendingApprovalCount: 0,
      subagents: [],
      context: {
        estimatedTokens: 500,
        budgetTokens: 4_000,
        contextWindowTokens: 8_000,
        remainingTokens: 3_500,
        usageRatio: 0.125,
        source: 'live',
        measurement: 'estimated',
      },
    });

    expect(view).toMatchObject({
      id: 'context:runtime:session-1',
      budget: { estimatedTokens: 500, budgetTokens: 4_000 },
      items: [],
    });
  });
});
