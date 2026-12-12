import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApprovalManager,
  type PermissionEnginePort,
} from '@electron/modules/tool-registry/approval-manager';
import type {
  PermissionDecision,
  PermissionRequest,
  PromptResolutionAction,
} from '@electron/modules/execution-policy';
import { NewCcPermissionEngine } from '@electron/modules/execution-policy';

const DANGEROUS_RISK = {
  risk: 'dangerous' as const,
  category: 'shell' as const,
  reason: 'Shell command.',
};
const CAUTIOUS_RISK = {
  risk: 'cautious' as const,
  category: 'write' as const,
  reason: 'File write.',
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
    ...(action === 'allow-once'
      ? { grantScope: 'once' as const }
      : action === 'allow-session'
        ? { grantScope: 'session' as const }
        : action === 'allow-always'
          ? { grantScope: 'always' as const }
          : {}),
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

async function waitForPending(manager: ApprovalManager) {
  await vi.waitFor(() => expect(manager.getPendingCalls()).toHaveLength(1));
  return manager.getPendingCalls()[0]!;
}

describe('ApprovalManager unified permission lifecycle', () => {
  let managers: ApprovalManager[];

  beforeEach(() => {
    managers = [];
  });

  afterEach(() => {
    for (const manager of managers) manager.clearAll();
    vi.useRealTimers();
  });

  function manager(options: ConstructorParameters<typeof ApprovalManager>[0] = {}) {
    const instance = new ApprovalManager(options);
    managers.push(instance);
    return instance;
  }

  it('allows a safe file read through the permission engine without enqueueing', async () => {
    const subject = manager();

    await expect(
      subject.requestApprovalDetailed(
        'root-session',
        'read_file',
        { path: '/tmp/test.txt' },
        { risk: 'safe', category: 'read', reason: 'Read-only.' },
        undefined,
        { runId: 'root-run' }
      )
    ).resolves.toMatchObject({ approved: true, reason: 'auto', outcome: 'allowed' });
    expect(subject.getPendingCalls()).toEqual([]);
  });

  it('lets Full access allow ordinary commands but never bypasses hardline', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free' });
    const subject = manager({ permissionEngine: engine });

    await expect(
      subject.requestApprovalDetailed(
        'root-session',
        'shell.run',
        { command: 'npm install example' },
        DANGEROUS_RISK,
        undefined,
        { runId: 'root-run' }
      )
    ).resolves.toMatchObject({ approved: true, outcome: 'allowed' });
    await expect(
      subject.requestApprovalDetailed(
        'root-session',
        'shell.run',
        { command: 'rm -rf /' },
        DANGEROUS_RISK,
        undefined,
        { runId: 'root-run' }
      )
    ).resolves.toMatchObject({ approved: false, outcome: 'policy-denied' });
    expect(subject.getPendingCalls()).toEqual([]);
  });

  it('evaluates and enqueues a normalized request under the root owner session and run', async () => {
    const evaluate = vi.fn(async () => promptDecision);
    const subject = manager({ permissionEngine: promptEngine({ evaluate }) });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example', cwd: '/workspace' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run', workspaceRoot: '/workspace' }
    );
    const pending = await waitForPending(subject);

    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'root-session',
        runId: 'root-run',
        surface: 'shell',
        toolName: 'shell.run',
      })
    );
    expect(pending).toMatchObject({
      sessionId: 'root-session',
      runId: 'root-run',
      ruleId: 'mode.strict',
      status: 'pending',
    });

    await subject.resolveApproval(pending.toolCallId, 'deny-continue');
    await expect(decision).resolves.toMatchObject({ approved: false, outcome: 'user-denied' });
  });

  it('uses the concrete tool identity as part of every non-shell grant target', async () => {
    const requests: PermissionRequest[] = [];
    const evaluate = vi.fn(async (request: PermissionRequest) => {
      requests.push(request);
      return promptDecision;
    });
    const subject = manager({ permissionEngine: promptEngine({ evaluate }) });

    void subject.requestApprovalDetailed(
      'root-session',
      'mcp.alpha.write',
      {},
      CAUTIOUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    void subject.requestApprovalDetailed(
      'root-session',
      'mcp.beta.write',
      {},
      CAUTIOUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.waitFor(() => expect(requests).toHaveLength(2));

    expect(requests[0].targets).toContainEqual(
      expect.objectContaining({ kind: 'tool', normalizedValue: 'mcp.alpha.write' })
    );
    expect(requests[1].targets).toContainEqual(
      expect.objectContaining({ kind: 'tool', normalizedValue: 'mcp.beta.write' })
    );
    expect(requests[0].targets).not.toEqual(requests[1].targets);
  });

  it('binds shell grants to both the tool identity and normalized command', async () => {
    let captured: PermissionRequest | undefined;
    const evaluate = vi.fn(async (request: PermissionRequest) => {
      captured = request;
      return promptDecision;
    });
    const subject = manager({ permissionEngine: promptEngine({ evaluate }) });

    void subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.waitFor(() => expect(captured).toBeDefined());

    expect(captured?.targets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'tool', normalizedValue: 'shell.run' }),
        expect.objectContaining({ kind: 'command', normalizedValue: 'npm install example' }),
      ])
    );
  });

  it.each([
    ['deny', 'hardline'],
    ['unavailable', 'safe'],
  ] as const)('never enqueues a %s engine result', async (decisionKind, risk) => {
    const evaluate = vi.fn(async (): Promise<PermissionDecision> => ({
      decision: decisionKind,
      ruleId: decisionKind === 'deny' ? 'hardline.delete.root' : 'capability.missing',
      risk,
      reason: 'No interactive resolution is available.',
      decisionSource: decisionKind === 'deny' ? 'hardline' : 'capability',
      recoverable: false,
    }));
    const subject = manager({ permissionEngine: promptEngine({ evaluate }) });

    await expect(
      subject.requestApprovalDetailed(
        'root-session',
        'shell.run',
        { command: 'rm -rf /' },
        DANGEROUS_RISK,
        undefined,
        { runId: 'root-run' }
      )
    ).resolves.toMatchObject({ approved: false });
    expect(subject.getPendingCalls()).toEqual([]);
  });

  it.each([
    ['allow-once', true],
    ['allow-session', true],
    ['allow-always', true],
    ['deny-continue', false],
  ] as const)('resolves %s through the engine exactly once', async (action, approved) => {
    const engine = promptEngine();
    const subject = manager({ permissionEngine: engine });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    const pending = await waitForPending(subject);

    await expect(subject.resolveApproval(pending.toolCallId, action)).resolves.toMatchObject({
      outcome: approved ? 'user-approved' : 'user-denied',
    });
    await expect(subject.resolveApproval(pending.toolCallId, 'deny-stop')).resolves.toMatchObject({
      outcome: 'already-resolved',
    });
    await expect(decision).resolves.toMatchObject({ approved });
    expect(engine.resolvePrompt).toHaveBeenCalledOnce();
  });

  it('fails closed before a retained raw tool-call id can replace or display a later run', async () => {
    const sendToSession = vi.fn(() => ({ delivered: 1 }));
    const subject = manager({ permissionEngine: promptEngine(), sendToSession });
    const firstDecision = subject.requestApprovalDetailed(
      'root-session',
      'write_file',
      { path: '/tmp/first.txt' },
      CAUTIOUS_RISK,
      undefined,
      { runId: 'run-1', requestId: 'request-1', toolCallId: 'call-shared' }
    );
    await waitForPending(subject);
    await subject.resolveApproval('call-shared', 'deny-continue');
    await firstDecision;

    const secondDecision = subject.requestApprovalDetailed(
      'root-session',
      'write_file',
      { path: '/tmp/second.txt' },
      CAUTIOUS_RISK,
      undefined,
      { runId: 'run-2', requestId: 'request-2', toolCallId: 'call-shared' }
    );
    const result = await Promise.race([
      secondDecision,
      new Promise<'still-pending'>((resolve) => setTimeout(() => resolve('still-pending'), 0)),
    ]);

    expect(result).toMatchObject({
      approved: false,
      reason: 'rejected',
      outcome: 'identity-conflict',
      detail: 'approval-identity-conflict',
    });
    expect(result).not.toHaveProperty('authorizedExecution');
    expect(result).not.toHaveProperty('authorizationClaims');
    expect(subject.getCall('call-shared')).toMatchObject({
      requestId: 'request-1',
      runId: 'run-1',
      status: 'rejected',
    });
    expect(subject.getPendingCalls()).toEqual([]);
    expect(
      sendToSession.mock.calls.filter(([, channel]) => channel === 'tool:request-approval')
    ).toHaveLength(1);
  });

  it('does not let an older prune timer delete a newer call generation', async () => {
    vi.useFakeTimers();
    const subject = manager({
      permissionEngine: promptEngine({
        evaluate: vi.fn(async () => ({
          ...resolvedDecision('allow-once'),
          decisionSource: 'mode',
        })),
      }),
    });
    await subject.requestApprovalDetailed(
      'root-session',
      'read_file',
      { path: '/tmp/first.txt' },
      CAUTIOUS_RISK,
      undefined,
      { runId: 'run-1', requestId: 'request-1', toolCallId: 'call-shared' }
    );
    const first = subject.getCall('call-shared')!;
    subject.setCall('call-shared', {
      ...first,
      requestId: 'request-2',
      runId: 'run-2',
      status: 'pending',
    });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(subject.getCall('call-shared')).toMatchObject({
      requestId: 'request-2',
      runId: 'run-2',
      status: 'pending',
    });
  });

  it('deny-stop cancels the owning root run through the injected port', async () => {
    const cancelOwnerRun = vi.fn(async () => undefined);
    const subject = manager({ permissionEngine: promptEngine(), cancelOwnerRun });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    const pending = await waitForPending(subject);

    await subject.resolveApproval(pending.toolCallId, 'deny-stop');
    await decision;
    expect(cancelOwnerRun).toHaveBeenCalledWith({
      kind: 'root',
      sessionId: 'root-session',
      runId: 'root-run',
    });
  });

  it('reports owner mismatch when deny-stop targets a stale root run', async () => {
    const cancelOwnerRun = vi.fn(async () => ({
      ok: false,
      cancelled: false,
      reason: 'run-mismatch',
    }));
    const subject = manager({ permissionEngine: promptEngine(), cancelOwnerRun });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'stale-root-run' }
    );
    const pending = await waitForPending(subject);

    await expect(subject.resolveApproval(pending.toolCallId, 'deny-stop')).resolves.toEqual({
      outcome: 'owner-run-mismatch',
      error: 'The owning run is no longer active.',
    });
    await expect(decision).resolves.toMatchObject({ approved: false, outcome: 'user-denied' });
  });

  it('keeps a failed grant resolution pending so another action can resolve it', async () => {
    const resolvePrompt = vi
      .fn()
      .mockResolvedValueOnce({
        ...promptDecision,
        ruleId: 'grant.persistence-failed',
        reason: 'The permission grant could not be saved.',
      })
      .mockResolvedValueOnce(resolvedDecision('deny-continue'));
    const subject = manager({ permissionEngine: promptEngine({ resolvePrompt }) });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    const pending = await waitForPending(subject);

    await expect(subject.resolveApproval(pending.toolCallId, 'allow-always')).resolves.toEqual({
      outcome: 'resolution-failed',
      error: 'The permission grant could not be saved.',
    });
    expect(subject.getPendingCalls()).toHaveLength(1);
    await subject.resolveApproval(pending.toolCallId, 'deny-continue');
    await expect(decision).resolves.toMatchObject({ approved: false });
  });

  it('does not let timeout overtake a claimed deferred grant commit', async () => {
    vi.useFakeTimers();
    let finishPersistence!: (decision: PermissionDecision) => void;
    const persisted = new Promise<PermissionDecision>((resolve) => {
      finishPersistence = resolve;
    });
    const subject = manager({
      permissionEngine: promptEngine({ resolvePrompt: vi.fn(async () => persisted) }),
    });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    const pending = subject.getPendingCalls()[0]!;

    const resolution = subject.resolveApproval(pending.toolCallId, 'allow-always');
    await vi.advanceTimersByTimeAsync(60_000);
    finishPersistence(resolvedDecision('allow-always'));

    await expect(resolution).resolves.toMatchObject({ outcome: 'user-approved' });
    await expect(decision).resolves.toMatchObject({ approved: true, outcome: 'allowed' });
  });

  it('honors abort before completing a claimed deferred grant commit', async () => {
    let finishPersistence!: (decision: PermissionDecision) => void;
    const persisted = new Promise<PermissionDecision>((resolve) => {
      finishPersistence = resolve;
    });
    const controller = new AbortController();
    const subject = manager({
      permissionEngine: promptEngine({ resolvePrompt: vi.fn(async () => persisted) }),
    });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      controller.signal,
      { runId: 'root-run' }
    );
    const pending = await waitForPending(subject);

    const resolution = subject.resolveApproval(pending.toolCallId, 'allow-session');
    controller.abort();
    finishPersistence(resolvedDecision('allow-session'));

    await expect(resolution).resolves.toMatchObject({ outcome: 'cancelled' });
    await expect(decision).resolves.toMatchObject({
      approved: false,
      outcome: 'cancelled',
    });
    const settled = await decision;
    expect(settled).not.toHaveProperty('authorizedExecution');
    expect(settled).not.toHaveProperty('authorizationClaims');
  });

  it('applies a deferred timeout when the claimed grant commit fails', async () => {
    vi.useFakeTimers();
    let finishPersistence!: (decision: PermissionDecision) => void;
    const persisted = new Promise<PermissionDecision>((resolve) => {
      finishPersistence = resolve;
    });
    const subject = manager({
      permissionEngine: promptEngine({ resolvePrompt: vi.fn(async () => persisted) }),
    });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    const pending = subject.getPendingCalls()[0]!;

    const resolution = subject.resolveApproval(pending.toolCallId, 'allow-always');
    await vi.advanceTimersByTimeAsync(60_000);
    finishPersistence({
      ...promptDecision,
      ruleId: 'grant.persistence-failed',
      reason: 'The permission grant could not be saved.',
    });

    await expect(resolution).resolves.toMatchObject({ outcome: 'timed-out' });
    await expect(decision).resolves.toMatchObject({
      approved: false,
      outcome: 'timed-out',
      reason: 'timeout',
    });
    expect(subject.getPendingCalls()).toEqual([]);
    expect(subject.getCall(pending.toolCallId)?.error).toBe('Approval timeout');
  });

  it('applies a deferred cancellation when the claimed grant commit fails', async () => {
    let finishPersistence!: (decision: PermissionDecision) => void;
    const persisted = new Promise<PermissionDecision>((resolve) => {
      finishPersistence = resolve;
    });
    const controller = new AbortController();
    const subject = manager({
      permissionEngine: promptEngine({ resolvePrompt: vi.fn(async () => persisted) }),
    });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      controller.signal,
      { runId: 'root-run' }
    );
    const pending = await waitForPending(subject);

    const resolution = subject.resolveApproval(pending.toolCallId, 'allow-session');
    controller.abort();
    finishPersistence({
      ...promptDecision,
      ruleId: 'grant.persistence-failed',
      reason: 'The permission grant could not be saved.',
    });

    await expect(resolution).resolves.toMatchObject({ outcome: 'cancelled' });
    await expect(decision).resolves.toMatchObject({
      approved: false,
      outcome: 'cancelled',
      reason: 'rejected',
    });
    expect(subject.getPendingCalls()).toEqual([]);
    expect(subject.getCall(pending.toolCallId)?.error).toBe('Run cancelled');
  });

  it('distinguishes timeout from cancellation and emits one owner terminal event', async () => {
    vi.useFakeTimers();
    const sendToSession = vi.fn(() => ({ delivered: 1 }));
    const timeoutSubject = manager({ permissionEngine: promptEngine(), sendToSession });
    const timeoutDecision = timeoutSubject.requestApprovalDetailed(
      'root-session',
      'write_file',
      { path: '/tmp/test.txt' },
      CAUTIOUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    const timed = timeoutSubject.getPendingCalls()[0]!;
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(timeoutDecision).resolves.toMatchObject({
      outcome: 'timed-out',
      reason: 'timeout',
    });
    expect(timeoutSubject.getCall(timed.toolCallId)?.error).toBe('Approval timeout');

    const controller = new AbortController();
    const cancelSubject = manager({ permissionEngine: promptEngine(), sendToSession });
    const cancelDecision = cancelSubject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      controller.signal,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await expect(cancelDecision).resolves.toMatchObject({
      outcome: 'cancelled',
      reason: 'rejected',
    });
    expect(sendToSession).toHaveBeenCalledWith(
      'root-session',
      'tool:approval-resolved',
      expect.objectContaining({ runId: 'root-run', reason: 'cancelled' })
    );
  });

  it('prunes retained terminal records and clearAll removes pending queue state', async () => {
    vi.useFakeTimers();
    const subject = manager({ permissionEngine: promptEngine() });
    const decision = subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install example' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    const pending = subject.getPendingCalls()[0]!;
    await subject.resolveApproval(pending.toolCallId, 'deny-continue');
    await decision;
    expect(subject.getCall(pending.toolCallId)).toBeDefined();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(subject.getCall(pending.toolCallId)).toBeUndefined();

    void subject.requestApprovalDetailed(
      'root-session',
      'shell.run',
      { command: 'npm install another' },
      DANGEROUS_RISK,
      undefined,
      { runId: 'root-run' }
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(subject.getPendingCalls()).toHaveLength(1);
    subject.clearAll();
    expect(subject.getPendingCalls()).toEqual([]);
  });

  it('returns not-found for an unknown structured resolution', async () => {
    const subject = manager({ permissionEngine: promptEngine() });
    await expect(subject.resolveApproval('unknown-id', 'allow-once')).resolves.toEqual({
      outcome: 'not-found',
    });
  });
});
