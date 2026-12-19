import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [runDir, oria, candidate, release, oriaCommit, rpeCommit, releaseHash] = process.argv.slice(2);
assert.equal(process.argv.length, 9);
assert.notEqual(realpathSync(join(candidate, '..')), realpathSync(join(release, '..')));
const sourceBytes = Buffer.from('{"order":17,"items":["apples","pears"],"total":6}\n');
const ownerId = 71;
const profile = 'synthetic-profile';
const gates = [];

function pass(name, evidence) {
  gates.push({ gate: name, ok: true, ...evidence });
}

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.\.?\//.test(specifier)) throw error;
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(url)) return next(url.href, context);
      }
      throw error;
    }
  },
});

const mod = (name) =>
  import(pathToFileURL(join(oria, 'electron/modules/rpe-workflow', name + '.ts')).href);
const { createRpeWorkflowService } = await mod('service');
const { createRpeHostCliRunner } = await mod('runner');
const { buildRpeMcpServerConfig } = await mod('mcp-connector');

function newerLedger(name, pythonPath) {
  const dir = join(runDir, name);
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const source = join(workspace, 'order.json');
  writeFileSync(source, sourceBytes, { flag: 'wx' });
  const dbPath = join(dir, 'host.sqlite3');
  const statePath = join(dir, 'host-state.json');
  const service = createRpeWorkflowService({
    runner: createRpeHostCliRunner({ managedDbPath: dbPath, pythonPath }),
    bundledOriaCoreVersion: 'synthetic-repro',
    dbPath,
    statePath,
    buildMcpConfig: (options) => buildRpeMcpServerConfig({ ...options, pythonPath }),
  });
  const filesAre = (...names) => {
    assert.deepEqual(readdirSync(workspace).sort(), ['order.json', ...names].sort());
    assert.deepEqual(readFileSync(source), sourceBytes);
  };
  return { service, workspace, dbPath, filesAre };
}

function callMcp(config, cwd, expectedTool, args) {
  assert.ok(config?.args.includes('--proposal-scope'));
  const msg = (method, params, id) => ({ jsonrpc: '2.0', method, params, ...(id ? { id } : {}) });
  const responses = [
    msg('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'oria-rpe-synthetic-repro', version: '1' },
    }, 1),
    msg('notifications/initialized', {}),
    msg('tools/list', {}, 2),
    msg('tools/call', { name: expectedTool, arguments: args }, 3),
  ];
  const child = spawnSync(config.command, config.args, {
    cwd,
    env: config.env,
    encoding: 'utf8',
    timeout: 20_000,
    input: responses.map(JSON.stringify).join('\n') + '\n',
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  const rows = child.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.find((row) => row.id === 1)?.result?.protocolVersion, '2024-11-05');
  assert.deepEqual(rows.find((row) => row.id === 2)?.result?.tools?.map(({ name }) => name),
    [expectedTool]);
  const result = rows.find((row) => row.id === 3)?.result;
  assert.ok(result && result.isError === false, JSON.stringify(result));
  return result.structuredContent;
}

const current = newerLedger('candidate', candidate);
const currentStatus = await current.service.setEnabled(ownerId, true);
assert.equal(currentStatus.available, true);
assert.equal(currentStatus.capabilities?.scopedJson, true);
const config = (ledger, sessionId, text) =>
  ledger.service.getMcpServerConfig(ownerId, sessionId, ledger.workspace, { profile, text });

try {
  const readConfig = await config(current, 'preview-session', 'preview order.json');
  const ledgerBytes = () => ['', '-wal', '-shm'].map((suffix) => {
    const file = current.dbPath + suffix;
    return existsSync(file) ? readFileSync(file) : null;
  });
  const beforeRead = ledgerBytes();
  const preview = callMcp(readConfig, current.workspace, 'rpe_preview_json', { input_path: 'order.json' });
  assert.deepEqual(JSON.parse(preview.untrusted_json), JSON.parse(sourceBytes));
  current.filesAre();
  assert.deepEqual(ledgerBytes(), beforeRead, 'named MCP read changed the host ledger or a sidecar');
  pass('read_only', { jsonMatches: true, outputAbsent: true, originalUnchanged: true, ledgerUnchanged: true });

  async function propose(sessionId, output) {
    const text = 'format order.json as ' + output;
    const writeConfig = await config(current, sessionId, text);
    const raw = callMcp(writeConfig, current.workspace, 'rpe_start_task', {
      task: text, input_path: 'order.json', output_path: output, style: 'pretty',
    });
    assert.equal(raw.status, 'awaiting_confirmation');
    assert.ok(raw.operation_id);
    const draft = await current.service.adoptMcpTask(ownerId, {
      operationId: raw.operation_id, sessionId, workspace: current.workspace, profile,
    });
    assert.ok(draft, 'Oria does not recognize proposed operation for this fixture');
    assert.equal(draft.operationId, raw.operation_id);
    assert.equal(draft.status, 'awaiting_confirmation');
    assert.equal(draft.confirmationId, null);
    assert.equal(draft.runId, null);
    assert.equal(draft.source?.raw, text);
    assert.deepEqual(draft.draft?.execution,
      { input_path: 'order.json', output_path: output, style: 'pretty' });
    assert.match(draft.digest, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(draft.generation));
    current.filesAre();
    return draft;
  }

  const declined = await propose('decline-session', 'declined.json');
  pass('copy_pending', { receipt: declined.status, digestReadBack: true, outputAbsent: true });
  const cancellation = await current.service.cancelTask(ownerId, {
    operationId: declined.operationId,
    expectedGeneration: declined.generation,
    reason: 'Declined by the synthetic reviewer',
  });
  assert.equal(cancellation.status, 'cancelled');
  const declinedReadback = await current.service.showTask(ownerId, {
    operationId: declined.operationId,
  });
  assert.equal(declinedReadback.status, 'cancelled');
  assert.equal(declinedReadback.confirmationId, null);
  assert.equal(declinedReadback.runId, null);
  current.filesAre();
  pass('declined_no_write', { receipt: declinedReadback.status, outputAbsent: true });

  const approvalInput = await propose('approval-session', 'approved.json');
  assert.notEqual(approvalInput.operationId, declined.operationId);
  const confirmed = await current.service.confirmTask(ownerId, {
    operationId: approvalInput.operationId, digest: approvalInput.digest,
    generation: approvalInput.generation,
  });
  assert.equal(confirmed.status, 'confirmed');
  assert.ok(confirmed.confirmationId);
  assert.equal(confirmed.runId, null);
  current.filesAre();
  pass('approval_is_not_execution', { receipt: confirmed.status, outputAbsent: true });

  const receipt = await current.service.executeOperation(ownerId, approvalInput.operationId);
  assert.equal(receipt.status, 'succeeded', JSON.stringify(receipt.errors));
  assert.equal(receipt.operationId, approvalInput.operationId);
  assert.ok(receipt.runId);
  assert.deepEqual(JSON.parse(readFileSync(join(current.workspace, 'approved.json'), 'utf8')),
    JSON.parse(sourceBytes));
  current.filesAre('approved.json');
  pass('approved_copy', { receipt: receipt.status, jsonMatches: true, originalUnchanged: true });
} finally {
  current.service.dispose();
}

const legacy = newerLedger('release', release);
try {
  const old = await legacy.service.setEnabled(ownerId, true);
  assert.equal(old.available, true);
  assert.equal(old.rpeHostVersion, '2.4.2');
  assert.equal(old.capabilities?.scopedJson ?? false, false);
  assert.equal(await config(legacy, 'old-read', 'preview order.json'), null);
  assert.equal(await config(legacy, 'old-copy', 'format order.json as approved.json'), null);
  const explicit = await config(legacy, 'old-explicit', '[RPE] pretty order.json approved.json');
  assert.equal(explicit === null, true, 'legacy Host must not start a scoped explicit request');
  const previewOnly = await config(legacy, 'old-preview-only', 'please format order.json');
  assert.equal(previewOnly === null, true, 'legacy Host must not start an unsupported preview scope');
  const ordinary = await config(legacy, 'old-normal', 'Hello');
  assert.ok(ordinary && !ordinary.args.includes('--proposal-scope'), 'ordinary old Host remains available');
  const child = spawnSync(ordinary.command, ordinary.args, {
    cwd: legacy.workspace, env: ordinary.env, encoding: 'utf8', timeout: 20_000,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'legacy-control', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ].map(JSON.stringify).join('\n') + '\n',
  });
  assert.equal(child.status, 0, child.stderr);
  const seen = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(seen.find(row => row.id === 2)?.result?.tools?.some(tool => tool.name === 'rpe_capabilities'));
  pass('old_host_explicit_and_preview_blocked', { noCompatibilityFallback: true });
  pass('old_host_ordinary_mcp', { stableRoute: true });
  legacy.filesAre();
  pass('old_host_no_named_scope', { outputAbsent: true, oldHost: old.rpeHostVersion });
} finally {
  legacy.service.dispose();
}

console.log(JSON.stringify({
  schema: 'oria-rpe-p8-integration/v1',
  oriaCommit,
  rpeCommit,
  legacyWheelSha256: releaseHash,
  candidateVersion: currentStatus.rpeHostVersion,
  passed: gates.length,
  gates,
  boundary: 'Synthetic Oria main-process service plus RPE Host/MCP subprocesses; no GUI or model.',
}, null, 2));
