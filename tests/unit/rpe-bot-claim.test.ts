import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const sqliteModule = 'node:sqlite';
const { DatabaseSync } = (await import(
  /* @vite-ignore */ sqliteModule
)) as typeof import('node:sqlite');
import type {
  BotTaskRecord,
  BotTaskRpeSession,
} from '../../electron/modules/bot-task-ledger/types';
import {
  createBotTaskOracleVerifier,
  oracleOutcome,
} from '../../electron/modules/bot-task-runner/rpe-oracle-verifier';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import { botRpeIdentity, onBotClaimChanged } from '../../electron/modules/rpe-workflow/bot-owner';
import { experienceScope } from '../../electron/modules/rsi/rpe-experience';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import { createProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import {
  createRpeHostCliRunner,
  type RpeHostCliRunnerPort,
} from '../../electron/modules/rpe-workflow/runner';

let workspace: string;
let task: BotTaskRecord;
let scope: BotTaskRpeSession;
const sourceKey = '9d88b7b3-01b6-41d4-944e-cc7825ded46f';
const sourceOwner = 'newcc-owner-' + sourceKey;
let statePath: string;
let dbPath: string;
let source: Record<string, unknown>;
let target: Record<string, unknown>;
let live: boolean;

beforeEach(() => {
  live = true;
  workspace = realpathSync(mkdtempSync(join(tmpdir(), 'oria-bot-claim-')));
  dbPath = join(workspace, 'host.sqlite');
  statePath = join(workspace, 'state.json');
  scope = { sessionId: 'bot-session', profile: 'a', workspace, operationHints: ['source'] };
  task = {
    id: 'task',
    botId: 'a',
    cwd: workspace,
    status: 'completed',
    backend: 'oriaCore',
    sessionId: scope.sessionId,
    delivery: {
      oracleCheck: { state: 'pending', attempts: 1, session: scope },
      oracleReceipt: {
        operationId: 'source',
        status: 'awaiting_confirmation',
        proposalId: 'source-proposal',
        digest: 'source-proposal',
        runId: null,
        verifiedAt: 1,
      },
    },
  } as BotTaskRecord;
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      owners: [{ key: sourceKey, identity: botRpeIdentity(task.id, scope), enabled: true }],
      links: [],
    })
  );
  source = {
    operation_id: 'source',
    owner: sourceOwner,
    status: 'awaiting_confirmation',
    host_context: {
      owner: sourceOwner,
      session_id: scope.sessionId,
      workspace,
      source_ref: 'mcp-stdio',
    },
    proposal_id: 'source-proposal',
    digest: 'source-proposal',
    generation: 1,
    confirmation_id: null,
    run_id: null,
  };
  target = {};
});
afterEach(() => rmSync(workspace, { recursive: true, force: true }));

function mockHost(changes: Record<string, unknown> = {}) {
  return vi.fn<RpeHostCliRunnerPort['runHostCommand']>(async (args, options) => {
    if (args[0] === 'show') {
      const result = args[1] === 'source' ? source : target;
      return args[3] === result.owner ? result : { status: 'forbidden' };
    }
    if (args[0] !== 'handoff' || args[1] !== 'source' || args[3] !== sourceOwner)
      throw Error('Unexpected Host call');
    const context = options?.stdinJson as Record<string, unknown>;
    target = {
      ...source,
      operation_id: 'target',
      owner: context.owner,
      proposal_id: 'target-proposal',
      digest: 'target-proposal',
      host_context: {
        ...context,
        handoff_lineage: {
          handoff_from_operation_id: 'source',
          handoff_from_owner: sourceOwner,
          handoff_from_session_id: scope.sessionId,
          source_proposal_id: 'source-proposal',
          prior_confirmation_invalidated: true,
        },
      },
      ...changes,
    };
    return target;
  });
}

function create(runner: RpeHostCliRunnerPort, experienceVault?: () => Promise<string | null>) {
  return createRpeWorkflowService({
    runner,
    experienceVault,
    statePath,
    dbPath,
    bundledOriaCoreVersion: 'test',
    resolveOwnerIdentity: (owner) => (owner === 2 ? 'thread:other' : 'main'),
    isOwnerAlive: () => live,
    reviewLedger: createProposalLedgerService({ rootPath: workspace }),
  });
}

it('reserves one child, projects it for separate confirmation, and reopens it after restart or cancellation', async () => {
  const runHostCommand = mockHost();
  let service = create({ runHostCommand });
  const first = service.claimBotProposal(1, task, 'source');
  await expect(service.claimBotProposal(2, task, 'source')).rejects.toThrow();
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  const child = await first;
  expect(child.operationId).toBe('target');
  expect(child.sessionId).not.toBe(scope.sessionId);
  expect(await service.listReviews(1, child.sessionId)).toMatchObject([
    {
      state: 'awaiting_confirmation',
      digest: 'target-proposal',
      confirmationId: null,
      runId: null,
    },
  ]);
  await expect(service.claimBotProposal(2, task, 'source')).rejects.toThrow();
  expect(await service.listReviews(2, child.sessionId)).toEqual([]);
  service.dispose();
  target.status = 'cancelled';
  service = create({ runHostCommand });
  expect(await service.claimBotProposal(3, task, 'source')).toEqual(child);
  expect(await service.listReviews(3, child.sessionId)).toMatchObject([
    { state: 'cancelled', status: 'rejected' },
  ]);
  expect(
    runHostCommand.mock.calls.filter(([args]) => args[0] !== 'show').map(([args]) => args[0])
  ).toEqual(['handoff']);
  expect(readFileSync(statePath, 'utf8')).not.toContain('target-proposal');
});

it.each([
  'session',
  'profile',
  'cwd',
  'identity',
  'stale',
  'confirmed',
  'untrusted-hint',
  'closed',
  'thread',
])('rejects %s before handoff', async (reason) => {
  const runHostCommand = mockHost();
  const service = create({ runHostCommand });
  if (reason === 'session') task.sessionId = 'other';
  if (reason === 'profile') task.botId = 'other';
  if (reason === 'cwd') task.cwd = realpathSync(tmpdir());
  if (reason === 'identity') source.owner = 'newcc-owner-other';
  if (reason === 'stale') source.digest = 'changed';
  if (reason === 'confirmed') source.confirmation_id = 'previous-confirmation';
  if (reason === 'closed') live = false;
  await expect(
    service.claimBotProposal(
      reason === 'thread' ? 2 : 1,
      task,
      reason === 'untrusted-hint' ? 'forged' : 'source'
    )
  ).rejects.toThrow();
  expect(runHostCommand.mock.calls.some(([args]) => args[0] === 'handoff')).toBe(false);
});

it.each([
  { confirmation_id: 'forged' },
  { run_id: 'forged' },
  { operation_id: 'source' },
  { owner: 'different' },
  { host_context: {} },
  { status: 'confirmed' },
])('rejects an unsafe target %j and never resubmits after ambiguity', async (changes) => {
  const runHostCommand = mockHost(changes);
  const service = create({ runHostCommand });
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  expect(runHostCommand.mock.calls.filter(([args]) => args[0] === 'handoff')).toHaveLength(1);
  expect(await service.listTasks(1)).toEqual([]);
});

it('recovers only the matching owner, session and parent after a lost handoff response', async () => {
  const runHostCommand = mockHost();
  const service = create({
    runHostCommand: async (args, opts) => {
      const result = await runHostCommand(args, opts);
      if (args[0] !== 'handoff') return result;
      const db = new DatabaseSync(dbPath);
      try {
        db.exec('CREATE TABLE rpe_operations(operation_id TEXT,owner TEXT,host_context TEXT)');
        const insert = db.prepare('INSERT INTO rpe_operations VALUES(?,?,?)');
        insert.run('other', 'other', JSON.stringify(result.host_context));
        insert.run('target', String(result.owner), JSON.stringify(result.host_context));
      } finally {
        db.close();
      }
      throw Error('lost response');
    },
  });
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  service.dispose();
  const recovered = create({ runHostCommand });
  expect(await recovered.claimBotProposal(3, task, 'source')).toMatchObject({
    operationId: 'target',
  });
  expect(runHostCommand.mock.calls.filter(([args]) => args[0] === 'handoff')).toHaveLength(1);
});

it('keeps a human decision actionable after the retry budget without polling it', () => {
  task.delivery!.oracleCheck!.attempts = 9;
  expect(oracleOutcome(task, scope, task.delivery!.oracleReceipt, 42).oracleCheck).toEqual({
    state: 'pending',
    attempts: 10,
    session: scope,
  });
});

const sourceRoot = process.env.RPE_HARNESS_SRC || resolve(process.cwd(), '../rpe-harness/src');
it.skipIf(
  !existsSync(
    join(
      sourceRoot,
      '..',
      '.venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    )
  )
)(
  'executes a real Host handoff only after fresh confirmation and verifies its Bot receipt',
  async () => {
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath, sourceRoot });
    const file = join(workspace, 'input.json');
    const output = join(workspace, 'normalized.json');
    const context = join(workspace, 'context.json');
    writeFileSync(file, '{"a":1}');
    writeFileSync(context, JSON.stringify(source.host_context));
    const draft = {
      capability: 'json.normalize',
      constraints: [],
      execution: { input_path: file, output_path: output, style: 'pretty' },
      requirements: [
        {
          text: 'Normalize JSON',
          quote: 'Normalize JSON',
          fields: [
            '/capability',
            '/constraints',
            '/execution/input_path',
            '/execution/output_path',
            '/execution/style',
          ],
        },
      ],
      unresolved: [],
    };
    const payload = await runner.runHostCommand(
      ['start', '--request', '-', '--host-context', context],
      { stdinJson: { raw: 'Normalize JSON', draft } }
    );
    expect(payload.status, JSON.stringify(payload)).toBe('awaiting_confirmation');
    const id = String(payload.operation_id);
    scope.operationHints = [id];
    const service = create(runner);
    const verifier = createBotTaskOracleVerifier({ getWorkflow: () => service });
    const receipts = await verifier.verify(task, scope);
    Object.assign(task.delivery!, oracleOutcome(task, scope, receipts, Date.now()));
    const claim = await service.claimBotProposal(1, task, id);
    const [pending] = await service.listReviews(1, claim.sessionId);
    expect(pending).toMatchObject({
      state: 'awaiting_confirmation',
      confirmationId: null,
      runId: null,
    });
    expect(pending.digest).not.toEqual(payload.digest);
    expect(existsSync(output)).toBe(false);
    expect(
      (
        await service.confirmTask(1, {
          operationId: claim.operationId,
          digest: pending.digest!,
          generation: pending.generation!,
        })
      ).status
    ).toBe('confirmed');
    expect(existsSync(output)).toBe(false);
    expect((await service.executeOperation(1, claim.operationId)).status).toBe('succeeded');
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({ a: 1 });
    expect(await verifier.verify(task, scope)).toMatchObject([
      { sourceOperationId: id, operationId: claim.operationId, status: 'succeeded' },
    ]);
  },
  60000
);

it('does not let a discovery hint substitute for a reviewed Bot receipt', async () => {
  const runHostCommand = mockHost();
  const service = create({ runHostCommand });
  delete task.delivery!.oracleReceipt;
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  expect(runHostCommand).not.toHaveBeenCalled();
});

it('keeps the human action reachable alongside an independent failed receipt', () => {
  const pending = task.delivery!.oracleReceipt!;
  const failed = { ...pending, status: 'failed', operationId: 'other' };
  expect(oracleOutcome(task, scope, [failed, pending], 1)).toMatchObject({
    oracleReceipt: failed,
    oracleCheck: { state: 'pending', receipts: [failed, pending] },
  });
});

it('rechecks a claimed operation in the running ledger and preserves acknowledgement through cancellation', async () => {
  const ledger = new BotTaskLedgerService({ rootDir: workspace, createId: () => task.id });
  const runHostCommand = mockHost();
  const service = create({ runHostCommand });
  const runner = new BotTaskRunnerService(
    ledger,
    {},
    {
      pollIntervalMs: 10,
      oracleVerifier: createBotTaskOracleVerifier({ getWorkflow: () => service }),
    }
  );
  const unsubscribe = onBotClaimChanged((id) => runner.refreshClaimReceipt(id));
  try {
    await ledger.createTask({ botId: task.botId, backend: 'oriaCore', prompt: 'Normalize' });
    await ledger.transitionTask(task.id, 'running');
    await ledger.bindSession(task.id, scope.sessionId);
    await ledger.recordDelivery(task.id, {
      summary: 'Prepared',
      oracleCheck: task.delivery!.oracleCheck,
      oracleReceipt: task.delivery!.oracleReceipt,
    });
    const delivered = await ledger.acknowledgeDelivery(task.id);
    await runner.start();
    await service.claimBotProposal(1, delivered, 'source');
    await vi.waitFor(async () =>
      expect((await ledger.getTask(task.id))?.delivery?.oracleReceipt).toMatchObject({
        sourceOperationId: 'source',
        operationId: 'target',
        status: 'awaiting_confirmation',
      })
    );
    target.status = 'cancelled';
    const updated = await ledger.getTask(task.id);
    await service.claimBotProposal(1, updated!, 'source');
    await vi.waitFor(async () =>
      expect((await ledger.getTask(task.id))?.delivery).toMatchObject({
        acknowledgedAt: delivered.delivery!.acknowledgedAt,
        summary: 'Prepared',
        oracleCheck: { state: 'checked' },
        oracleReceipt: { sourceOperationId: 'source', operationId: 'target', status: 'cancelled' },
      })
    );
    expect(runHostCommand.mock.calls.filter(([args]) => args[0] === 'handoff')).toHaveLength(1);
  } finally {
    unsubscribe();
    await runner.shutdownForRestart();
    ledger.dispose();
    service.dispose();
  }
});

it('blocks handoff when the main window disabled new workflows', async () => {
  const runHostCommand = mockHost();
  const service = create({ runHostCommand });
  await service.setEnabled(1, false);
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow(/disabled/);
  expect(runHostCommand.mock.calls.some(([args]) => args[0] === 'handoff')).toBe(false);
});

it('accepts a non-runnable fresh draft for inspection if Host readiness changed', async () => {
  const runHostCommand = mockHost({ status: 'unsupported', errors: ['no_adapter'] });
  const service = create({ runHostCommand });
  const claim = await service.claimBotProposal(1, task, 'source');
  expect(await service.listReviews(1, claim.sessionId)).toMatchObject([
    { state: 'unsupported', errors: ['no_adapter'] },
  ]);
  expect(
    runHostCommand.mock.calls.some(([args]) => args[0] === 'confirm' || args[0] === 'execute')
  ).toBe(false);
});

it.each(['enabled', 'disabled', 'unavailable'])(
  'respects %s learning for the new Bot child without relying on the main window profile',
  async (setting) => {
    const service = create({ runHostCommand: mockHost() }, async () => {
      if (setting === 'unavailable') throw Error('vault missing');
      return setting === 'enabled' ? workspace : null;
    });
    await service.claimBotProposal(1, task, 'source');
    const links = JSON.parse(readFileSync(statePath, 'utf8')).links;
    expect(
      links.find((link: { operationId: string }) => link.operationId === 'target').experienceScope
    ).toBe(setting === 'enabled' ? experienceScope('a', workspace) : undefined);
  }
);

it('does not persist the workspace of a session with no Bot operations', () => {
  const idle = { ...scope, operationHints: [] };
  expect(oracleOutcome(task, idle, [], 42).oracleCheck).not.toHaveProperty('session');
});

it('rejects an old source generation even when its digest is unchanged', async () => {
  const runHostCommand = mockHost();
  const service = create({ runHostCommand });
  const verifier = createBotTaskOracleVerifier({ getWorkflow: () => service });
  const result = await verifier.verify(task, scope);
  Object.assign(task.delivery!, oracleOutcome(task, scope, result, Date.now()));
  source.generation = 2;
  await expect(service.claimBotProposal(1, task, 'source')).rejects.toThrow();
  expect(runHostCommand.mock.calls.some(([args]) => args[0] === 'handoff')).toBe(false);
});
