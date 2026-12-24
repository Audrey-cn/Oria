import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { OriaCoreJsonRpcError } from '../../electron/modules/oria-engine/json-rpc-client';
import { buildRpeMcpServerConfig } from '../../electron/modules/rpe-workflow/mcp-connector';
import { recoveryPlan } from '../../electron/modules/rpe-workflow/proposal-scope';
import { createPromptOutbox } from '../../electron/modules/oria-engine/prompt-outbox';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import type { OriaCoreRuntimeStatus } from '../../electron/modules/oria-engine/supervisor';

const roots: string[] = [];
const target = { profile: 'work', storedSessionId: 'durable' };
const receipt = {
  ref: { session_id: 'durable' },
  admission_id: 'same-admission',
  status: 'queued',
};
const draft = () => ({
  submissionId: randomUUID(),
  text: 'PRIVATE-DRAFT',
  attachmentIds: ['PRIVATE-FILE'],
});
const noop = () => undefined;

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'oria-prompt-outbox-'));
  roots.push(root);
  const directory = path.join(root, 'journal');
  const file = (id: string) => path.join(directory, id + '.json');
  const status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'test',
    commit: 'test',
    wire: { version: 1, fastPing: true, receiptByInput: true, receiptScope: 'a'.repeat(64) },
  };
  const listeners = new Set<(update: OriaCoreRuntimeStatus) => void>();
  const wakes = new Set<() => void>();
  const request = vi.fn(
    async (_method: string, params: Record<string, unknown>): Promise<unknown> => ({
      ...receipt,
      input_id: params.input_id,
    })
  );
  const port = {
    promptOutboxDirectory: directory,
    getStatus: () => status,
    start: async () => status,
    stop: async () => undefined,
    onStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onValidatedWake(listener) {
      wakes.add(listener);
      return () => wakes.delete(listener);
    },
    onGatewayEvent: () => noop,
    authorizeManagedWorktree: async () => undefined,
    request: request as OriaCoreSupervisorPort['request'],
  } satisfies OriaCoreSupervisorPort;
  return {
    port,
    status,
    directory,
    file,
    request,
    emit(state: OriaCoreRuntimeStatus['state']) {
      status.state = state;
      for (const listener of listeners) listener(status);
    },
    wake() {
      for (const listener of wakes) listener();
    },
  };
}

it('persists before dispatch and resolves a lost ACK against the authenticated receipt only', async () => {
  const { port, request, file } = await fixture();
  const box = createPromptOutbox(port);
  const input = draft();
  let beforeDispatch = '';
  let mode = 0;
  const dispatch = vi.fn(async (_identity: Record<string, string>) => {
    beforeDispatch = await readFile(file(input.submissionId), 'utf8');
    mode = (await stat(file(input.submissionId))).mode & 0o777;
    throw new Error('lost ACK with PRIVATE-CREDENTIAL');
  });
  await expect(box.submit(target, input, noop, dispatch)).resolves.toMatchObject(
    receiptWithoutRef()
  );
  expect(beforeDispatch).not.toContain('PRIVATE');
  expect(JSON.parse(beforeDispatch)).toMatchObject({
    ...target,
    status: 'unknown',
    digest: dispatch.mock.calls[0][0].oria_input_digest,
  });
  expect(dispatch.mock.calls[0][0].submission_id).toBe(input.submissionId);
  if (process.platform !== 'win32') expect(mode).toBe(0o600);
  expect(request).toHaveBeenCalledWith('prompt.receipt', {
    session_id: target.storedSessionId,
    profile: 'work',
    input_id: input.submissionId,
    oria_input_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  request.mockResolvedValueOnce({
    ...receipt,
    input_id: input.submissionId,
    status: 'terminal',
    outcome: 'completed',
    result: { text: 'PRIVATE-OUTPUT' },
  });
  await expect(box.submit(target, input, noop, dispatch)).resolves.toMatchObject({
    admission_id: receipt.admission_id,
    receipt: { status: 'terminal', outcome: 'completed' },
  });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(await readFile(file(input.submissionId), 'utf8')).not.toContain('PRIVATE');
  box.dispose();
});

function receiptWithoutRef() {
  return { admission_id: receipt.admission_id, status: receipt.status };
}

const lostHead = {
  ...receipt,
  status: 'unknown',
  execution_generation: 7,
  can_resolve: true,
};
const settledHead = {
  ...receipt,
  status: 'terminal',
  outcome: 'interrupted',
  execution_generation: 7,
};

it('finds the paused head ahead of newer queued sends and only resolves it on explicit acknowledgement', async () => {
  const { port, request, file } = await fixture();
  const box = createPromptOutbox(port);
  const head = draft();
  const later = draft();
  const follower = { ...receipt, admission_id: 'follower' };
  await box.submit(target, head, noop, async () => receipt);
  await box.submit(target, later, noop, async () => follower);
  request.mockImplementation(async (method, params) => {
    if (method === 'prompt.resolve_unknown') return settledHead;
    return {
      ...(params.input_id === head.submissionId ? lostHead : follower),
      input_id: params.input_id,
    };
  });
  const input = {
    sessionId: 'public',
    submissionId: head.submissionId,
    admissionId: receipt.admission_id,
  };
  await expect(box.lookup(target)).resolves.toMatchObject({
    submissionId: head.submissionId,
    admissionId: receipt.admission_id,
    status: 'unknown',
    canResolve: true,
  });
  const record = async () => JSON.parse(await readFile(file(head.submissionId), 'utf8'));
  expect(await record()).toMatchObject({ executionGeneration: 7, status: 'unknown' });
  expect(await record()).not.toHaveProperty('canResolve');
  expect(request.mock.calls.map(([method]) => method)).toEqual(['prompt.receipt']);

  const settled = await Promise.allSettled([
    box.resolveUnknown(target, input, noop),
    box.resolveUnknown(target, input, noop),
  ]);
  expect(settled).toMatchObject([
    { status: 'fulfilled', value: { outcome: 'interrupted' } },
    { status: 'rejected' },
  ]);
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'prompt.receipt',
    'prompt.receipt',
    'prompt.resolve_unknown',
  ]);
  expect(request).toHaveBeenLastCalledWith('prompt.resolve_unknown', {
    session_id: target.storedSessionId,
    profile: target.profile,
    admission_id: receipt.admission_id,
    execution_generation: 7,
  });
  expect(await record()).toMatchObject({ status: 'terminal', outcome: 'interrupted' });
  await expect(box.lookup(target)).resolves.toMatchObject({
    submissionId: later.submissionId,
    status: 'queued',
  });
  box.dispose();
});

it('requires a fresh authenticated grant and matching journal, owner and generation to acknowledge an interruption', async () => {
  const { port, request, status } = await fixture();
  const box = createPromptOutbox(port);
  const head = draft();
  const input = {
    sessionId: 'public',
    submissionId: head.submissionId,
    admissionId: receipt.admission_id,
  };
  const lost = { ...lostHead, input_id: head.submissionId };
  await box.submit(target, head, noop, async () => receipt);
  for (const changed of [
    { can_resolve: undefined },
    { can_resolve: false },
    { execution_generation: 0 },
    { execution_generation: undefined },
    { admission_id: 'foreign' },
    { ref: { session_id: 'elsewhere' } },
    { input_id: randomUUID() },
    { outcome: 'completed' },
  ]) {
    request.mockResolvedValueOnce({ ...lost, ...changed });
    await expect(box.lookup(target, head.submissionId)).resolves.not.toHaveProperty('canResolve');
  }
  request.mockResolvedValue(lost);
  await expect(box.lookup(target)).resolves.toHaveProperty('canResolve', true);
  request.mockRejectedValueOnce(new Error('network offline'));
  await expect(box.lookup(target)).resolves.not.toHaveProperty('canResolve');
  request.mockClear();
  await expect(
    box.resolveUnknown({ ...target, profile: 'foreign' }, input, noop)
  ).rejects.toThrow();
  await expect(
    box.resolveUnknown(target, { ...input, admissionId: 'foreign' }, noop)
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  for (const changed of [
    { can_resolve: false },
    { execution_generation: 8 },
    { admission_id: 'stale' },
    { status: 'started' },
  ]) {
    request.mockResolvedValueOnce({ ...lost, ...changed });
    await expect(box.resolveUnknown(target, input, noop)).rejects.toThrow();
  }
  request.mockRejectedValueOnce(new Error('transport failed'));
  await expect(box.resolveUnknown(target, input, noop)).rejects.toThrow();
  let attached = true;
  request.mockImplementationOnce(async () => {
    attached = false;
    return lost;
  });
  await expect(
    box.resolveUnknown(target, input, () => {
      if (!attached) throw new Error('detached');
    })
  ).rejects.toThrow('detached');
  request.mockImplementationOnce(async () => {
    status.wire!.receiptScope = 'b'.repeat(64);
    return lost;
  });
  await expect(box.resolveUnknown(target, input, noop)).rejects.toThrow();
  delete status.wire;
  await expect(box.resolveUnknown(target, input, noop)).rejects.toThrow();
  expect(request.mock.calls.every(([method]) => method === 'prompt.receipt')).toBe(true);
  box.dispose();
});

it('reopens after a crash, rechecks on wake and reconnect, and never recreates the command', async () => {
  const { port, request, file, emit, wake } = await fixture();
  const first = createPromptOutbox(port);
  const input = draft();
  const send = vi.fn(async () => {
    emit('restarting');
    throw new Error('disconnected');
  });
  await expect(first.submit(target, input, noop, send)).rejects.toThrow(
    'ORIA_CORE_ADMISSION_UNKNOWN'
  );
  first.dispose();
  expect(request).not.toHaveBeenCalled();
  emit('ready');
  const reopened = createPromptOutbox(port);
  await vi.waitFor(async () =>
    expect(JSON.parse(await readFile(file(input.submissionId), 'utf8'))).toMatchObject({
      admissionId: receipt.admission_id,
      status: 'queued',
    })
  );
  wake();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  emit('restarting');
  emit('ready');
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  await expect(reopened.lookup(target)).resolves.toMatchObject({
    submissionId: input.submissionId,
    admissionId: receipt.admission_id,
    status: 'queued',
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.every(([method]) => method === 'prompt.receipt')).toBe(true);
  reopened.dispose();
});

it('requires fresh proof of absence for an explicit retry and rejects mutated drafts, scopes and identities', async () => {
  const { port, request, status } = await fixture();
  const box = createPromptOutbox(port);
  const input = draft();
  const dispatch = vi.fn(async () => receipt).mockRejectedValueOnce(new Error('dropped'));
  request.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
  await expect(box.submit(target, input, noop, dispatch)).rejects.toThrow('ADMISSION_UNKNOWN');
  await expect(box.submit(target, input, noop, dispatch)).rejects.toThrow('ADMISSION_UNKNOWN');
  const absent = new OriaCoreJsonRpcError(4001, 'input_not_admitted', {
    reason: 'input_not_admitted',
  });
  request.mockRejectedValueOnce(absent).mockRejectedValueOnce(new Error('offline'));
  await expect(box.lookup(target)).resolves.toMatchObject({ status: 'absent' });
  await expect(box.submit(target, input, noop, dispatch)).rejects.toThrow('ADMISSION_UNKNOWN');
  expect(dispatch).toHaveBeenCalledTimes(1);
  request.mockRejectedValueOnce(absent);
  await expect(box.submit(target, input, noop, dispatch)).resolves.toMatchObject(
    receiptWithoutRef()
  );
  for (const patch of [
    { text: 'edited' },
    { attachmentIds: [] },
    { workbenchContext: true as const },
  ]) {
    await expect(box.submit(target, { ...input, ...patch }, noop, dispatch)).rejects.toThrow(
      'ORIA_CORE_ADMISSION_MISMATCH'
    );
  }
  for (const other of [
    { ...target, profile: null },
    { ...target, storedSessionId: 'another' },
  ]) {
    await expect(box.lookup(other, input.submissionId)).resolves.toBeNull();
    await expect(box.submit(other, input, noop, dispatch)).rejects.toThrow(
      'ORIA_CORE_ADMISSION_MISMATCH'
    );
  }
  status.wire!.receiptScope = 'b'.repeat(64);
  await expect(box.lookup(target)).resolves.toBeNull();
  await expect(box.submit(target, input, noop, dispatch)).rejects.toThrow(
    'ORIA_CORE_ADMISSION_MISMATCH'
  );
  status.wire!.receiptScope = 'a'.repeat(64);
  request.mockRejectedValueOnce(absent);
  await expect(box.submit(target, input, noop, dispatch)).rejects.toThrow('ADMISSION_UNKNOWN');
  expect(dispatch).toHaveBeenCalledTimes(2);
  box.dispose();
});

it('never accepts unrelated or unverified replies, even when an owner changes during a submit', async () => {
  const { port, request } = await fixture();
  const box = createPromptOutbox(port);
  const input = draft();
  let current = true;
  const guard = () => {
    if (!current) throw new Error('owner released');
  };
  await expect(
    box.submit(target, input, guard, async () => {
      current = false;
      return receipt;
    })
  ).rejects.toThrow('ADMISSION_UNKNOWN');
  for (const patch of [
    { input_id: randomUUID() },
    { ref: { session_id: 'elsewhere' } },
    { admission_id: 'unexpected' },
    { status: 'bad' },
  ]) {
    request.mockResolvedValueOnce({ ...receipt, input_id: input.submissionId, ...patch });
    await expect(box.lookup(target)).resolves.toMatchObject({ status: 'unknown' });
  }
  box.dispose();
});

it('retains two equal sends with distinct IDs, serializes one identity and fails closed on a corrupt journal', async () => {
  const { port, file } = await fixture();
  const box = createPromptOutbox(port);
  const first = draft();
  const second = draft();
  const send = vi.fn(async () => receipt);
  await Promise.all([first, first, second].map((input) => box.submit(target, input, noop, send)));
  expect(send).toHaveBeenCalledTimes(2);
  await expect(box.lookup(target)).resolves.toMatchObject({ submissionId: second.submissionId });
  await writeFile(file(first.submissionId), '{');
  await expect(box.submit(target, first, noop, send)).rejects.toThrow('ADMISSION_UNKNOWN');
  expect(send).toHaveBeenCalledTimes(2);
  box.dispose();
});

it('does not create an outbox or send new fields for a legacy peer', async () => {
  const { port, status, directory, request } = await fixture();
  delete status.wire;
  const box = createPromptOutbox(port);
  const dispatch = vi.fn(async () => ({ accepted: true }));
  await box.submit(target, draft(), noop, dispatch);
  expect(dispatch).toHaveBeenCalledWith({});
  await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(box.lookup(target)).resolves.toBeNull();
  expect(request).not.toHaveBeenCalled();
  box.dispose();
});

it.each([true, false])(
  'wires the main submit path and owner-only receipt query (workbench=%s)',
  async (workbench) => {
    const { port, request } = await fixture();
    request.mockImplementation(async (method, params) => {
      if (method === 'session.create')
        return {
          session_id: 'durable',
          stored_session_id: 'durable',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        };
      if (method === 'prompt.submit') throw new Error('acknowledgement lost');
      if (method === 'prompt.receipt') return { ...receipt, input_id: params.input_id };
      return {};
    });
    const service = createOriaCoreRuntimeService(port);
    try {
      const { sessionId } = await service.createSession(1, { workspaceKind: 'projectless' });
      const submissionId = randomUUID();
      await expect(
        service.submitPrompt(1, {
          sessionId,
          submissionId,
          text: 'hello',
          ...(workbench && { workbenchContext: true as const }),
        })
      ).resolves.toMatchObject({
        accepted: true,
        admissionId: receipt.admission_id,
      });
      await expect(service.getPromptReceipt(1, { sessionId })).resolves.toMatchObject({
        submissionId,
        status: 'queued',
      });
      await expect(service.getPromptReceipt(2, { sessionId })).rejects.toThrow(/does not own/);
      const resolveInput = { sessionId, submissionId, admissionId: receipt.admission_id };
      request.mockResolvedValueOnce({ ...lostHead, input_id: submissionId });
      await expect(service.getPromptReceipt(1, { sessionId })).resolves.toHaveProperty(
        'canResolve',
        true
      );
      await expect(service.resolveUnknownPrompt(2, resolveInput)).rejects.toThrow(/does not own/);
      request
        .mockResolvedValueOnce({ ...lostHead, input_id: submissionId })
        .mockResolvedValueOnce(settledHead);
      await expect(service.resolveUnknownPrompt(1, resolveInput)).resolves.toEqual({
        outcome: 'interrupted',
      });
      expect(request).toHaveBeenLastCalledWith('prompt.resolve_unknown', {
        session_id: 'durable',
        admission_id: receipt.admission_id,
        execution_generation: 7,
      });
      expect(request.mock.calls.filter(([method]) => method === 'prompt.submit')).toHaveLength(1);
    } finally {
      await service.shutdown();
    }
  }
);

it.each([true, false])(
  'binds live Core evidence to the original owner and ACK (early=%s)',
  async (early) => {
    const { port, request, directory } = await fixture();
    const workspace = await realpath(path.dirname(directory));
    await writeFile(path.join(workspace, 'input.json'), '{}', { flag: 'wx' });
    port.getStatus().wire!.scopedRpeDeterministicRecovery = true;
    let event: Parameters<OriaCoreSupervisorPort['onGatewayEvent']>[0] = noop;
    const text = 'preview input.json';
    const submissionId = randomUUID();
    const settle = () => {
      const scope = { session_id: 'durable', execution_generation: 4 };
      event({ ...scope, type: 'message.start', payload: {} });
      event({
        ...scope,
        type: 'message.complete',
        payload: {
          status: 'complete',
          outcome: 'completed',
          admission_id: receipt.admission_id,
          oria_rpe_submission_id: submissionId,
          oria_rpe_no_dispatch: true,
        },
      });
    };
    request.mockImplementation(async (method, params) => {
      if (method === 'session.create')
        return {
          session_id: 'durable',
          stored_session_id: 'durable',
          workspace_kind: 'project',
          project_id: 'project-test',
          cwd: workspace,
          info: { cwd: workspace },
        };
      if (method === 'prompt.submit' && early) settle();
      return { ...receipt, input_id: params.input_id };
    });
    const config = await buildRpeMcpServerConfig({
      pythonPath: 'python3',
      workspaceRoot: workspace,
      owner: 'test',
      sessionId: 'durable',
      dbPath: path.join(workspace, 'synthetic.sqlite'),
    });
    config.args.push('--proposal-scope', recoveryPlan(text)!.scope);
    const getMcpServerConfig = vi.fn(async () => config);
    const service = createOriaCoreRuntimeService(
      {
        ...port,
        onGatewayEvent(listener) {
          event = listener;
          return noop;
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ getMcpServerConfig, adoptMcpTask: vi.fn() })
    );
    try {
      const { sessionId } = await service.createSession(1, {
        workspaceKind: 'project',
        projectId: 'project-test',
        cwd: workspace,
      });
      await service.submitPrompt(1, { sessionId, text, submissionId });
      expect(
        request.mock.calls.find(([m]) => m === 'prompt.submit')?.[1].oria_rpe_stdio
      ).toMatchObject({ deterministic_recovery: true });
      if (!early) settle();
      expect(await service.getScopedJsonRecovery(2, sessionId)).toBeNull();
      const offer = await service.getScopedJsonRecovery(1, sessionId);
      expect(offer).toMatchObject({
        sessionId,
        originalPrompt: text,
        plan: { kind: 'read', source: 'input.json' },
      });
      const ref = { sessionId, recoveryId: offer!.recoveryId };
      config.args.push('--changed');
      expect(await service.continueScopedJsonRecovery(1, ref)).toEqual({ kind: 'unavailable' });
      expect(await service.getScopedJsonRecovery(1, sessionId)).toBeNull();
      expect(getMcpServerConfig).toHaveBeenCalledTimes(2);
    } finally {
      await service.shutdown();
    }
  }
);

it.each(['preview input.json', '[RPE] pretty input.json output.json', '[RPE] preview input.json'])(
  'keeps unsupported scoped requests out of the prompt, queue and steer transports: %s',
  async (text) => {
    const { port, request, directory } = await fixture();
    const workspace = path.dirname(directory);
    request.mockImplementation(async (method, params) => {
      if (method === 'session.create')
        return {
          session_id: 'durable',
          stored_session_id: 'durable',
          workspace_kind: 'project',
          project_id: 'project-test',
          cwd: workspace,
          info: { cwd: workspace },
        };
      return { ...receipt, input_id: params.input_id };
    });
    const getMcpServerConfig = vi.fn(async () => null);
    const service = createOriaCoreRuntimeService(
      port,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ getMcpServerConfig, adoptMcpTask: vi.fn() })
    );
    try {
      const { sessionId } = await service.createSession(1, {
        workspaceKind: 'project',
        projectId: 'project-test',
        cwd: workspace,
      });
      await expect(
        service.submitPrompt(1, { sessionId, text, submissionId: randomUUID() })
      ).rejects.toThrow(/没有提交任务.*支持受限 JSON.*RPE.*升级/);
      expect(getMcpServerConfig).toHaveBeenCalledWith(1, sessionId, workspace, {
        profile: 'default',
        text,
      });
      await expect(
        service.enqueueTurn(1, { sessionId, text, idempotencyKey: 'one', expectedRevision: 0 })
      ).rejects.toThrow(/separate turn/);
      await expect(
        service.editQueuedTurn(1, { sessionId, queueItemId: 'one', text, expectedRevision: 0 })
      ).rejects.toThrow(/separate turn/);
      await expect(service.steer(1, { sessionId, text })).rejects.toThrow(/separate turn/);
      expect(
        request.mock.calls.some(([method]) =>
          [
            'prompt.submit',
            'session.queue.enqueue',
            'session.queue.edit',
            'session.steer',
          ].includes(method)
        )
      ).toBe(false);
      await expect(
        service.submitPrompt(1, { sessionId, text: 'hello', submissionId: randomUUID() })
      ).resolves.toMatchObject({ accepted: true, admissionId: receipt.admission_id });
    } finally {
      await service.shutdown();
    }
  }
);

it('does not dispatch if durable storage is unavailable', async () => {
  const { port, directory } = await fixture();
  const box = createPromptOutbox(port);
  await writeFile(directory, 'not a journal directory');
  const dispatch = vi.fn(async () => receipt);
  await expect(box.submit(target, draft(), noop, dispatch)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
  box.dispose();
});

it('orders completion ahead of ACK without replaying it or accepting a foreign completion', async () => {
  const { port, request, file, wake } = await fixture();
  const input = draft();
  const box = createPromptOutbox(port);
  request.mockResolvedValue({
    ...receipt,
    input_id: input.submissionId,
    status: 'terminal',
    outcome: 'completed',
  });
  await box.submit(target, input, noop, async () => {
    box.completed({ ...target, profile: 'not-work' }, input.submissionId, receipt.admission_id);
    box.completed(target, input.submissionId, 'wrong-admission');
    box.completed(target, input.submissionId, receipt.admission_id);
    return receipt;
  });
  await vi.waitFor(async () =>
    expect(JSON.parse(await readFile(file(input.submissionId), 'utf8'))).toMatchObject({
      admissionId: receipt.admission_id,
      status: 'terminal',
      outcome: 'completed',
    })
  );
  expect(request).toHaveBeenCalledTimes(1);
  wake();
  await expect(box.lookup({ ...target, profile: 'not-work' })).resolves.toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  box.dispose();
});

async function heldSubmit() {
  const runtime = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const box = createPromptOutbox(runtime.port);
  const input = draft();
  const ack = Promise.withResolvers<unknown>();
  const dispatched = Promise.withResolvers<void>();
  const dispatch = vi.fn(() => {
    dispatched.resolve();
    return ack.promise;
  });
  const sent = box.submit(target, input, noop, dispatch);
  await dispatched.promise;
  const stored = async () => JSON.parse(await readFile(runtime.file(input.submissionId), 'utf8'));
  return { ...runtime, box, input, ack, dispatch, sent, stored };
}

it('unblocks the workbench approval list when a healthy socket withholds the queued ACK', async () => {
  const { port, request } = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const dispatched = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<unknown>();
  const submissionId = randomUUID();
  request.mockImplementation(async (method, params) => {
    if (method === 'session.create')
      return {
        session_id: 'durable',
        stored_session_id: 'durable',
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: process.cwd() },
      };
    if (method === 'prompt.submit') {
      dispatched.resolve();
      return ack.promise;
    }
    if (method === 'prompt.receipt') return { ...receipt, input_id: params.input_id };
    if (method === 'approval.list')
      return {
        approvals: [
          {
            approval_id: 'permission-1',
            command: 'safe preview',
            description: 'pending',
            choices: ['once', 'deny'],
            created_at: 1,
            expires_at: 2,
            status: 'pending',
          },
        ],
      };
    return {};
  });
  const service = createOriaCoreRuntimeService(port);
  try {
    const { sessionId } = await service.createSession(1, { workspaceKind: 'projectless' });
    const pending = service
      .submitPrompt(1, { sessionId, submissionId, text: 'review', workbenchContext: true })
      .then(() => service.listApprovals(1, sessionId));
    await dispatched.promise;
    await vi.advanceTimersByTimeAsync(1999);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'session.create',
      'prompt.submit',
    ]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject([{ status: 'pending' }]);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'session.create',
      'prompt.submit',
      'prompt.receipt',
      'approval.list',
    ]);
    const check = request.mock.calls[2][1];
    expect(check).toEqual({
      session_id: 'durable',
      input_id: submissionId,
      oria_input_digest: request.mock.calls[1][1].oria_input_digest,
    });
    ack.reject(new Error('late transport timeout'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    await service.shutdown();
  }
});

it('does no receipt I/O and leaves no watchdog timer for a fast ACK', async () => {
  const { ack, sent, request, box } = await heldSubmit();
  ack.resolve(receipt);
  await expect(sent).resolves.toMatchObject(receiptWithoutRef());
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(request).not.toHaveBeenCalled();
  box.dispose();
});

it.each(['started', 'terminal'])(
  'adopts a validated %s receipt, ignoring a later queued ACK',
  async (status) => {
    const { box, request, input, sent, ack, dispatch, stored } = await heldSubmit();
    request.mockResolvedValue({
      ...receipt,
      status,
      input_id: input.submissionId,
      ...(status === 'terminal' && { outcome: 'completed' }),
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(sent).resolves.toMatchObject({ status, admission_id: receipt.admission_id });
    ack.resolve(receipt);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await stored()).toMatchObject({ status, admissionId: receipt.admission_id });
    expect(request).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    box.dispose();
  }
);

it.each(['input_not_admitted', 'permission_denied', 'unknown', 'foreign'])(
  'treats an in-flight %s lookup as inconclusive without writing or reissuing',
  async (reason) => {
    const { box, input, request, sent, dispatch, stored, ack } = await heldSubmit();
    if (reason === 'unknown' || reason === 'foreign') {
      request.mockResolvedValue({
        ...receipt,
        input_id: reason === 'foreign' ? randomUUID() : input.submissionId,
        status: reason === 'unknown' ? 'unknown' : 'started',
      });
    } else {
      request.mockRejectedValue(new OriaCoreJsonRpcError(4001, reason, { reason }));
    }
    const settled = vi.fn();
    void sent.then(settled, settled);
    const duplicate = box.submit(target, input, noop, dispatch);
    await vi.advanceTimersByTimeAsync(10_000);
    // Only an inconclusive read can be repeated. A denial or another
    // input's receipt must stop the watchdog without completing the submit.
    expect(request).toHaveBeenCalledTimes(
      reason === 'input_not_admitted' || reason === 'unknown' ? 3 : 1
    );
    expect(request.mock.calls.every(([method]) => method === 'prompt.receipt')).toBe(true);
    expect(settled).not.toHaveBeenCalled();
    await expect(box.lookup(target, input.submissionId)).resolves.toEqual({
      submissionId: input.submissionId,
      status: 'unknown',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await stored()).toMatchObject({ status: 'unknown' });
    request.mockResolvedValue({ ...receipt, input_id: input.submissionId });
    ack.resolve(receipt);
    await expect(Promise.all([sent, duplicate])).resolves.toMatchObject([
      receiptWithoutRef(),
      receiptWithoutRef(),
    ]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    box.dispose();
  }
);

it('shares one in-flight check with manual lookup and never overwrites a winning ACK with a stale read', async () => {
  const { box, input, request, sent, ack, stored } = await heldSubmit();
  const poll = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(poll.promise);
  await vi.advanceTimersByTimeAsync(2_000);
  const manual = box.lookup(target, input.submissionId);
  await expect(
    box.lookup({ ...target, profile: 'foreign' }, input.submissionId)
  ).resolves.toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  ack.resolve({ ...receipt, status: 'terminal', outcome: 'completed' });
  await expect(sent).resolves.toMatchObject({ status: 'terminal' });
  await expect(manual).resolves.toMatchObject({ status: 'terminal' });
  poll.resolve({ ...receipt, input_id: input.submissionId });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await stored()).toMatchObject({ status: 'terminal', outcome: 'completed' });
  expect(request).toHaveBeenCalledTimes(1);
  box.dispose();
});

it.each(['dispose', 'stopping', 'restarting'] as const)(
  'cancels a pending watchdog on %s',
  async (state) => {
    const { box, emit, request, sent, ack, stored } = await heldSubmit();
    const rejected = expect(sent).rejects.toThrow('ADMISSION_UNKNOWN');
    if (state === 'dispose') box.dispose();
    else emit(state);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    ack.reject(new Error('old socket closed'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request).not.toHaveBeenCalled();
    expect(await stored()).toMatchObject({ status: 'unknown' });
    box.dispose();
  }
);

it.each(['early-negative', 'read-lost', 'read-stalled'] as const)(
  'rechecks an unconfirmed submit without dispatching twice after a %s first probe',
  async (failure) => {
    const { box, request, input, sent, dispatch, ack, stored } = await heldSubmit();
    const late = Promise.withResolvers<unknown>();
    if (failure === 'early-negative') {
      request.mockRejectedValueOnce(
        new OriaCoreJsonRpcError(4001, 'not yet', { reason: 'input_not_admitted' })
      );
    } else if (failure === 'read-lost') {
      request.mockRejectedValueOnce(new Error('ECONNRESET'));
    } else {
      request.mockReturnValueOnce(late.promise);
    }
    request.mockResolvedValue({ ...receipt, input_id: input.submissionId, status: 'started' });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(request).toHaveBeenCalledTimes(2);
    await expect(sent).resolves.toMatchObject({ status: 'started' });
    late.resolve({ ...receipt, input_id: input.submissionId });
    ack.resolve(receipt);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await stored()).toMatchObject({ status: 'started' });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    box.dispose();
  }
);

it('ends a stalled ACK and stalled read with no replay or inferred permission to retry', async () => {
  const { box, request, input, sent, dispatch, ack, stored } = await heldSubmit();
  const blocked = Promise.withResolvers<unknown>();
  request.mockReturnValue(blocked.promise);
  const rejected = vi.fn();
  void sent.catch(rejected);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(rejected).toHaveBeenCalledOnce();
  expect(rejected.mock.calls[0][0].message).toBe('ORIA_CORE_ADMISSION_UNKNOWN');
  expect(await stored()).toMatchObject({ status: 'unknown' });
  expect(request.mock.calls.length).toBeLessThanOrEqual(3);
  expect(dispatch).toHaveBeenCalledOnce();
  request.mockResolvedValue({
    ...receipt,
    input_id: input.submissionId,
    status: 'terminal',
    outcome: 'completed',
  });
  await expect(box.lookup(target, input.submissionId)).resolves.toMatchObject({
    status: 'terminal',
    outcome: 'completed',
  });
  blocked.resolve({ ...receipt, input_id: input.submissionId });
  ack.resolve(receipt);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await stored()).toMatchObject({ status: 'terminal' });
  expect(vi.getTimerCount()).toBe(0);
  box.dispose();
});

it('ignores a submit acknowledgement echoing a different input even on the same session', async () => {
  const { box, request, sent, ack, input, stored } = await heldSubmit();
  request.mockResolvedValue({ ...receipt, input_id: input.submissionId, admission_id: 'correct' });
  ack.resolve({ ...receipt, input_id: randomUUID(), admission_id: 'wrong' });
  await expect(sent).resolves.toMatchObject({ admission_id: 'correct' });
  expect(await stored()).toMatchObject({ admissionId: 'correct' });
  box.dispose();
});

it('releases a receipt read when its connection is replaced, even if the old RPC never settles', async () => {
  const { port, request, emit } = await fixture();
  const box = createPromptOutbox(port);
  const input = draft();
  await box.submit(target, input, noop, async () => receipt);
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<unknown>();
  request.mockImplementationOnce(() => {
    started.resolve();
    return late.promise;
  });
  const pending = box.lookup(target, input.submissionId);
  const failed = vi.fn();
  void pending.catch(failed);
  await started.promise;
  emit('restarting');
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce(), { timeout: 500 });
  emit('ready');
  request.mockResolvedValue({ ...receipt, input_id: input.submissionId, status: 'started' });
  await expect(box.lookup(target, input.submissionId)).resolves.toMatchObject({
    status: 'started',
  });
  late.resolve({ ...receipt, input_id: input.submissionId });
  box.dispose();
});
