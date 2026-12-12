import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotTaskLedgerService,
  type BotTaskOracleReceipt,
  type BotTaskRecord,
  type CreateBotTaskInput,
} from '../../electron/modules/bot-task-ledger';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import { createBotTaskOracleVerifier } from '../../electron/modules/bot-task-runner/rpe-oracle-verifier';
import type {
  BotTaskExecutor,
  BotTaskExecutorSink,
} from '../../electron/modules/bot-task-runner/types';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import {
  allocateBotOwnerId,
  botRpeOwner,
  registerBotRpeOwner,
} from '../../electron/modules/rpe-workflow/bot-owner';
import { OriaCoreBotTaskExecutor } from '../../electron/modules/bot-task-runner/oria-core-adapter';
import type { OriaCoreHostEvent } from '../../electron/modules/oria-engine/service-types';

const receipt: BotTaskOracleReceipt = {
  operationId: 'operation-1',
  proposalId: 'proposal-1',
  digest: 'digest-1',
  runId: 'run-1',
  status: 'succeeded',
  verifiedAt: 1_800_000_000_000,
  summary: 'Verified workbook output',
  artifact: { path: '/workspace/output.xlsx', sha256: 'a'.repeat(64), published: true },
};

function hostPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operation_id: 'operation-1',
    run: {
      run_id: 'run-1',
      status: 'succeeded',
      verification: { passed: true, output_sha256: 'a'.repeat(64) },
    },
    generation: 1,
    status: 'succeeded',
    proposal_id: 'proposal-1',
    digest: 'digest-1',
    run_id: 'run-1',
    confirmation_id: 'confirmation-1',
    proposal: { summary: 'Verified workbook output', requirements: [], missing: [], errors: [] },
    artifact: { path: '/workspace/output.xlsx', sha256: 'a'.repeat(64), published: true },
    ...overrides,
  };
}

describe('bot task RPE oracle receipts', () => {
  let rootDir: string;
  let sequence: number;
  let ledgers: BotTaskLedgerService[];
  let runners: BotTaskRunnerService[];

  const input = (overrides: Partial<CreateBotTaskInput> = {}): CreateBotTaskInput => ({
    botId: 'oracle-bot',
    backend: 'oriaCore',
    prompt: 'Inspect output',
    ...overrides,
  });
  const ledger = () => {
    const service = new BotTaskLedgerService({
      rootDir,
      createId: () => `oracle-task-${++sequence}`,
    });
    ledgers.push(service);
    return service;
  };
  const task = async (metadata: Record<string, unknown> = { rpeOperationId: 'operation-1' }) =>
    ledger().createTask(input({ tier: 'overnight', metadata }));

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'bot-task-oracle-'));
    sequence = 0;
    ledgers = [];
    runners = [];
    vi.clearAllMocks();
  });
  afterEach(async () => {
    for (const runner of runners) await runner.shutdownForRestart();
    for (const service of ledgers) service.dispose();

    await rm(rootDir, { recursive: true, force: true });
  });

  it.each([
    receipt,
    { ...receipt, proposalId: null, digest: null, runId: null, artifact: undefined },
  ])(
    'persists the authoritative receipt and nullable ids through ledger reopening: $runId',
    async (oracleReceipt) => {
      const service = ledger();
      const created = await service.createTask(input());
      await service.transitionTask(created.id, 'running');
      const delivered = await service.recordDelivery(created.id, {
        summary: 'Finished',
        oracleReceipt,
      });
      const expected = JSON.parse(JSON.stringify(oracleReceipt));
      expect(delivered.delivery?.oracleReceipt).toEqual(expected);
      const stored = JSON.parse(await readFile(join(rootDir, 'tasks.json'), 'utf8'));
      expect(JSON.stringify(stored)).toContain('operation-1');
      expect((await ledger().getTask(created.id))?.delivery?.oracleReceipt).toEqual(expected);
    }
  );

  it.each([
    { tier: 'overnight' as const },
    { metadata: { tier: 'overnight' } },
    { metadata: { requireOracleReceipt: true } },
    { metadata: { rpeOperationId: 'operation-1' } },
  ])('attaches a verified receipt to an eligible successful ticket: %j', async (overrides) => {
    const service = ledger();
    const verify = vi.fn(async (_task: BotTaskRecord) => receipt);
    let sink!: BotTaskExecutorSink;
    const executor: BotTaskExecutor = {
      mode: 'oriaCore',
      start: async (_task, nextSink) => {
        sink = nextSink;
        return { cancel: async () => {} };
      },
      resume: async () => null,
    };
    const runner = new BotTaskRunnerService(
      service,
      { oriaCore: executor },
      {
        oracleVerifier: { verify },
        pollIntervalMs: 10,
      }
    );
    runners.push(runner);
    const created = await runner.submitAndRun(input(overrides));
    await vi.waitFor(() => expect(sink).toBeDefined());
    sink.settled({ ok: true, briefing: { summary: 'Finished' } });
    await vi.waitFor(async () => {
      expect((await service.getTask(created.id))?.delivery?.oracleReceipt).toEqual(receipt);
    });
    expect(verify).toHaveBeenCalledOnce();
    expect(verify.mock.calls[0][0]).toMatchObject({ id: created.id });
    expect((await ledger().getTask(created.id))?.delivery?.oracleReceipt).toEqual(receipt);
  });

  it.each([
    { name: 'ordinary task', overrides: {}, ok: true },
    { name: 'blank target', overrides: { metadata: { rpeOperationId: '  ' } }, ok: true },
    { name: 'false flag', overrides: { metadata: { requireOracleReceipt: false } }, ok: true },
    { name: 'failed overnight task', overrides: { tier: 'overnight' as const }, ok: false },
  ])('skips verification for $name', async ({ overrides, ok }) => {
    const service = ledger();
    const verify = vi.fn(async () => receipt);
    let sink!: BotTaskExecutorSink;
    const runner = new BotTaskRunnerService(
      service,
      {
        oriaCore: {
          mode: 'oriaCore',
          start: async (_task, nextSink) => {
            sink = nextSink;
            return { cancel: async () => {} };
          },
          resume: async () => null,
        },
      },
      { oracleVerifier: { verify }, pollIntervalMs: 10 }
    );
    runners.push(runner);
    const created = await runner.submitAndRun(input(overrides));
    await vi.waitFor(() => expect(sink).toBeDefined());
    const workerBriefing = { summary: 'Finished', oracleReceipt: receipt };
    sink.settled(
      ok ? { ok: true, briefing: workerBriefing } : { ok: false, error: new Error('Invalid input') }
    );
    await vi.waitFor(async () =>
      expect((await service.getTask(created.id))?.status).toBe(ok ? 'completed' : 'failed')
    );
    expect(verify).not.toHaveBeenCalled();
    expect((await service.getTask(created.id))?.delivery?.oracleReceipt).toBeUndefined();
  });

  it.each(['unavailable', 'throws'] as const)(
    'delivers successfully when the oracle %s',
    async (failure) => {
      const service = ledger();
      let sink!: BotTaskExecutorSink;
      const verify = vi.fn(async (): Promise<BotTaskOracleReceipt | undefined> => {
        if (failure === 'throws') throw new Error('RPE unavailable');
        return undefined;
      });
      const runner = new BotTaskRunnerService(
        service,
        {
          oriaCore: {
            mode: 'oriaCore',
            start: async (_task, nextSink) => {
              sink = nextSink;
              return { cancel: async () => {} };
            },
            resume: async () => null,
          },
        },
        { oracleVerifier: { verify }, onError: vi.fn(), pollIntervalMs: 10 }
      );
      runners.push(runner);
      const created = await runner.submitAndRun(input({ tier: 'overnight' }));
      await vi.waitFor(() => expect(sink).toBeDefined());
      const workerBriefing = { summary: 'Finished independently', oracleReceipt: receipt };
      sink.settled({ ok: true, briefing: workerBriefing });
      await vi.waitFor(async () =>
        expect((await service.getTask(created.id))?.delivery?.summary).toBe(
          'Finished independently'
        )
      );
      expect((await service.getTask(created.id))?.delivery?.oracleReceipt).toBeUndefined();
    }
  );

  describe('background Host verifier', () => {
    const scope = {
      sessionId: 'native-session',
      workspace: '/workspace',
      profile: 'test',
      operationHints: ['operation-1'],
    };
    it('cannot use renderer session or operation metadata to initiate a Host read', async () => {
      const getWorkflow = vi.fn();
      const created = await ledger().createTask(
        input({
          sessionId: scope.sessionId,
          metadata: {
            rpeOperationId: 'operation-1',
            oracleCheck: { session: scope },
            owner: 'spoofed',
          },
          ...({ oracleCheck: { session: scope } } as object),
        })
      );
      expect(await createBotTaskOracleVerifier({ getWorkflow }).verify(created)).toBeUndefined();
      expect(getWorkflow).not.toHaveBeenCalled();
    });

    it.each([
      {},
      { status: 'forbidden' },
      { status: 'unknown' },
      { status: '' },
      { operation_id: '' },
      { run: null },
      { run_id: 'different' },
      { run: { run_id: 'run-1', verification: { passed: false } } },
      { artifact: { published: false } },
      { artifact: { path: 'bad', published: true, sha256: 'b'.repeat(64) } },
      { digest: 42 },
      { summary: {} },
      { proposal: 'invalid' },
      { run_id: {} },
    ])('refuses incomplete or contradictory success evidence %j', async (changes) => {
      const readBotOperations = vi.fn(async () => [
        Object.keys(changes).length ? hostPayload(changes) : {},
      ]);
      const verifier = createBotTaskOracleVerifier({ getWorkflow: () => ({ readBotOperations }) });
      expect(
        await verifier.verify({ ...(await task()), sessionId: scope.sessionId }, scope)
      ).toBeUndefined();
    });
    it('accepts nested authoritative failures and nullable ids', async () => {
      const readBotOperations = vi.fn(async () => [
        {
          operation_id: 'operation-1',
          status: 'failed',
          proposal: { proposal_id: 'p', proposal_sha256: 'h', summary: 'Checks failed' },
          run: { run_id: null, artifact: null },
        },
      ]);
      const verifier = createBotTaskOracleVerifier({
        getWorkflow: () => ({ readBotOperations }),
        now: () => 123,
      });
      expect(
        await verifier.verify({ ...(await task()), sessionId: scope.sessionId }, scope)
      ).toEqual([
        {
          operationId: 'operation-1',
          status: 'failed',
          proposalId: 'p',
          digest: 'h',
          summary: 'Checks failed',
          runId: null,
          artifact: null,
          verifiedAt: 123,
        },
      ]);
    });

    it('reuses the original Host owner after restart, preserving acknowledgement, independently of renderer hints', async () => {
      const workspace = await realpath(rootDir);
      let hostOwner = '';
      let now = Date.now();
      let unavailable = true;
      let override = {};
      const commands: string[][] = [];
      const runHostCommand = vi.fn(async (args: readonly string[]) => {
        commands.push([...args]);
        if (args[0] === 'capabilities')
          return {
            schema_version: 'rpe.host/v1',
            version: '1.0',
            methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile'],
            automatic_confirmation: false,
            automatic_execution: false,
            trusted_confirmation_required: true,
          };
        expect(args).toEqual([
          'show',
          'operation-1',
          '--owner',
          hostOwner,
          '--db',
          join(rootDir, 'host.db'),
        ]);
        if (unavailable) throw new Error('Host unavailable');
        return hostPayload({
          owner: hostOwner,
          host_context: {
            owner: hostOwner,
            source_ref: 'mcp-stdio',
            session_id: scope.sessionId,
            workspace,
            ...override,
          },
        });
      });
      const open = () =>
        createRpeWorkflowService({
          runner: { runHostCommand },
          bundledOriaCoreVersion: 'test',
          statePath: join(rootDir, 'workflow.json'),
          dbPath: join(rootDir, 'host.db'),
          resolveOwnerIdentity: (id) => botRpeOwner(id)!.identity,
          buildMcpConfig: async ({ owner }) => {
            hostOwner = owner;
            return {
              command: 'local',
              args: [],
              env: {},
              displayName: 'test',
              trustedBuiltin: true,
              key: { sourceKind: 'connector', sourceId: 'test' },
            };
          },
        });
      let workflow = open();
      let listener!: (event: OriaCoreHostEvent) => void;
      let ownerId = 0;
      const runtime = {
        onEvent: (fn: typeof listener) => {
          listener = fn;
          return () => {};
        },
        getStatus: () => ({ state: 'ready' }),
        createSession: async (owner: number) => {
          ownerId = owner;
          return {
            profile: scope.profile,
            sessionId: scope.sessionId,
            workspaceKind: 'projectless',
            cwd: null,
          };
        },
        interrupt: async () => ({ accepted: false }),
        submitPrompt: async (owner: number) => {
          expect(owner).toBeLessThan(0);
          expect(await workflow.getMcpServerConfig(owner, 'forged', workspace)).toBeNull();
          expect(await workflow.getMcpServerConfig(owner, scope.sessionId, workspace)).toBeTruthy();
          await expect(
            workflow.confirmTask(owner, {
              operationId: 'operation-1',
              digest: 'digest-1',
              generation: 1,
            })
          ).rejects.toThrow('cannot confirm');
          await expect(workflow.executeOperation(owner, 'operation-1')).rejects.toThrow(
            'cannot execute'
          );
          const emit = (type: string, payload: object) =>
            listener({
              ownerId: owner,
              session_id: scope.sessionId,
              receivedAt: now,
              type,
              payload,
            });
          emit('tool.complete', {
            name: 'mcp__oria_rpe_harness__rpe_start_task',
            oria_rpe_operation_id: 'operation-1',
          });
          emit('message.complete', { text: 'Finished' });
          return { accepted: true };
        },
      };
      const executor = new OriaCoreBotTaskExecutor({ service: runtime as never });
      const options = {
        pollIntervalMs: 10,
        now: () => now,
        oracleVerifier: createBotTaskOracleVerifier({
          getWorkflow: () => workflow,
          now: () => receipt.verifiedAt,
        }),
      };
      const first = ledger();
      const runner = new BotTaskRunnerService(first, { oriaCore: executor }, options);
      runners.push(runner);
      const created = await runner.submitAndRun(
        input({
          botId: 'test',
          tier: 'overnight',
          metadata: { rpeOperationId: 'forged', profileId: 'test' },
        })
      );
      await vi.waitFor(async () => {
        const row = await first.getTask(created.id);
        expect(row?.delivery?.oracleCheck?.state, JSON.stringify(row)).toBe('pending');
      });
      expect(botRpeOwner(ownerId)).toBeUndefined();
      await expect(workflow.listTasks(ownerId)).rejects.toThrow('registered');
      const prior = await first.acknowledgeDelivery(created.id);
      expect(prior.delivery?.oracleCheck?.session).toEqual({ ...scope, workspace });
      expect(hostOwner).toMatch(/^newcc-owner-/);
      await runner.shutdownForRestart();
      workflow.dispose();
      workflow = open();
      unavailable = false;
      const second = ledger();
      const restored = new BotTaskRunnerService(second, {}, options);
      runners.push(restored);
      now += 2100;
      await restored.start();
      await vi.waitFor(async () =>
        expect((await second.getTask(created.id))?.delivery?.oracleReceipt).toEqual(receipt)
      );
      const after = await second.getTask(created.id);
      expect(after?.delivery).toMatchObject({
        acknowledgedAt: prior.delivery!.acknowledgedAt,
        deliveredAt: prior.delivery!.deliveredAt,
        oracleCheck: { attempts: 2, state: 'checked' },
      });
      expect(commands.map(([cmd]) => cmd)).toEqual(['capabilities', 'show', 'show']);
      const session = { ...scope, workspace };
      expect(
        await workflow.readBotOperations(created.id, { ...session, profile: 'other' })
      ).toBeUndefined();
      expect(await workflow.readBotOperations('another', session)).toBeUndefined();
      expect(commands).toHaveLength(3);
      expect(
        await workflow.readBotOperations(created.id, { ...session, operationHints: [] })
      ).toHaveLength(1);
      for (override of [
        { owner: 'other' },
        { source_ref: 'other' },
        { session_id: 'other' },
        { workspace: '/other' },
      ])
        expect(await workflow.readBotOperations(created.id, session)).toBeUndefined();
    });

    it('uses separate attempt owners and rejects repeated registrations', () => {
      const a = allocateBotOwnerId(),
        b = allocateBotOwnerId();
      const releaseA = registerBotRpeOwner(a, 'task', { ...scope, cwd: null }, vi.fn());
      const releaseB = registerBotRpeOwner(b, 'other', { ...scope, cwd: null }, vi.fn());
      try {
        expect(botRpeOwner(a)?.prompt).toBe('');
        expect(botRpeOwner(a)?.identity).not.toEqual(botRpeOwner(b)?.identity);
        expect(() => registerBotRpeOwner(a, 'task', { ...scope, cwd: null }, vi.fn())).toThrow();
        expect(() => registerBotRpeOwner(1, 'task', { ...scope, cwd: null }, vi.fn())).toThrow();
      } finally {
        releaseA();
        releaseB();
      }
    });
  });
});
