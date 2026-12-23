import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import type { RpeTaskDraft } from '../../electron/modules/rpe-workflow/types';
import type { RpeMcpServerOptions } from '../../electron/modules/rpe-workflow/mcp-connector';

const capabilities = {
  schema_version: 'rpe.host/v1',
  version: '1.18.0',
  methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile'],
  automatic_confirmation: false,
  automatic_execution: false,
  trusted_confirmation_required: true,
};
const requirement = { text: 'Inspect rows', fields: ['/execution/mode'] };
function hostView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operation_id: 'operation-1',
    owner: 'newcc-window-1',
    generation: 1,
    status: 'awaiting_confirmation',
    digest: 'digest-1',
    proposal_id: 'proposal-1',
    host_context: { owner: 'newcc-window-1', session_id: 'session-1', workspace: '/workspace' },
    confirmation_id: null,
    run_id: null,
    draft: {
      capability: 'xlsx.inspect',
      requirements: [requirement],
      constraints: [],
      execution: { mode: 'rows' },
      unresolved: [],
    },
    source: {
      raw: 'Inspect rows',
      session_id: 'session-1',
      source_ref: 'host:1',
      source_sha256: 'source-hash',
    },
    proposal: {
      requirements: [requirement],
      field_provenance: { '/execution/mode': ['raw'] },
      missing: [],
      errors: [],
      summary: 'Review rows',
    },
    sources: [{ source_ref: 'attachment-1', source_sha256: 'attachment-hash' }],
    artifact: null,
    ...overrides,
  };
}
function setup(defaultEnabled?: boolean) {
  let current = hostView();
  const runHostCommand = vi.fn(async (args: readonly string[]) => {
    if (args[0] === 'capabilities') return capabilities;
    return current;
  });
  const service = createRpeWorkflowService({
    runner: { runHostCommand },
    bundledOriaCoreVersion: '2026.11',
    dbPath: '/managed/rpe.sqlite3',
    defaultEnabled,
  });
  return {
    service,
    runHostCommand,
    setHost: (value: Record<string, unknown>) => {
      current = value;
    },
  };
}
const input = { raw: 'Inspect rows', sessionId: 'session-1', workspace: '/workspace' };
async function start(harness: ReturnType<typeof setup>) {
  await harness.service.setEnabled(1, true);
  return harness.service.startTask(1, input);
}

describe('RPE workflow service', () => {
  it('executes with an authoritative confirmation ID and projects the verified artifact', async () => {
    const h = setup();
    await start(h);
    h.setHost(hostView({ status: 'confirmed', confirmation_id: 'host-confirmation' }));
    h.runHostCommand.mockImplementationOnce(async () =>
      hostView({ status: 'confirmed', confirmation_id: 'host-confirmation' })
    );
    h.runHostCommand.mockImplementationOnce(async () =>
      hostView({ status: 'succeeded', run_id: 'run-1', artifact: { path: 'result.json' } })
    );
    expect(await h.service.executeOperation(1, 'operation-1')).toMatchObject({
      status: 'succeeded',
      runId: 'run-1',
      artifact: { path: 'result.json' },
    });
    expect(h.runHostCommand).toHaveBeenLastCalledWith([
      'execute',
      'operation-1',
      '--owner',
      'newcc-window-1',
      '--db',
      '/managed/rpe.sqlite3',
      '--confirmation-id',
      'host-confirmation',
    ]);
    expect(await h.service.listTasks(1)).toMatchObject([{ status: 'succeeded' }]);
  });

  it('blocks execution without confirmation and redacts another owner’s operation', async () => {
    const h = setup();
    await start(h);
    await expect(h.service.executeOperation(1, 'operation-1')).resolves.toMatchObject({
      status: 'awaiting_confirmation',
      errors: [expect.stringMatching(/confirmed/i)],
    });
    await expect(h.service.executeOperation(2, 'operation-1')).resolves.toMatchObject({
      status: 'forbidden',
      operationId: null,
      confirmationId: null,
    });
    await expect(h.service.executeOperation(1, '--help')).rejects.toThrow(/operation ID/i);
    expect(h.runHostCommand.mock.calls.map(([args]) => args[0])).not.toContain('execute');
  });

  it('serializes execution for the same operation and surfaces the Host error receipt', async () => {
    const h = setup();
    await start(h);
    h.setHost(hostView({ status: 'confirmed', confirmation_id: 'host-confirmation' }));
    let finish!: (payload: Record<string, unknown>) => void;
    let markExecuting!: () => void;
    const executing = new Promise<void>((resolve) => {
      markExecuting = resolve;
    });
    h.runHostCommand
      .mockImplementationOnce(async () =>
        hostView({ status: 'confirmed', confirmation_id: 'host-confirmation' })
      )
      .mockImplementationOnce(async () => {
        markExecuting();
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
    const first = h.service.executeOperation(1, 'operation-1');
    await executing;
    await expect(h.service.executeOperation(1, 'operation-1')).rejects.toThrow(
      /already in progress/i
    );
    finish(
      hostView({ status: 'failed', execution_result: { error: { code: 'harness_timeout' } } })
    );
    await expect(first).resolves.toMatchObject({
      status: 'failed',
      executionErrorCode: 'harness_timeout',
      errors: ['harness_timeout'],
    });
    expect(h.runHostCommand.mock.calls.filter(([args]) => args[0] === 'execute')).toHaveLength(1);
  });

  it('hands off a fresh draft and links it only to the target window', async () => {
    const h = setup();
    await start(h);
    h.runHostCommand.mockImplementationOnce(async () =>
      hostView({ status: 'confirmed', confirmation_id: 'source-confirmation' })
    );
    h.runHostCommand.mockImplementationOnce(async () =>
      hostView({ owner: 'newcc-window-2', operation_id: 'target-operation' })
    );
    await expect(h.service.handoffOperation(1, 'operation-1', 2)).resolves.toMatchObject({
      operationId: 'target-operation',
      status: 'awaiting_confirmation',
    });
    const [args, request] = h.runHostCommand.mock.lastCall as unknown as [
      string[],
      { stdinJson: { owner: string; workspace: string; session_id: string } },
    ];
    expect(args).toEqual([
      'handoff',
      'operation-1',
      '--source-owner',
      'newcc-window-1',
      '--target-context',
      '-',
      '--db',
      '/managed/rpe.sqlite3',
    ]);
    expect(request.stdinJson).toEqual({
      owner: 'newcc-window-2',
      workspace: '/workspace',
      session_id: expect.any(String),
    });
    expect(request.stdinJson.session_id).not.toBe('session-1');
    expect(await h.service.listTasks(1)).toMatchObject([{ operationId: 'operation-1' }]);
    expect(await h.service.listTasks(2)).toMatchObject([
      {
        operationId: 'target-operation',
        confirmationId: null,
        sessionId: request.stdinJson.session_id,
      },
    ]);
  });

  it('rejects self handoff and prevents cross-owner handoff', async () => {
    const h = setup();
    await start(h);
    await expect(h.service.handoffOperation(1, 'operation-1', 1)).rejects.toThrow(/different/i);
    await expect(h.service.handoffOperation(2, 'operation-1', 3)).resolves.toMatchObject({
      status: 'forbidden',
      operationId: null,
    });
    expect(h.runHostCommand.mock.calls.map(([args]) => args[0])).not.toContain('handoff');
  });

  it.each([
    ['xlsx.inspect', 'spreadsheet'],
    ['tabular.deduplicate', 'tabular'],
    ['tabular.filter', 'tabular'],
    ['env.patch', 'env'],
    ['sqlite.query_export', 'sqlite'],
    ['json.normalize', 'json'],
    ['json.patch', 'json'],
    ['vendor.rewrite', 'contract'],
  ])(
    'classifies sparse host outcomes for %s and forwards the predecessor on argv',
    async (capability, category) => {
      const onVerification = vi.fn(async () => {});
      const runHostCommand = vi.fn(async () => ({ status: 'needs_context' }));
      const service = createRpeWorkflowService({
        runner: { runHostCommand },
        bundledOriaCoreVersion: 'test',
        dbPath: '/managed/rpe.sqlite3',
        onVerification,
      });
      const draft = {
        capability,
        execution: { output_path: 'output' },
        constraints: [],
        requirements: [],
        unresolved: [],
      };
      const request = { ...input, fromOperationId: 'prior-op', draft };
      await service.startTask(1, request);
      expect(runHostCommand).toHaveBeenCalledWith(
        expect.arrayContaining(['--from-operation', 'prior-op']),
        { stdinJson: { raw: input.raw, draft } }
      );
      expect(onVerification).toHaveBeenCalledWith(
        expect.objectContaining({ toolCategory: category })
      );
      await expect(service.startTask(1, { ...request, fromOperationId: '--help' })).rejects.toThrow(
        /predecessor/i
      );
      expect(runHostCommand).toHaveBeenCalledTimes(1);
    }
  );

  function durableHarness(
    statePath: string,
    resolveOwnerIdentity?: (ownerId: number) => string,
    isOwnerAlive?: (ownerId: number) => boolean
  ) {
    const host = new Map<string, Record<string, unknown>>();
    const runHostCommand = vi.fn(async (args: readonly string[]) => {
      if (args[0] === 'capabilities') return capabilities;
      const owner = args[args.indexOf('--owner') + 1];
      if (args[0] === 'start') {
        const operationId = `durable-${host.size + 1}`;
        const value = hostView({ operation_id: operationId, owner });
        host.set(operationId, value);
        return value;
      }
      const value = host.get(args[1]!);
      return value?.owner === owner ? value : { status: 'forbidden' };
    });
    const create = (defaultEnabled?: boolean) =>
      createRpeWorkflowService({
        runner: { runHostCommand },
        bundledOriaCoreVersion: 'test',
        dbPath: join(statePath, '..', 'host.sqlite'),
        statePath,
        resolveOwnerIdentity,
        isOwnerAlive,
        defaultEnabled,
      });
    return { create, host, runHostCommand };
  }

  it('restores opt-in and thin parent links under a new window ID and hydrates Host facts', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-linkage-'));
    tempDirs.push(directory);
    const statePath = join(directory, 'state.json');
    const h = durableHarness(statePath);
    const first = h.create();
    await first.setEnabled(1, true);
    const started = await first.startTask(1, input);
    const originalLink = (await first.listTasks(1))[0]!;
    first.dispose();
    h.host.set(
      started.operationId!,
      hostView({
        operation_id: started.operationId,
        owner: h.host.get(started.operationId!)!.owner,
        status: 'confirmed',
        confirmation_id: 'host-confirmation',
        generation: 2,
      })
    );
    const second = h.create();
    expect(await second.getStatus(81)).toMatchObject({ enabled: true });
    expect(await second.listTasks(81)).toEqual([
      expect.objectContaining({
        operationId: started.operationId,
        jobId: started.jobId,
        sessionId: input.sessionId,
        workspace: input.workspace,
        ownerId: 81,
        createdAt: originalLink.createdAt,
        status: 'unknown',
        digest: null,
        confirmationId: null,
      }),
    ]);
    expect(await second.showTask(81, { operationId: started.operationId! })).toMatchObject({
      jobId: started.jobId,
      status: 'confirmed',
      confirmationId: 'host-confirmation',
      generation: 2,
    });
    expect(await second.getStatus(82)).toMatchObject({ enabled: true });
    expect(await second.listTasks(82)).toEqual([]);
    expect(await second.showTask(82, { operationId: started.operationId! })).toMatchObject({
      status: 'forbidden',
      jobId: null,
      operationId: null,
      requirements: [],
    });
    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(saved.version).toBe(1);
    expect(Object.keys(saved.links[0]).sort()).toEqual([
      'createdAt',
      'jobId',
      'operationId',
      'ownerKey',
      'sessionId',
      'workspace',
    ]);
    expect(readdirSync(directory)).toEqual(['state.json']);
    second.dispose();
  });

  it('restores separate owner profiles exclusively to concurrent windows', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-owners-'));
    tempDirs.push(directory);
    const h = durableHarness(join(directory, 'state.json'));
    const first = h.create();
    await first.setEnabled(1, true);
    const a = await first.startTask(1, input);
    await first.setEnabled(2, true);
    const b = await first.startTask(2, { ...input, sessionId: 'session-2' });
    first.dispose();
    const second = h.create();
    expect((await second.listTasks(20)).map((row) => row.operationId)).toEqual([a.operationId]);
    expect((await second.listTasks(10)).map((row) => row.operationId)).toEqual([b.operationId]);
    expect(await second.showTask(20, { operationId: b.operationId! })).toMatchObject({
      status: 'forbidden',
    });
    await second.setEnabled(20, false);
    expect((await second.getStatus(10)).enabled).toBe(true);
    second.dispose();
    const third = h.create();
    expect((await third.getStatus(30)).enabled).toBe(false);
    expect(await third.showTask(30, { operationId: a.operationId! })).toMatchObject({
      jobId: a.jobId,
    });
    third.dispose();
  });

  it('restores trusted window identities regardless of reopening order and rejects duplicate live claims', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-stable-owners-'));
    tempDirs.push(directory);
    const identities = new Map([
      [1, 'main'],
      [2, 'thread:session-2'],
      [20, 'thread:session-2'],
      [10, 'main'],
      [30, 'main'],
    ]);
    const h = durableHarness(join(directory, 'state.json'), (id) => identities.get(id)!);
    const first = h.create();
    await first.setEnabled(1, true);
    const a = await first.startTask(1, input);
    await first.setEnabled(2, true);
    const b = await first.startTask(2, { ...input, sessionId: 'session-2' });
    first.dispose();
    const second = h.create();
    expect((await second.listTasks(20)).map((row) => row.operationId)).toEqual([b.operationId]);
    expect((await second.listTasks(10)).map((row) => row.operationId)).toEqual([a.operationId]);
    await expect(second.listTasks(30)).rejects.toThrow(/bound|owner/i);
    second.dispose();
  });

  it.each([
    ['{broken', undefined],
    ['{broken', true],
    [JSON.stringify({ version: 999, owners: [], links: [] }), undefined],
    [
      JSON.stringify({
        version: 1,
        owners: [{ key: 'forged', enabled: true }],
        links: [{ operationId: 'unvalidated-host-state' }],
      }),
      true,
    ],
  ] as const)(
    'fails closed for corrupt or unsupported state: %s (default %s)',
    async (contents, defaultEnabled) => {
      const directory = mkdtempSync(join(tmpdir(), 'rpe-corrupt-'));
      tempDirs.push(directory);
      const statePath = join(directory, 'state.json');
      writeFileSync(statePath, contents);
      const h = durableHarness(statePath);
      const service = h.create(defaultEnabled);
      expect(await service.getStatus(4)).toMatchObject({
        enabled: false,
        reason: expect.stringMatching(/state|recover/i),
      });
      expect(await service.listTasks(4)).toEqual([]);
      await expect(service.startTask(4, input)).rejects.toThrow(/disabled/i);
      expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'start')).toBe(false);
      expect(readFileSync(statePath, 'utf8')).toBe(contents);
      await service.setEnabled(4, true);
      expect((await service.startTask(4, input)).operationId).toBeTruthy();
      service.dispose();
    }
  );

  it('does not enable or launch a Host request when the atomic state write fails', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-write-failure-'));
    tempDirs.push(directory);
    const h = durableHarness(directory); // rename cannot replace a directory with a file
    const service = h.create();
    await expect(service.setEnabled(1, true)).rejects.toThrow();
    expect((await service.getStatus(1)).enabled).toBe(false);
    await expect(service.startTask(1, input)).rejects.toThrow(/disabled/i);
    expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'start')).toBe(false);
    service.dispose();
  });

  it('rebinds a trusted identity within the process only after its previous window is destroyed', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-rebind-owner-'));
    tempDirs.push(directory);
    let previousAlive = true;
    const h = durableHarness(
      join(directory, 'state.json'),
      () => 'main',
      (id) => id === 1 && previousAlive
    );
    const service = h.create();
    await service.setEnabled(1, true);
    const original = await service.startTask(1, input);
    await expect(service.getStatus(2)).rejects.toThrow(/already bound/i);
    previousAlive = false;
    expect((await service.getStatus(2)).enabled).toBe(true);
    expect((await service.listTasks(2))[0]).toMatchObject({ jobId: original.jobId, ownerId: 2 });
    expect(await service.showTask(2, { operationId: original.operationId! })).toMatchObject({
      jobId: original.jobId,
      status: 'awaiting_confirmation',
    });
    service.dispose();
  });

  it.each([
    'duplicate-owner',
    'duplicate-identity',
    'dangling-owner',
    'duplicate-operation',
    'duplicate-job',
    'cached-host-facts',
  ])('rejects the complete parent index for %s corruption', async (fault) => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-invalid-index-'));
    tempDirs.push(directory);
    const key = '11111111-1111-4111-8111-111111111111';
    const otherKey = '22222222-2222-4222-8222-222222222222';
    const owner = { key, identity: 'main', enabled: true };
    const link = {
      ownerKey: key,
      jobId: 'job',
      operationId: 'operation',
      sessionId: 'session',
      workspace: '/work',
      createdAt: '2026-11-27T00:00:00.000Z',
    };
    const state = { version: 1, owners: [owner], links: [link] };
    if (fault === 'duplicate-owner') state.owners.push(owner);
    if (fault === 'duplicate-identity') state.owners.push({ ...owner, key: otherKey });
    if (fault === 'dangling-owner') state.links[0]!.ownerKey = otherKey;
    if (fault === 'duplicate-operation') state.links.push({ ...link, jobId: 'other-job' });
    if (fault === 'duplicate-job') state.links.push({ ...link, operationId: 'other-operation' });
    if (fault === 'cached-host-facts')
      Object.assign(state.links[0]!, { status: 'confirmed', confirmationId: 'forged' });
    const statePath = join(directory, 'state.json');
    writeFileSync(statePath, JSON.stringify(state));
    const service = durableHarness(statePath).create();
    expect((await service.getStatus(1)).enabled).toBe(false);
    expect(await service.listTasks(1)).toEqual([]);
    service.dispose();
  });

  it('retains the operation as unknown when linkage persistence fails after Host acceptance', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-link-write-failure-'));
    tempDirs.push(directory);
    const statePath = join(directory, 'state.json');
    const h = durableHarness(statePath);
    const service = h.create();
    await service.setEnabled(1, true);
    rmSync(statePath);
    mkdirSync(statePath);
    const result = await service.startTask(1, input);
    expect(result).toMatchObject({
      status: 'unknown',
      operationId: 'durable-1',
      errors: [expect.stringContaining('could not be persisted')],
    });
    expect((await service.listTasks(1))[0]).toMatchObject({
      operationId: 'durable-1',
      status: 'unknown',
    });
    expect((await service.showTask(1, { operationId: 'durable-1' })).status).toBe(
      'awaiting_confirmation'
    );
    expect(h.runHostCommand.mock.calls.filter(([args]) => args[0] === 'start')).toHaveLength(1);
    expect(readdirSync(directory)).toEqual(['state.json']);
    service.dispose();
  });

  it('defaults enabled, maps host capabilities, and gates only new starts per window', async () => {
    const h = setup();
    expect(await h.service.getStatus(1)).toMatchObject({
      enabled: true,
      available: true,
      bundledOriaCoreVersion: '2026.11',
      rpeHostVersion: '1.18.0',
      capabilities: {
        schemaVersion: 'rpe.host/v1',
        automaticExecution: false,
        trustedConfirmationRequired: true,
      },
    });
    await h.service.startTask(1, input);
    await h.service.setEnabled(1, false);
    await expect(h.service.startTask(1, input)).rejects.toThrow(/disabled/i);
    expect((await h.service.getStatus(2)).enabled).toBe(true);
    expect(await h.service.listTasks(1)).toHaveLength(1);
    expect((await h.service.showTask(1, { operationId: 'operation-1' })).status).toBe(
      'awaiting_confirmation'
    );
    expect(h.runHostCommand.mock.calls[0]?.[0]).toEqual(['capabilities']);
  });

  it('allows a fresh ephemeral owner to start without a prior status request', async () => {
    const h = setup();
    expect((await h.service.startTask(1, input)).status).toBe('awaiting_confirmation');
    expect(h.runHostCommand.mock.calls.map(([args]) => args[0])).toEqual(['start']);
  });

  it('defaults fresh durable owners enabled and creates no task until an explicit start', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-default-enabled-'));
    tempDirs.push(directory);
    const h = durableHarness(join(directory, 'state.json'));
    const service = h.create();
    expect((await service.getStatus(1)).enabled).toBe(true);
    expect(await service.listTasks(1)).toEqual([]);
    expect(h.runHostCommand.mock.calls.map(([args]) => args[0])).toEqual(['capabilities']);
    expect((await service.startTask(1, input)).status).toBe('awaiting_confirmation');
    expect((await service.getStatus(2)).enabled).toBe(true);
    service.dispose();
  });

  it.each(['ephemeral', 'durable'] as const)(
    'honors defaultEnabled false for %s owners',
    async (mode) => {
      const directory = mkdtempSync(join(tmpdir(), 'rpe-default-disabled-'));
      tempDirs.push(directory);
      const service =
        mode === 'durable'
          ? durableHarness(join(directory, 'state.json')).create(false)
          : setup(false).service;
      expect(await service.listTasks(1)).toEqual([]);
      expect((await service.getStatus(1)).enabled).toBe(false);
      await expect(service.startTask(1, input)).rejects.toThrow(/disabled/i);
      expect((await service.setEnabled(1, true)).enabled).toBe(true);
      expect((await service.startTask(1, input)).status).toBe('awaiting_confirmation');
      service.dispose();
    }
  );

  it.each([
    ['ephemeral', false],
    ['ephemeral', true],
    ['durable', false],
    ['durable', true],
  ] as const)(
    'keeps explicit %s disable sticky after prior status=%s',
    async (mode, priorStatus) => {
      const directory = mkdtempSync(join(tmpdir(), 'rpe-sticky-disabled-'));
      tempDirs.push(directory);
      const service =
        mode === 'durable'
          ? durableHarness(join(directory, 'state.json')).create()
          : setup().service;
      if (priorStatus) await service.getStatus(1);
      expect((await service.setEnabled(1, false)).enabled).toBe(false);
      expect(await service.listTasks(1)).toEqual([]);
      await expect(service.startTask(1, input)).rejects.toThrow(/disabled/i);
      expect((await service.getStatus(1)).enabled).toBe(false);
      service.dispose();
    }
  );

  it('retains persisted settings across restart regardless of the new default', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rpe-default-precedence-'));
    tempDirs.push(directory);
    const h = durableHarness(join(directory, 'state.json'), (id) =>
      id === 1 || id === 10 ? 'disabled' : 'enabled'
    );
    const first = h.create();
    await first.setEnabled(1, false);
    await first.setEnabled(2, true);
    first.dispose();
    const second = h.create(false);
    expect((await second.getStatus(20)).enabled).toBe(true);
    second.dispose();
    const third = h.create(true);
    expect((await third.getStatus(10)).enabled).toBe(false);
    await expect(third.startTask(10, input)).rejects.toThrow(/disabled/i);
    third.dispose();
  });

  it.each(['seatbelt', null])(
    'maps typed optional Host capabilities with sandbox backend %s',
    async (sandboxBackend) => {
      const h = setup();
      const contracts = ['rpe.host/stdio-v1'];
      h.runHostCommand.mockResolvedValue({
        ...capabilities,
        contracts,
        sandbox_backend: sandboxBackend,
        mcp_stdio: true,
      });
      const status = await h.service.getStatus(1);
      expect(status).toMatchObject({
        available: true,
        capabilities: { contracts: ['rpe.host/stdio-v1'], sandboxBackend, mcpStdio: true },
      });
      contracts.push('mutated');
      expect(status.capabilities?.contracts).toEqual(['rpe.host/stdio-v1']);
    }
  );

  it('keeps older Host capabilities usable with absent optional fields', async () => {
    const status = await setup().service.getStatus(1);
    expect(status.available).toBe(true);
    expect(status.capabilities).not.toHaveProperty('contracts');
    expect(status.capabilities).not.toHaveProperty('sandboxBackend');
    expect(status.capabilities).not.toHaveProperty('mcpStdio');
  });

  it.each([
    { contracts: 'stdio', sandbox_backend: {}, mcp_stdio: 'true' },
    { contracts: ['valid', 42], sandbox_backend: false, mcp_stdio: null },
    { contracts: null, sandbox_backend: 42, mcp_stdio: 1 },
  ])('ignores malformed optional capability fields: %j', async (optional) => {
    const h = setup();
    h.runHostCommand.mockResolvedValue({ ...capabilities, ...optional });
    const status = await h.service.getStatus(1);
    expect(status.available).toBe(true);
    expect(status.capabilities).not.toHaveProperty('contracts');
    expect(status.capabilities).not.toHaveProperty('sandboxBackend');
    expect(status.capabilities).not.toHaveProperty('mcpStdio');
  });

  it('maps valid empty or false optional capabilities', async () => {
    const h = setup();
    h.runHostCommand.mockResolvedValue({
      ...capabilities,
      contracts: [],
      sandbox_backend: null,
      mcp_stdio: false,
    });
    expect(await h.service.getStatus(1)).toMatchObject({
      available: true,
      capabilities: { contracts: [], sandboxBackend: null, mcpStdio: false },
    });
  });

  it.each([
    { schema_version: null },
    { schema_version: 'other/v1' },
    { methods: ['start', 'show', 'confirm', 'cancel', 'reconcile'] },
    { automatic_confirmation: true },
    { automatic_execution: true },
    { trusted_confirmation_required: false },
    { version: null },
    { methods: ['start'] },
    { automatic_confirmation: 'false' },
    { automatic_execution: null },
    { trusted_confirmation_required: 1 },
  ])('still rejects invalid required capabilities: %j', async (invalid) => {
    const h = setup();
    h.runHostCommand.mockResolvedValue({
      ...capabilities,
      contracts: ['rpe.host/stdio-v1'],
      ...invalid,
    });
    expect(await h.service.getStatus(1)).toMatchObject({
      available: false,
      capabilities: null,
      reason: expect.stringContaining('invalid capabilities'),
    });
  });

  it('reports unavailable hosts cleanly without changing enablement', async () => {
    const h = setup();
    h.runHostCommand.mockRejectedValue(new Error('host unavailable'));
    expect(await h.service.setEnabled(1, true)).toMatchObject({
      enabled: true,
      available: false,
      capabilities: null,
      rpeHostVersion: null,
      reason: expect.stringContaining('host unavailable'),
    });
  });

  it('passes trusted context separately and stores only owned parent references', async () => {
    const h = setup();
    const view = await start(h);
    expect(view.jobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.runHostCommand).toHaveBeenLastCalledWith(
      [
        'start',
        '--request',
        '-',
        '--owner',
        'newcc-window-1',
        '--session-id',
        'session-1',
        '--workspace',
        '/workspace',
        '--db',
        '/managed/rpe.sqlite3',
      ],
      { stdinJson: { raw: 'Inspect rows' } }
    );
    const links = await h.service.listTasks(1);
    expect(links[0]).toMatchObject({
      jobId: view.jobId,
      ownerId: 1,
      operationId: 'operation-1',
      sessionId: 'session-1',
      workspace: '/workspace',
      status: 'awaiting_confirmation',
    });
    expect(links[0]).not.toHaveProperty('draft');
    links[0]!.status = 'failed';
    expect((await h.service.listTasks(1))[0]?.status).toBe('awaiting_confirmation');
    expect(await h.service.listTasks(2)).toEqual([]);
  });

  it('does not merge another owner linkage or data into forbidden responses', async () => {
    const h = setup();
    await start(h);
    h.setHost({
      status: 'forbidden',
      operation_id: 'operation-1',
      digest: 'private',
      proposal: { summary: 'private' },
    });
    const view = await h.service.showTask(2, { operationId: 'operation-1' });
    expect(h.runHostCommand).toHaveBeenLastCalledWith([
      'show',
      'operation-1',
      '--owner',
      'newcc-window-2',
      '--db',
      '/managed/rpe.sqlite3',
    ]);
    expect(view).toMatchObject({
      status: 'forbidden',
      jobId: null,
      operationId: null,
      digest: null,
      summary: null,
      draft: null,
      requirements: [],
    });
    expect(await h.service.listTasks(2)).toEqual([]);
    expect((await h.service.listTasks(1))[0]?.status).toBe('awaiting_confirmation');
  });

  it('rejects a cross-window read even if the Host omits owner and operation ID in its response', async () => {
    const h = setup();
    await start(h);
    h.setHost({
      status: 'awaiting_confirmation',
      digest: 'private-digest',
      proposal: { summary: 'private' },
    });
    expect(await h.service.showTask(2, { operationId: 'operation-1' })).toMatchObject({
      status: 'forbidden',
      operationId: null,
      jobId: null,
      digest: null,
      summary: null,
    });
  });

  it('projects selected Host facts without treating review as business validation', async () => {
    const h = setup();
    h.setHost(hostView({ secret: 'do not expose', businessRulesChecked: true }));
    const view = await start(h);
    expect(view).toMatchObject({
      requirements: [requirement],
      provenance: { '/execution/mode': ['raw'] },
      summary: 'Review rows',
      businessRulesChecked: false,
      runtimeVersions: { bundledOriaCoreVersion: '2026.11', rpeHostVersion: '1.18.0' },
    });
    expect(view).not.toHaveProperty('secret');
    expect(view).not.toHaveProperty('host_context');
  });

  it.each([
    ['needs_context', [], 'missing'],
    ['needs_context', ['input/output path conflict'], 'conflict'],
    ['rejected', [], 'failed'],
    ['unsupported', [], 'unsupported'],
    ['received', [], 'running'],
    ['unrecognized', [], 'unknown'],
  ])('maps Host state %s with errors %j to %s', async (status, errors, expected) => {
    const h = setup();
    h.setHost(hostView({ status, proposal: { errors } }));
    expect((await start(h)).status).toBe(expected);
  });

  it('re-reads authority and retains review facts when confirming a sparse receipt', async () => {
    const h = setup();
    await start(h);
    h.runHostCommand.mockImplementation(async (args) =>
      args[0] === 'confirm'
        ? {
            status: 'confirmed',
            operation_id: 'operation-1',
            owner: 'newcc-window-1',
            generation: 2,
            digest: 'digest-1',
            confirmation_id: 'confirmation-1',
          }
        : hostView()
    );
    const result = await h.service.confirmTask(1, {
      operationId: 'operation-1',
      digest: 'digest-1',
      generation: 1,
    });
    expect(h.runHostCommand.mock.calls.slice(-2).map(([args]) => args[0])).toEqual([
      'show',
      'confirm',
    ]);
    expect(h.runHostCommand).toHaveBeenLastCalledWith([
      'confirm',
      'operation-1',
      '--digest',
      'digest-1',
      '--generation',
      '1',
      '--owner',
      'newcc-window-1',
      '--actor',
      'newcc-user',
      '--trusted-action',
      '--db',
      '/managed/rpe.sqlite3',
    ]);
    expect(result).toMatchObject({
      status: 'confirmed',
      confirmationId: 'confirmation-1',
      generation: 2,
      requirements: [requirement],
      summary: 'Review rows',
    });
    expect(result.runId).toBeNull();
    expect((await h.service.listTasks(1))[0]).toMatchObject({ status: 'confirmed', generation: 2 });
  });

  it.each([
    { digest: 'changed', generation: 1 },
    { digest: 'digest-1', generation: 2 },
  ])('rejects a stale displayed digest/generation %j before calling confirm', async (fresh) => {
    const h = setup();
    await start(h);
    h.setHost(hostView(fresh));
    expect(
      (
        await h.service.confirmTask(1, {
          operationId: 'operation-1',
          digest: 'digest-1',
          generation: 1,
        })
      ).status
    ).toBe('stale');
    expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'confirm')).toBe(false);
    expect((await h.service.listTasks(1))[0]?.generation).toBe(fresh.generation);
  });

  it.each([
    'needs_context',
    'missing',
    'conflict',
    'unsupported',
    'running',
    'succeeded',
    'failed',
    'unknown',
    'interrupted',
  ])('refuses authoritative nonconfirmable state %s', async (status) => {
    const h = setup();
    await start(h);
    h.setHost(hostView({ status }));
    const result = await h.service.confirmTask(1, {
      operationId: 'operation-1',
      digest: 'digest-1',
      generation: 1,
    });
    expect(result.status).not.toBe('confirmed');
    expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'confirm')).toBe(false);
  });

  it.each(['cancelled', 'confirmed'])(
    'marks a confirmation of an already %s task stale',
    async (status) => {
      const h = setup();
      await start(h);
      h.setHost(hostView({ status }));
      expect(
        (
          await h.service.confirmTask(1, {
            operationId: 'operation-1',
            digest: 'digest-1',
            generation: 1,
          })
        ).status
      ).toBe('stale');
      expect((await h.service.listTasks(1))[0]?.status).toBe(status);
    }
  );

  it('does not call confirm after forbidden authority', async () => {
    const h = setup();
    await start(h);
    h.setHost({ status: 'forbidden' });
    expect(
      await h.service.confirmTask(2, {
        operationId: 'operation-1',
        digest: 'digest-1',
        generation: 1,
      })
    ).toMatchObject({ status: 'forbidden', jobId: null, requirements: [] });
    expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'confirm')).toBe(false);
  });

  it('rejects simultaneous confirmation clicks across windows without any additional Host call', async () => {
    const h = setup();
    await start(h);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let confirmed = false;
    h.runHostCommand.mockImplementation(async (args) => {
      const owner = args[args.indexOf('--owner') + 1];
      if (owner !== 'newcc-window-1') return { status: 'forbidden' };
      if (args[0] === 'confirm') {
        await gate;
        confirmed = true;
        return {
          status: 'confirmed',
          operation_id: 'operation-1',
          generation: 2,
          confirmation_id: 'confirmation-1',
        };
      }
      return hostView(
        confirmed ? { status: 'confirmed', generation: 2, confirmation_id: 'confirmation-1' } : {}
      );
    });
    const first = h.service.confirmTask(1, {
      operationId: 'operation-1',
      digest: 'digest-1',
      generation: 1,
    });
    const duplicate = expect(
      h.service.confirmTask(1, {
        operationId: 'operation-1',
        digest: 'digest-1',
        generation: 1,
      })
    ).rejects.toThrow(/already in progress/i);
    const otherOwner = expect(
      h.service.confirmTask(2, {
        operationId: 'operation-1',
        digest: 'digest-1',
        generation: 1,
      })
    ).rejects.toThrow(/already in progress/i);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    expect((await first).status).toBe('confirmed');
    await Promise.all([duplicate, otherOwner]);
    expect(h.runHostCommand.mock.calls.filter(([args]) => args[0] === 'show')).toHaveLength(1);
    expect(h.runHostCommand.mock.calls.filter(([args]) => args[0] === 'confirm')).toHaveLength(1);
  });

  it('keeps an authoritative show transport failure unknown and never confirms', async () => {
    const h = setup();
    await start(h);
    h.runHostCommand.mockRejectedValueOnce(new Error('show timed out'));
    expect(
      await h.service.confirmTask(1, {
        operationId: 'operation-1',
        digest: 'digest-1',
        generation: 1,
      })
    ).toMatchObject({ status: 'unknown', errors: ['show timed out'] });
    expect(h.runHostCommand.mock.calls.some(([args]) => args[0] === 'confirm')).toBe(false);
  });

  it.each(['cancelled', 'too_late', 'stale', 'forbidden', 'succeeded', 'interrupted'])(
    'preserves Host cancel result %s',
    async (status) => {
      const h = setup();
      await start(h);
      h.setHost(status === 'forbidden' ? { status } : hostView({ status, generation: 2 }));
      const result = await h.service.cancelTask(1, {
        operationId: 'operation-1',
        expectedGeneration: 1,
        reason: 'user requested',
      });
      expect(result.status).toBe(status);
      expect(h.runHostCommand).toHaveBeenLastCalledWith([
        'cancel',
        'operation-1',
        '--generation',
        '1',
        '--owner',
        'newcc-window-1',
        '--reason',
        'user requested',
        '--db',
        '/managed/rpe.sqlite3',
      ]);
    }
  );

  it('reports unknown after a cancel timeout and allows inspection while disabled', async () => {
    const h = setup();
    await start(h);
    await h.service.setEnabled(1, false);
    h.runHostCommand.mockRejectedValueOnce(new Error('host command timed out'));
    expect(
      await h.service.cancelTask(1, { operationId: 'operation-1', expectedGeneration: 1 })
    ).toMatchObject({ status: 'unknown', errors: [expect.stringContaining('timed out')] });
    expect((await h.service.listTasks(1))[0]?.status).toBe('unknown');
  });

  it.each(['interrupted', 'unknown'])(
    'projects reconcile metadata for %s without issuing execution or retry',
    async (status) => {
      const h = setup();
      await start(h);
      h.setHost(
        hostView({
          status,
          terminal: status === 'interrupted',
          terminal_state: status === 'interrupted' ? 'interrupted' : null,
          cleanup_state: 'unknown',
          allowed_recovery_actions: ['recover_run'],
          run_id: 'run-1',
        })
      );
      const result = await h.service.reconcileTask(1, { operationId: 'operation-1' });
      expect(result).toMatchObject({
        status,
        terminal: status === 'interrupted',
        terminalState: status === 'interrupted' ? 'interrupted' : null,
        cleanupState: 'unknown',
        allowedRecoveryActions: ['recover_run'],
        runId: 'run-1',
      });
      expect(h.runHostCommand.mock.calls.map(([args]) => args[0])).toEqual([
        'capabilities',
        'start',
        'reconcile',
      ]);
    }
  );
});

const scopeRequests = [
  'preview input.json',
  'format input.json as output.json',
  '[RPE] pretty input.json output.json',
  '[RPE] preview input.json',
];

it.each(
  scopeRequests.flatMap((text) => [
    { text, host: { version: '2.4.2' } },
    { text, host: { version: '2.5.0', scoped_json_v1: false } },
    { text, host: { version: '2.5.0', scoped_json_v1: 'true' } },
    { text, host: { version: '2.5.0', scoped_json_v1: true } },
  ])
)(
  'requires explicit scope support and isolates the following ordinary turn: $text $host',
  async ({ text, host }) => {
    const runHostCommand = vi.fn().mockResolvedValue({ ...capabilities, ...host });
    const buildMcpConfig = vi.fn(
      async ({ dbPath, owner, sessionId, workspaceRoot }: RpeMcpServerOptions) => ({
        command: 'python3',
        key: { sourceKind: 'connector' as const, sourceId: 'oria-rpe-harness' },
        displayName: 'RPE',
        trustedBuiltin: true as const,
        env: {},
        args: [
          '-I',
          '-B',
          '-X',
          'utf8',
          '-m',
          'rpe_harness',
          'mcp',
          '--db',
          dbPath,
          '--owner',
          owner,
          '--session-id',
          sessionId,
          '--workspace',
          workspaceRoot,
        ],
      })
    );
    const service = createRpeWorkflowService({
      runner: { runHostCommand },
      dbPath: '/managed/rpe.sqlite',
      bundledOriaCoreVersion: 'test',
      buildMcpConfig,
    });
    const workspace = realpathSync(tmpdir());
    try {
      const scoped = await service.getMcpServerConfig(1, 's', workspace, {
        profile: 'default',
        text,
      });
      const supported = 'scoped_json_v1' in host && host.scoped_json_v1 === true;
      if (supported) {
        const args = scoped?.args ?? [];
        expect(args.filter((item) => item === '--proposal-scope')).toHaveLength(1);
        const scope = args[args.indexOf('--proposal-scope') + 1];
        if (text.startsWith('preview')) expect(scope).toMatch(/^read-[a-f0-9]{64}$/);
        else if (text.startsWith('format')) expect(scope).toMatch(/^copy-[a-f0-9]{64}$/);
        else if (text.startsWith('[RPE] pretty')) expect(scope).toMatch(/^[a-f0-9]{64}$/);
        else expect(scope).toBe('preview');
        expect(args.slice(-2)).toEqual(['--workspace', workspace]);
      } else {
        expect(scoped).toBeNull();
        expect(buildMcpConfig).not.toHaveBeenCalled();
      }
      const ordinary = await service.getMcpServerConfig(1, 's', workspace, {
        profile: 'default',
        text: 'hello',
      });
      expect(ordinary?.args).toBeDefined();
      expect(ordinary?.args).not.toContain('--proposal-scope');
      expect(buildMcpConfig).toHaveBeenCalledTimes(supported ? 2 : 1);
    } finally {
      service.dispose();
    }
  }
);

it('lets a prompt proceed while a cold capability probe finishes for the next turn', async () => {
  vi.useFakeTimers();
  const probe = Promise.withResolvers<typeof capabilities>();
  const runHostCommand = vi.fn(() => probe.promise);
  const buildMcpConfig = vi.fn(async (options) => options);
  const service = createRpeWorkflowService({
    runner: { runHostCommand },
    dbPath: '/managed/rpe.sqlite',
    bundledOriaCoreVersion: 'test',
    buildMcpConfig,
  });
  try {
    const first = service.getMcpServerConfig(1, 'first', realpathSync(tmpdir()));
    await vi.advanceTimersByTimeAsync(2500);
    await expect(first).resolves.toBeNull();
    expect(buildMcpConfig).not.toHaveBeenCalled();
    probe.resolve(capabilities);
    await expect(
      service.getMcpServerConfig(1, 'second', realpathSync(tmpdir()))
    ).resolves.toMatchObject({
      sessionId: 'second',
    });
    expect(runHostCommand).toHaveBeenCalledTimes(1);
  } finally {
    probe.resolve(capabilities);
    service.dispose();
    vi.useRealTimers();
  }
});

it('shares only bounded per-owner capability probes and retries after negative expiry', async () => {
  const runHostCommand = vi.fn().mockResolvedValue(capabilities);
  const buildMcpConfig = vi.fn(async (options) => options);
  const service = createRpeWorkflowService({
    runner: { runHostCommand },
    dbPath: '/managed/rpe.sqlite',
    bundledOriaCoreVersion: 'test',
    buildMcpConfig,
  });
  const workspace = realpathSync(tmpdir());
  const config = (id: number, session: string) =>
    service.getMcpServerConfig(id, session, workspace);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const [a, b] = await Promise.all([config(1, 'a'), config(1, 'b')]);
    expect(a).toMatchObject({ owner: 'newcc-window-1', sessionId: 'a' });
    expect(b).toMatchObject({ owner: 'newcc-window-1', sessionId: 'b' });
    await config(1, 'c');
    expect(runHostCommand).toHaveBeenCalledTimes(1);
    expect(runHostCommand).toHaveBeenNthCalledWith(1, ['capabilities'], { timeoutMs: 60_000 });
    runHostCommand.mockRejectedValueOnce(new Error('offline'));
    expect(await config(2, 'd')).toBeNull();
    expect(runHostCommand).toHaveBeenNthCalledWith(2, ['capabilities'], { timeoutMs: 2500 });
    expect(await config(2, 'e')).toBeNull();
    expect(runHostCommand).toHaveBeenCalledTimes(2);
    now.mockReturnValue(6500);
    expect(await config(2, 'f')).toMatchObject({ owner: 'newcc-window-2', sessionId: 'f' });
    now.mockReturnValue(62000);
    await config(1, 'g');
    expect(runHostCommand).toHaveBeenCalledTimes(4);
    await service.setEnabled(1, false);
    expect(await config(1, 'h')).toBeNull();
    expect(buildMcpConfig).toHaveBeenCalledTimes(5);
  } finally {
    now.mockRestore();
    service.dispose();
  }
});

const sourceRoot = process.env.RPE_HARNESS_SRC || resolve(process.cwd(), '../rpe-harness/src');
const pythonPath =
  process.env.NEW_CC_RPE_PYTHON ??
  resolve(
    sourceRoot,
    '../.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
  );
const havePython = existsSync(pythonPath);
const tempDirs: string[] = [];
afterEach(() => {
  for (const path of tempDirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe.skipIf(!existsSync(sourceRoot) || !havePython)('real RPE Host CLI smoke', () => {
  it('reports unavailable before adoption when a source-only interpreter lacks worker dependencies', async () => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'oria-rpe-incomplete-')));
    tempDirs.push(directory);
    const prefix = join(directory, 'incomplete');
    const isolated = spawnSync(pythonPath, ['-I', '-B', '-m', 'venv', '--without-pip', prefix], {
      encoding: 'utf8',
    });
    expect(isolated.status, isolated.stderr).toBe(0);
    const executable = join(
      prefix,
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    );
    const probe = spawnSync(
      executable,
      [
        '-I',
        '-B',
        '-c',
        'import sysconfig, pathlib, sys; (pathlib.Path(sysconfig.get_path("purelib")) / "test-rpe-source.pth").write_text(sys.argv[1] + chr(10), encoding="utf-8")',
        sourceRoot,
      ],
      { encoding: 'utf8' }
    );
    expect(probe.status, probe.stderr).toBe(0);
    const { createRpeHostCliRunner } = await import('../../electron/modules/rpe-workflow/runner');
    const dbPath = join(directory, 'host.sqlite');
    const runner = createRpeHostCliRunner({
      managedDbPath: dbPath,
      pythonPath: executable,
      sourceRoot,
    });
    const buildMcpConfig = vi.fn();
    const service = createRpeWorkflowService({
      runner,
      dbPath,
      bundledOriaCoreVersion: 'test',
      buildMcpConfig,
    });
    expect(await service.getStatus(7)).toMatchObject({
      available: false,
      reason: expect.stringContaining('cloudpickle'),
    });
    expect(await service.getMcpServerConfig(7, 's', directory)).toBeNull();
    expect(buildMcpConfig).not.toHaveBeenCalled();
    expect(existsSync(dbPath)).toBe(false);
    service.dispose();
  }, 15_000);

  it('projects the actual XLSX adapter boundary and preserves the original workbook', async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'newcc-rpe-smoke-')));
    tempDirs.push(workspace);
    const workbook = join(workspace, 'input.xlsx');
    const created = spawnSync(
      pythonPath,
      [
        '-B',
        '-c',
        `import sys,zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
 z.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
 z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
 z.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
 z.writestr('xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
 z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hello</t></is></c></row></sheetData></worksheet>')`,
        workbook,
      ],
      { encoding: 'utf8' }
    );
    expect(created.status, created.stderr).toBe(0);
    const original = readFileSync(workbook);
    const { createRpeHostCliRunner } = await import('../../electron/modules/rpe-workflow/runner');
    const dbPath = join(workspace, 'rpe.sqlite3');
    const runner = createRpeHostCliRunner({
      managedDbPath: dbPath,
      sourceRoot,
      pythonPath,
      timeoutMs: 15_000,
    });
    const statePath = join(workspace, 'state.json');
    let service = createRpeWorkflowService({
      runner,
      dbPath,
      statePath,
      bundledOriaCoreVersion: 'test-hermes',
    });
    const availability = await service.setEnabled(7, true);
    expect(availability, JSON.stringify(availability)).toMatchObject({
      available: true,
      rpeHostVersion: expect.any(String),
    });
    const draft: RpeTaskDraft = {
      capability: 'xlsx.inspect',
      constraints: [],
      execution: {
        input_path: workbook,
        output_path: join(workspace, 'output.json'),
        mode: 'rows',
        sheet: 'Sheet1',
      },
      requirements: [
        {
          text: 'Inspect rows',
          quote: 'Inspect rows',
          fields: [
            '/capability',
            '/constraints',
            '/execution/input_path',
            '/execution/output_path',
            '/execution/mode',
            '/execution/sheet',
          ],
        },
      ],
      unresolved: [],
    };
    const started = await service.startTask(7, {
      raw: 'Inspect rows',
      sessionId: 'real-smoke',
      workspace,
      draft,
    });
    expect(['awaiting_confirmation', 'unsupported'], JSON.stringify(started)).toContain(
      started.status
    );
    expect(started.operationId).toBeTypeOf('string');
    const operationId = started.operationId!;
    service.dispose();
    service = createRpeWorkflowService({
      runner,
      dbPath,
      statePath,
      bundledOriaCoreVersion: 'test-hermes',
    });
    expect((await service.getStatus(70)).enabled).toBe(true);
    expect((await service.listTasks(70))[0]).toMatchObject({
      jobId: started.jobId,
      operationId,
      status: 'unknown',
    });
    expect((await service.showTask(70, { operationId })).digest).toBe(started.digest);
    const confirmed = await service.confirmTask(70, {
      operationId,
      digest: started.digest!,
      generation: started.generation!,
    });
    if (started.status === 'unsupported') {
      expect(started.errors.join(' ')).toContain('no_adapter');
      expect(confirmed.status).toBe('unsupported');
      expect(confirmed.confirmationId).toBeNull();
    } else {
      expect(confirmed.status, JSON.stringify(confirmed)).toBe('confirmed');
      expect(confirmed.confirmationId).toBeTypeOf('string');
    }
    expect(confirmed.runId).toBeNull();
    const cancelled = await service.cancelTask(70, {
      operationId,
      expectedGeneration: confirmed.generation!,
    });
    expect(cancelled.status).toBe('cancelled');
    expect(await service.reconcileTask(70, { operationId })).toMatchObject({
      status: 'cancelled',
      terminal: true,
      terminalState: 'cancelled',
      allowedRecoveryActions: [],
    });
    expect(readFileSync(workbook)).toEqual(original);
    expect(existsSync(join(workspace, 'output.json'))).toBe(false);
    service.dispose();
  }, 60_000);
  it('hands off a fresh draft and projects the real Host execution and predecessor receipts', async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'newcc-rpe-lifecycle-')));
    tempDirs.push(workspace);
    const inputPath = join(workspace, 'original.json');
    const outputPath = join(workspace, 'normalized.json');
    writeFileSync(inputPath, '{ "hello": "world" }\n');
    const { createRpeHostCliRunner } = await import('../../electron/modules/rpe-workflow/runner');
    const dbPath = join(workspace, 'rpe.sqlite3');
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath, sourceRoot, timeoutMs: 15_000 });
    const service = createRpeWorkflowService({ runner, dbPath, bundledOriaCoreVersion: 'test' });
    const draft: RpeTaskDraft<'json.normalize'> = {
      capability: 'json.normalize',
      constraints: [],
      execution: { input_path: inputPath, output_path: outputPath, style: 'pretty' },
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
    const request = { raw: 'Normalize JSON', sessionId: 'lifecycle-test', workspace, draft };
    const source = await service.startTask(7, request);
    expect(source.status, JSON.stringify(source)).toBe('awaiting_confirmation');
    const sourceId = source.operationId!;
    const handedOff = await service.handoffOperation(7, sourceId, 8);
    expect(handedOff.status, JSON.stringify(handedOff)).toBe('awaiting_confirmation');
    expect(handedOff.operationId).not.toBe(sourceId);
    const received = await service.showTask(8, { operationId: handedOff.operationId! });
    expect(received).toMatchObject({
      status: 'awaiting_confirmation',
      confirmationId: null,
    });
    // A handoff can revoke the original operation. Only the receiving window
    // should approve and run the new proposal, including on earlier Hosts.
    const operationId = handedOff.operationId!;
    const confirmed = await service.confirmTask(8, {
      operationId,
      digest: received.digest!,
      generation: received.generation!,
    });
    expect(confirmed.status, JSON.stringify(confirmed)).toBe('confirmed');
    const unverified = await service.startTask(8, { ...request, fromOperationId: operationId });
    expect(unverified).toMatchObject({
      status: 'missing',
      missing: ['verified_upstream_artifact'],
    });
    const denied = await service.startTask(7, { ...request, fromOperationId: operationId });
    expect(denied).toMatchObject({ status: 'forbidden', operationId: null });
    const executed = await service.executeOperation(8, operationId);
    expect(executed.status, JSON.stringify(executed)).toBe('succeeded');
    expect(executed.artifact).toMatchObject({ path: outputPath, published: true });
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual({ hello: 'world' });
    const next = await service.startTask(8, {
      ...request,
      fromOperationId: operationId,
      draft: {
        ...draft,
        execution: { output_path: join(workspace, 'next.json'), style: 'pretty' },
      },
    });
    expect(next.status, JSON.stringify(next)).toBe('awaiting_confirmation');
    expect(next.draft?.execution).toMatchObject({ input_path: outputPath });
  }, 60_000);

  it('capabilities → builtin start → show → successful trusted confirm → cancel → reconcile uses real subprocesses', async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'newcc-rpe-builtin-smoke-')));
    tempDirs.push(workspace);
    const inputPath = join(workspace, '输入 📄.json');
    const outputPath = join(workspace, '整理结果 🧾.json');
    writeFileSync(inputPath, '{ "hello": "world" }\n');
    const original = readFileSync(inputPath);
    const { createRpeHostCliRunner } = await import('../../electron/modules/rpe-workflow/runner');
    const dbPath = join(workspace, 'rpe.sqlite3');
    const runner = createRpeHostCliRunner({
      managedDbPath: dbPath,
      sourceRoot,
      pythonPath,
      timeoutMs: 15_000,
    });
    const service = createRpeWorkflowService({
      runner,
      dbPath,
      bundledOriaCoreVersion: 'test-hermes',
    });
    expect(await service.getStatus(7)).toMatchObject({
      available: true,
      rpeHostVersion: expect.any(String),
    });
    const started = await runner.runHostCommand(
      [
        'start',
        '--request',
        '-',
        '--owner',
        'newcc-window-7',
        '--session-id',
        'builtin-smoke',
        '--workspace',
        workspace,
        '--db',
        dbPath,
      ],
      {
        stdinJson: {
          raw: 'Normalize JSON',
          draft: {
            capability: 'json.normalize',
            constraints: [],
            execution: { input_path: inputPath, output_path: outputPath, style: 'pretty' },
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
          },
        },
      }
    );
    expect(started.status, JSON.stringify(started)).toBe('awaiting_confirmation');
    expect(started.operation_id).toBeTypeOf('string');
    const operationId = String(started.operation_id);
    const shown = await service.showTask(7, { operationId });
    expect(shown).toMatchObject({ status: 'awaiting_confirmation', jobId: null });
    expect(shown.draft?.execution).toMatchObject({
      input_path: inputPath,
      output_path: outputPath,
    });
    const confirmed = await service.confirmTask(7, {
      operationId,
      digest: shown.digest!,
      generation: shown.generation!,
    });
    expect(confirmed.status, JSON.stringify(confirmed)).toBe('confirmed');
    expect(confirmed.confirmationId).toBeTypeOf('string');
    expect(confirmed.requirements).toHaveLength(1);
    expect(confirmed.runId).toBeNull();
    expect(confirmed.artifact).toBeNull();
    expect(
      await service.cancelTask(7, { operationId, expectedGeneration: confirmed.generation! })
    ).toMatchObject({ status: 'cancelled' });
    expect(await service.reconcileTask(7, { operationId })).toMatchObject({
      status: 'cancelled',
      terminal: true,
      terminalState: 'cancelled',
      allowedRecoveryActions: [],
    });
    expect(readFileSync(inputPath)).toEqual(original);
    expect(existsSync(outputPath)).toBe(false);
  }, 60_000);
});

it('retires a stale workbook approval without reporting a failed execution or a retryable task', async () => {
  const h = setup();
  await start(h);
  const rejection = hostView({
    status: 'rejected',
    confirmation_id: 'old',
    execution_result: { error: { code: 'capability_catalog_changed' } },
  });
  h.runHostCommand
    .mockImplementationOnce(async () => hostView({ status: 'confirmed', confirmation_id: 'old' }))
    .mockImplementationOnce(async () => rejection);
  const result = await h.service.executeOperation(1, 'operation-1');
  expect(result).toMatchObject({
    status: 'stale',
    executionErrorCode: 'capability_catalog_changed',
    runId: null,
  });
  h.setHost(rejection);
  const fresh = await h.service.reconcileTask(1, { operationId: 'operation-1' });
  expect(fresh).toMatchObject({ status: 'stale', errors: ['capability_catalog_changed'] });
  await h.service.executeOperation(1, 'operation-1');
  expect(h.runHostCommand.mock.calls.filter(([args]) => args[0] === 'execute')).toHaveLength(1);
});
