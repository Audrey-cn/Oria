import { describe, expect, it } from 'vitest';
import { deriveThreadSnapshot } from '@electron/modules/app-protocol/thread-snapshot';
import type { RunEventDB } from '@electron/services/database-types';

const session = {
  id: 'thread-2026-07-23',
  title: 'Completed task',
  description: '',
  updated_at: '2026-07-23T07:14:46.095Z',
  mode: 'code',
};

function runtimeEvent(id: string, event: object, timestamp: string): RunEventDB {
  return {
    id,
    session_id: session.id,
    event_json: JSON.stringify(event),
    timestamp,
    created_at: timestamp,
  };
}

describe('authoritative thread snapshot', () => {
  it('projects durable composer summary, pin, revision and goal into one snapshot', () => {
    const snapshot = deriveThreadSnapshot({
      session: {
        ...session,
        pinned: 1,
        goal_objective: 'Ship durable thread state',
        goal_status: 'active',
        goal_token_budget: 20_000,
        goal_tokens_used: 1_200,
        goal_time_used_seconds: 42,
      },
      threadState: {
        threadId: session.id,
        pinned: true,
        composer: {
          threadId: session.id,
          draft: 'unfinished thought',
          attachmentPaths: [],
          revision: 7,
          updatedAt: session.updated_at,
        },
        queue: [
          {
            id: 'queued-1',
            threadId: session.id,
            position: 0,
            content: 'next',
            attachmentPaths: [],
            status: 'queued',
            createdAt: session.updated_at,
            updatedAt: session.updated_at,
          },
        ],
      },
      runtimeEvents: [],
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot).toMatchObject({
      pinned: true,
      draftPresent: true,
      queuedTurnCount: 1,
      revision: 7,
      goal: {
        objective: 'Ship durable thread state',
        status: 'active',
        tokenBudget: 20_000,
        tokensUsed: 1_200,
        timeUsedSeconds: 42,
      },
    });
  });

  it('selects the latest turn by event time even when journal rows are out of order', () => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [
        runtimeEvent(
          'newer-start',
          { type: 'turn.start', turnId: 'newer' },
          '2026-08-01T08:02:00.000Z'
        ),
        runtimeEvent(
          'older-start',
          { type: 'turn.start', turnId: 'older' },
          '2026-08-01T08:00:00.000Z'
        ),
        runtimeEvent(
          'older-complete',
          { type: 'turn.completed', turnId: 'older', stopReason: 'stop' },
          '2026-08-01T08:01:00.000Z'
        ),
      ],
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.latestTurn).toMatchObject({ id: 'newer', status: 'interrupted' });
  });

  it('keeps the historical run model instead of relabeling it with the global selection', () => {
    const timestamp = '2026-07-23T07:10:00.000Z';
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [],
      runEvents: [
        runtimeEvent(
          'context-model-a',
          {
            runId: 'run-model-a',
            contextPack: {
              version: 1,
              createdAt: timestamp,
              model: {
                providerId: 'provider-a',
                modelId: 'model-a',
                contextWindowTokens: 200_000,
                contextWindowSource: 'provider-metadata',
              },
              budget: {
                budgetTokens: 190_000,
                estimatedTokens: 10_000,
                remainingTokens: 180_000,
                usageRatio: 10_000 / 190_000,
                warningThreshold: 0.7,
                compactThreshold: 0.9,
                pressure: 'normal',
                itemCount: 1,
                truncatedItemCount: 0,
                byKind: {},
                byBucket: {},
              },
              summary: 'Historical context',
              items: [],
            },
          },
          timestamp
        ),
      ],
      model: {
        providerId: 'provider-b',
        modelId: 'model-b',
        contextWindowTokens: 1_000_000,
        budgetTokens: 950_000,
        contextWindowSource: 'built-in-catalog',
      },
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.model).toMatchObject({
      providerId: 'provider-a',
      modelId: 'model-a',
      contextWindowTokens: 200_000,
      budgetTokens: 190_000,
      contextWindowSource: 'provider-metadata',
    });
  });

  it('prefers provider-reported usage over the context estimate', () => {
    const timestamp = '2026-07-23T07:10:00.000Z';
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [],
      runEvents: [
        runtimeEvent(
          'context-estimate',
          {
            runId: 'run-usage',
            contextPack: {
              version: 1,
              createdAt: timestamp,
              model: {
                providerId: 'deepseek',
                modelId: 'deepseek-v4-flash',
                contextWindowTokens: 1_000_000,
                contextWindowSource: 'provider-metadata',
              },
              budget: {
                budgetTokens: 950_000,
                estimatedTokens: 78_643,
                remainingTokens: 871_357,
                usageRatio: 78_643 / 950_000,
                warningThreshold: 0.7,
                compactThreshold: 0.9,
                pressure: 'normal',
                itemCount: 1,
                truncatedItemCount: 0,
                byKind: {},
                byBucket: {},
              },
              summary: 'Estimated context',
              items: [],
            },
          },
          timestamp
        ),
        runtimeEvent(
          'provider-usage',
          {
            runId: 'run-usage',
            tokenUsage: {
              inputTokens: 700,
              outputTokens: 50,
              totalTokens: 750,
              cachedInputTokens: 400,
              cacheWriteInputTokens: 0,
              modelContextWindow: 1_000_000,
              source: 'provider',
            },
          },
          '2026-07-23T07:11:00.000Z'
        ),
      ],
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.context).toEqual({
      estimatedTokens: 750,
      budgetTokens: 950_000,
      contextWindowTokens: 1_000_000,
      remainingTokens: 949_250,
      usageRatio: 750 / 950_000,
      source: 'history',
      measurement: 'provider-reported',
      measuredAt: '2026-07-23T07:11:00.000Z',
      inputTokens: 700,
      outputTokens: 50,
      cachedInputTokens: 400,
      cacheWriteInputTokens: 0,
    });
  });

  it('combines same-run provider usage window with the current active model budget', () => {
    const timestamp = '2026-08-02T06:00:00.000Z';
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [],
      activeRun: {
        runId: 'active-run',
        sessionId: session.id,
        startedAt: timestamp,
        status: 'running',
      },
      runEvents: [
        runtimeEvent(
          'active-context',
          {
            runId: 'active-run',
            contextPack: {
              version: 1,
              createdAt: timestamp,
              model: {
                providerId: 'deepseek',
                modelId: 'deepseek-v4-flash',
                contextWindowTokens: 200_000,
                contextWindowSource: 'built-in-catalog',
              },
              budget: {
                budgetTokens: 78_643,
                estimatedTokens: 78_643,
                remainingTokens: 0,
                usageRatio: 1,
                warningThreshold: 0.7,
                compactThreshold: 0.9,
                pressure: 'critical',
                itemCount: 1,
                truncatedItemCount: 0,
                byKind: {},
                byBucket: {},
              },
              summary: 'Historical estimate captured during this run',
              items: [],
            },
          },
          timestamp
        ),
        runtimeEvent(
          'active-usage',
          {
            runId: 'active-run',
            tokenUsage: {
              inputTokens: 700,
              outputTokens: 50,
              totalTokens: 750,
              cachedInputTokens: 400,
              cacheWriteInputTokens: 0,
              modelContextWindow: 1_000_000,
              source: 'provider',
            },
          },
          '2026-08-02T06:01:00.000Z'
        ),
      ],
      model: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        contextWindowTokens: 200_000,
        budgetTokens: 950_000,
        contextWindowSource: 'built-in-catalog',
      },
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.model).toMatchObject({
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 1_000_000,
      budgetTokens: 950_000,
    });
    expect(snapshot.context).toMatchObject({
      source: 'live',
      measurement: 'provider-reported',
      estimatedTokens: 750,
      contextWindowTokens: 1_000_000,
      budgetTokens: 950_000,
      remainingTokens: 949_250,
      usageRatio: 750 / 950_000,
    });
  });

  it('treats a completed runtime journal as idle after restart', () => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [
        runtimeEvent(
          'turn-started',
          { type: 'turn.start', turnId: 'run-1' },
          '2026-07-23T07:09:44.707Z'
        ),
        runtimeEvent(
          'turn-completed',
          { type: 'turn.completed', turnId: 'run-1', stopReason: 'stop' },
          '2026-07-23T07:14:46.010Z'
        ),
      ],
      activeRun: undefined,
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.status).toEqual({ type: 'idle' });
    expect(snapshot.latestTurn).toMatchObject({ id: 'run-1', status: 'completed' });
  });

  it.each([
    ['stop', 'completed'],
    ['aborted', 'interrupted'],
    ['interrupted', 'interrupted'],
    ['error', 'failed'],
    ['max_steps', 'failed'],
    ['tool_storm', 'failed'],
  ] as const)('maps persisted stop reason %s to turn status %s', (stopReason, status) => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [
        runtimeEvent(
          'turn-start',
          { type: 'turn.start', turnId: `run-${stopReason}` },
          '2026-08-01T08:00:00.000Z'
        ),
        runtimeEvent(
          'turn-complete',
          { type: 'turn.completed', turnId: `run-${stopReason}`, stopReason },
          '2026-08-01T08:00:01.000Z'
        ),
      ],
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.latestTurn).toMatchObject({ id: `run-${stopReason}`, status });
  });

  it('uses the live kernel run as the only source of active execution', () => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [],
      activeRun: {
        runId: 'run-live',
        sessionId: session.id,
        startedAt: '2026-08-01T08:00:00.000Z',
        status: 'running',
      },
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.status).toEqual({ type: 'active', activeFlags: [] });
    expect(snapshot.latestTurn).toMatchObject({ id: 'run-live', status: 'inProgress' });
  });

  it('projects a restart-recovered run as interrupted instead of live execution', () => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [
        runtimeEvent(
          'turn-started-before-restart',
          { type: 'turn.start', turnId: 'run-recovered' },
          '2026-08-01T08:00:00.000Z'
        ),
      ],
      activeRun: {
        runId: 'run-recovered',
        sessionId: session.id,
        startedAt: '2026-08-01T08:00:00.000Z',
        status: 'running',
        recovered: true,
      },
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.status).toEqual({ type: 'idle' });
    expect(snapshot.latestTurn).toMatchObject({ id: 'run-recovered', status: 'interrupted' });
    expect(snapshot.pendingApprovalCount).toBe(0);
  });

  it('adds waitingOnApproval only for a pending call owned by this thread', () => {
    const snapshot = deriveThreadSnapshot({
      session,
      runtimeEvents: [],
      activeRun: {
        runId: 'run-live',
        sessionId: session.id,
        startedAt: '2026-08-01T08:00:00.000Z',
        status: 'running',
      },
      pendingApprovals: [
        { id: 'approval-other', sessionId: 'other-thread' },
        { id: 'approval-owned', sessionId: session.id },
      ],
      subagents: [],
    });

    expect(snapshot.status).toEqual({
      type: 'active',
      activeFlags: ['waitingOnApproval'],
    });
    expect(snapshot.pendingApprovalCount).toBe(1);
  });
});
