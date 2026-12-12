import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApprovalManager,
  type PermissionEnginePort,
} from '@electron/modules/tool-registry/approval-manager';
import type {
  PermissionDecision,
  PromptResolutionAction,
} from '@electron/modules/execution-policy';
import { deriveThreadSnapshot } from '@electron/modules/app-protocol/thread-snapshot';
import type { ChatSessionDB, RunEventDB } from '@electron/services/database-types';

const DANGEROUS_RISK = {
  risk: 'dangerous' as const,
  category: 'shell' as const,
  reason: 'Shell command.',
};

const promptDecision: PermissionDecision = {
  decision: 'prompt',
  ruleId: 'mode.strict',
  risk: 'dangerous',
  reason: 'Strict mode requires approval.',
  decisionSource: 'mode',
  recoverable: true,
  recoveryAction: 'request-approval',
};

function resolvedDecision(action: PromptResolutionAction): PermissionDecision {
  const approved = action.startsWith('allow-');
  return {
    decision: approved ? 'allow' : 'deny',
    ruleId: `user.${action}`,
    risk: 'dangerous',
    reason: approved ? 'User approved.' : 'User denied.',
    decisionSource: 'user',
    recoverable: false,
  };
}

function promptEngine(overrides: Partial<PermissionEnginePort> = {}): PermissionEnginePort {
  return {
    evaluate: vi.fn(async () => promptDecision),
    resolvePrompt: vi.fn(async (_request, resolution) => resolvedDecision(resolution.action)),
    setProfile: vi.fn(),
    ...overrides,
  };
}

async function waitForPendingCount(manager: ApprovalManager, count: number) {
  await vi.waitFor(() => expect(manager.getPendingCalls()).toHaveLength(count));
}

function sessionRow(id: string): ChatSessionDB {
  return {
    id,
    title: id,
    description: '',
    updated_at: '2026-08-30T07:00:00.000Z',
    mode: 'code',
  };
}

function runtimeEvent(id: string, sessionId: string, event: object, timestamp: string): RunEventDB {
  return {
    id,
    session_id: sessionId,
    event_json: JSON.stringify(event),
    timestamp,
    created_at: timestamp,
  };
}

describe('ApprovalManager.clearAllForSession', () => {
  let manager: ApprovalManager;

  beforeEach(() => {
    manager = new ApprovalManager({ permissionEngine: promptEngine() });
  });

  afterEach(() => {
    manager.clearAll();
    vi.useRealTimers();
  });

  it('clears every pending approval owned by the target session and returns the count', async () => {
    void manager.requestApprovalDetailed(
      'session-A',
      'shell.run',
      { command: 'echo first' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'run-A-1' }
    );
    void manager.requestApprovalDetailed(
      'session-A',
      'shell.run',
      { command: 'echo second' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'run-A-2' }
    );
    void manager.requestApprovalDetailed(
      'session-B',
      'shell.run',
      { command: 'echo other' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'run-B-1' }
    );
    await waitForPendingCount(manager, 3);

    const cleared = manager.clearAllForSession('session-A');
    expect(cleared).toBe(2);

    const remaining = manager.getPendingCalls();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.sessionId).toBe('session-B');
  });

  it('preserves approvals owned by other sessions', async () => {
    void manager.requestApprovalDetailed(
      'session-A',
      'shell.run',
      { command: 'a' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'ra' }
    );
    void manager.requestApprovalDetailed(
      'session-B',
      'shell.run',
      { command: 'b' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'rb' }
    );
    void manager.requestApprovalDetailed(
      'session-A',
      'shell.run',
      { command: 'c' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'rc' }
    );
    await waitForPendingCount(manager, 3);

    const cleared = manager.clearAllForSession('session-A');
    expect(cleared).toBe(2);
    const remaining = manager.getPendingCalls();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.sessionId).toBe('session-B');
  });

  it('returns 0 when the session has no pending approvals', () => {
    const cleared = manager.clearAllForSession('session-unknown');
    expect(cleared).toBe(0);
  });
});

describe('deriveThreadSnapshot approval cleanup on turn termination', () => {
  const clearAllForSession = vi.fn(() => 2);

  it('clears pending approvals when the latest turn is complete', () => {
    clearAllForSession.mockClear();
    const snapshot = deriveThreadSnapshot({
      session: sessionRow('session-A'),
      runtimeEvents: [
        runtimeEvent(
          'turn-start',
          'session-A',
          { type: 'turn.start', turnId: 'turn-1' },
          '2026-08-30T07:00:00.000Z'
        ),
        runtimeEvent(
          'turn-complete',
          'session-A',
          { type: 'turn.completed', turnId: 'turn-1', stopReason: 'stop' },
          '2026-08-30T07:01:00.000Z'
        ),
      ],
      pendingApprovals: [{ id: 'call-pending', sessionId: 'session-A' }],
      subagents: [],
      approvalCleanupPort: { clearAllForSession },
      approvalCleanupAuditSink: vi.fn(),
    });
    expect(clearAllForSession).toHaveBeenCalledWith('session-A');
    expect(snapshot.pendingApprovalCount).toBe(0);
  });

  it('clears pending approvals when the latest turn is failed', () => {
    clearAllForSession.mockClear();
    const snapshot = deriveThreadSnapshot({
      session: sessionRow('session-A'),
      runtimeEvents: [
        runtimeEvent(
          'turn-start',
          'session-A',
          { type: 'turn.start', turnId: 'turn-1' },
          '2026-08-30T07:00:00.000Z'
        ),
        runtimeEvent(
          'turn-error',
          'session-A',
          { type: 'turn.error', turnId: 'turn-1', error: 'rate limit exceeded' },
          '2026-08-30T07:01:00.000Z'
        ),
      ],
      pendingApprovals: [{ id: 'call-pending', sessionId: 'session-A' }],
      subagents: [],
      approvalCleanupPort: { clearAllForSession },
      approvalCleanupAuditSink: vi.fn(),
    });
    expect(clearAllForSession).toHaveBeenCalledWith('session-A');
    expect(snapshot.pendingApprovalCount).toBe(0);
  });

  it('does nothing when the latest persisted turn is still inProgress', () => {
    clearAllForSession.mockClear();
    const auditSink = vi.fn();
    const snapshot = deriveThreadSnapshot({
      session: sessionRow('session-A'),
      activeRun: {
        runId: 'turn-1',
        sessionId: 'session-A',
        status: 'running',
        startedAt: '2026-08-30T07:00:00.000Z',
      },
      runtimeEvents: [
        runtimeEvent(
          'turn-start',
          'session-A',
          { type: 'turn.start', turnId: 'turn-1' },
          '2026-08-30T07:00:00.000Z'
        ),
      ],
      pendingApprovals: [{ id: 'call-pending', sessionId: 'session-A' }],
      subagents: [],
      approvalCleanupPort: { clearAllForSession },
      approvalCleanupAuditSink: auditSink,
    });

    expect(clearAllForSession).not.toHaveBeenCalled();
    expect(auditSink).not.toHaveBeenCalled();
    expect(snapshot.pendingApprovalCount).toBe(1);
  });
});
