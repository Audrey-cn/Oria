import type { IpcRenderer } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import type { RpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import type { RpeTaskDraft } from '../../electron/modules/rpe-workflow/types';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  defaultService: vi.fn(),
  dispatch: vi.fn(),
  getBotTask: vi.fn(),
  checkBotReceipt: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock('../../electron/modules/rpe-workflow/default-service', () => ({
  getRpeWorkflowService: mocks.defaultService,
  getRpeComponents: () => ({ dispatch: mocks.dispatch }),
}));

vi.mock('../../electron/modules/bot-task-ledger/ipc', () => ({
  getBotTaskForReview: mocks.getBotTask,
  checkBotReceipt: mocks.checkBotReceipt,
}));

const channels = [
  'rpe-workflow:get-status',
  'rpe-workflow:set-enabled',
  'rpe-workflow:list',
  'rpe-workflow:start',
  'rpe-workflow:show',
  'rpe-workflow:confirm',
  'rpe-workflow:cancel',
  'rpe-workflow:reconcile',
  'rpe-workflow:execute',
  'rpe-workflow:handoff',
  'rpe-workflow:precheck-attachment',
  'rpe-workflow:list-reviews',
  'rpe-workflow:claim-bot-proposal',
  'rpe-workflow:check-bot-receipt',
  'rpe-workflow:withdraw-rule',
  'rpe-workflow:get-rule-sharing',
  'rpe-workflow:set-rule-sharing',
  'rpe-workflow:component',
] as const;
const sharingInput = {
  operationId: 'operation-1',
  revision: '1'.repeat(64),
  recipientToken: 'a'.repeat(64),
};
const precheckInput = { operationId: 'operation-1', removedInUi: false };
const event = { sender: { id: 37, isDestroyed: () => false } };
const startInput = { raw: 'Inspect the workbook', sessionId: 'session-1', workspace: '/work' };
const draft: RpeTaskDraft = {
  capability: 'xlsx.inspect',
  constraints: [],
  execution: { input_path: '/work/input.xlsx', output_path: '/work/output.json', mode: 'rows' },
  requirements: [],
  unresolved: [],
};

function createService() {
  return {
    getStatus: vi.fn(async () => ({ enabled: true })),
    setEnabled: vi.fn(async () => ({ enabled: true })),
    listTasks: vi.fn(async () => []),
    listReviews: vi.fn(async () => []),
    claimBotProposal: vi.fn(),
    startTask: vi.fn(async () => ({ status: 'awaiting_confirmation' })),
    showTask: vi.fn(async () => ({ status: 'awaiting_confirmation' })),
    confirmTask: vi.fn(async () => ({ status: 'succeeded' })),
    cancelTask: vi.fn(async () => ({ status: 'cancelled' })),
    reconcileTask: vi.fn(async () => ({ status: 'succeeded' })),
    executeOperation: vi.fn(async () => ({ status: 'succeeded' })),
    handoffOperation: vi.fn(async () => ({ status: 'awaiting_confirmation' })),
    precheckAttachment: vi.fn(async () => 'ready'),
    getRuleSharing: vi.fn(),
    setRuleSharing: vi.fn(),
  };
}

function handler(channel: (typeof channels)[number]) {
  const result = mocks.handlers.get(channel);
  if (!result) throw new Error(`Missing handler: ${channel}`);
  return result;
}

async function rejects(
  channel: (typeof channels)[number],
  args: unknown[],
  source: unknown = event
) {
  await expect(Promise.resolve().then(() => handler(channel)(source, ...args))).rejects.toThrow();
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.defaultService.mockReset();
  mocks.getBotTask.mockReset();
});
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('RPE workflow IPC', () => {
  it('recovers durable state for a new sender without exposing the owner key or changing channels', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const directory = mkdtempSync(join(tmpdir(), 'rpe-ipc-restart-'));
    directories.push(directory);
    let hostOwner: string | undefined;
    const runHostCommand = vi.fn(async (args: readonly string[]) => {
      if (args[0] === 'capabilities')
        return {
          schema_version: 'rpe.host/v1',
          version: 'test',
          methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile'],
          automatic_confirmation: false,
          automatic_execution: false,
          trusted_confirmation_required: true,
          contracts: ['rpe.host/stdio-v1'],
          sandbox_backend: null,
          mcp_stdio: false,
        };
      const owner = args[args.indexOf('--owner') + 1];
      if (args[0] === 'start') hostOwner = owner;
      return owner === hostOwner
        ? {
            operation_id: 'durable-operation',
            owner,
            status: args[0] === 'start' ? 'awaiting_confirmation' : 'confirmed',
            generation: 1,
            digest: 'host-digest',
          }
        : { status: 'forbidden' };
    });
    const create = () =>
      createRpeWorkflowService({
        runner: { runHostCommand },
        dbPath: join(directory, 'host.sqlite'),
        statePath: join(directory, 'state.json'),
        bundledOriaCoreVersion: 'test',
      });
    const first = create();
    registerRpeWorkflowIpc(first);
    expect(await handler(channels[0])(event)).toMatchObject({
      enabled: true,
      capabilities: { contracts: ['rpe.host/stdio-v1'], sandboxBackend: null, mcpStdio: false },
    });
    expect(await handler(channels[2])(event)).toEqual([]);
    expect(runHostCommand.mock.calls.map(([args]) => args[0])).toEqual(['capabilities']);
    const started = (await handler(channels[3])(event, startInput)) as { jobId: string };
    first.dispose();
    const second = create();
    registerRpeWorkflowIpc(second);
    const newEvent = { sender: { id: 120, isDestroyed: () => false } };
    expect(await handler(channels[0])(newEvent)).toMatchObject({ enabled: true });
    expect(await handler(channels[2])(newEvent)).toEqual([
      expect.objectContaining({
        jobId: started.jobId,
        operationId: 'durable-operation',
        ownerId: 120,
        sessionId: 'session-1',
        workspace: '/work',
        status: 'unknown',
      }),
    ]);
    expect(
      await handler(channels[4])(newEvent, { operationId: 'durable-operation' })
    ).toMatchObject({
      jobId: started.jobId,
      status: 'confirmed',
      digest: 'host-digest',
    });
    expect(await handler(channels[2])(event)).toEqual([]);
    expect(await handler(channels[4])(event, { operationId: 'durable-operation' })).toMatchObject({
      status: 'forbidden',
      digest: null,
      jobId: null,
    });
    await rejects(channels[2], [{ ownerKey: hostOwner }], event);
    expect([...mocks.handlers.keys()]).toEqual(channels);
    second.dispose();
  });

  it('keeps corrupt durable state disabled through IPC until explicit opt-in', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const directory = mkdtempSync(join(tmpdir(), 'rpe-ipc-corrupt-'));
    directories.push(directory);
    const statePath = join(directory, 'state.json');
    writeFileSync(statePath, '{incomplete');
    const runHostCommand = vi.fn(async () => {
      throw new Error('Host offline');
    });
    const service = createRpeWorkflowService({
      runner: { runHostCommand },
      statePath,
      dbPath: join(directory, 'host.sqlite'),
      bundledOriaCoreVersion: 'test',
      defaultEnabled: true,
    });
    registerRpeWorkflowIpc(service);
    expect(await handler(channels[0])(event)).toMatchObject({ enabled: false, available: false });
    expect(await handler(channels[2])(event)).toEqual([]);
    await rejects(channels[3], [startInput]);
    expect(runHostCommand).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('registers every operation and derives the service owner only from sender.id', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    expect([...mocks.handlers.keys()]).toEqual(channels);
    await handler(channels[0])(event);
    await handler(channels[1])(event, { enabled: true });
    await handler(channels[2])(event);
    await handler(channels[3])(event, startInput);
    await handler(channels[4])(event, { operationId: 'operation-1' });
    await handler(channels[5])(event, {
      operationId: 'operation-1',
      digest: 'digest-1',
      generation: 2,
    });
    await handler(channels[6])(event, {
      operationId: 'operation-1',
      expectedGeneration: 2,
      reviewBinding: {
        sessionId: 'session-1',
        reviewId: 'review',
        proposalId: 'host-proposal',
        digest: 'digest',
        confirmationId: null,
      },
      reason: 'stop',
    });
    await handler(channels[7])(event, { operationId: 'operation-1' });
    await handler(channels[10])(event, precheckInput);
    expect(service.precheckAttachment).toHaveBeenCalledWith(37, 'operation-1', false);
    expect(service.getStatus).toHaveBeenCalledWith(37);
    expect(service.setEnabled).toHaveBeenCalledWith(37, true);
    expect(service.listTasks).toHaveBeenCalledWith(37);
    await handler(channels[11])(event, { sessionId: 'session-1' });
    expect(service.listReviews).toHaveBeenCalledWith(37, 'session-1');
    await rejects(channels[11], [{ sessionId: 'session-1', ownerId: 7 }]);
    expect(service.startTask).toHaveBeenCalledWith(37, startInput);
    expect(service.showTask).toHaveBeenCalledWith(37, { operationId: 'operation-1' });
    expect(service.confirmTask).toHaveBeenCalledWith(37, {
      operationId: 'operation-1',
      digest: 'digest-1',
      generation: 2,
    });
    expect(service.cancelTask).toHaveBeenCalledWith(37, {
      operationId: 'operation-1',
      expectedGeneration: 2,
      reviewBinding: {
        sessionId: 'session-1',
        reviewId: 'review',
        proposalId: 'host-proposal',
        digest: 'digest',
        confirmationId: null,
      },
      reason: 'stop',
    });
    expect(service.reconcileTask).toHaveBeenCalledWith(37, { operationId: 'operation-1' });
    expect(mocks.defaultService).not.toHaveBeenCalled();
  });

  it('allows only a task + operation reference and loads the Bot record from the trusted main window', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const input = { taskId: 'task', operationId: 'source' };
    for (const extra of [
      { ownerId: 2 },
      { session: { profile: 'a' } },
      { workspace: '/w' },
      { targetOwner: 2 },
      { operationId: '--forged' },
    ])
      await rejects(channels[12], [{ ...input, ...extra }]);
    expect(mocks.getBotTask).not.toHaveBeenCalled();
    mocks.getBotTask.mockRejectedValueOnce(Error('main only')).mockResolvedValue({ id: 'task' });
    await rejects(channels[12], [input]);
    expect(service.claimBotProposal).not.toHaveBeenCalled();
    await handler(channels[12])(event, input);
    expect(mocks.getBotTask).toHaveBeenCalledWith(event, 'task');
    expect(service.claimBotProposal).toHaveBeenCalledWith(37, { id: 'task' }, 'source');
    await rejects(channels[13], [input]);
    await handler(channels[13])(event, { taskId: 'task' });
    expect(mocks.checkBotReceipt).toHaveBeenCalledExactlyOnceWith(event, 'task');
  });

  it('scopes sharing to the sender, a receipt revision and a trusted recipient token or null', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const operation = { operationId: sharingInput.operationId };
    const stop = { ...sharingInput, recipientToken: null };
    service.getRuleSharing.mockResolvedValue({ recipients: [] });
    service.setRuleSharing.mockResolvedValue(true);
    expect(await handler(channels[15])(event, operation)).toEqual({ recipients: [] });
    expect(await handler(channels[16])(event, sharingInput)).toBe(true);
    expect(await handler(channels[16])(event, stop)).toBe(true);
    for (const operationId of ['--owner', ' invalid', 'bad\nkey', 'x'.repeat(513)]) {
      await rejects(channels[15], [{ operationId }]);
      await rejects(channels[16], [{ ...sharingInput, operationId }]);
    }
    for (const hash of [undefined, 'profile', 1, 'A'.repeat(64), '0'.repeat(63), '0'.repeat(65)]) {
      await rejects(channels[16], [{ ...sharingInput, revision: hash }]);
      await rejects(channels[16], [{ ...sharingInput, recipientToken: hash }]);
    }
    await rejects(channels[16], [{ ...sharingInput, revision: null }]);
    await rejects(channels[16], [{ ...sharingInput, profile: 'wrong' }]);
    await rejects(channels[15], [sharingInput]);
    expect(service.getRuleSharing).toHaveBeenCalledExactlyOnceWith(37, operation.operationId);
    expect(service.setRuleSharing.mock.calls).toEqual([
      [37, sharingInput],
      [37, stop],
    ]);
  });

  it('uses the default service lazily when injection is omitted', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    mocks.defaultService.mockReturnValue(service);
    registerRpeWorkflowIpc();
    await handler(channels[0])(event);
    expect(service.getStatus).toHaveBeenCalledWith(37);
  });

  it('does not initialize the default service for invalid requests', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    mocks.defaultService.mockReturnValue(createService());
    registerRpeWorkflowIpc();
    for (const channel of channels) await rejects(channel, [{ trustedAction: true }]);
    expect(mocks.defaultService).not.toHaveBeenCalled();
  });

  it('rejects every extra positional argument and all payloads on empty channels', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    for (const channel of [channels[0], channels[2]]) {
      for (const args of [[{}], [{ owner: 99 }], [undefined], [null], [undefined, {}]]) {
        await rejects(channel, args);
      }
    }
    const inputs = [
      { enabled: true },
      startInput,
      { operationId: 'operation-1' },
      { operationId: 'operation-1', digest: 'digest-1', generation: 1 },
      { operationId: 'operation-1', expectedGeneration: 1 },
      { operationId: 'operation-1' },
      { operationId: 'operation-1' },
      { operationId: 'operation-1', targetOwner: 42 },
      precheckInput,
      { sessionId: 'session-1' },
      { taskId: 'task', operationId: 'source' },
      { taskId: 'task' },
      { operationId: 'operation-1' },
      { operationId: 'operation-1' },
      sharingInput,
    ];
    for (const [index, channel] of [channels[1], ...channels.slice(3)].entries()) {
      await rejects(channel, []);
      await rejects(channel, [inputs[index], undefined]);
      await rejects(channel, [inputs[index], { trustedAction: true }]);
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it('rejects renderer authority fields in every request and nested draft/execution', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const requests: Array<[(typeof channels)[number], Record<string, unknown>]> = [
      [channels[1], { enabled: true }],
      [channels[3], startInput],
      [channels[4], { operationId: 'operation-1' }],
      [channels[5], { operationId: 'operation-1', digest: 'digest-1', generation: 1 }],
      [channels[6], { operationId: 'operation-1', expectedGeneration: 1 }],
      [channels[7], { operationId: 'operation-1' }],
      [channels[8], { operationId: 'operation-1' }],
      [channels[9], { operationId: 'operation-1', targetOwner: 42 }],
      [channels[10], precheckInput],
      [channels[12], { taskId: 'task', operationId: 'source' }],
      [channels[13], { taskId: 'task' }],
      [channels[15], { operationId: 'operation-1' }],
      [channels[16], sharingInput],
    ];
    for (const field of ['owner', 'ownerId', 'dbPath', 'cliPath', 'trustedAction', 'extra']) {
      for (const [channel, input] of requests)
        await rejects(channel, [{ ...input, [field]: 'forged' }]);
      await rejects(channels[3], [{ ...startInput, draft: { ...draft, [field]: true } }]);
      await rejects(channels[3], [
        { ...startInput, draft: { ...draft, execution: { ...draft.execution, [field]: true } } },
      ]);
    }
    await rejects(channels[3], [{ ...startInput, draft: { ...draft, capability: 'shell.exec' } }]);
    await rejects(channels[3], [
      { ...startInput, draft: { ...draft, execution: { ...draft.execution, mode: 'exec' } } },
    ]);
    expect(service.startTask).not.toHaveBeenCalled();
  });

  it('bounds identifiers and generations before reaching the service', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    for (const operationId of ['', ' ', 'nul\0id', 'x'.repeat(513)]) {
      await rejects(channels[4], [{ operationId }]);
      await rejects(channels[5], [{ operationId, digest: 'digest-1', generation: 1 }]);
      await rejects(channels[6], [{ operationId, expectedGeneration: 1 }]);
      await rejects(channels[7], [{ operationId }]);
      await rejects(channels[8], [{ operationId }]);
      await rejects(channels[9], [{ operationId, targetOwner: 42 }]);
      await rejects(channels[3], [{ ...startInput, fromOperationId: operationId }]);
    }
    for (const value of ['', '\0', 'x'.repeat(513)]) {
      await rejects(channels[3], [{ ...startInput, sessionId: value }]);
      await rejects(channels[5], [{ operationId: 'operation-1', digest: value, generation: 1 }]);
    }
    for (const generation of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      await rejects(channels[5], [{ operationId: 'operation-1', digest: 'digest-1', generation }]);
      await rejects(channels[6], [{ operationId: 'operation-1', expectedGeneration: generation }]);
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it('rejects invalid and destroyed senders on all channels', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const inputs = [
      [],
      [{ enabled: true }],
      [],
      [startInput],
      [{ operationId: 'operation-1' }],
      [{ operationId: 'operation-1', digest: 'digest-1', generation: 1 }],
      [{ operationId: 'operation-1', expectedGeneration: 1 }],
      [{ operationId: 'operation-1' }],
      [{ operationId: 'operation-1' }],
      [{ operationId: 'operation-1', targetOwner: 42 }],
      [precheckInput],
      [{ sessionId: 'session-1' }],
      [{ taskId: 'task', operationId: 'source' }],
      [{ taskId: 'task' }],
      [{ operationId: 'operation-1' }],
      [{ operationId: 'operation-1' }],
      [sharingInput],
    ];
    const senders = [
      null,
      {},
      { sender: {} },
      { sender: { id: 0 } },
      { sender: { id: -1 } },
      { sender: { id: 1.5 } },
      { sender: { id: Number.MAX_SAFE_INTEGER + 1 } },
      { sender: { id: 1, isDestroyed: () => true } },
    ];
    for (const source of senders) {
      for (const [index, channel] of channels.entries())
        await rejects(channel, inputs[index], source);
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it.each([
    ['env.patch', { operations: [{ op: 'set', key: 'DEBUG', value: 'false' }] }],
    ['sqlite.query_export', { query: 'SELECT id FROM records', max_rows: 10 }],
    ['tabular.filter', { column: 'kind', operator: 'equals', value: 'active' }],
    ['json.normalize', { style: 'pretty' }],
    ['xlsx.inspect', { mode: 'rows' }],
  ])(
    'accepts a bounded %s draft with Host-provided predecessor input',
    async (capability, options) => {
      const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
      const service = createService();
      registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
      const input = {
        ...startInput,
        fromOperationId: 'prior-op',
        draft: { ...draft, capability, execution: { output_path: '/work/output', ...options } },
      };
      await handler(channels[3])(event, input);
      expect(service.startTask).toHaveBeenCalledWith(37, input);
      await rejects(channels[3], [{ ...input, fromOperationId: '--owner' }]);
      await rejects(channels[3], [
        {
          ...input,
          draft: { ...input.draft, execution: { ...input.draft.execution, owner: 'forged' } },
        },
      ]);
      expect(service.startTask).toHaveBeenCalledTimes(1);
    }
  );

  it('routes validated execute and handoff requests using sender identity', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const operation = { operationId: 'operation-1' };
    await handler(channels[8])(event, operation);
    await handler(channels[9])(event, { ...operation, targetOwner: 42 });
    expect(service.executeOperation).toHaveBeenCalledWith(37, 'operation-1');
    expect(service.handoffOperation).toHaveBeenCalledWith(37, 'operation-1', 42);
    await rejects(channels[8], [{ ...operation, confirmationId: 'forged' }]);
    await rejects(channels[8], [{ operationId: '-n' }]);
    await rejects(channels[9], [{ ...operation, targetOwner: 'newcc-window-42' }]);
    await rejects(channels[9], [{ ...operation, targetOwner: 42, workspace: '/forged' }]);
    expect(service.executeOperation).toHaveBeenCalledTimes(1);
    expect(service.handoffOperation).toHaveBeenCalledTimes(1);
  });

  it('permits only bounded JSON annotations in the fixed workbook draft', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const service = createService();
    registerRpeWorkflowIpc(service as unknown as RpeWorkflowService);
    const input = {
      ...startInput,
      draft: { ...draft, requirements: [{ text: 'Keep rows', options: [true, null, 3] }] },
    };
    await handler(channels[3])(event, input);
    expect(service.startTask).toHaveBeenCalledWith(37, input);
    for (const requirements of [
      [undefined],
      [Number.POSITIVE_INFINITY],
      [() => 'exec'],
      new Array(129).fill(null),
      ['x'.repeat(8193)],
    ]) {
      await rejects(channels[3], [{ ...startInput, draft: { ...draft, requirements } }]);
    }
    let deep: unknown = 'leaf';
    for (let index = 0; index < 12; index++) deep = { child: deep };
    await rejects(channels[3], [{ ...startInput, draft: { ...draft, constraints: [deep] } }]);
    for (const key of ['owner', 'ownerId', 'dbPath', 'cliPath', 'trustedAction', 'capability']) {
      await rejects(channels[3], [
        { ...startInput, draft: { ...draft, constraints: [{ nested: { [key]: 'forged' } }] } },
      ]);
    }
    expect(service.startTask).toHaveBeenCalledTimes(1);
  });

  it('accepts component commands only from the main frame and never accepts paths or URLs', async () => {
    const { registerRpeWorkflowIpc } = await import('../../electron/modules/rpe-workflow/ipc');
    const { windowRegistryService } = await import('../../electron/modules/window-registry');
    registerRpeWorkflowIpc(createService() as unknown as RpeWorkflowService);
    const command = handler(channels[17]);
    const frame = {};
    const sender = { ...event.sender, mainFrame: frame };
    const main = { sender, senderFrame: frame };
    expect(() => command(main, { type: 'check' })).toThrow();
    const registered = windowRegistryService.register('main-test', sender.id, 'main');
    try {
      expect(() =>
        command({ ...main, senderFrame: {} }, { type: 'install', sha256: '0'.repeat(64) })
      ).toThrow();
      for (const bad of [
        { type: 'import', path: '/x' },
        { type: 'install', sha256: 'a'.repeat(64), url: 'fake' },
        { type: 'pin', value: 1 },
        { type: 'install', sha256: '../bad' },
        { type: 'channel', channel: 'custom' },
      ])
        expect(() => command(main, bad)).toThrow();
      expect(() => command(main, { type: 'restore' }, {})).toThrow();
      expect(mocks.dispatch).not.toHaveBeenCalled();
      command(main, { type: 'check' });
      expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'check' });
    } finally {
      registered.dispose();
    }
  });

  it('maps the preload API to the fixed registered channel contracts', async () => {
    const { createRpeWorkflowApi } = await import('../../electron/preload-api/rpe-workflow');
    const { INVOKE_CHANNELS } = await import('../../electron/shared/ipc-channels');
    const calls: unknown[][] = [];
    const ipcRenderer = {
      invoke: async (...args: unknown[]) => {
        calls.push(args);
        return null;
      },
    };
    const api = createRpeWorkflowApi(ipcRenderer as unknown as IpcRenderer);
    await api.component({ type: 'state' });
    await api.getStatus();
    await api.setEnabled({ enabled: false });
    await api.listTasks();
    await api.startTask(startInput);
    await api.showTask({ operationId: 'operation-1' });
    await api.confirmTask({ operationId: 'operation-1', digest: 'digest-1', generation: 1 });
    await api.cancelTask({ operationId: 'operation-1', expectedGeneration: 1 });
    await api.reconcileTask({ operationId: 'operation-1' });
    await api.executeOperation('operation-1');
    await api.handoffOperation('operation-1', 42);
    await api.precheckAttachment(precheckInput);
    await api.claimBotProposal({ taskId: 'task', operationId: 'source' });
    await api.checkBotReceipt({ taskId: 'task' });
    await api.getRuleSharing('operation-1');
    await api.setRuleSharing(sharingInput);
    await api.setRuleSharing({ ...sharingInput, recipientToken: null });
    expect(calls).toEqual([
      [channels[17], { type: 'state' }],
      [channels[0]],
      [channels[1], { enabled: false }],
      [channels[2]],
      [channels[3], startInput],
      [channels[4], { operationId: 'operation-1' }],
      [channels[5], { operationId: 'operation-1', digest: 'digest-1', generation: 1 }],
      [channels[6], { operationId: 'operation-1', expectedGeneration: 1 }],
      [channels[7], { operationId: 'operation-1' }],
      [channels[8], { operationId: 'operation-1' }],
      [channels[9], { operationId: 'operation-1', targetOwner: 42 }],
      [channels[10], precheckInput],
      [channels[12], { taskId: 'task', operationId: 'source' }],
      [channels[13], { taskId: 'task' }],
      [channels[15], { operationId: 'operation-1' }],
      [channels[16], sharingInput],
      [channels[16], { ...sharingInput, recipientToken: null }],
    ]);
    for (const [index, channel] of channels.entries()) {
      expect(INVOKE_CHANNELS[channel]).toEqual({
        type: 'invoke',
        preloadParamCount: index === 0 || index === 2 ? 0 : 1,
      });
    }
  });
});
