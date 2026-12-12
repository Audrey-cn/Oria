import { describe, expect, it, vi } from 'vitest';
import { OriaCoreBotTaskExecutor } from '../../electron/modules/bot-task-runner/oria-core-adapter';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';
import type { OriaCoreHostEvent } from '../../electron/modules/oria-engine/service-types';
import { botRpeOwner } from '../../electron/modules/rpe-workflow/bot-owner';

const task = (): BotTaskRecord => ({
  id: 't',
  botId: 'b',
  title: 'Task',
  prompt: 'Work',
  backend: 'oriaCore',
  tier: 'short',
  status: 'running',
  budget: { maxDurationMs: 10_000, maxRetries: 1, checkpointIntervalMs: 1000 },
  createdAt: 1,
  updatedAt: 1,
  retryCount: 0,
  approvals: [],
  tokenUsage: { input: 0, output: 0, total: 0 },
  eventSeq: 0,
});
const sink = (): BotTaskExecutorSink => ({
  output: vi.fn(),
  checkpoint: vi.fn(),
  usage: vi.fn(),
  approval: vi.fn(async () => 'approved' as const),
  settled: vi.fn(),
  session: vi.fn(),
  event: vi.fn(),
});
function runtime() {
  const events = new Set<(event: OriaCoreHostEvent) => void>();
  const statuses = new Set<(status: { state: string }) => void>();
  let state = 'ready';
  const emit = (type: string, payload: unknown = {}, extra = {}) => {
    for (const listener of [...events])
      listener({ ownerId: -99, receivedAt: 0, session_id: 's1', type, payload, ...extra });
  };
  const service = {
    getStatus: vi.fn(() => ({ state })),
    initialize: vi.fn(async () => ({ state })),
    onStatus: vi.fn((listener) => {
      statuses.add(listener);
      return () => statuses.delete(listener);
    }),
    onEvent: vi.fn((listener) => {
      events.add(listener);
      return () => events.delete(listener);
    }),
    createSession: vi.fn(async () => ({ sessionId: 's1' })),
    upsertProjectPath: vi.fn(async () => ({ id: 'p1', path: '/tmp/project' })),
    submitPrompt: vi.fn(async () => ({ accepted: true })),
    interrupt: vi.fn(async () => {
      emit('turn.interrupted');
      return { accepted: true };
    }),
    respondApproval: vi.fn(async () => ({ resolved: 1 })),
  };
  return {
    service,
    emit,
    events,
    statuses,
    setState(next: string) {
      state = next;
      for (const listener of [...statuses]) listener({ state });
    },
  };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('Hermes task executor', () => {
  it.each([
    { context: 'ordinary', prompt: 'Format data.json', extra: '' },
    { context: 'rejected', prompt: 'Format data.json', extra: 'Use the shared rule' },
    {
      context: 'resumed',
      prompt: 'Use the shared rule to format data.json',
      extra: 'Read the input file',
    },
  ])(
    'registers only the original prompt for $context tasks',
    async ({ context, prompt, extra }) => {
      const rt = runtime();
      const record = { ...task(), prompt };
      if (context === 'rejected')
        record.approvals.push({
          id: 'denied',
          kind: 'command',
          summary: extra,
          risk: 'high',
          requestedAt: 1,
          decision: 'rejected',
        });
      if (context === 'resumed')
        record.checkpoint = { phase: 1, summary: extra, attemptedPaths: [], updatedAt: 2 };
      let submitted: { hintPrompt?: string; text: string } | undefined;
      const service = {
        ...rt.service,
        createSession: async () => ({
          sessionId: 's1',
          workspaceKind: 'projectless',
          profile: record.botId,
          cwd: null,
        }),
        submitPrompt: async (owner: number, { text }: { text: string }) => {
          submitted = { hintPrompt: botRpeOwner(owner)?.prompt, text };
          return { accepted: true };
        },
      };
      const executor = new OriaCoreBotTaskExecutor({ service: service as never, ownerId: -99 });
      const handle = await executor[context === 'resumed' ? 'resume' : 'start'](record, sink());
      try {
        await flush();
        expect(submitted?.hintPrompt).toBe(prompt);
        expect(submitted?.text).toContain(prompt);
        if (extra) expect(submitted?.text).toContain(extra);
        else expect(submitted?.text).toBe(prompt);
      } finally {
        await handle.cancel();
      }
      expect(botRpeOwner(-99)).toBeUndefined();
    }
  );

  it('does not open a default session when stored profile metadata is malformed', async () => {
    const rt = runtime();
    const output = sink();
    const executor = new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 });
    await executor.start({ ...task(), metadata: { profileId: 42 } }, output);
    await flush();
    expect(output.settled).toHaveBeenCalledWith({ ok: false, error: expect.any(Error) });
    expect(rt.service.createSession).not.toHaveBeenCalled();
    expect(rt.service.submitPrompt).not.toHaveBeenCalled();
    expect(rt.events.size).toBe(0);
  });

  it.each([
    { botId: 'research', metadata: undefined, profile: 'research' },
    { botId: 'profile:research', metadata: undefined, profile: 'research' },
    { botId: 'default', metadata: undefined, profile: undefined },
    { botId: 'chief', metadata: { profileId: null }, profile: undefined },
    { botId: 'research', metadata: { profileId: 'review' }, profile: 'review' },
  ])(
    'routes hosted task $botId to its actual Bot profile ($profile)',
    async ({ botId, metadata, profile }) => {
      const rt = runtime();
      const output = sink();
      const handle = await new OriaCoreBotTaskExecutor({
        service: rt.service as never,
        ownerId: -99,
      }).start({ ...task(), botId, ...(metadata ? { metadata } : {}) }, output);
      try {
        await vi.waitFor(() => expect(rt.service.submitPrompt).toHaveBeenCalledTimes(1));
        const input = rt.service.createSession.mock.calls[0]?.[1] as { profile?: string };
        expect(input.profile).toBe(profile);
      } finally {
        await handle.cancel();
      }
    }
  );

  it('captures fast completion before submit returns and cleans subscriptions', async () => {
    const rt = runtime();
    const output = sink();
    rt.service.submitPrompt.mockImplementation(async () => {
      rt.emit('message.delta', { text: 'fast' });
      rt.emit('message.complete', { text: 'fast', status: 'complete' });
      return { accepted: true };
    });
    await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
      task(),
      output
    );
    await flush();
    expect(rt.service.createSession).toHaveBeenCalledWith(
      -99,
      expect.objectContaining({ workspaceKind: 'projectless' })
    );
    expect(output.session).toHaveBeenCalledWith('s1');
    expect(output.settled).toHaveBeenCalledWith({
      ok: true,
      briefing: expect.objectContaining({ summary: 'fast' }),
    });
    expect(rt.events.size).toBe(0);
  });

  it('computes usage deltas from cumulative snapshots and fences foreign and stale events', async () => {
    const rt = runtime();
    const output = sink();
    await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
      task(),
      output
    );
    await flush();
    rt.emit('message.start', {}, { execution_generation: 4 });
    rt.emit('session.usage', { input_tokens: 10, output_tokens: 2, total_tokens: 12 });
    rt.emit('session.usage', { input_tokens: 12, output_tokens: 3, total_tokens: 15 });
    rt.emit('message.delta', { text: 'foreign' }, { ownerId: 5 });
    rt.emit('message.complete', { text: 'stale' }, { execution_generation: 3 });
    expect(output.usage).toHaveBeenNthCalledWith(1, { input: 10, output: 2, total: 12 });
    expect(output.usage).toHaveBeenNthCalledWith(2, { input: 2, output: 1, total: 3 });
    expect(output.settled).not.toHaveBeenCalled();
    rt.emit('message.complete', { text: 'valid' }, { execution_generation: 4 });
    expect(output.settled).toHaveBeenCalledTimes(1);
  });

  it('forwards exact approval id to the owning session', async () => {
    const rt = runtime();
    const output = sink();
    await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
      task(),
      output
    );
    await flush();
    rt.emit('approval.request', {
      approval_id: 'approval-exact',
      description: 'Run command',
      command: 'npm test',
    });
    await flush();
    expect(rt.service.respondApproval).toHaveBeenCalledWith(-99, {
      sessionId: 's1',
      approvalId: 'approval-exact',
      choice: 'once',
    });
  });

  it('waits for ready after runtime loss and cancellation aborts that wait', async () => {
    const rt = runtime();
    rt.setState('restarting');
    const output = sink();
    const handle = await new OriaCoreBotTaskExecutor({
      service: rt.service as never,
      ownerId: -99,
    }).resume(task(), output);
    await flush();
    expect(rt.service.submitPrompt).not.toHaveBeenCalled();
    await handle!.cancel();
    rt.setState('ready');
    await flush();
    expect(rt.service.createSession).not.toHaveBeenCalled();
    expect(rt.statuses.size).toBe(0);
  });

  it('classifies runtime exit as a transient connection reset', async () => {
    const rt = runtime();
    const output = sink();
    await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
      task(),
      output
    );
    await flush();
    rt.emit('host.runtime-exit');
    expect(output.settled).toHaveBeenCalledWith({
      ok: false,
      error: expect.objectContaining({ code: 'ECONNRESET' }),
    });
    expect(rt.events.size).toBe(0);
  });
});

it('resumes only after runtime readiness returns', async () => {
  const rt = runtime();
  rt.setState('restarting');
  const output = sink();
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).resume(task(), output);
  await flush();
  expect(rt.service.createSession).not.toHaveBeenCalled();
  rt.setState('ready');
  await flush();
  expect(rt.service.submitPrompt).toHaveBeenCalledTimes(1);
  await handle!.cancel();
});

it('binds supplied cwd to a project while preserving the requested profile', async () => {
  const { mkdtemp, realpath, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'bot-oria-core-project-'));
  try {
    const cwd = await realpath(directory);
    const rt = runtime();
    const runTask = { ...task(), cwd: directory, metadata: { profileId: 'research' } };
    const handle = await new OriaCoreBotTaskExecutor({
      service: rt.service as never,
      ownerId: -99,
    }).start(runTask, sink());
    for (let i = 0; i < 10 && !rt.service.submitPrompt.mock.calls.length; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(rt.service.upsertProjectPath).toHaveBeenCalledWith(-99, {
      path: cwd,
      profile: 'research',
    });
    expect(rt.service.createSession).toHaveBeenCalledWith(
      -99,
      expect.objectContaining({
        workspaceKind: 'project',
        projectId: 'p1',
        cwd,
        profile: 'research',
      })
    );
    await handle.cancel();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('does not double-count completion usage and accepts explicitly marked delta frames', async () => {
  const rt = runtime();
  const output = sink();
  await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
    task(),
    output
  );
  await flush();
  rt.emit('session.usage', { usage: { input: 5, output: 2, total: 7 } });
  rt.emit('session.usage', { delta: true, usage: { input: 3, output: 1, total: 4 } });
  rt.emit('message.complete', { text: 'done', usage: { input: 8, output: 3, total: 11 } });
  expect(output.usage).toHaveBeenCalledTimes(2);
  expect(output.usage).toHaveBeenNthCalledWith(2, { input: 3, output: 1, total: 4 });
});

it('does not send a stale approval decision after cancellation', async () => {
  const rt = runtime();
  const output = sink();
  let decide!: (value: 'approved') => void;
  output.approval = vi.fn(
    () =>
      new Promise((resolve) => {
        decide = resolve;
      })
  );
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).start(task(), output);
  await flush();
  rt.emit('approval.request', { approval_id: 'old', command: 'command' });
  await handle.cancel();
  decide('approved');
  await flush();
  expect(rt.service.respondApproval).not.toHaveBeenCalled();
  expect(rt.events.size).toBe(0);
});

it('fetches exact pending approvals after a native snapshot change and forwards denial', async () => {
  const rt = runtime();
  const output = sink();
  const listApprovals = vi.fn(async () => [
    {
      approvalId: 'native-request-id',
      command: 'dangerous command',
      description: 'Approve command',
      toolName: 'terminal',
    },
  ]);
  output.approval = vi.fn(async () => 'rejected' as const);
  await new OriaCoreBotTaskExecutor({
    service: { ...rt.service, listApprovals } as never,
    ownerId: -99,
  }).start(task(), output);
  await flush();
  rt.emit('approval.snapshot.changed', { prompt_id: 'wire-prompt-id' });
  await flush();
  expect(listApprovals).toHaveBeenCalledWith(-99, 's1');
  expect(output.approval).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'native-request-id', operation: 'dangerous command' })
  );
  expect(rt.service.respondApproval).toHaveBeenCalledWith(-99, {
    sessionId: 's1',
    approvalId: 'native-request-id',
    choice: 'deny',
  });
});

it.each(['turn.interrupted', 'error', 'turn.failed'])(
  'settles native %s with structured error classification intact',
  async (type) => {
    const rt = runtime();
    const output = sink();
    const handle = await new OriaCoreBotTaskExecutor({
      service: rt.service as never,
      ownerId: -99,
    }).start(task(), output);
    await flush();
    rt.emit(type, { error: { message: 'Provider rate limit', status: 429, code: 'RATE_LIMITED' } });
    expect(output.settled).toHaveBeenCalledWith({
      ok: false,
      error: expect.objectContaining({
        message: 'Provider rate limit',
        status: 429,
        code: 'RATE_LIMITED',
      }),
    });
    await handle.cancel();
    expect(rt.events.size).toBe(0);
  }
);

it('interrupts the backend when a generic error settles before a terminal event', async () => {
  const rt = runtime();
  const output = sink();
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).start(task(), output);
  await flush();
  rt.emit('error', { error: 'Transport request failed' });
  await handle.cancel();
  expect(rt.service.interrupt).toHaveBeenCalledWith(-99, 's1');
});

it('reconciles native approval timeout without responding to it again', async () => {
  const rt = runtime();
  const output = sink();
  let decide!: (value: 'rejected') => void;
  output.approval = vi.fn(
    () =>
      new Promise((resolve) => {
        decide = resolve;
      })
  );
  output.approvalResolved = vi.fn();
  await new OriaCoreBotTaskExecutor({ service: rt.service as never, ownerId: -99 }).start(
    task(),
    output
  );
  await flush();
  rt.emit('approval.request', { approval_id: 'expired', command: 'npm test' });
  rt.emit('approval.resolved', { approval_id: 'expired', status: 'timed_out' });
  expect(output.approvalResolved).toHaveBeenCalledWith(
    'expired',
    'rejected',
    expect.stringContaining('timed_out')
  );
  decide('rejected');
  await flush();
  expect(rt.service.respondApproval).not.toHaveBeenCalled();
  rt.emit('message.complete', { text: 'Skipped expired operation' });
  expect(output.settled).toHaveBeenCalledWith({ ok: true, briefing: expect.any(Object) });
});

it('waits for native terminal confirmation after accepted interruption', async () => {
  const rt = runtime();
  rt.service.interrupt.mockImplementation(async () => ({ accepted: true }));
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).start(task(), sink());
  await flush();
  let complete = false;
  const stopping = handle.cancel().then(() => {
    complete = true;
  });
  await flush();
  expect(complete).toBe(false);
  rt.emit('message.complete', { status: 'interrupted' });
  await stopping;
  expect(complete).toBe(true);
  expect(rt.events.size).toBe(0);
});

it('rejects cancellation when Hermes rejects interruption', async () => {
  const rt = runtime();
  rt.service.interrupt.mockImplementation(async () => ({
    accepted: false,
    reason: 'Generation changed',
  }));
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).start(task(), sink());
  await flush();
  await expect(handle.cancel()).rejects.toThrow('Generation changed');
});

it('rejects unconfirmed native interruption after a bounded wait', async () => {
  vi.useFakeTimers();
  try {
    const rt = runtime();
    rt.service.interrupt.mockImplementation(async () => ({ accepted: true }));
    const handle = await new OriaCoreBotTaskExecutor({
      service: rt.service as never,
      ownerId: -99,
    }).start(task(), sink());
    await flush();
    const stopping = expect(handle.cancel()).rejects.toThrow(/termination.*not confirmed/i);
    await flush();
    await vi.advanceTimersByTimeAsync(4000);
    await stopping;
    expect(rt.events.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('does not accept a stale generation terminal as cancellation confirmation', async () => {
  const rt = runtime();
  rt.service.interrupt.mockImplementation(async () => ({ accepted: true }));
  const handle = await new OriaCoreBotTaskExecutor({
    service: rt.service as never,
    ownerId: -99,
  }).start(task(), sink());
  await flush();
  rt.emit('message.start', {}, { execution_generation: 7 });
  let complete = false;
  const stopping = handle.cancel().then(() => {
    complete = true;
  });
  await flush();
  rt.emit('message.complete', { status: 'interrupted' }, { execution_generation: 6 });
  await flush();
  expect(complete).toBe(false);
  rt.emit('message.complete', { status: 'interrupted' }, { execution_generation: 7 });
  await stopping;
  expect(complete).toBe(true);
});
