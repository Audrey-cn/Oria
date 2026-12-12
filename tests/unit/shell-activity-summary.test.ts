import { describe, expect, it } from 'vitest';
import {
  alignRunStatusDigestWithSnapshot,
  summarizeShellActivity,
} from '../../src/modules/chat-shell/hooks/useShellActivitySummary';
import type { RunStatusDigest } from '../../src/features/run-activity';
import type { RunState } from '../../src/entities/run';
import type { RendererThreadSnapshot } from '../../src/entities/thread-runtime';

function snapshot(
  status: RendererThreadSnapshot['status'],
  latestTurn?: RendererThreadSnapshot['latestTurn']
): RendererThreadSnapshot {
  return {
    schemaVersion: 1,
    id: 'thread-1',
    title: 'Thread',
    description: '',
    mode: 'act',
    updatedAt: '2026-08-02T00:00:00.000Z',
    pinned: false,
    draftPresent: false,
    queuedTurnCount: 0,
    revision: 1,
    status,
    latestTurn,
    pendingApprovalCount: 0,
    subagents: [],
  };
}

function runState(status: RunState['status']): RunState {
  return {
    id: 'run-1',
    status,
    steps: [],
    completedCount: status === 'complete' ? 1 : 0,
    failedCount: status === 'error' ? 1 : 0,
    totalCount: status === 'idle' ? 0 : 1,
  };
}

function digest(
  tone: RunStatusDigest['tone'],
  overrides: Partial<RunStatusDigest> = {}
): RunStatusDigest {
  return {
    tone,
    title: tone,
    highlights: [],
    hiddenCount: 0,
    hasActivity: tone !== 'idle',
    hasActionRequired: tone === 'waiting' || tone === 'error',
    ...overrides,
  };
}

describe('shell activity summary', () => {
  it('keeps a completed current-thread run quiet but accurately labelled', () => {
    const summary = summarizeShellActivity({
      events: [],
      isRunning: false,
      runState: runState('complete'),
      statusDigest: digest('complete', { hasActivity: true }),
    });

    expect(summary).toEqual({ count: 0, status: 'complete' });
  });

  it('shows one active task for the current running turn instead of step totals', () => {
    const summary = summarizeShellActivity({
      events: [],
      isRunning: true,
      runState: {
        ...runState('running'),
        completedCount: 4,
        totalCount: 12,
      },
      statusDigest: digest('running'),
    });

    expect(summary).toEqual({ count: 1, status: 'running' });
  });

  it('keeps attention visible when approval is required', () => {
    const summary = summarizeShellActivity({
      events: [],
      isRunning: false,
      runState: runState('running'),
      statusDigest: digest('waiting', { hasActionRequired: true }),
    });

    expect(summary).toEqual({ count: 1, status: 'waiting' });
  });

  it('uses the authoritative snapshot instead of a stale running event narrative', () => {
    const summary = summarizeShellActivity(
      {
        events: [],
        isRunning: true,
        runState: runState('running'),
        statusDigest: digest('running'),
      },
      snapshot({ type: 'idle' }, { id: 'turn-1', status: 'completed' })
    );

    expect(summary).toEqual({ count: 0, status: 'complete' });
  });

  it('uses snapshot approval state while retaining event-derived narrative content elsewhere', () => {
    const summary = summarizeShellActivity(
      {
        events: [],
        isRunning: false,
        runState: runState('idle'),
        statusDigest: digest('idle'),
      },
      snapshot({ type: 'active', activeFlags: ['waitingOnApproval'] })
    );

    expect(summary).toEqual({ count: 1, status: 'waiting' });
  });

  it('aligns Progress tone to snapshot while retaining its event-derived title and rows', () => {
    const eventDigest = digest('running', {
      title: 'Editing renderer files',
      highlights: [
        {
          id: 'edit-1',
          kind: 'edit',
          status: 'running',
          title: 'Update Header',
        },
      ],
    });

    expect(
      alignRunStatusDigestWithSnapshot(
        eventDigest,
        snapshot({ type: 'idle' }, { id: 'turn-1', status: 'completed' })
      )
    ).toMatchObject({
      tone: 'complete',
      title: 'Editing renderer files',
      hasActionRequired: false,
      highlights: [{ id: 'edit-1', title: 'Update Header' }],
    });
  });
});
