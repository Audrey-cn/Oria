import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdvisoryService } from '../../electron/modules/agent-bridge/advisory/service';
import type { AdvisoryCliSpec } from '../../electron/modules/agent-bridge/advisory/cli-runner';

const diagnostic = {
  agentId: 'codex' as const,
  displayName: 'Codex CLI',
  health: 'ready' as const,
  invocationPath: '/opt/bin/codex',
  resolvedPath: '/opt/bin/codex',
  version: 'codex 1.0.0',
  checkedAt: '2026-07-22T00:00:00.000Z',
  acknowledged: true,
  authCommand: 'codex login' as const,
  candidates: [],
};

describe('AdvisoryService', () => {
  let acknowledged = true;
  let lastSpec: AdvisoryCliSpec | undefined;
  const runner = {
    run: vi.fn(async (spec: AdvisoryCliSpec) => {
      lastSpec = spec;
      return { status: 'completed' as const, stdout: 'No issues found.', stderr: '', exitCode: 0 };
    }),
  };
  const doctor = {
    diagnose: vi.fn(async (agentId: 'codex' | 'claude-code') => ({
      ...diagnostic,
      agentId,
      displayName: agentId === 'codex' ? 'Codex CLI' : 'Claude CLI',
      invocationPath: agentId === 'codex' ? '/opt/bin/codex' : '/opt/bin/claude',
      resolvedPath: agentId === 'codex' ? '/opt/bin/codex' : '/opt/bin/claude',
      authCommand: agentId === 'codex' ? ('codex login' as const) : ('claude' as const),
      acknowledged,
    })),
    verifyPath: vi.fn(async () => diagnostic),
  };
  const bindingStore = {
    read: vi.fn(async () => ({
      bindings: {},
      acknowledgements: acknowledged ? { codex: true, 'claude-code': true } : {},
    })),
    setBinding: vi.fn(async () => undefined),
    acknowledge: vi.fn(async () => undefined),
  };
  const dogfoodSummary = {
    windowDays: 30,
    eligibleTurns: 10,
    invocations: 2,
    completed: 1,
    cancelled: 0,
    failedOrTimedOut: 1,
    reuseRate: 0.2,
    completionRate: 0.5,
    failureOrTimeoutRate: 0.5,
    answerImpactRate: 0,
    durationBuckets: {
      'under-30s': 1,
      '30s-2m': 0,
      'over-2m': 0,
      unknown: 1,
    },
    decision: 'remove-or-keep-hidden' as const,
  };
  const dogfoodStore = {
    recordInvocation: vi.fn(async () => undefined),
    recordEligibleTurn: vi.fn(async () => undefined),
    recordAnswerImpact: vi.fn(async () => true),
    summarize: vi.fn(async () => dogfoodSummary),
  };

  beforeEach(() => {
    acknowledged = true;
    lastSpec = undefined;
    vi.clearAllMocks();
  });

  function createService() {
    return new AdvisoryService({
      doctor,
      bindingStore,
      runner,
      dogfoodStore,
      processEnv: { HOME: '/h' },
    });
  }

  function request(agentId: 'codex' | 'claude-code') {
    return {
      sessionId: 'session-1',
      agentId,
      task: 'Inspect the race condition.',
      projectRoot: '/workspace',
    } as const;
  }

  it('builds a read-only Codex invocation', async () => {
    await createService().run(request('codex'), {}, new AbortController().signal);

    expect(lastSpec?.args).toEqual(
      expect.arrayContaining(['exec', '--ephemeral', '--sandbox', 'read-only', '--json'])
    );
    expect(lastSpec?.args).toEqual(
      expect.arrayContaining([
        'approval_policy="never"',
        'web_search="disabled"',
        '--ignore-user-config',
        '--strict-config',
      ])
    );
    expect(lastSpec?.cwd).toBe('/workspace');
  });

  it('builds a bounded Claude invocation without write tools', async () => {
    await createService().run(request('claude-code'), {}, new AbortController().signal);

    expect(lastSpec?.args).toEqual(
      expect.arrayContaining(['-p', '--output-format', 'stream-json', '--max-turns', '12'])
    );
    expect(lastSpec?.args.join(' ')).not.toMatch(/Edit|Write|NotebookEdit|Bash/);
    expect(lastSpec?.args.join(' ')).toContain('Read,Glob,Grep');
    expect(lastSpec?.args).toEqual(
      expect.arrayContaining(['--safe-mode', '--strict-mcp-config', '--permission-mode', 'plan'])
    );
  });

  it('refuses an unacknowledged adviser at the backend boundary', async () => {
    acknowledged = false;

    await expect(
      createService().run(request('codex'), {}, new AbortController().signal)
    ).rejects.toMatchObject({ code: 'ADVISORY_CONSENT_REQUIRED' });
    expect(runner.run).not.toHaveBeenCalled();
    expect(dogfoodStore.recordInvocation).not.toHaveBeenCalled();
  });

  it('does not save a binding when capability verification fails', async () => {
    doctor.verifyPath.mockResolvedValueOnce({
      ...diagnostic,
      health: 'capability-failed',
      failureStage: 'capability',
      message: 'Required CLI safety flags are unavailable.',
    });

    await expect(
      createService().chooseAdviserPath('codex', '/opt/bin/codex')
    ).resolves.toMatchObject({
      ok: false,
      code: 'NOT_READY',
    });
    expect(bindingStore.setBinding).not.toHaveBeenCalled();
  });

  it('cancels the active child by parent session id', async () => {
    let resolveRun: (() => void) | undefined;
    runner.run.mockImplementationOnce(
      (_spec, signal) =>
        new Promise((resolve) => {
          resolveRun = () =>
            resolve({ status: 'cancelled', stdout: '', stderr: '', exitCode: undefined });
          signal.addEventListener('abort', () => resolveRun?.(), { once: true });
        })
    );
    const service = createService();
    const pending = service.run(request('codex'), {}, new AbortController().signal);
    await vi.waitFor(() => expect(runner.run).toHaveBeenCalled());

    expect(service.cancel('session-1')).toBe(true);
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('records only privacy-safe dogfood invocation data after a run', async () => {
    await createService().run(request('codex'), {}, new AbortController().signal);

    expect(dogfoodStore.recordInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        at: expect.any(Date),
        status: 'completed',
        durationMs: expect.any(Number),
      })
    );
    expect(JSON.stringify(dogfoodStore.recordInvocation.mock.calls[0][0])).not.toMatch(
      /Inspect|workspace|codex|prompt|report|path/
    );
  });

  it('returns the privacy-safe dogfood summary from the local store', async () => {
    await expect(createService().getDogfoodSummary()).resolves.toEqual(dogfoodSummary);

    expect(dogfoodStore.summarize).toHaveBeenCalledOnce();
    expect(dogfoodStore.recordInvocation).not.toHaveBeenCalled();
    expect(JSON.stringify(dogfoodSummary)).not.toMatch(
      /Inspect|workspace|codex|prompt|report|path|account|credential/
    );
  });

  it('records eligible adviser turns without content and returns the updated summary', async () => {
    const updatedSummary = {
      ...dogfoodSummary,
      eligibleTurns: 11,
      reuseRate: 2 / 11,
    };
    dogfoodStore.summarize.mockResolvedValueOnce(updatedSummary);

    await expect(createService().recordDogfoodEligibleTurn()).resolves.toEqual(updatedSummary);

    expect(dogfoodStore.recordEligibleTurn).toHaveBeenCalledWith();
    expect(dogfoodStore.summarize).toHaveBeenCalledOnce();
  });

  it('records final-answer impact without content and returns the updated summary', async () => {
    const updatedSummary = {
      ...dogfoodSummary,
      answerImpactRate: 0.5,
    };
    dogfoodStore.summarize.mockResolvedValueOnce(updatedSummary);

    await expect(createService().recordDogfoodAnswerImpact()).resolves.toEqual(updatedSummary);

    expect(dogfoodStore.recordAnswerImpact).toHaveBeenCalledWith();
    expect(dogfoodStore.summarize).toHaveBeenCalledOnce();
  });
});
