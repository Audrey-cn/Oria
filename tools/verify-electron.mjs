/* global window, document */

import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright';
import { startSshLoopback } from './ssh-loopback-fixture.mjs';

import {
  applyVerificationExitCode,
  extractTerminalCompletion,
  isExpectedProjectRecord,
  summarizeVerificationChecks,
  unwrapMcpConnections,
  waitForMainRenderer,
} from './verify-electron-contract.mjs';

const execFileAsync = promisify(execFile);
const outputDir = path.resolve(process.cwd(), '..', '.log', 'electron-verify');
const reportPath = path.join(outputDir, 'latest.json');
const screenshotPath = path.join(outputDir, 'latest.png');

async function runCheck(name, fn, results) {
  try {
    const result = await fn();
    results.push({ name, status: 'pass', reason: '', result: result ?? undefined });
    console.log(`  ✅ ${name}`);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    results.push({ name, status: 'fail', reason });
    console.log(`  ❌ ${name}: ${reason}`);
  }
}

function skipCheck(name, reason, results) {
  results.push({ name, status: 'skip', reason });
  console.log(`  ⏭️  ${name}: ${reason}`);
}

function encodedTerminalMarkerCommand(marker) {
  if (process.platform === 'win32') {
    const encoded = Buffer.from(marker, 'utf8').toString('base64');
    return `[Console]::Write([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))\r`;
  }
  const octal = [...Buffer.from(marker, 'utf8')]
    .map((byte) => `\\${byte.toString(8).padStart(3, '0')}`)
    .join('');
  return `printf '${octal}'\n`;
}

async function waitForTerminalSnapshot(page, taskSessionId, terminalSessionId, marker) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const snapshot = await page.evaluate(
      async ({ taskSessionId }) => {
        const terminal = window.electronAPI.terminal;
        if (!terminal) throw new Error('terminal API unavailable');
        return terminal.reconnect({ taskSessionId });
      },
      { taskSessionId }
    );
    const session = snapshot.sessions.find((item) => item.sessionId === terminalSessionId);
    const output =
      session?.events
        .filter((event) => event.kind === 'data')
        .map((event) => event.data)
        .join('') ?? '';
    if (session && output.includes(marker)) return session;
    await page.waitForTimeout(100);
  }
  throw new Error(
    `Timed out waiting for live terminal ${terminalSessionId} marker after reconnect.`
  );
}

async function isFeatureEnabled(page, flag) {
  return page.evaluate(
    async (name) => window.electronAPI.featureFlags?.isEnabled(name) ?? false,
    flag
  );
}

async function getMcpConnections(page) {
  const snapshot = await page.evaluate(() => window.electronAPI.mcp.getConnections());
  return unwrapMcpConnections(snapshot);
}

async function waitForMcpConnection(page, name, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  let matched;
  while (Date.now() < deadline) {
    const connections = await getMcpConnections(page);
    matched = connections.find((connection) => connection.server.name === name);
    if (matched?.server.status === 'connected' && matched.server.tools?.length) break;
    await page.waitForTimeout(250);
  }
  return matched;
}

async function readRequestBody(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body;
}

function writeSse(response, chunks) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    Connection: 'keep-alive',
    'Cache-Control': 'no-cache',
  });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function startMcpToolFixtureServer() {
  const marker = 'MCP-TOOL-REGISTRY-ECHO-OK';
  const expectedToolOutput = 'echo:mainline-ok';
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      const payload = JSON.parse(await readRequestBody(request));
      const toolNames = Array.isArray(payload.tools)
        ? payload.tools
            .map((tool) => tool?.function?.name)
            .filter((name) => typeof name === 'string')
        : [];
      const toolResults = Array.isArray(payload.messages)
        ? payload.messages
            .filter((message) => message?.role === 'tool')
            .map((message) => String(message.content ?? ''))
        : [];
      requests.push({ path: request.url, toolNames, toolResults });

      if (toolResults.length === 0) {
        const echoToolName = toolNames.find((name) => name.endsWith('_echo'));
        if (!echoToolName) {
          response.writeHead(400, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: 'MCP echo tool was not sent to the model.' }));
          return;
        }
        writeSse(response, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'verify-mcp-echo-call',
                      type: 'function',
                      function: {
                        name: echoToolName,
                        arguments: JSON.stringify({ text: 'mainline-ok' }),
                      },
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
        return;
      }

      const toolRoundTripPassed = toolResults.some((result) => result.includes(expectedToolOutput));
      writeSse(response, [
        {
          choices: [
            {
              delta: {
                content: toolRoundTripPassed
                  ? marker
                  : `MCP-TOOL-REGISTRY-ECHO-FAILED:${toolResults.join('|')}`,
              },
            },
          ],
        },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
      ]);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('MCP tool fixture model server failed to bind.');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    marker,
    expectedToolOutput,
    requests,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

async function run() {
  const sshFixture = process.platform === 'darwin' ? await startSshLoopback() : undefined;
  try {
    await runWithFixture(sshFixture);
  } finally {
    await sshFixture?.close();
  }
}

async function runWithFixture(sshFixture) {
  await mkdir(outputDir, { recursive: true });
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'new-cc-electron-verify-'));

  const electronApiChecks = [];
  const ipcChecks = [];
  const terminalChecks = [];
  const capabilityChecks = [];
  const uiChecks = [];
  const pageErrors = [];
  const consoleErrors = [];

  console.log('Launching Electron app...\n');

  let app;
  try {
    app = await electron.launch({
      args: [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        `--user-data-dir=${userDataDir}`,
        process.cwd(),
      ],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        ...(sshFixture
          ? {
              PATH: `${sshFixture.root}:${process.env.PATH}`,
              SHELL: '/bin/zsh',
              ZDOTDIR: sshFixture.root,
            }
          : {}),
        NEW_CC_E2E: '1',
        // This verifier exercises the native agent, MCP and terminal handlers.
        // The Oria Core authority has its own Playwright suite and IPC surface.
        NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev',
        // Fail closed if our native view cannot attach. Never discover a user's browser.
        ORIA_BROWSER_TIER: 'builtin',
        ORIA_ALLOW_PLAYWRIGHT_AUTO_DOWNLOAD: '0',
        NEW_CC_SYSTEM_CDP_ENDPOINT: 'http://127.0.0.1:0',
      },
    });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`Failed to launch Electron: ${reason}`);
    const report = {
      ok: false,
      status: {
        electron: `Electron launch failed: ${reason}`,
        ipc: 'Electron IPC smoke: not reached',
        note: 'Agent remote E2E still requires configured provider/API key',
      },
      electronApiChecks: [],
      ipcChecks: [],
      terminalChecks: [],
      uiChecks: [],
      pageErrors: [],
      consoleErrors: [reason],
    };
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  try {
    await verifyLegacyIpc({
      app,
      sshFixture,
      electronApiChecks,
      ipcChecks,
      terminalChecks,
      capabilityChecks,
      pageErrors,
      consoleErrors,
    });
  } finally {
    await app.close();
    await rm(userDataDir, { recursive: true, force: true });
  }

  // Only the Oria Core authority renders the production workspace. Give it
  // its own profile so legacy fixtures cannot seed its first-run state.
  const uiProfile = await mkdtemp(path.join(os.tmpdir(), 'oria-workspace-verify-'));
  let workspace;
  try {
    workspace = await electron.launch({
      args: [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        `--user-data-dir=${uiProfile}`,
        process.cwd(),
      ],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      },
    });
    const page = await waitForMainRenderer(workspace);
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    await page.waitForLoadState('domcontentloaded');
    const initialized = await page.evaluate(() =>
      window.electronAPI.oriaCoreInitialization.initialize({ mode: 'fresh' })
    );
    if (!initialized.ok) throw new Error(`Workspace initialization failed: ${initialized.error}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-shell-header-title]').waitFor({ state: 'visible', timeout: 15_000 });
    await page
      .locator('[data-shell-toggle-sidebar]')
      .waitFor({ state: 'attached', timeout: 15_000 });
    await page
      .locator('footer [data-composer-input]')
      .waitFor({ state: 'visible', timeout: 15_000 });
    await verifyUi(page, uiChecks);
  } finally {
    await workspace?.close();
    await rm(uiProfile, { recursive: true, force: true });
  }

  // --- Determine overall status ---
  const allChecks = [
    ...electronApiChecks,
    ...ipcChecks,
    ...capabilityChecks,
    ...terminalChecks,
    ...uiChecks,
  ];
  const { failedCount, passedCount, skippedCount } = summarizeVerificationChecks(allChecks);
  const allPassed = failedCount === 0;
  const skipSuffix = skippedCount > 0 ? ` (${skippedCount} skipped)` : '';

  const electronStatus = allPassed
    ? `Electron smoke passed${skipSuffix}`
    : `Electron smoke: ${failedCount} failed, ${passedCount} passed`;
  const ipcFailed = ipcChecks.filter((c) => c.status === 'fail').length;
  const ipcStatus =
    ipcFailed === 0 ? 'Electron IPC smoke passed' : `Electron IPC smoke: ${ipcFailed} failed`;
  const terminalFailed = terminalChecks.filter((c) => c.status === 'fail').length;
  const terminalStatus =
    terminalFailed === 0
      ? 'Terminal sentinel passed'
      : `Terminal sentinel: ${terminalFailed} failed`;
  const capabilityFailed = capabilityChecks.filter((c) => c.status === 'fail').length;
  const capabilitySkipped = capabilityChecks.filter((c) => c.status === 'skip').length;
  const capabilitySkipSuffix = capabilitySkipped > 0 ? ` (${capabilitySkipped} skipped)` : '';
  const capabilityStatus =
    capabilityFailed === 0
      ? `Mainline capability E2E passed${capabilitySkipSuffix}`
      : `Mainline capability E2E: ${capabilityFailed} failed`;

  const report = {
    ok: allPassed,
    status: {
      electron: electronStatus,
      ipc: ipcStatus,
      capabilities: capabilityStatus,
      terminal: terminalStatus,
      note: 'Agent remote E2E still requires configured provider/API key',
    },
    electronApiChecks,
    ipcChecks,
    capabilityChecks,
    terminalChecks,
    uiChecks,
    pageErrors,
    consoleErrors,
  };

  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n--- Summary ---');
  console.log(`Electron: ${electronStatus}`);
  console.log(`IPC: ${ipcStatus}`);
  console.log(`Capabilities: ${capabilityStatus}`);
  console.log(`Terminal: ${terminalStatus}`);
  console.log(`Note: ${report.status.note}`);
  console.log(`\nReport: ${reportPath}`);
  console.log(`Screenshot: ${screenshotPath}`);

  applyVerificationExitCode(allChecks);
}

async function verifyLegacyIpc({
  app,
  sshFixture,
  electronApiChecks,
  ipcChecks,
  terminalChecks,
  capabilityChecks,
  pageErrors,
  consoleErrors,
}) {
  const page = await waitForMainRenderer(app);

  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2000);

  // --- 1. Electron API existence checks ---
  console.log('--- Electron API Checks ---\n');

  const apiNames = [
    'electronAPI',
    'electronAPI.ping',
    'electronAPI.getAppVersion',
    'electronAPI.agent',
    'electronAPI.tool',
    'electronAPI.plugins',
    'electronAPI.connectors',
    'electronAPI.connectors.getSnapshot',
    'electronAPI.connectors.grantHookConsent',
    'electronAPI.connectors.revokeHookConsent',
    'electronAPI.connectors.getHookAudit',
    'electronAPI.proposalLedger',
    'electronAPI.automations',
    'electronAPI.modelSettings',
    'electronAPI.modelSettings.diagnoseProvider',
    'electronAPI.modelSettings.diagnoseProviderDraft',
    'electronAPI.database',
    'electronAPI.store',
    'electronAPI.terminal',
    'electronAPI.changeTracker',
    'electronAPI.filesystem',
    'electronAPI.notifications',
    'electronAPI.mcp',
    'electronAPI.browser',
    'electronAPI.computerUse',
    'electronAPI.gitPanel',
    'electronAPI.worktree',
    'electronAPI.ssh',
    'electronAPI.sandbox',
    'electronAPI.logger',
  ];

  for (const apiPath of apiNames) {
    await runCheck(
      `API exists: ${apiPath}`,
      async () => {
        const exists = await page.evaluate((p) => {
          const parts = p.split('.');
          let obj = window;
          for (const part of parts) {
            if (obj == null || typeof obj !== 'object') return false;
            obj = obj[part];
          }
          return obj !== undefined && obj !== null;
        }, apiPath);
        if (!exists) throw new Error(`${apiPath} is not exposed on window`);
      },
      electronApiChecks
    );
  }

  // --- 2. IPC round-trip checks ---
  console.log('\n--- IPC Round-trip Checks ---\n');

  await runCheck(
    'IPC: ping',
    async () => {
      const result = await page.evaluate(() => window.electronAPI.ping());
      if (result !== 'pong') throw new Error(`Expected "pong", got "${result}"`);
      return result;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: app:get-version',
    async () => {
      const version = await page.evaluate(() => window.electronAPI.getAppVersion());
      if (typeof version !== 'string' || version.length === 0) {
        throw new Error(`Expected version string, got "${version}"`);
      }
      return version;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: tool:get-run-mode',
    async () => {
      const policy = await page.evaluate(() => window.electronAPI.tool.getRunMode());
      if (typeof policy !== 'object' || policy === null) {
        throw new Error(`Expected policy object, got ${JSON.stringify(policy)}`);
      }
      if (!['strict', 'standard', 'free'].includes(policy.runMode)) {
        throw new Error(`Invalid Run Mode ${JSON.stringify(policy.runMode)}`);
      }
      if (policy.policyVersion !== 'newcc-permission-v1') {
        throw new Error(`Unexpected policy version ${JSON.stringify(policy.policyVersion)}`);
      }
      return policy;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: tool:classify-risk (safe command)',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.tool.classifyRisk('automation-shell', { command: 'git status' })
      );
      if (typeof result !== 'object' || result === null) {
        throw new Error(`Expected risk object, got ${JSON.stringify(result)}`);
      }
      if (!result.risk || !result.category || !result.reason) {
        throw new Error(`Missing risk/category/reason in ${JSON.stringify(result)}`);
      }
      return result;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: tool:get-capabilities',
    async () => {
      const capabilities = await page.evaluate(() => window.electronAPI.tool.getCapabilities());
      if (!Array.isArray(capabilities)) {
        throw new Error(`Expected array, got ${typeof capabilities}`);
      }
      return `count=${capabilities.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: plugins:list',
    async () => {
      const result = await page.evaluate(() => window.electronAPI.plugins.list());
      if (typeof result !== 'object' || result === null) {
        throw new Error(`Expected object, got ${typeof result}`);
      }
      if (!Array.isArray(result.plugins)) {
        throw new Error(`Expected result.plugins to be array, got ${typeof result.plugins}`);
      }
      return `count=${result.plugins.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: connector Hook audit safe page',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.connectors.getHookAudit({ limit: 10 })
      );
      if (typeof result !== 'object' || result === null || !Array.isArray(result.records)) {
        throw new Error('Expected a Connector Hook audit page.');
      }
      if (
        /token|credential|account|command|workspace|path|prompt|secret/i.test(
          JSON.stringify(result)
        )
      ) {
        throw new Error('Connector Hook audit page contains forbidden material.');
      }
      return `count=${result.records.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: automations:list',
    async () => {
      const result = await page.evaluate(() => window.electronAPI.automations.list());
      if (typeof result !== 'object' || result === null) {
        throw new Error(`Expected object, got ${typeof result}`);
      }
      if (!Array.isArray(result.automations)) {
        throw new Error(
          `Expected result.automations to be array, got ${typeof result.automations}`
        );
      }
      return `count=${result.automations.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: settings:get',
    async () => {
      const settings = await page.evaluate(() => window.electronAPI.modelSettings.get());
      if (typeof settings !== 'object' || settings === null) {
        throw new Error(`Expected object, got ${typeof settings}`);
      }
      return Object.keys(settings).join(',');
    },
    ipcChecks
  );

  await runCheck(
    'IPC: settings:provider:diagnose',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.modelSettings.diagnoseProvider('__new_cc_verify_missing_provider__')
      );
      if (typeof result !== 'object' || result === null) {
        throw new Error(`Expected object, got ${typeof result}`);
      }
      if (result.ok !== false || result.providerId !== '__new_cc_verify_missing_provider__') {
        throw new Error(`Unexpected diagnostic result: ${JSON.stringify(result)}`);
      }
      return result.error || 'diagnostic returned';
    },
    ipcChecks
  );

  await runCheck(
    'IPC: settings:provider:diagnose-draft',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.modelSettings.diagnoseProviderDraft({
          providerId: '__new_cc_verify_draft_provider__',
          providerType: '__new_cc_verify_unknown__',
          baseUrl: '',
        })
      );
      if (typeof result !== 'object' || result === null) {
        throw new Error(`Expected object, got ${typeof result}`);
      }
      if (result.ok !== false || result.providerId !== '__new_cc_verify_draft_provider__') {
        throw new Error(`Unexpected draft diagnostic result: ${JSON.stringify(result)}`);
      }
      return result.error || 'draft diagnostic returned';
    },
    ipcChecks
  );

  await runCheck(
    'IPC: database:get-all-sessions',
    async () => {
      const sessions = await page.evaluate(() => window.electronAPI.database.getAllSessions());
      if (!Array.isArray(sessions)) {
        throw new Error(`Expected array, got ${typeof sessions}`);
      }
      return `count=${sessions.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: database:has-sessions',
    async () => {
      const has = await page.evaluate(() => window.electronAPI.database.hasSessions());
      if (typeof has !== 'boolean') {
        throw new Error(`Expected boolean, got ${typeof has}`);
      }
      return String(has);
    },
    ipcChecks
  );

  await runCheck(
    'IPC: database:get-projects',
    async () => {
      const projects = await page.evaluate(() => window.electronAPI.database.getProjects());
      if (!Array.isArray(projects)) {
        throw new Error(`Expected array, got ${typeof projects}`);
      }
      return `count=${projects.length}`;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: database:run-events round-trip',
    async () => {
      const result = await page.evaluate(async () => {
        const sessionId = `verify-run-events-${Date.now()}`;
        const eventId = `verify-event-${Date.now()}`;
        const timestamp = new Date().toISOString();
        await window.electronAPI.database.createSession({
          id: sessionId,
          title: 'Verify run events',
          description: 'Created by verify-electron.mjs',
          mode: 'auto',
          workspaceKind: 'projectless',
        });
        await window.electronAPI.database.replaceRunEvents(sessionId, [
          {
            id: eventId,
            event_json: JSON.stringify({
              id: eventId,
              sessionId,
              kind: 'plan',
              title: 'Verify persisted run event',
              status: 'complete',
              timestamp,
            }),
            timestamp,
          },
        ]);
        const events = await window.electronAPI.database.getRunEvents(sessionId);
        await window.electronAPI.database.deleteSession(sessionId);
        return events;
      });
      if (!Array.isArray(result) || result.length !== 1) {
        throw new Error(`Expected one persisted run event, got ${JSON.stringify(result)}`);
      }
      if (!result[0].event_json.includes('Verify persisted run event')) {
        throw new Error(`Unexpected run event payload: ${JSON.stringify(result[0])}`);
      }
      return result[0].id;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: store:sessions:get',
    async () => {
      const sessions = await page.evaluate(() => window.electronAPI.store.getSessions());
      return typeof sessions;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: store:settings:get',
    async () => {
      const settings = await page.evaluate(() => window.electronAPI.store.getSettings());
      return typeof settings;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: proposal-ledger record/decide/list',
    async () => {
      const result = await page.evaluate(async () => {
        const suffix = Date.now();
        const proposal = await window.electronAPI.proposalLedger.record({
          sessionId: `verify-proposal-${suffix}`,
          runId: 'verify-run',
          stepId: 'verify-step',
          kernelId: 'verify-kernel',
          kind: 'memory',
          scope: 'project',
          content: `Verify proposal ledger ${suffix}`,
          reason: 'Electron smoke test',
        });
        const decided = await window.electronAPI.proposalLedger.decide(proposal.id, 'archived');
        const listed = await window.electronAPI.proposalLedger.list({
          sessionId: proposal.sessionId,
        });
        return { proposal, decided, listed };
      });
      if (result.decided.status !== 'archived') {
        throw new Error(`Expected archived proposal, got ${JSON.stringify(result.decided)}`);
      }
      if (!Array.isArray(result.listed) || result.listed.length !== 1) {
        throw new Error(`Expected one listed proposal, got ${JSON.stringify(result.listed)}`);
      }
      return result.decided.id;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: proposal-ledger apply skill draft',
    async () => {
      const result = await page.evaluate(async () => {
        const suffix = Date.now();
        const proposal = await window.electronAPI.proposalLedger.record({
          sessionId: `verify-skill-proposal-${suffix}`,
          runId: 'verify-run',
          stepId: 'verify-skill-step',
          kernelId: 'verify-kernel',
          kind: 'skill',
          name: `Verify Skill ${suffix}`,
          content: 'Use structured proposal ledger apply smoke tests.',
          reason: 'Electron smoke test',
        });
        await window.electronAPI.proposalLedger.decide(proposal.id, 'approved');
        return window.electronAPI.proposalLedger.apply(proposal.id);
      });
      if (result.status !== 'applied' || !result.appliedTarget) {
        throw new Error(`Expected applied proposal, got ${JSON.stringify(result)}`);
      }
      return result.appliedTarget;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: context-engine:record-tool-digest',
    async () => {
      const result = await page.evaluate(async () => {
        const sessionId = `verify-context-${Date.now()}`;
        await window.electronAPI.database.createSession({
          id: sessionId,
          title: 'Verify context digest',
          description: 'Created by verify-electron.mjs',
          mode: 'code',
        });
        return window.electronAPI.contextEngine.recordToolDigest({
          sessionId,
          runId: 'verify-run',
          stepId: 'verify-step',
          toolName: 'verify.tool',
          status: 'complete',
          input: { command: 'echo verify' },
          rawResult: 'verify output',
        });
      });
      if (!result || typeof result !== 'object') {
        throw new Error(`Expected digest object, got ${JSON.stringify(result)}`);
      }
      if (result.tool_name !== 'verify.tool' || result.status !== 'complete') {
        throw new Error(`Unexpected digest payload: ${JSON.stringify(result)}`);
      }
      return result.digest;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: notifications:show',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.notifications.show({
          title: 'New CC Electron notification check',
          body: 'Notification IPC is connected.',
          type: 'info',
        })
      );
      if (!result || typeof result !== 'object') {
        throw new Error(`Expected notification result object, got ${JSON.stringify(result)}`);
      }
      if (!result.success) {
        throw new Error(result.error || 'Notification IPC returned success=false');
      }
      if (result.supported === false) {
        throw new Error('Electron reported notifications are not supported');
      }
      return result;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: agent:create-sub-task',
    async () => {
      const result = await page.evaluate(async () => {
        const parent = await window.electronAPI.agent.createSubTask(
          'coordinator',
          'Verify sub-agent IPC parent',
          'Own the verification child task.'
        );
        if (!parent?.id) {
          throw new Error(`Sub-task parent creation failed: ${JSON.stringify(parent)}`);
        }
        const task = await window.electronAPI.agent.createSubTask(
          'worker',
          'Verify sub-agent IPC wiring',
          'Return a short verification message.',
          parent.id,
          undefined
        );
        if (!task?.id) {
          throw new Error(`Sub-task child creation failed: ${JSON.stringify(task)}`);
        }
        const siblings = await window.electronAPI.agent.getSubTasks(parent.id);
        const cancel = await window.electronAPI.agent.cancelSubTask(parent.id);
        return { parent, task, siblings, cancel };
      });
      if (!result.task || result.task.prompt !== 'Return a short verification message.') {
        throw new Error(`Unexpected sub-task payload: ${JSON.stringify(result)}`);
      }
      if (!Array.isArray(result.siblings) || result.siblings.length < 1) {
        throw new Error(
          `Sub-task lookup did not return the created task: ${JSON.stringify(result)}`
        );
      }
      if (!result.cancel?.cancelled) {
        throw new Error(`Sub-task cancel failed: ${JSON.stringify(result)}`);
      }
      return result.task.id;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: agent sendMessage uses selected provider/model guard',
    async () => {
      const result = await page.evaluate(() =>
        window.electronAPI.agent.sendMessage({
          sessionId: `verify-agent-model-${Date.now()}`,
          message: 'Verify selected provider/model guard.',
          modelProvider: 'gemini',
          modelName: 'gemini-2.0-flash',
        })
      );
      if (!result || typeof result !== 'object') {
        throw new Error(`Expected agent response object, got ${JSON.stringify(result)}`);
      }
      if (result.source !== 'fallback') {
        throw new Error(`Expected fallback guard response, got ${JSON.stringify(result)}`);
      }
      if (!String(result.content || '').includes('provider "gemini"')) {
        throw new Error(`Expected Gemini provider guard message, got ${JSON.stringify(result)}`);
      }
      return result.source;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: mcp add/update/remove disabled server',
    async () => {
      const name = `verify-mcp-${Date.now()}`;
      const created = await page.evaluate(async (serverName) => {
        return window.electronAPI.mcp.addServer(serverName, {
          type: 'stdio',
          command: 'node',
          args: ['--version'],
          disabled: true,
        });
      }, name);
      const updated = await page.evaluate(async (serverName) => {
        return window.electronAPI.mcp.updateServer(serverName, {
          type: 'stdio',
          command: 'node',
          args: ['--help'],
          disabled: true,
        });
      }, name);
      const connections = await getMcpConnections(page);
      const matched = connections.find((connection) => connection.server.name === name);
      const removed = await page.evaluate(
        async (serverName) => window.electronAPI.mcp.removeServer(serverName),
        name
      );
      const result = { created, updated, matched, removed };
      if (!result.created?.ok || !result.updated?.ok || !result.removed?.ok) {
        throw new Error(`MCP lifecycle returned an error: ${JSON.stringify(result)}`);
      }
      if (!result.matched || result.matched.server.config?.command !== 'node') {
        throw new Error(`MCP connection was not visible after update: ${JSON.stringify(result)}`);
      }
      return result.matched.server.name;
    },
    ipcChecks
  );

  await runCheck(
    'IPC: MCP renderer direct tool execution is rejected',
    async () => {
      const serverPath = path.resolve(process.cwd(), 'tools/mcp-live-echo-server.mjs');
      const name = `verify-mcp-live-${Date.now()}`;
      const created = await page.evaluate(
        async ({ serverPath, name }) => {
          return window.electronAPI.mcp.addServer(name, {
            type: 'stdio',
            command: 'node',
            args: [serverPath],
            disabled: false,
          });
        },
        { serverPath, name }
      );

      const matched = await waitForMcpConnection(page, name);
      const toolResult = await page.evaluate(async (serverName) => {
        const tools = await window.electronAPI.mcp.getTools();
        const echoTool = tools.find((tool) => tool.name === 'echo');
        let directCallRejected = false;
        let directCallError = '';
        if (echoTool) {
          try {
            await window.electronAPI.mcp.callTool(serverName, 'echo', { text: 'ok' });
          } catch (error) {
            directCallRejected = true;
            directCallError = error instanceof Error ? error.message : String(error);
          }
        }
        return { tools, directCallRejected, directCallError };
      }, name);
      const removed = await page.evaluate(
        async (serverName) => window.electronAPI.mcp.removeServer(serverName),
        name
      );
      const result = { created, matched, ...toolResult, removed };

      if (!result.created?.ok || !result.removed?.ok) {
        throw new Error(`MCP live lifecycle returned an error: ${JSON.stringify(result)}`);
      }
      if (result.matched?.server.status !== 'connected') {
        throw new Error(`MCP live server did not connect: ${JSON.stringify(result.matched)}`);
      }
      if (!result.tools?.some((tool) => tool.name === 'echo')) {
        throw new Error(`MCP live echo tool was not discovered: ${JSON.stringify(result.tools)}`);
      }
      if (!result.directCallRejected) {
        throw new Error(`Renderer MCP direct call did not reject: ${JSON.stringify(result)}`);
      }
      if (!/tool registry|renderer/i.test(result.directCallError)) {
        throw new Error(
          `Renderer MCP rejection did not identify the security boundary: ${result.directCallError}`
        );
      }
      return 'stdio connected; echo discovered; renderer execution rejected';
    },
    ipcChecks
  );

  // --- 3. Mainline capability E2E checks ---
  console.log('\n--- Mainline Capability E2E Checks ---\n');

  await runCheck(
    'V-2: Agent/Tool Registry MCP discover -> call -> result writeback',
    async () => {
      const fixture = await startMcpToolFixtureServer();
      const serverPath = path.resolve(process.cwd(), 'tools/mcp-live-echo-server.mjs');
      const name = `verify-agent-mcp-${Date.now()}`;
      const sessionId = `verify-agent-mcp-session-${Date.now()}`;
      try {
        const created = await page.evaluate(
          async ({ name, serverPath }) =>
            window.electronAPI.mcp.addServer(name, {
              type: 'stdio',
              command: 'node',
              args: [serverPath],
              disabled: false,
            }),
          { name, serverPath }
        );
        const matched = await waitForMcpConnection(page, name);
        const result = await page.evaluate(
          async ({ name, sessionId, created, matched, baseUrl, marker }) => {
            const discovered = await window.electronAPI.mcp.discoverTools(name);
            const tools = await window.electronAPI.mcp.getTools();
            await window.electronAPI.database.createSession({
              id: sessionId,
              title: 'Verify Agent MCP round trip',
              description: 'Created by verify-electron.mjs',
              mode: 'code',
              workspaceKind: 'projectless',
            });
            await window.electronAPI.modelSettings.setProviderConfig({
              providerId: 'verify-mcp-openai',
              providerType: 'openai-compatible',
              displayName: 'Verify MCP OpenAI fixture',
              baseUrl,
              chatCompletionPath: '/v1/chat/completions',
              apiKey: 'fixture-no-cost-key',
              models: [{ id: 'verify-mcp-model', name: 'Verify MCP model' }],
            });
            await window.electronAPI.modelSettings.set({
              modelProvider: 'verify-mcp-openai',
              modelName: 'verify-mcp-model',
              temperature: 0,
              maxTokens: 64,
            });
            const runMode = await window.electronAPI.tool.setRunMode('strict');
            if (runMode?.runMode !== 'strict' || runMode?.policyVersion !== 'newcc-permission-v1') {
              throw new Error(`Strict Run Mode was not acknowledged: ${JSON.stringify(runMode)}`);
            }

            const approvals = [];
            const runEvents = [];
            const unsubscribeApproval = window.electronAPI.tool.onRequestApproval(
              async (request) => {
                if (request.sessionId !== sessionId) return;
                approvals.push({ toolName: request.toolName, riskCategory: request.riskCategory });
                await window.electronAPI.tool.resolve(request.toolCallId, 'allow-once');
              }
            );
            const unsubscribeEvents = window.electronAPI.agent.onRunEvent((event) => {
              if (event.sessionId === sessionId) runEvents.push(event);
            });

            try {
              const response = await window.electronAPI.agent.sendMessage({
                sessionId,
                mode: 'code',
                message:
                  'Use the available MCP echo tool exactly once with text mainline-ok, then report the result.',
                modelProvider: 'verify-mcp-openai',
                modelName: 'verify-mcp-model',
              });
              return {
                created,
                matched,
                discovered,
                tools,
                approvals,
                runEvents,
                response,
                marker,
              };
            } finally {
              unsubscribeApproval?.();
              unsubscribeEvents();
              await window.electronAPI.mcp.removeServer(name).catch(() => undefined);
              await window.electronAPI.database.deleteSession(sessionId).catch(() => undefined);
            }
          },
          {
            name,
            sessionId,
            created,
            matched,
            baseUrl: fixture.baseUrl,
            marker: fixture.marker,
          }
        );

        if (!result.created?.ok) {
          throw new Error(`MCP lifecycle failed: ${JSON.stringify(result.created)}`);
        }
        if (result.matched?.server.status !== 'connected') {
          throw new Error(`MCP server did not connect: ${JSON.stringify(result.matched)}`);
        }
        if (!result.tools?.some((tool) => tool.name === 'echo')) {
          throw new Error(`MCP tool list did not include echo: ${JSON.stringify(result.tools)}`);
        }
        const requestedEchoTool = fixture.requests[0]?.toolNames?.find((name) =>
          name.endsWith('_echo')
        );
        if (!requestedEchoTool) {
          throw new Error(
            `Agent model request did not receive the MCP echo tool: ${JSON.stringify(fixture.requests)}`
          );
        }
        if (!result.approvals.some((approval) => approval.toolName === requestedEchoTool)) {
          throw new Error(
            `Tool Registry approval was not requested for ${requestedEchoTool}: ${JSON.stringify(result.approvals)}`
          );
        }
        const toolResultWrittenBack = fixture.requests.some((request) =>
          request.toolResults?.some((toolResult) => toolResult.includes(fixture.expectedToolOutput))
        );
        if (!toolResultWrittenBack) {
          throw new Error(
            `MCP result was not written back to the model: ${JSON.stringify(fixture.requests)}`
          );
        }
        if (!String(result.response?.content ?? '').includes(fixture.marker)) {
          throw new Error(
            `Agent did not complete after MCP result writeback: ${JSON.stringify(result.response)}`
          );
        }
        if (
          !result.runEvents.some(
            (event) => event.toolName === requestedEchoTool && event.status === 'complete'
          )
        ) {
          throw new Error(
            `MCP tool completion event was not emitted: ${JSON.stringify(result.runEvents)}`
          );
        }
        return `${requestedEchoTool} -> ${fixture.expectedToolOutput} -> ${fixture.marker}`;
      } finally {
        await page
          .evaluate(
            async ({ name, sessionId }) => {
              await window.electronAPI.mcp.removeServer(name).catch(() => undefined);
              await window.electronAPI.database.deleteSession(sessionId).catch(() => undefined);
            },
            { name, sessionId }
          )
          .catch(() => undefined);
        await fixture.close();
      }
    },
    capabilityChecks
  );

  await runCheck(
    'V-4: InAppBrowser CDP navigate/fill/click/screenshot',
    async () => {
      const html = [
        '<!doctype html><title>New CC CDP Verify</title>',
        '<input id="name" aria-label="name" />',
        `<button id="save" onclick="document.body.dataset.result=document.getElementById('name').value">Save</button>`,
      ].join('');
      const server = createServer((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(html);
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const scopeId = 'verify-native-browser';
      let result;
      try {
        const url = `http://127.0.0.1:${server.address().port}/`;
        // Native view selection requires the registered BrowserWindow to have
        // OS focus. Bringing the renderer tab to front alone is insufficient.
        const owner = await app.browserWindow(page);
        try {
          await owner.evaluate((win) => {
            win.show();
            win.focus();
          });
          await page.waitForFunction(() => document.hasFocus(), undefined, { timeout: 5_000 });
        } finally {
          await owner.dispose();
        }
        result = await page.evaluate(
          async ({ targetUrl, scopeId }) => {
            const { browser, browserView } = window.electronAPI;
            const opened = await browserView.open({ scopeId, url: 'about:blank' });
            if (!opened.ok) throw new Error(`Could not open native browser: ${opened.error}`);
            const attached = await browserView.setBounds({
              scopeId,
              bounds: { x: 0, y: 0, width: 900, height: 640 },
            });
            if (!attached.ok) throw new Error(`Could not attach native browser: ${attached.error}`);
            const initialized = await browser.initialize();
            const available = await browser.isAvailable();
            const viewport = await browser.setViewport({ id: 'desktop', width: 900, height: 640 });
            const navigated = await browser.navigate(targetUrl, 'domcontentloaded');
            const filled = await browser.fill('#name', 'codex-style');
            const clicked = await browser.click('#save');
            const evaluated = await browser.evaluate('document.body.dataset.result');
            const info = await browser.cdpPageInfo();
            const screenshot = await browser.captureScreenshot({
              url: targetUrl,
              title: 'cdp-verify',
            });
            const closed = await browser.close();
            return {
              initialized,
              available,
              viewport,
              navigated,
              filled,
              clicked,
              evaluated,
              info,
              screenshot: {
                ok: screenshot.ok,
                source: screenshot.source,
                hasImage: Boolean(screenshot.imageDataUrl),
              },
              closed,
            };
          },
          { targetUrl: url, scopeId }
        );
      } finally {
        await page
          .evaluate((scopeId) => window.electronAPI.browserView.close({ scopeId }), scopeId)
          .catch(() => undefined);
        server.close();
      }

      if (!result.initialized?.ok || !result.initialized.available) {
        throw new Error(`Browser runtime did not initialize: ${JSON.stringify(result)}`);
      }
      if (!result.available?.available) {
        throw new Error(`Browser runtime was not available: ${JSON.stringify(result)}`);
      }
      if (!result.navigated?.ok || !result.filled?.ok || !result.clicked?.ok) {
        throw new Error(`CDP interaction failed: ${JSON.stringify(result)}`);
      }
      if (result.evaluated?.value !== 'codex-style') {
        throw new Error(`CDP value was not updated: ${JSON.stringify(result)}`);
      }
      if (!result.info?.ok || result.info.title !== 'New CC CDP Verify') {
        throw new Error(`CDP page info failed: ${JSON.stringify(result.info)}`);
      }
      if (!result.screenshot?.ok || !result.screenshot.hasImage) {
        throw new Error(`CDP screenshot failed: ${JSON.stringify(result.screenshot)}`);
      }
      if (!result.closed?.ok) {
        throw new Error(`Browser runtime did not close: ${JSON.stringify(result.closed)}`);
      }
      return `${result.info.title} · ${result.screenshot.source}`;
    },
    capabilityChecks
  );

  if (await isFeatureEnabled(page, 'enableComputerUse')) {
    await runCheck(
      'V-5: Computer Use state and screenshot handoff',
      async () => {
        const result = await page.evaluate(async () => {
          const computer = window.electronAPI.computerUse;
          const started = await computer.start('verify computer use');
          const active = await computer.getState();
          const updated = await computer.updateScreenshot(
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lV1U1wAAAABJRU5ErkJggg=='
          );
          const withScreenshot = await computer.getState();
          const stopped = await computer.stop();
          const inactive = await computer.getState();
          return { started, active, updated, withScreenshot, stopped, inactive };
        });
        if (!result.started?.ok || !result.active?.isActive) {
          throw new Error(`Computer Use did not start: ${JSON.stringify(result)}`);
        }
        if (
          !result.updated?.ok ||
          !result.withScreenshot?.screenshotUrl?.startsWith('data:image/')
        ) {
          throw new Error(`Computer Use screenshot was not stored: ${JSON.stringify(result)}`);
        }
        if (!result.stopped?.ok || result.inactive?.isActive) {
          throw new Error(`Computer Use did not stop: ${JSON.stringify(result)}`);
        }
        return result.active.action;
      },
      capabilityChecks
    );
  } else {
    skipCheck(
      'V-5: Computer Use state and screenshot handoff',
      'feature flag enableComputerUse is disabled',
      capabilityChecks
    );
  }

  await runCheck(
    'V-6: Managed Git worktree task create/reconcile/delete',
    async () => {
      const repoDir = await mkdtemp(path.join(os.tmpdir(), 'new-cc-worktree-repo-'));
      const verifySuffix = Date.now().toString(36);
      try {
        await execFileAsync('git', ['init'], { cwd: repoDir, timeout: 10_000 });
        await execFileAsync('git', ['config', 'user.email', 'verify@example.invalid'], {
          cwd: repoDir,
          timeout: 10_000,
        });
        await execFileAsync('git', ['config', 'user.name', 'New CC Verify'], {
          cwd: repoDir,
          timeout: 10_000,
        });
        await writeFile(path.join(repoDir, 'README.md'), 'verify\n', 'utf8');
        await execFileAsync('git', ['add', 'README.md'], { cwd: repoDir, timeout: 10_000 });
        await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repoDir, timeout: 10_000 });

        const result = await page.evaluate(
          async ({ rootPath, suffix }) => {
            const projectId = `verify-worktree-project-${suffix}`;
            const sessionId = `verify-worktree-session-${suffix}`;
            const branchName = `verify-worktree-${suffix}`;
            const projectCreated = await window.electronAPI.database.createProject({
              id: projectId,
              name: 'Worktree verification',
              rootPath,
            });
            const before = await window.electronAPI.worktree.reconcileTasks();
            const begun = await window.electronAPI.worktree.beginCreate({
              projectId,
              baseRef: 'HEAD',
              branchName,
            });
            let persisted = false;
            let finalized = { ok: false, error: 'Task was not persisted.' };
            let reconciled = { ok: false, bindings: [] };
            let deleted = { ok: false, error: 'Task was not persisted.' };
            let afterDelete = { ok: false, bindings: [] };
            try {
              if (!begun.binding || !begun.creationId) {
                return { projectCreated, before, begun, persisted, finalized, reconciled, deleted };
              }
              persisted =
                (await window.electronAPI.database.createSession({
                  id: sessionId,
                  title: 'Worktree verification',
                  description: '',
                  mode: 'act',
                  projectId,
                  workspaceRoot: begun.binding.worktreeRoot,
                  workspaceKind: 'project',
                  worktreeBindingId: begun.binding.id,
                  kind: 'root',
                })) === true;
              if (!persisted) {
                return { projectCreated, before, begun, persisted, finalized, reconciled, deleted };
              }
              finalized = await window.electronAPI.worktree.finalizeCreate({
                creationId: begun.creationId,
                sessionId,
              });
              reconciled = await window.electronAPI.worktree.reconcileTasks();
              deleted = await window.electronAPI.worktree.deleteTask(sessionId);
              afterDelete = await window.electronAPI.worktree.reconcileTasks();
              return {
                projectCreated,
                before,
                begun,
                persisted,
                finalized,
                reconciled,
                deleted,
                afterDelete,
              };
            } finally {
              if (persisted && !deleted.ok) {
                await window.electronAPI.worktree.deleteTask(sessionId).catch(() => undefined);
              }
              if (!persisted && begun.creationId) {
                await window.electronAPI.worktree
                  .abortCreate(begun.creationId)
                  .catch(() => undefined);
              }
              await window.electronAPI.database.deleteProject(projectId).catch(() => undefined);
            }
          },
          { rootPath: repoDir, suffix: verifySuffix }
        );

        if (
          !isExpectedProjectRecord(result.projectCreated, {
            id: `verify-worktree-project-${verifySuffix}`,
            rootPath: repoDir,
          }) ||
          !result.before?.ok ||
          !result.begun?.ok ||
          !result.persisted ||
          !result.finalized?.ok ||
          !result.deleted?.ok
        ) {
          throw new Error(`Worktree IPC failed: ${JSON.stringify(result)}`);
        }
        const bindingId = result.begun.binding?.id;
        if (!bindingId || !result.begun.binding?.worktreeRoot) {
          throw new Error(`Managed binding was not returned: ${JSON.stringify(result.begun)}`);
        }
        if (
          !(result.reconciled?.bindings ?? []).some(
            (item) =>
              item.id === bindingId &&
              item.state === 'ready' &&
              item.ownerSessionId?.startsWith('verify-worktree-session-')
          )
        ) {
          throw new Error(
            `Created worktree did not reconcile: ${JSON.stringify(result.reconciled)}`
          );
        }
        if ((result.afterDelete?.bindings ?? []).some((item) => item.id === bindingId)) {
          throw new Error(
            `Deleted task worktree was still listed: ${JSON.stringify(result.afterDelete)}`
          );
        }
        return `${result.reconciled.bindings.length} managed worktree tasks`;
      } finally {
        await rm(repoDir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    capabilityChecks
  );

  if (await isFeatureEnabled(page, 'enableSSH')) {
    await runCheck(
      'V-7: SSH connection registry add/update/connect/disconnect/remove',
      async () => {
        const port = sshFixture?.port ?? 2222;
        const result = await page.evaluate(
          async ({ port, username, key }) => {
            const ssh = window.electronAPI.ssh;
            const added = await ssh.add({
              name: `verify-ssh-${Date.now()}`,
              host: '127.0.0.1',
              port: 22,
              username,
              authMethod: key ? 'key' : 'agent',
              keyPath: key,
            });
            const updated = added?.id
              ? await ssh.update({ id: added.id, name: `${added.name}-updated`, port })
              : undefined;
            const connected = added?.id ? await ssh.connect(added.id) : undefined;
            const disconnected = added?.id ? await ssh.disconnect(added.id) : undefined;
            const listed = await ssh.list();
            const removed = added?.id ? await ssh.remove(added.id) : undefined;
            return { added, updated, connected, disconnected, listed, removed };
          },
          { port, username: sshFixture?.username ?? 'verify', key: sshFixture?.key }
        );
        if (!result.added?.id || result.added?.ok === false) {
          throw new Error(`SSH add failed: ${JSON.stringify(result)}`);
        }
        if (result.updated?.port !== port) {
          throw new Error(`SSH update failed: ${JSON.stringify(result.updated)}`);
        }
        if (result.connected?.status !== 'connected') {
          throw new Error(`SSH connect state failed: ${JSON.stringify(result.connected)}`);
        }
        if (sshFixture) await access(path.join(sshFixture.root, 'ssh-used'));
        if (result.disconnected?.status !== 'disconnected') {
          throw new Error(`SSH disconnect state failed: ${JSON.stringify(result.disconnected)}`);
        }
        if (!result.removed?.ok) {
          throw new Error(`SSH remove failed: ${JSON.stringify(result.removed)}`);
        }
        return result.connected.status;
      },
      capabilityChecks
    );
  } else {
    skipCheck(
      'V-7: SSH connection registry add/update/connect/disconnect/remove',
      'feature flag enableSSH is disabled',
      capabilityChecks
    );
  }

  // --- 4. Terminal completion checks ---
  console.log('\n--- Terminal Completion Checks ---\n');

  await runCheck(
    'Terminal: completion sentinel returns exit code',
    async () => {
      const terminalWorkspace = await mkdtemp(path.join(os.tmpdir(), 'new-cc-terminal-'));
      const suffix = Date.now().toString(36);
      try {
        const result = await page.evaluate(
          async ({ rootPath, suffix }) => {
            const terminal = window.electronAPI.terminal;
            if (!terminal) throw new Error('terminal API unavailable');

            const projectId = `verify-terminal-project-${suffix}`;
            const taskSessionId = `verify-terminal-session-${suffix}`;
            let created;
            let unsubscribe = () => undefined;
            try {
              await window.electronAPI.database.createProject({
                id: projectId,
                name: 'Terminal verification',
                rootPath,
              });
              const sessionCreated = await window.electronAPI.database.createSession({
                id: taskSessionId,
                title: 'Terminal verification',
                description: '',
                mode: 'act',
                projectId,
                workspaceRoot: rootPath,
                workspaceKind: 'project',
                kind: 'root',
              });
              if (sessionCreated !== true) {
                throw new Error(
                  `Unable to persist terminal verification session: ${sessionCreated}`
                );
              }
              const markerId = `verify_${Date.now().toString(36)}`;
              const markerPrefix = `__NEW_CC_TERMINAL_DONE__:${markerId}:`;
              const events = [];
              created = await terminal.create({ sessionId: taskSessionId });
              unsubscribe = terminal.onData((event) => {
                if (event.sessionId === created.sessionId) {
                  events.push(event);
                }
              });

              const isWindows = window.navigator.platform.toLowerCase().includes('win');
              const command = isWindows
                ? [
                    '$global:LASTEXITCODE = $null',
                    'Write-Output "new-cc-terminal-verify"',
                    '$newccSuccess = $?',
                    '$newccExitCode = if ($null -ne $global:LASTEXITCODE) { $global:LASTEXITCODE } elseif ($newccSuccess) { 0 } else { 1 }',
                    `Write-Output "${markerPrefix}$newccExitCode"`,
                    '',
                  ].join('\n')
                : [
                    'printf "new-cc-terminal-verify\\n"',
                    '_newcc_exit_code=$?',
                    `printf '\\n${markerPrefix}%s\\n' "$_newcc_exit_code"`,
                    '',
                  ].join('\n');

              const writeResult = await terminal.write(created.sessionId, command);
              if (!writeResult.ok) throw new Error(writeResult.error || 'terminal write failed');

              const deadline = Date.now() + 10_000;
              while (Date.now() < deadline) {
                const output = events.map((event) => event.data).join('');
                if (output.includes(`${markerPrefix}0`)) {
                  return { shell: created.shell, cwd: created.cwd, markerId, output };
                }
                await new Promise((resolve) => window.setTimeout(resolve, 100));
              }

              throw new Error(
                `Timed out waiting for marker ${markerPrefix}; output=${events.map((event) => event.data).join('')}`
              );
            } finally {
              unsubscribe();
              if (created) await terminal.kill(created.sessionId).catch(() => undefined);
              await window.electronAPI.database.deleteSession(taskSessionId).catch(() => undefined);
              await window.electronAPI.database.deleteProject(projectId).catch(() => undefined);
            }
          },
          { rootPath: terminalWorkspace, suffix }
        );

        if (!result.output.includes('new-cc-terminal-verify')) {
          throw new Error(`Expected command output, got ${result.output}`);
        }
        const completion = extractTerminalCompletion(result.output, result.markerId);
        if (!completion) {
          throw new Error(`Expected exact terminal completion marker, got ${result.output}`);
        }
        if (completion.exitCode !== 0) {
          throw new Error(`Expected zero terminal exit code, got ${completion.markerLine}`);
        }
        return `${result.shell} ${completion.markerLine}`;
      } finally {
        await rm(terminalWorkspace, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    terminalChecks
  );

  await runCheck(
    'Terminal: same-main renderer reload reconnects the live PTY',
    async () => {
      const terminalWorkspace = await mkdtemp(path.join(os.tmpdir(), 'new-cc-terminal-reload-'));
      const suffix = Date.now().toString(36);
      const projectId = `verify-terminal-reload-project-${suffix}`;
      const taskSessionId = `verify-terminal-reload-session-${suffix}`;
      const marker = `verify-terminal-reload-${suffix}`;
      let terminalSessionId;
      try {
        const created = await page.evaluate(
          async ({ projectId, taskSessionId, rootPath, command }) => {
            const terminal = window.electronAPI.terminal;
            if (!terminal) throw new Error('terminal API unavailable');
            await window.electronAPI.database.createProject({
              id: projectId,
              name: 'Terminal same-main reload verification',
              rootPath,
            });
            const sessionCreated = await window.electronAPI.database.createSession({
              id: taskSessionId,
              title: 'Terminal same-main reload verification',
              description: '',
              mode: 'act',
              projectId,
              workspaceRoot: rootPath,
              workspaceKind: 'project',
              kind: 'root',
            });
            if (sessionCreated !== true) {
              throw new Error(`Unable to persist terminal reload session: ${sessionCreated}`);
            }
            const pty = await terminal.create({ sessionId: taskSessionId });
            const writeResult = await terminal.write(pty.sessionId, command);
            if (!writeResult.ok) throw new Error(writeResult.error || 'terminal write failed');
            return pty;
          },
          {
            projectId,
            taskSessionId,
            rootPath: terminalWorkspace,
            command: encodedTerminalMarkerCommand(marker),
          }
        );
        terminalSessionId = created.sessionId;
        await waitForTerminalSnapshot(page, taskSessionId, terminalSessionId, marker);

        const mainPid = await app.evaluate(() => process.pid);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof window.electronAPI?.terminal === 'object', null, {
          timeout: 15_000,
        });
        const reloadedMainPid = await app.evaluate(() => process.pid);
        if (reloadedMainPid !== mainPid) {
          throw new Error(
            `Renderer reload replaced the main process (${mainPid} -> ${reloadedMainPid}).`
          );
        }

        const recovered = await waitForTerminalSnapshot(
          page,
          taskSessionId,
          terminalSessionId,
          marker
        );
        if (recovered.taskSessionId !== taskSessionId) {
          throw new Error(`Recovered PTY has the wrong task scope: ${recovered.taskSessionId}`);
        }

        return {
          sameMainReconnect: 'supported',
          appRestartRecovery: 'unsupported-by-contract',
        };
      } finally {
        if (terminalSessionId) {
          await page
            .evaluate(
              async (sessionId) => window.electronAPI.terminal?.kill(sessionId),
              terminalSessionId
            )
            .catch(() => undefined);
        }
        await page
          .evaluate(
            async ({ taskSessionId, projectId }) => {
              await window.electronAPI.database.deleteSession(taskSessionId).catch(() => undefined);
              await window.electronAPI.database.deleteProject(projectId).catch(() => undefined);
            },
            { taskSessionId, projectId }
          )
          .catch(() => undefined);
        await rm(terminalWorkspace, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    terminalChecks
  );
}

async function verifyUi(page, uiChecks) {
  // --- 5. Desktop UI basic state checks ---
  console.log('\n--- Desktop UI State Checks ---\n');

  await runCheck(
    'UI: no error boundary visible',
    async () => {
      const text = await page.evaluate(() => document.body.innerText.slice(0, 1000));
      const errorPatterns = [
        '\u754c\u9762\u6e32\u67d3\u5df2\u6062\u590d',
        'Objects are not valid',
        'Something went wrong',
        'IPC unavailable',
        'electronAPI is not defined',
      ];
      for (const pattern of errorPatterns) {
        if (text.includes(pattern)) throw new Error(`Found error pattern: "${pattern}"`);
      }
    },
    uiChecks
  );

  await runCheck(
    'UI: header exists',
    async () => {
      const header = await page.evaluate(() => {
        const el = document.querySelector('header');
        return el ? { width: Math.round(el.getBoundingClientRect().width) } : null;
      });
      if (!header) throw new Error('Header element not found');
      return `width=${header.width}`;
    },
    uiChecks
  );

  await runCheck(
    'UI: sidebar exists',
    async () => {
      const sidebar = await page.evaluate(() => {
        const el = document.querySelector(
          '[data-shell-sidebar], [data-shell-sidebar-slot], [data-shell-toggle-sidebar], aside'
        );
        return el ? { width: Math.round(el.getBoundingClientRect().width) } : null;
      });
      if (!sidebar) throw new Error('Sidebar element or toggle not found');
      return `width=${sidebar.width}`;
    },
    uiChecks
  );

  await runCheck(
    'UI: input area exists',
    async () => {
      const footer = await page.evaluate(() => {
        const el = document.querySelector('footer');
        return el ? true : false;
      });
      if (!footer) throw new Error('Footer/input area not found');
    },
    uiChecks
  );

  await runCheck(
    'UI: no "IPC unavailable" hint',
    async () => {
      const text = await page.evaluate(() => document.body.innerText);
      const ipcHints = [
        'IPC unavailable',
        'Electron API \u4e0d\u53ef\u7528',
        'electronAPI is not defined',
      ];
      for (const hint of ipcHints) {
        if (text.includes(hint)) throw new Error(`Found IPC hint: "${hint}"`);
      }
    },
    uiChecks
  );

  // --- Screenshot ---
  await page.screenshot({ path: screenshotPath, fullPage: true });
}

run().catch(async (error) => {
  const reason = error instanceof Error ? error.message : String(error);
  const report = {
    ok: false,
    status: {
      electron: `Electron smoke failed: ${reason}`,
      ipc: 'Electron IPC smoke: not reached',
      note: 'Agent remote E2E still requires configured provider/API key',
    },
    electronApiChecks: [],
    ipcChecks: [],
    terminalChecks: [],
    uiChecks: [],
    pageErrors: [],
    consoleErrors: [reason],
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
});
