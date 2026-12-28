import { Client } from '@modelcontextprotocol/client';
import { closeRpeClient, removeRpeWorkspace } from './helpers/rpe-mcp-cleanup';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createRpeHostCliRunner } from '../../electron/modules/rpe-workflow/runner';
import { existsSync, writeFileSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const sqliteModule = 'node:sqlite';
const { DatabaseSync } = (await import(
  /* @vite-ignore */ sqliteModule
)) as typeof import('node:sqlite');
import { createProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import { registerRpeRecoveryRuntime } from '../../electron/modules/rpe-workflow/mcp-recovery';
import { buildRpeMcpServerConfig } from '../../electron/modules/rpe-workflow/mcp-connector';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import {
  allocateBotOwnerId,
  registerBotRpeOwner,
  botRpeOwner,
} from '../../electron/modules/rpe-workflow/bot-owner';
import { sharedRequest } from '../../electron/modules/rpe-workflow/rule-sharing';
import { experienceScope } from '../../electron/modules/rsi/rpe-experience';

let root: string, workspace: string, statePath: string, dbPath: string;
let profile: string, live: boolean, unregister: () => void;
let host: Record<string, string>;
let facts: Record<string, unknown>;
const hostCommand = vi.fn(async (args: readonly string[]) => {
  if (args[0] === 'capabilities')
    return {
      schema_version: 'rpe.host/v1',
      version: 'test',
      contracts: ['json.normalize'],
      contract_readiness: { 'json.normalize': { status: 'ready' } },
      methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile'],
      automatic_confirmation: false,
      automatic_execution: false,
      trusted_confirmation_required: true,
    };
  if (args[0] !== 'show') throw new Error('Unexpected authority');
  return { ...facts, operation_id: args[1] };
});
const onVerification = vi.fn();
function create(vault?: string, disabled = new Set<string>()) {
  return createRpeWorkflowService({
    runner: { runHostCommand: hostCommand },
    dbPath,
    statePath,
    bundledOriaCoreVersion: 'test',
    resolveOwnerIdentity: (id) =>
      id < 0 ? botRpeOwner(id)!.identity : id === 2 ? 'thread:another' : 'main',
    isOwnerAlive: () => live,
    onVerification,
    experienceVault: async (p) => (p && disabled.has(p) ? null : (vault ?? null)),
    reviewLedger: createProposalLedgerService({ rootPath: root }),
    buildMcpConfig: async (options) => {
      const stored = JSON.parse(readFileSync(statePath, 'utf8'));
      const bound = stored.owners.find(
        (item: { key: string }) => 'newcc-owner-' + item.key === options.owner
      );
      expect(bound).toBeDefined();
      if (!bound.identity.startsWith('bot-task:'))
        expect(stored.mcpSessions).toContainEqual(
          expect.objectContaining({ ownerKey: bound.key, sessionId: options.sessionId })
        );
      host = {
        owner: options.owner,
        session_id: options.sessionId,
        workspace: options.workspaceRoot,
        source_ref: 'mcp-stdio',
      };
      return buildRpeMcpServerConfig({
        ...options,
        sourceRoot: null,
        pythonPath: join(root, 'python'),
      });
    },
  });
}
function insert(id: string, changes: Record<string, unknown> = {}, confirmed = false) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS rpe_operations(operation_id TEXT PRIMARY KEY, owner TEXT, host_context TEXT, cancelled INTEGER, confirmation_id TEXT, run_id TEXT)'
    );
    const context = { ...host, ...changes };
    db.prepare('INSERT INTO rpe_operations VALUES(?,?,?,0,?,NULL)').run(
      id,
      context.owner,
      JSON.stringify(context),
      confirmed ? 'old' : null
    );
  } finally {
    db.close();
  }
}
beforeEach(async () => {
  vi.clearAllMocks();
  live = true;
  // Match the Bot adapter and Host. Windows temp paths can contain short aliases.
  root = workspace = await realpath(mkdtempSync(join(tmpdir(), 'oria-mcp-recovery-')));
  statePath = join(root, 'state.json');
  dbPath = join(root, 'host.sqlite');
  profile = 'alpha';
  unregister = registerRpeRecoveryRuntime({
    getOwnedSessionCwd: async () => workspace,
    resolveManagedSessionOwner: async (_, id) => ({
      profile,
      storedSessionId: id === 'resumed' ? 'chat' : id,
    }),
  });
  const first = create();
  expect(await first.getMcpServerConfig(1, 'chat', workspace, { profile })).toBeTruthy();
  expect(host.session_id).not.toBe('chat');
  first.dispose();
  facts = {
    owner: host.owner,
    host_context: host,
    proposal_id: 'proposal',
    digest: 'digest',
    generation: 1,
    status: 'awaiting_confirmation',
  };
  hostCommand.mockClear();
});
afterEach(async () => {
  unregister();
  await removeRpeWorkspace(root);
});

it('recovers only pending scoped MCP rows after restart and repairs changed public aliases once', async () => {
  insert('mine');
  insert('bot', { owner: 'newcc-owner-bot' });
  insert('other', { session_id: 'other' });
  insert('wrong-workspace', { workspace: tmpdir() });
  insert('cli', { source_ref: 'host-request' });
  insert('handoff', { handoff_lineage: { source: 'bot' } });
  insert('confirmed', {}, true);
  const service = create();
  expect(await service.listReviews(2, 'chat')).toEqual([]);
  expect(await service.listReviews(9, 'wrong')).toEqual([]);
  profile = 'beta';
  expect(await service.listReviews(9, 'chat')).toEqual([]);
  profile = 'alpha';
  workspace = tmpdir();
  expect(await service.listReviews(9, 'chat')).toEqual([]);
  workspace = root;
  expect(hostCommand).not.toHaveBeenCalled();
  expect(await service.listReviews(9, 'resumed')).toMatchObject([
    { operationId: 'mine', state: 'awaiting_confirmation' },
  ]);
  expect(await service.listReviews(9, 'resumed')).toHaveLength(1);
  expect(hostCommand.mock.calls).toEqual([
    [['show', 'mine', '--owner', host.owner, '--db', dbPath]],
  ]);
  expect(onVerification).not.toHaveBeenCalled();
  expect(JSON.parse(readFileSync(statePath, 'utf8')).links[0]).not.toHaveProperty(
    'experienceScope'
  );
  profile = 'beta';
  expect(await service.listReviews(9, 'resumed')).toEqual([]);
  expect(await service.listTasks(9)).toEqual([]);
  service.dispose();
  profile = 'alpha';
  expect(await create().listReviews(5, 'resumed')).toHaveLength(1);
});

it.each([
  { status: 'confirmed' },
  { status: 'cancelled' },
  { status: 'succeeded' },
  { run_id: 'run' },
  { confirmation_id: 'ok' },
  { host_context: { source_ref: 'mcp-stdio' } },
  { owner: 'other' },
])('rejects mismatched or advanced Host facts %o', async (change) => {
  insert('mine');
  facts = { ...facts, ...change };
  const service = create();
  expect(await service.listReviews(1, 'chat')).toEqual([]);
  expect(await service.listTasks(1)).toEqual([]);
  expect(hostCommand).toHaveBeenCalledOnce();
});

it('rechecks profile after Host I/O and can retry without a new start', async () => {
  insert('mine');
  hostCommand.mockImplementationOnce(async () => {
    profile = 'beta';
    return { ...facts, operation_id: 'mine' };
  });
  const service = create();
  expect(await service.listReviews(1, 'chat')).toEqual([]);
  expect(JSON.parse(readFileSync(statePath, 'utf8')).links).toEqual([]);
  profile = 'alpha';
  expect(await service.listReviews(1, 'chat')).toHaveLength(1);
});

it('keeps direct completion and opt-in learning bound to the reserved Host session', async () => {
  const service = create(root);
  const context = { operationId: 'mine', profile, sessionId: 'chat', workspace };
  expect(await service.adoptMcpTask(1, { ...context, profile: 'beta' })).toBeNull();
  expect(await service.adoptMcpTask(1, context)).toMatchObject({ operationId: 'mine' });
  expect(JSON.parse(readFileSync(statePath, 'utf8')).links).toMatchObject([
    {
      sessionId: host.session_id,
      reviewSessionId: 'chat',
      experienceScope: experienceScope(profile, workspace),
    },
  ]);
  expect(await service.listReviews(1, 'chat')).toHaveLength(1);
});

it('refuses launch when the reservation cannot be persisted and never trusts an unregistered runtime', async () => {
  const service = create();
  rmSync(statePath);
  mkdirSync(statePath);
  await expect(service.getMcpServerConfig(1, 'new', workspace, { profile })).rejects.toThrow();
  unregister();
  expect(await service.getMcpServerConfig(1, 'new', workspace, { profile })).toBeNull();
});

it('recovers a committed MCP operation after the linkage write was interrupted', async () => {
  insert('lost');
  const old = readFileSync(statePath);
  const service = create();
  rmSync(statePath);
  mkdirSync(statePath);
  const view = await service.adoptMcpTask(1, {
    operationId: 'lost',
    sessionId: 'chat',
    profile,
    workspace,
  });
  expect(view?.status).toBe('unknown');
  service.dispose();
  rmSync(statePath, { recursive: true });
  writeFileSync(statePath, old);
  const restored = create();
  expect(await restored.listReviews(7, 'chat')).toMatchObject([
    { operationId: 'lost', state: 'awaiting_confirmation' },
  ]);
  expect(await restored.listTasks(7)).toHaveLength(1);
});

it('does not attach after window teardown or opt-out and retries a failed Host lookup', async () => {
  insert('mine');
  const service = create();
  live = false;
  expect(await service.listReviews(1, 'chat')).toEqual([]);
  expect(hostCommand).not.toHaveBeenCalled();
  live = true;
  await service.setEnabled(1, false);
  expect(await service.listReviews(1, 'chat')).toEqual([]);
  await service.setEnabled(1, true);
  hostCommand.mockRejectedValueOnce(new Error('Host unavailable'));
  expect(await service.listReviews(1, 'chat')).toEqual([]);
  expect(await service.listReviews(1, 'chat')).toHaveLength(1);
  expect(hostCommand.mock.calls.map(([args]) => args[0])).toEqual([
    'capabilities',
    'capabilities',
    'show',
    'show',
  ]);
});

const python = process.env.ORIA_VERIFY_RPE_PYTHON;
const sourceRoot = resolve('../rpe-harness/src');
const siblingPython = resolve(
  sourceRoot,
  '../.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);
it.skipIf(!python && !existsSync(siblingPython))(
  'finds a real pending MCP proposal without seeing the tool result or executing it',
  async () => {
    const runtime = python ? { pythonPath: python, sourceRoot: null } : { sourceRoot };
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath, ...runtime });
    const makeService = () =>
      createRpeWorkflowService({
        runner,
        dbPath,
        statePath,
        bundledOriaCoreVersion: 'test',
        isOwnerAlive: () => true,
        resolveOwnerIdentity: () => 'main',
        buildMcpConfig: (options) => buildRpeMcpServerConfig({ ...options, ...runtime }),
        reviewLedger: createProposalLedgerService({ rootPath: root }),
      });
    const service = makeService();
    const client = new Client({ name: 'oria-recovery', version: '1.0.0' });
    const input = join(root, 'input.json'),
      output = join(root, 'output.json');
    writeFileSync(input, '{"a":1}');
    try {
      await service.getStatus(1);
      const config = await service.getMcpServerConfig(1, 'chat', root, { profile });
      expect(config).toBeTruthy();
      await client.connect(new StdioClientTransport({ ...config!, stderr: 'pipe' }));
      const task = 'Normalize JSON';
      const result = await client.callTool({
        name: 'rpe_start_task',
        arguments: {
          task,
          draft: {
            capability: 'json.normalize',
            constraints: [],
            unresolved: [],
            execution: { input_path: input, output_path: output, style: 'pretty' },
            requirements: [
              {
                text: task,
                quote: task,
                fields: [
                  '/capability',
                  '/constraints',
                  '/execution/input_path',
                  '/execution/output_path',
                  '/execution/style',
                ],
              },
            ],
          },
        },
      });
      expect(result.isError).not.toBe(true);
      expect(await service.listTasks(1)).toEqual([]);
    } finally {
      try {
        await closeRpeClient(client);
      } finally {
        service.dispose();
      }
    }
    const restored = makeService();
    try {
      const reviews = await restored.listReviews(8, 'resumed');
      expect(reviews).toMatchObject([
        { state: 'awaiting_confirmation', confirmationId: null, runId: null },
      ]);
      expect(await restored.listReviews(8, 'resumed')).toEqual(reviews);
      expect(existsSync(output)).toBe(false);
    } finally {
      restored.dispose();
    }
  },
  30000
);

async function verifiedFormat() {
  const { createHash } = await import('node:crypto');
  const bytes = '{"engine":"one"}';
  const hash = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(root, 'engine.json'), bytes);
  const service = create(root);
  expect(
    await service.adoptMcpTask(1, { operationId: 'mine', sessionId: 'chat', profile, workspace })
  ).toMatchObject({ operationId: 'mine' });
  facts = {
    ...facts,
    status: 'succeeded',
    run_id: 'verified',
    draft: {
      capability: 'json.normalize',
      execution: { input_path: 'engine.json', style: 'pretty' },
    },
    artifact: {
      published: true,
      sha256: hash,
      input_sha256: hash,
      plan_sha256: hash,
      format: 'json',
      actual_executor: {
        kind: 'builtin',
        executor_id: 'builtin/json-normalize',
        code_sha256: hash,
        plan_sha256: hash,
      },
    },
    run: {
      status: 'succeeded',
      run_id: 'verified',
      verification: {
        passed: true,
        input_sha256: hash,
        output_sha256: hash,
        plan_sha256: hash,
        checks: { requested_style: true, raw_tokens_preserved: true },
      },
    },
  };
  hostCommand.mockImplementationOnce(async () => ({ ...facts, operation_id: 'mine' }));
  const receipt = await service.reconcileTask(1, { operationId: 'mine' });
  expect(receipt.status).toBe('succeeded');
  expect(await service.listReviews(1, 'chat')).toMatchObject([{ canWithdrawRule: true }]);
  return service;
}

it('limits withdrawal to the active receipt, rechecks owner scope and serializes duplicate clicks', async () => {
  const service = await verifiedFormat();
  service.dispose();
  const restored = create(root);
  expect(await restored.listReviews(1, 'chat')).toMatchObject([{ canWithdrawRule: true }]);
  profile = 'beta';
  expect(await restored.withdrawRule(1, 'mine')).toBe(false);
  profile = 'alpha';
  expect(
    (await Promise.all([restored.withdrawRule(1, 'mine'), restored.withdrawRule(1, 'mine')])).sort()
  ).toEqual([false, true]);
  hostCommand.mockImplementationOnce(async () => ({ ...facts, operation_id: 'mine' }));
  await restored.reconcileTask(1, { operationId: 'mine' });
  expect((await restored.listReviews(1, 'chat'))[0].canWithdrawRule).not.toBe(true);
  expect(await restored.withdrawRule(1, 'mine')).toBe(false);
  restored.dispose();
});

it('requires clarification for an explicit ask-first reuse miss only on the current turn', async () => {
  const service = create();
  const access = async (text: string) =>
    (await service.getMcpServerConfig(1, 'chat', workspace, { profile, text }))?.clarify;
  expect(await access('沿用上次的格式整理 file.json，找不到就先问我，不要猜。')).toBe('json-style');
  expect(await access('请按上次的去重列处理 a.csv，没有就先问我')).toBe('csv-keys');
  expect(await access('Format file.json as before, ask me first if missing.')).toBe('json-style');
  expect(
    await access('不要沿用上次的格式，file.json 直接压缩成单行，其他事先问我')
  ).toBeUndefined();
  expect(await access('按上次处理 a.csv，按 id 去重，先问我')).toBeUndefined();
  expect(await access('按上次的流程检查 file.json 有没有错误，不清楚先问我')).toBeUndefined();
  expect(await access('格式化 file.json 为多行')).toBeUndefined();
  service.dispose();
});

it('shares only an explicitly requested live receipt with one current partner in this workspace', async () => {
  const seed = await verifiedFormat();
  seed.dispose();
  const disabled = new Set<string>();
  let onScope: (() => void) | undefined;
  const entries = ['alpha', 'beta', 'gamma'].map((id) => {
    const path = join(root, id);
    mkdirSync(path);
    return {
      profile: id,
      name: id,
      isDefault: false,
      path,
      model: null,
      provider: null,
      gatewayRunning: false,
      skillCount: 0,
      description: '',
      descriptionAuto: false,
    };
  });
  unregister();
  unregister = registerRpeRecoveryRuntime({
    getOwnedSessionCwd: async () => workspace,
    resolveManagedSessionOwner: async (_, id) => {
      onScope?.();
      return { profile, storedSessionId: id };
    },
    getProfileCatalog: async () => ({ profiles: entries, activeProfile: profile }),
  });
  let service = create(root, disabled);
  const operationId = 'mine';
  const get = () => service.getRuleSharing(1, operationId);
  const config = (text = '请沿用伙伴分享的规则，格式化 engine.json') =>
    service.getMcpServerConfig(1, 'receiver', workspace, { profile, text });
  expect(await service.listReviews(1, 'chat')).toMatchObject([{ canShareRule: true }]);
  const initial = (await get())!;
  expect(initial).toMatchObject({ sharedWith: null, rule: 'json.normalize · pretty' });
  expect(initial.recipients.map((x) => x.profile)).toEqual(['beta', 'gamma']);
  disabled.add('beta');
  expect((await get())?.recipients.map((r) => r.profile)).toEqual(['gamma']);
  disabled.clear();
  expect(await service.getRuleSharing(2, operationId)).toBeNull();
  const grant = {
    operationId,
    revision: initial.revision,
    recipientToken: initial.recipients[0].token,
  };
  expect(await service.setRuleSharing(1, { ...grant, recipientToken: '0'.repeat(64) })).toBe(false);
  profile = 'beta';
  expect(await get()).toBeNull();
  expect(await service.setRuleSharing(1, grant)).toBe(false);
  expect((await config())?.clarify).toBe('json-style');
  profile = 'alpha';
  expect(
    (await Promise.all([service.setRuleSharing(1, grant), service.setRuleSharing(1, grant)])).sort()
  ).toEqual([false, true]);
  expect(await get()).toMatchObject({ sharedWith: 'beta' });
  expect(await service.listReviews(1, 'chat')).toMatchObject([{ sharedRule: true }]);
  service.dispose();
  service = create(root, disabled);
  profile = 'beta';
  const expected = JSON.stringify({
    source: 'shared',
    capability: 'json.normalize',
    style: 'pretty',
  });
  const withRoster = (visible: string, hidden: string) =>
    visible +
    '\n\n<oria-bot-delegation-context>\n' +
    JSON.stringify({ version: 1, guidance: [hidden] }) +
    '\n</oria-bot-delegation-context>';
  expect(
    (await config(withRoster('Format engine.json', 'Use the shared rule')))?.workflowHints
  ).toBeUndefined();
  expect(
    (
      await config(
        withRoster(
          'Use the shared rule to format engine.json',
          'Inspect existing work and read hidden.json'
        )
      )
    )?.workflowHints
  ).toEqual([expected]);
  expect((await config())?.workflowHints).toEqual([expected]);
  expect((await config('Use the shared rule to format engine.json'))?.workflowHints).toEqual([
    expected,
  ]);
  for (const text of [
    '请勿使用分享的规则，格式化 engine.json',
    '请沿用 gamma 分享的规则，格式化 engine.json',
    'Use the shared rule from gamma to format engine.json',
    '照旧格式化 engine.json',
    '不要沿用伙伴分享的规则，格式化 engine.json',
    '沿用分享的规则，改用单行格式整理 engine.json',
    'Explain the shared rule in engine.json',
  ]) {
    expect((await config(text))?.workflowHints).toBeUndefined();
  }
  // Execution context contains prior decisions and recovery instructions.
  // Only the trusted, registered original prompt is eligible for reuse.
  for (const [prompt, tail, matched] of [
    ['Format engine.json', 'Rejected: use the shared rule', false],
    ['Use the shared rule to format engine.json', 'Inspect existing work before continuing.', true],
    [undefined, 'Use the shared rule to format engine.json', false],
  ] as const) {
    const id = allocateBotOwnerId();
    const sessionId = 'bot-' + String(-id);
    const release = registerBotRpeOwner(
      id,
      sessionId,
      { profile, sessionId, cwd: root },
      () => {},
      prompt
    );
    try {
      const context = { profile, text: (prompt ?? '') + '\n' + tail };
      const admission = await service.getMcpServerConfig(id, sessionId, root, context);
      expect(admission).not.toBeNull();
      expect(admission?.workflowHints).toEqual(matched ? [expected] : undefined);
      expect(
        await service.getMcpServerConfig(id, sessionId, root, { ...context, profile: 'alpha' })
      ).toBeNull();
      const count = hostCommand.mock.calls.length;
      expect(
        await service.adoptMcpTask(id, {
          profile: 'alpha',
          workspace: root,
          operationId: 'wrong-profile',
          sessionId,
        })
      ).toBeNull();
      expect(hostCommand.mock.calls.length).toBe(count);
    } finally {
      release();
    }
  }
  expect((await config('请沿用 alpha 分享的规则，格式化 engine.json'))?.workflowHints).toEqual([
    expected,
  ]);
  expect(
    (await config('Use the shared rule from alpha to format engine.json'))?.workflowHints
  ).toEqual([expected]);
  writeFileSync(join(root, 'other.json'), '{"different":1}');
  expect((await config('沿用分享的规则，格式化 other.json'))?.workflowHints).toBeUndefined();
  for (const who of ['alpha', 'beta']) {
    disabled.add(who);
    expect((await config())?.workflowHints).toBeUndefined();
    disabled.clear();
  }
  profile = 'gamma';
  expect((await config())?.workflowHints).toBeUndefined();
  profile = 'beta';
  workspace = join(root, 'beta');
  writeFileSync(join(workspace, 'engine.json'), '{"engine":"two"}');
  expect((await config())?.workflowHints).toBeUndefined();
  workspace = root;
  profile = 'alpha';
  const revision = (await get())!.revision;
  expect(await service.setRuleSharing(1, { operationId, revision, recipientToken: null })).toBe(
    true
  );
  expect(await service.setRuleSharing(1, grant)).toBe(false);
  profile = 'beta';
  expect((await config())?.workflowHints).toBeUndefined();
  profile = 'alpha';
  const fresh = (await get())!;
  expect(
    await service.setRuleSharing(1, {
      operationId,
      revision: fresh.revision,
      recipientToken: fresh.recipients[0].token,
    })
  ).toBe(true);
  profile = 'beta';
  const { renameSync } = await import('node:fs');
  let calls = 0;
  onScope = () => {
    // This happens during the final receiver-session check, after reading the first catalog.
    if (++calls === 2) {
      renameSync(entries[1].path, entries[1].path + '-old');
      mkdirSync(entries[1].path);
    }
  };
  expect((await config())?.workflowHints).toBeUndefined();
  expect(calls).toBeGreaterThanOrEqual(2);
  onScope = undefined;
  expect((await config())?.workflowHints).toBeUndefined();
  profile = 'alpha';
  const replaced = (await get())!;
  expect(replaced.sharedWith).toBeNull();
  expect(
    await service.setRuleSharing(1, {
      operationId,
      revision: replaced.revision,
      recipientToken: grant.recipientToken,
    })
  ).toBe(false);
  expect(
    await service.setRuleSharing(1, {
      operationId,
      revision: replaced.revision,
      recipientToken: replaced.recipients[0].token,
    })
  ).toBe(true);
  expect(await service.withdrawRule(1, operationId)).toBe(true);
  expect(await get()).toBeNull();
  profile = 'beta';
  expect((await config())?.workflowHints).toBeUndefined();
  service.dispose();
});

it('does not interpret literal data, quoted examples or negative instructions as consent', () => {
  for (const text of [
    '筛选 orders.csv，只保留值为“沿用分享的规则”的行',
    'Filter orders.csv for "use the shared rule"',
    '请勿使用分享的规则，筛选 orders.csv，只保留值为“北区”的行',
    'Do not use the shared rule to format a.json',
    '请解释「沿用分享的规则」，格式化 a.json',
    'Please format `use the shared rule.json`',
  ])
    expect(sharedRequest(text)?.request, text).toBeUndefined();
  for (const text of [
    '请沿用分享的规则，给 orders.csv 去重',
    'Use the shared rule to deduplicate orders.csv',
  ])
    expect(sharedRequest(text)?.clarify).toBe('csv-keys');
  expect(sharedRequest('请沿用分享的规则，给 orders.csv 按 id 去重')?.clarify).toBeUndefined();
});
