import { describe, expect, it } from 'vitest';
import {
  canUseCapabilityAction,
  resolveCapabilityActionAccess,
  projectThreadRuntimeStatus,
  selectThreadGoal,
  selectThreadUIState,
  type RendererCapabilitySnapshot,
  type RendererThreadSnapshot,
} from '../../src/entities/thread-runtime/model/threadRuntime';

describe('thread runtime projection', () => {
  it('does not let a historical running event override authoritative idle state', () => {
    const snapshot: RendererThreadSnapshot = {
      schemaVersion: 1,
      id: 'thread-completed',
      title: 'Completed',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-01T00:00:00.000Z',
      status: { type: 'idle' },
      latestTurn: { id: 'turn-completed', status: 'completed' },
      pendingApprovalCount: 0,
      subagents: [],
    };

    expect(projectThreadRuntimeStatus(snapshot)).toBe('completed');
  });

  it('maps backend active flags before generic running state', () => {
    expect(
      projectThreadRuntimeStatus({
        schemaVersion: 1,
        id: 'thread-approval',
        title: 'Approval',
        description: '',
        mode: 'act',
        updatedAt: '2026-08-01T00:00:00.000Z',
        status: { type: 'active', activeFlags: ['waitingOnApproval'] },
        pendingApprovalCount: 1,
        subagents: [],
      })
    ).toBe('needs-approval');
    expect(
      projectThreadRuntimeStatus({
        schemaVersion: 1,
        id: 'thread-input',
        title: 'Input',
        description: '',
        mode: 'act',
        updatedAt: '2026-08-01T00:00:00.000Z',
        status: { type: 'active', activeFlags: ['waitingOnUserInput'] },
        pendingApprovalCount: 0,
        subagents: [],
      })
    ).toBe('needs-input');
  });

  it('maps terminal failures and in-progress turns without inferring from display events', () => {
    expect(
      projectThreadRuntimeStatus({
        schemaVersion: 1,
        id: 'thread-failed',
        title: 'Failed',
        description: '',
        mode: 'act',
        updatedAt: '2026-08-01T00:00:00.000Z',
        status: { type: 'idle' },
        latestTurn: { id: 'turn-1', status: 'failed' },
        pendingApprovalCount: 0,
        subagents: [],
      })
    ).toBe('failed');
    expect(
      projectThreadRuntimeStatus({
        schemaVersion: 1,
        id: 'thread-active',
        title: 'Active',
        description: '',
        mode: 'act',
        updatedAt: '2026-08-01T00:00:00.000Z',
        status: { type: 'active', activeFlags: [] },
        latestTurn: { id: 'turn-2', status: 'inProgress' },
        pendingApprovalCount: 0,
        subagents: [],
      })
    ).toBe('running');
  });

  it('lets authoritative subagent lifecycle raise the sidebar status without display-event inference', () => {
    const snapshot: RendererThreadSnapshot = {
      schemaVersion: 1,
      id: 'thread-with-children',
      title: 'Delegated audit',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-01T00:00:00.000Z',
      status: { type: 'idle' },
      latestTurn: { id: 'turn-interrupted', status: 'interrupted' },
      pendingApprovalCount: 0,
      subagents: [
        {
          id: 'child-1',
          childSessionId: 'child-session-1',
          role: 'researcher',
          description: 'Inspect renderer projection',
          status: 'error',
        },
      ],
    };

    expect(selectThreadUIState(snapshot).taskStatus).toBe('failed');
    expect(selectThreadUIState(snapshot).latestTurnInterrupted).toBe(true);
    expect(selectThreadUIState(snapshot).subagents).toEqual({
      total: 1,
      queued: 0,
      running: 0,
      needsAttention: 1,
      finished: 0,
    });
  });

  it('projects capability availability from the same app-protocol selector', () => {
    const capabilities: RendererCapabilitySnapshot = {
      schemaVersion: 1,
      generatedAt: '2026-08-01T00:00:00.000Z',
      entries: [
        {
          id: 'plugins',
          availability: 'unavailable',
          summary: 'Plugin registry unavailable.',
          supportedActions: [],
        },
        {
          id: 'automations',
          availability: 'limited',
          summary: 'Basic automation selectors only.',
          supportedActions: ['list'],
        },
      ],
    };
    const snapshot: RendererThreadSnapshot = {
      schemaVersion: 1,
      id: 'thread-capabilities',
      title: 'Capability audit',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-01T00:00:00.000Z',
      status: { type: 'idle' },
      pendingApprovalCount: 0,
      subagents: [],
    };

    const state = selectThreadUIState(snapshot, capabilities);
    expect(state.capabilities.plugins).toMatchObject({
      availability: 'unavailable',
      enabled: false,
    });
    expect(state.capabilities.automations).toMatchObject({
      availability: 'limited',
      enabled: true,
    });
  });

  it('projects a goal from the keyed authoritative thread snapshot', () => {
    const snapshot: RendererThreadSnapshot = {
      schemaVersion: 1,
      id: 'thread-goal',
      title: 'Goal',
      description: '',
      mode: 'act',
      updatedAt: '2026-08-01T00:00:00.000Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 3,
      goal: {
        objective: 'Align renderer state',
        status: 'paused',
        tokenBudget: 4000,
        tokensUsed: 1200,
        timeUsedSeconds: 90,
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:01:30.000Z',
      },
      status: { type: 'idle' },
      pendingApprovalCount: 0,
      subagents: [],
    };

    expect(selectThreadGoal(snapshot)).toEqual({
      threadId: 'thread-goal',
      objective: 'Align renderer state',
      status: 'paused',
      tokenBudget: 4000,
      tokensUsed: 1200,
      timeUsedSeconds: 90,
      createdAt: Date.parse('2026-08-01T00:00:00.000Z'),
      updatedAt: Date.parse('2026-08-01T00:01:30.000Z'),
    });
    expect(selectThreadGoal({ ...snapshot, id: 'other-thread', goal: undefined })).toBeNull();
  });

  it('requires the specific supported action and fails closed when capability is unknown', () => {
    expect(canUseCapabilityAction(undefined, 'list')).toBe(false);
    expect(
      canUseCapabilityAction(
        {
          id: 'plugins',
          availability: 'limited',
          summary: 'Install only.',
          supportedActions: ['install'],
        },
        'list'
      )
    ).toBe(false);
    expect(
      canUseCapabilityAction(
        {
          id: 'plugins',
          availability: 'limited',
          summary: 'Listing supported.',
          supportedActions: ['list'],
        },
        'list'
      )
    ).toBe(true);
  });

  it('keeps last-good capability access stale and fails closed without a snapshot', () => {
    const capabilities: RendererCapabilitySnapshot = {
      schemaVersion: 1,
      generatedAt: '2026-08-02T00:00:00.000Z',
      entries: [
        {
          id: 'automations',
          availability: 'limited',
          summary: 'Scheduled tasks can be listed.',
          supportedActions: ['list'],
        },
      ],
    };

    expect(resolveCapabilityActionAccess(undefined, 'loading', 'automations', 'list')).toEqual({
      status: 'loading',
      enabled: false,
    });
    expect(resolveCapabilityActionAccess(undefined, 'error', 'automations', 'list')).toEqual({
      status: 'error',
      enabled: false,
    });
    expect(resolveCapabilityActionAccess(capabilities, 'stale', 'automations', 'list')).toEqual({
      status: 'stale',
      enabled: true,
      summary: 'Scheduled tasks can be listed.',
    });
    expect(resolveCapabilityActionAccess(capabilities, 'ready', 'plugins', 'list')).toEqual({
      status: 'unavailable',
      enabled: false,
    });
  });
});
