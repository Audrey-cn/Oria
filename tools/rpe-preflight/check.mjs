import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import review from '../../dist/electron/modules/oria-engine/json-review.js';
import ledger from '../../dist/electron/modules/proposal-ledger/service.js';
import recovery from '../../dist/electron/modules/rpe-workflow/scoped-json-recovery.js';
import scope from '../../dist/electron/modules/rpe-workflow/proposal-scope.js';
import service from '../../dist/electron/modules/rpe-workflow/service.js';
import runner from '../../dist/electron/modules/rpe-workflow/runner.js';
import connector from '../../dist/electron/modules/rpe-workflow/mcp-connector.js';
import catalog from '../../dist/electron/modules/rpe-workflow/component-catalog.js';

const [runDir, candidate, release, expectedVersion] = process.argv.slice(2);
assert.equal(process.argv.length, 6);
assert.notEqual(realpathSync(join(candidate, '..')), realpathSync(join(release, '..')));
const sourceBytes = Buffer.from('{"order":17,"items":["apples","pears"],"total":6}\n');
const ownerId = 71;
const profile = 'synthetic-profile';
const gates = [];

function pass(name, evidence) {
  gates.push({ gate: name, ok: true, ...evidence });
}

const { createRpeWorkflowService } = service;
const { createRpeHostCliRunner } = runner;
const { buildRpeMcpServerConfig } = connector;

function newerLedger(name, pythonPath) {
  const dir = join(runDir, name);
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const source = join(workspace, 'order.json');
  writeFileSync(source, sourceBytes, { flag: 'wx' });
  const dbPath = join(dir, 'host.sqlite3');
  const statePath = join(dir, 'host-state.json');
  const host = createRpeHostCliRunner({ managedDbPath: dbPath, pythonPath });
  let duringRead;
  const service = createRpeWorkflowService({
    reviewLedger: ledger.createProposalLedgerService({ rootPath: join(dir, 'reviews') }),
    runner: {
      ...host,
      async runHostCommand(args) {
        const result = await host.runHostCommand(args);
        if (args[0] === 'show' && duringRead) {
          const callback = duringRead;
          duringRead = undefined;
          await callback();
        }
        return result;
      },
    },
    bundledOriaCoreVersion: 'synthetic-repro',
    dbPath,
    statePath,
    buildMcpConfig: (options) => buildRpeMcpServerConfig({ ...options, pythonPath }),
  });
  const filesAre = (...names) => {
    assert.deepEqual(readdirSync(workspace).sort(), ['order.json', ...names].sort());
    assert.deepEqual(readFileSync(source), sourceBytes);
  };
  return {
    service,
    workspace,
    dbPath,
    filesAre,
    onNextRead(callback) {
      duringRead = callback;
    },
  };
}

function callMcp(config, cwd, expectedTool, args, outsideScope) {
  assert.ok(config?.args.includes('--proposal-scope'));
  const msg = (method, params, id) => ({ jsonrpc: '2.0', method, params, ...(id ? { id } : {}) });
  const responses = [
    msg(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'oria-rpe-synthetic-repro', version: '1' },
      },
      1
    ),
    msg('notifications/initialized', {}),
    msg('tools/list', {}, 2),
    msg('tools/call', { name: expectedTool, arguments: outsideScope }, 3),
    msg('tools/call', { name: expectedTool, arguments: args }, 4),
  ];
  const child = spawnSync(config.command, config.args, {
    cwd,
    env: config.env,
    encoding: 'utf8',
    timeout: 20_000,
    input: responses.map(JSON.stringify).join('\n') + '\n',
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, 'MCP process failed');
  const rows = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(rows.find((row) => row.id === 1)?.result?.protocolVersion, '2024-11-05');
  assert.deepEqual(
    rows.find((row) => row.id === 2)?.result?.tools?.map(({ name }) => name),
    [expectedTool]
  );
  const rejected = rows.find((row) => row.id === 3)?.result;
  assert.equal(rejected?.isError, true);
  assert.equal(rejected.structuredContent.status, 'outside_scope');
  const result = rows.find((row) => row.id === 4)?.result;
  assert.ok(result && result.isError === false, 'MCP call failed');
  return result.structuredContent;
}

const current = newerLedger('candidate', candidate);
const currentStatus = await current.service.setEnabled(ownerId, true);
assert.equal(currentStatus.available, true);
assert.equal(currentStatus.rpeHostVersion, expectedVersion);
assert.equal(currentStatus.capabilities?.scopedJson, true);
{
  const drafts = review.createJsonReview();
  const sessionId = 'review-session';
  const context = {
    ownerId,
    sessionId,
    workspace: realpathSync(current.workspace),
    assertCurrent() {},
  };
  const inspect = (original) => drafts.review(context, { action: 'inspect', sessionId, original });
  const offer = await inspect('Could you format order.json as local.json?');
  assert.equal(offer.kind, 'ready');
  const applied = await drafts.review(context, {
    sessionId,
    action: 'apply',
    ticket: offer.ticket,
  });
  assert.deepEqual(applied, { kind: 'applied', text: 'format order.json as local.json' });
  const ack = await drafts.begin(context)(applied.text, offer.draft);
  drafts.start(sessionId, 1);
  ack('review-turn');
  drafts.complete(
    sessionId,
    { admission_id: 'review-turn', status: 'complete', outcome: 'completed' },
    1
  );
  const next = await inspect('Preview the previous source file');
  assert.equal(next.previous, true);
  assert.deepEqual(next.draft, { action: 'preview', source: 'order.json' });
  assert.equal((await inspect('Preview just the first two lines of order.json')).kind, 'clarify');
  current.filesAre();
}
const config = (ledger, sessionId, text) =>
  ledger.service.getMcpServerConfig(ownerId, sessionId, ledger.workspace, { profile, text });

try {
  const readConfig = await config(current, 'preview-session', 'preview order.json');
  const ledgerBytes = () =>
    ['', '-wal', '-shm'].map((suffix) => {
      const file = current.dbPath + suffix;
      return existsSync(file) ? readFileSync(file) : null;
    });
  const beforeRead = ledgerBytes();
  const plan = scope.recoveryPlan('preview order.json');
  let validated = 0;
  let dispatched = 0;
  const recovered = await recovery.callScopedRpeJsonPlan(
    readConfig,
    plan,
    async () => {
      assert.deepEqual(await config(current, 'preview-session', 'preview order.json'), readConfig);
      validated++;
    },
    () => {
      dispatched++;
    }
  );
  assert.equal(validated, 2);
  assert.equal(dispatched, 1);
  assert.equal(recovered?.kind, 'preview');
  assert.deepEqual(JSON.parse(recovered.text), JSON.parse(sourceBytes.toString()));
  const preview = callMcp(
    readConfig,
    current.workspace,
    'rpe_preview_json',
    {
      input_path: 'order.json',
    },
    { input_path: 'other.json' }
  );
  assert.deepEqual(JSON.parse(preview.untrusted_json), JSON.parse(sourceBytes));
  current.filesAre();
  assert.deepEqual(
    ledgerBytes(),
    beforeRead,
    'named MCP read changed the host ledger or a sidecar'
  );
  pass('read_only', {
    jsonMatches: true,
    outputAbsent: true,
    originalUnchanged: true,
    ledgerUnchanged: true,
  });

  async function propose(sessionId, output) {
    const text = 'format order.json as ' + output;
    const writeConfig = await config(current, sessionId, text);
    const proposal = {
      task: text,
      input_path: 'order.json',
      output_path: output,
      style: 'pretty',
    };
    const raw = callMcp(writeConfig, current.workspace, 'rpe_start_task', proposal, {
      ...proposal,
      output_path: 'unrequested.json',
    });
    assert.equal(raw.status, 'awaiting_confirmation');
    assert.ok(raw.operation_id);
    const draft = await current.service.adoptMcpTask(ownerId, {
      operationId: raw.operation_id,
      sessionId,
      workspace: current.workspace,
      profile,
    });
    assert.ok(draft, 'Oria does not recognize proposed operation for this fixture');
    assert.equal(draft.operationId, raw.operation_id);
    assert.equal(draft.status, 'awaiting_confirmation');
    assert.equal(draft.confirmationId, null);
    assert.equal(draft.runId, null);
    assert.equal(draft.source?.raw, text);
    assert.deepEqual(draft.draft?.execution, {
      input_path: 'order.json',
      output_path: output,
      style: 'pretty',
    });
    assert.match(draft.digest, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(draft.generation));
    current.filesAre();
    return draft;
  }

  const declined = await propose('decline-session', 'declined.json');
  pass('copy_pending', { receipt: declined.status, digestReadBack: true, outputAbsent: true });
  const [card] = await current.service.listReviews(ownerId, 'decline-session');
  assert.ok(card?.hostProposalId && card?.id);
  const reviewBinding = {
    sessionId: 'decline-session',
    reviewId: card.id,
    proposalId: card.hostProposalId,
    digest: card.digest,
    confirmationId: null,
  };
  for (const field of Object.keys(reviewBinding)) {
    await assert.rejects(
      current.service.cancelTask(ownerId, {
        operationId: declined.operationId,
        expectedGeneration: declined.generation,
        reviewBinding: { ...reviewBinding, [field]: 'stale' },
      }),
      /Review changed/
    );
  }
  await assert.rejects(
    current.service.cancelTask(ownerId, {
      operationId: declined.operationId,
      expectedGeneration: declined.generation + 1,
      reviewBinding,
    }),
    /Review changed/
  );
  // The review UI may poll the same operation while the Host read is in flight.
  let refreshed = false;
  current.onNextRead(async () => {
    const concurrent = await current.service.showTask(ownerId, {
      operationId: declined.operationId,
    });
    assert.equal(concurrent.status, 'awaiting_confirmation');
    refreshed = true;
  });
  const cancellation = await current.service.cancelTask(ownerId, {
    operationId: declined.operationId,
    expectedGeneration: declined.generation,
    reviewBinding,
    reason: 'Declined by the synthetic reviewer',
  });
  assert.equal(refreshed, true);
  assert.equal(cancellation.status, 'cancelled');
  const declinedReadback = await current.service.showTask(ownerId, {
    operationId: declined.operationId,
  });
  assert.equal(declinedReadback.status, 'cancelled');
  assert.equal(declinedReadback.confirmationId, null);
  assert.equal(declinedReadback.runId, null);
  current.filesAre();
  pass('declined_no_write', { receipt: declinedReadback.status, outputAbsent: true });

  // A recovered copy must stop at review. Check withdrawal after confirmation,
  // including a stale reference to the very same operation before confirmation.
  const sessionId = 'resume-session';
  const prompt = 'format order.json as resumed.json';
  const configForCopy = await config(current, sessionId, prompt);
  const copyPlan = scope.recoveryPlan(prompt);
  const recoveredCopy = await recovery.callScopedRpeJsonPlan(
    configForCopy,
    copyPlan,
    async () => {
      assert.deepEqual(await config(current, sessionId, prompt), configForCopy);
    },
    () => {}
  );
  assert.equal(recoveredCopy?.kind, 'proposal');
  const operationId = recoveredCopy.operationId;
  const pending = await current.service.adoptMcpTask(ownerId, {
    operationId,
    sessionId,
    workspace: current.workspace,
    profile,
  });
  assert.equal(pending?.status, 'awaiting_confirmation');
  assert.equal(pending.confirmationId, null);
  assert.equal(pending.runId, null);
  current.filesAre();
  const [original] = await current.service.listReviews(ownerId, sessionId);
  const ref = (row) => ({
    operationId,
    expectedGeneration: row.generation,
    reviewBinding: {
      sessionId,
      reviewId: row.id,
      proposalId: row.hostProposalId,
      digest: row.digest,
      confirmationId: row.confirmationId,
    },
  });
  const stale = ref(original);
  const accepted = await current.service.confirmTask(ownerId, {
    operationId,
    digest: pending.digest,
    generation: pending.generation,
  });
  assert.equal(accepted.status, 'confirmed');
  await assert.rejects(current.service.cancelTask(ownerId, stale), /Review changed/);
  const [latest] = await current.service.listReviews(ownerId, sessionId);
  assert.ok(latest.confirmationId);
  assert.equal(latest.confirmationId, accepted.confirmationId);
  assert.equal((await current.service.cancelTask(ownerId, ref(latest))).status, 'cancelled');
  assert.equal((await current.service.showTask(ownerId, { operationId })).runId, null);
  current.filesAre();
  pass('scoped_recovery_and_bound_withdrawal', { oldReviewRejected: true, outputAbsent: true });

  const approvalInput = await propose('approval-session', 'approved.json');
  assert.notEqual(approvalInput.operationId, declined.operationId);
  const confirmed = await current.service.confirmTask(ownerId, {
    operationId: approvalInput.operationId,
    digest: approvalInput.digest,
    generation: approvalInput.generation,
  });
  assert.equal(confirmed.status, 'confirmed');
  assert.ok(confirmed.confirmationId);
  assert.equal(confirmed.runId, null);
  current.filesAre();
  pass('approval_is_not_execution', { receipt: confirmed.status, outputAbsent: true });

  const receipt = await current.service.executeOperation(ownerId, approvalInput.operationId);
  assert.equal(receipt.status, 'succeeded', 'Host execution failed');
  assert.equal(receipt.operationId, approvalInput.operationId);
  assert.ok(receipt.runId);
  const output = readFileSync(join(current.workspace, 'approved.json'), 'utf8');
  assert.deepEqual(JSON.parse(output), JSON.parse(sourceBytes));
  assert.match(output, /\n +"/u, 'Pretty output must be indented');
  current.filesAre('approved.json');
  pass('approved_copy', { receipt: receipt.status, jsonMatches: true, originalUnchanged: true });
} finally {
  current.service.dispose();
}

const legacy = newerLedger('release', release);
try {
  const old = await legacy.service.setEnabled(ownerId, true);
  assert.equal(old.available, true);
  assert.equal(old.rpeHostVersion, catalog.LEGACY_BUNDLE.version);
  assert.equal(old.capabilities?.scopedJson ?? false, false);
  assert.equal(await config(legacy, 'old-read', 'preview order.json'), null);
  assert.equal(await config(legacy, 'old-copy', 'format order.json as approved.json'), null);
  const explicit = await config(legacy, 'old-explicit', '[RPE] pretty order.json approved.json');
  assert.equal(explicit === null, true, 'legacy Host must not start a scoped explicit request');
  const previewOnly = await config(legacy, 'old-preview-only', 'please format order.json');
  assert.equal(
    previewOnly === null,
    true,
    'legacy Host must not start an unsupported preview scope'
  );
  const ordinary = await config(legacy, 'old-normal', 'Hello');
  assert.ok(
    ordinary && !ordinary.args.includes('--proposal-scope'),
    'ordinary old Host remains available'
  );
  const child = spawnSync(ordinary.command, ordinary.args, {
    cwd: legacy.workspace,
    env: ordinary.env,
    encoding: 'utf8',
    timeout: 20_000,
    input:
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'legacy-control', version: '1' },
          },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      ]
        .map(JSON.stringify)
        .join('\n') + '\n',
  });
  assert.equal(child.status, 0, 'MCP process failed');
  const seen = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(
    seen
      .find((row) => row.id === 2)
      ?.result?.tools?.some((tool) => tool.name === 'rpe_capabilities')
  );
  pass('old_host_explicit_and_preview_blocked', { noCompatibilityFallback: true });
  pass('old_host_ordinary_mcp', { stableRoute: true });
  legacy.filesAre();
  pass('old_host_no_named_scope', { outputAbsent: true, oldHost: old.rpeHostVersion });
} finally {
  legacy.service.dispose();
}

console.log(
  JSON.stringify(
    {
      schema: 'oria-rpe-host-acceptance/v1',
      bundledVersion: catalog.LEGACY_BUNDLE.version,
      candidateVersion: currentStatus.rpeHostVersion,
      passed: gates.length,
      gates,
      boundary:
        'Synthetic Oria main-process service plus RPE Host/MCP subprocesses; no GUI or model.',
    },
    null,
    2
  )
);
