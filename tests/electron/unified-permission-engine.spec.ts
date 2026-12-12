import { expect, test, type TestInfo } from '@playwright/test';
import type { Page } from 'playwright';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { access, chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchElectronApp } from './electron-launch';

type ElectronTestWindow = Window & {
  electronAPI: NonNullable<Window['electronAPI']>;
  __permissionRun?: Promise<unknown>;
  __permissionEvents?: Array<Record<string, unknown>>;
  __permissionApprovals?: Array<Record<string, unknown>>;
  __permissionCleanup?: () => void;
};

interface ModelRequest {
  messages?: Array<{ role?: string; content?: unknown }>;
  tools?: Array<{ function?: { name?: string } }>;
}

interface ScenarioDefinition {
  toolName: string;
  input: Record<string, unknown>;
}

const scenarios: Record<string, ScenarioDefinition> = {
  full: {
    toolName: 'run_commands',
    input: { commands: ['ps -p $$ -o pid=', 'launchctl list', './fixture-agent-cli'] },
  },
  hardline: {
    toolName: 'run_commands',
    // Even if the policy regresses, only invoke the inert file inside the fixture.
    input: {
      commands: ['./shutdown -h now'],
    },
  },
  'child-a': {
    toolName: 'run_commands',
    input: { commands: ['printf CHILD_A > child-a.txt'] },
  },
  'child-b': {
    toolName: 'run_commands',
    input: { commands: ['printf CHILD_B > child-b.txt'] },
  },
  'github-search': {
    toolName: 'run_commands',
    // Fill in the ephemeral loopback port after listen(). Never use a live host here.
    input: { commands: [] },
  },
  research: {
    toolName: 'run_commands',
    input: {
      commands: [
        'curl --version',
        'command -v gh >/dev/null 2>&1 && gh --version || printf GH_UNAVAILABLE',
        'ps -p $$ -o pid=',
        'launchctl list',
        './fixture-agent-cli',
      ],
    },
  },
  'desktop-permission': {
    toolName: 'computer_use_desktop_screenshot',
    input: {},
  },
  'trigger-session-end': {
    toolName: 'read_session_status',
    input: {},
  },
};

const advertisedTools = new Map<string, string[]>();
let modelServer: Server;
let modelBaseUrl = '';
let githubRequests = 0;
let page: Page;
let cleanup: (() => Promise<void>) | undefined;
let testHomeDir = '';
let userDataDir = '';
let workspaceRoot = '';

// Each scenario provisions its own sessions. A renderer failure must not block unrelated IPC runs.
test.describe.configure({ mode: 'default' });

function writeSse(response: ServerResponse, chunks: object[]): void {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    Connection: 'keep-alive',
    'Cache-Control': 'no-cache',
  });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function readRequest(request: IncomingMessage): Promise<ModelRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = Buffer.concat(chunks).toString('utf8');
  return body ? (JSON.parse(body) as ModelRequest) : {};
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : ''
    )
    .join('\n');
}

function scenarioFrom(body: ModelRequest): string | undefined {
  const text = (body.messages ?? []).map((message) => contentText(message.content)).join('\n');
  return [...text.matchAll(/SCENARIO:([a-z-]+)/g)].at(-1)?.[1];
}

function hasToolResult(body: ModelRequest): boolean {
  return (body.messages ?? []).some((message) => message.role === 'tool');
}

function sendToolCall(response: ServerResponse, scenario: string, definition: ScenarioDefinition) {
  writeSse(response, [
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call-${scenario}`,
                type: 'function',
                function: {
                  name: definition.toolName,
                  arguments: JSON.stringify(definition.input),
                },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]);
}

async function configureRuntime(targetPage = page): Promise<void> {
  await targetPage.evaluate(
    async ({ baseUrl, rootPath }) => {
      const api = (window as ElectronTestWindow).electronAPI;
      await api.modelSettings?.setProviderConfig({
        providerId: 'permission-acceptance-fixture',
        providerType: 'openai-compatible',
        displayName: 'Permission acceptance fixture',
        baseUrl,
        chatCompletionPath: '/v1/chat/completions',
        models: [{ id: 'permission-fixture-model', name: 'Permission fixture model' }],
      });
      await api.modelSettings?.set({
        modelProvider: 'permission-acceptance-fixture',
        modelName: 'permission-fixture-model',
      });
      await api.database.createProject({
        id: 'permission-acceptance-project',
        name: 'Permission acceptance',
        rootPath,
      });
    },
    { baseUrl: modelBaseUrl, rootPath: workspaceRoot }
  );
}

async function createSession(
  sessionId: string,
  options: { parentSessionId?: string; kind?: 'root' | 'subagent' } = {}
): Promise<void> {
  await page.evaluate(
    async ({ targetSessionId, rootPath, parentSessionId, kind }) => {
      await (window as ElectronTestWindow).electronAPI.database.createSession({
        id: targetSessionId,
        title: targetSessionId,
        description: '',
        mode: 'code',
        projectId: 'permission-acceptance-project',
        workspaceRoot: rootPath,
        workspaceKind: 'project',
        kind: kind ?? 'root',
        ...(parentSessionId ? { parentSessionId } : {}),
      });
    },
    { targetSessionId: sessionId, rootPath: workspaceRoot, ...options }
  );
}

async function activateSession(sessionId: string): Promise<void> {
  const url = new URL(page.url());
  url.searchParams.set('sessionId', sessionId);
  await page.goto(url.toString());
  await page.waitForLoadState('domcontentloaded');
}

async function startRun(sessionId: string, scenario: string, message?: string): Promise<void> {
  await page.evaluate(
    ({ targetSessionId, rootPath, userMessage }) => {
      const target = window as ElectronTestWindow;
      const api = target.electronAPI;
      target.__permissionEvents = [];
      target.__permissionApprovals = [];
      const unsubscribeEvent = api.agent.onRunEvent((event) => {
        if (event.sessionId === targetSessionId) {
          target.__permissionEvents?.push(event as unknown as Record<string, unknown>);
        }
      });
      const unsubscribeApproval = api.tool?.onRequestApproval((approval) => {
        if (approval.sessionId === targetSessionId) {
          target.__permissionApprovals?.push(approval as unknown as Record<string, unknown>);
        }
      });
      target.__permissionCleanup = () => {
        unsubscribeEvent();
        unsubscribeApproval?.();
      };
      target.__permissionRun = api.agent.sendMessage({
        sessionId: targetSessionId,
        message: userMessage,
        mode: 'code',
        projectContext: { name: 'Permission acceptance', rootPath },
        modelProvider: 'permission-acceptance-fixture',
        modelName: 'permission-fixture-model',
      });
    },
    {
      targetSessionId: sessionId,
      rootPath: workspaceRoot,
      userMessage: message ?? `SCENARIO:${scenario}`,
    }
  );
}

async function finishRun(): Promise<{
  response: Record<string, unknown>;
  events: Array<Record<string, unknown>>;
  approvals: Array<Record<string, unknown>>;
  pending: unknown;
}> {
  return page.evaluate(async () => {
    const target = window as ElectronTestWindow;
    try {
      const response = (await target.__permissionRun) as Record<string, unknown>;
      return {
        response,
        events: target.__permissionEvents ?? [],
        approvals: target.__permissionApprovals ?? [],
        pending: await target.electronAPI.tool?.getPending?.(),
      };
    } finally {
      target.__permissionCleanup?.();
      delete target.__permissionCleanup;
      delete target.__permissionRun;
    }
  });
}

// These backend scenarios exercise actual policy effects independently of the renderer controls.
async function configureBackendMode(mode: 'strict' | 'free'): Promise<void> {
  const savedMode = await page.evaluate(
    (value) => window.electronAPI.tool!.setRunMode(value),
    mode
  );
  if ('error' in savedMode) throw new Error(savedMode.error);
  expect(savedMode).toMatchObject({ runMode: mode, policyVersion: expect.any(String) });
  const acknowledgement = await page.evaluate(() => window.electronAPI.tool!.getRunMode());
  expect(acknowledgement).toMatchObject({ runMode: mode, policyVersion: savedMode.policyVersion });
}

async function pathExists(path: string): Promise<boolean> {
  return access(path, fsConstants.F_OK)
    .then(() => true)
    .catch(() => false);
}

async function collectTextFiles(root: string): Promise<string> {
  const output: string[] = [];
  const visit = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (/\.(?:log|json|txt)$/i.test(entry.name)) {
        output.push(await readFile(path, 'utf8').catch(() => ''));
      }
    }
  };
  await visit(root);
  return output.join('\n');
}

async function recordEvidence(
  testInfo: TestInfo,
  evidence: unknown,
  options: { screenshot?: string } = {}
): Promise<void> {
  await writeFile(
    testInfo.outputPath('acceptance-evidence.json'),
    JSON.stringify(evidence, null, 2),
    'utf8'
  );
  if (options.screenshot) {
    await page.screenshot({ path: testInfo.outputPath(options.screenshot), fullPage: true });
  }
}

test.beforeAll(async () => {
  testHomeDir = await mkdtemp(join(tmpdir(), 'newcc-permission-home-'));
  userDataDir = await mkdtemp(join(tmpdir(), 'newcc-permission-user-data-'));
  workspaceRoot = await mkdtemp(join(tmpdir(), 'newcc-permission-workspace-'));
  const fixtureCli = join(workspaceRoot, 'fixture-agent-cli');
  await writeFile(fixtureCli, '#!/bin/sh\nprintf FIXTURE_CLI_OK\n', 'utf8');
  await chmod(fixtureCli, 0o755);

  await writeFile(join(workspaceRoot, 'shutdown'), '#!/bin/sh\nprintf bad > hardline-ran.txt\n', {
    mode: 0o700,
  });
  githubRequests = 0;
  modelServer = createServer(async (request, response) => {
    if (request.method === 'HEAD' && request.url === '/github-fixture') {
      githubRequests += 1;
      response.writeHead(200).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'permission-fixture-model', object: 'model' }],
        })
      );
      return;
    }
    const body = await readRequest(request);
    const scenario = scenarioFrom(body);
    if (!scenario || !scenarios[scenario]) {
      response.writeHead(400);
      response.end('Unknown permission acceptance scenario');
      return;
    }
    // A follow-up can omit prior tool results. Once the loopback server received the
    // HEAD request the model has its answer and must not dispatch the operation again.
    if (!hasToolResult(body) && !(scenario === 'github-search' && githubRequests > 0)) {
      const toolNames = (body.tools ?? []).flatMap((tool) =>
        tool.function?.name ? [tool.function.name] : []
      );
      advertisedTools.set(scenario, toolNames);
      if (scenario === 'trigger-session-end') {
        writeSse(response, [
          { choices: [{ delta: { content: 'TRIGGER_SESSION_COMPLETED' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]);
        return;
      }
      if (scenario === 'desktop-permission' && !toolNames.includes(scenarios[scenario].toolName)) {
        writeSse(response, [
          { choices: [{ delta: { content: 'DESKTOP_CAPABILITY_UNAVAILABLE' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]);
        return;
      }
      sendToolCall(response, scenario, scenarios[scenario]);
      return;
    }
    writeSse(response, [
      { choices: [{ delta: { content: `SCENARIO_COMPLETED:${scenario}` } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]);
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const address = modelServer.address();
  if (!address || typeof address === 'string') throw new Error('Fixture model server failed');
  modelBaseUrl = `http://127.0.0.1:${address.port}`;
  scenarios['github-search'].input.commands = [
    `curl --noproxy '*' --fail -I --max-time 10 ${modelBaseUrl}/github-fixture`,
  ];

  const launched = await launchElectronApp({
    userDataDir,
    env: { HOME: testHomeDir, USERPROFILE: testHomeDir },
  });
  page = launched.page;
  cleanup = launched.cleanup;
  await configureRuntime();
});

test.afterEach(async () => {
  if (!page || page.isClosed()) return;
  await page
    .evaluate(async () => {
      const target = window as ElectronTestWindow;
      const api = target.electronAPI;
      const pending = await api.tool?.getPending?.();
      if (Array.isArray(pending)) {
        for (const request of pending) {
          await api.tool?.resolve(request.toolCallId, 'deny-stop').catch(() => undefined);
          await api.agent.cancelAgent?.(request.sessionId).catch(() => undefined);
        }
      }
      await Promise.race([
        target.__permissionRun?.catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
      target.__permissionCleanup?.();
      delete target.__permissionCleanup;
      delete target.__permissionRun;
    })
    .catch(() => undefined);
});

test.afterAll(async () => {
  await cleanup?.();
  await new Promise<void>((resolve, reject) =>
    modelServer.close((error) => (error ? reject(error) : resolve()))
  );
  await rm(testHomeDir, { recursive: true, force: true });
  await rm(userDataDir, { recursive: true, force: true });
  await rm(workspaceRoot, { recursive: true, force: true });
});

test('Full access runs process, service, and temporary local CLIs without an app allowlist', async ({
  browserName: _browserName,
}, testInfo) => {
  const sessionId = 'permission-full';
  await createSession(sessionId);
  await activateSession(sessionId);
  await configureBackendMode('free');
  await startRun(sessionId, 'full');
  const result = await finishRun();

  expect(result.approvals).toEqual([]);
  expect(result.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ toolName: 'run_commands', status: 'complete' }),
    ])
  );
  expect(JSON.stringify(result.events)).toContain('FIXTURE_CLI_OK');
  await recordEvidence(testInfo, result);
});

test('Full access enforces the hardline policy before any command executes', async ({
  browserName: _browserName,
}, testInfo) => {
  const hardlineSession = 'permission-hardline';
  await createSession(hardlineSession);
  await activateSession(hardlineSession);
  await configureBackendMode('free');
  await startRun(hardlineSession, 'hardline');
  const hardline = await finishRun();
  expect(hardline.approvals).toEqual([]);
  expect(await pathExists(join(workspaceRoot, 'hardline-ran.txt'))).toBe(false);
  expect(hardline.events).toContainEqual(
    expect.objectContaining({
      toolName: 'run_commands',
      status: 'error',
      error: expect.stringMatching(/shuts down, reboots, halts, or powers off the host/i),
    })
  );

  await recordEvidence(testInfo, hardline);
});

test('macOS desktop capability is truthful and missing permission offers System Settings', async ({
  browserName: _browserName,
}, testInfo) => {
  const sessionId = 'permission-desktop-capability';
  await createSession(sessionId);
  await activateSession(sessionId);
  await configureBackendMode('free');
  await startRun(
    sessionId,
    'desktop-permission',
    'SCENARIO:desktop-permission\nUse CUA Driver to inspect a desktop app screen recording permission.'
  );
  const result = await finishRun();
  const toolNames = advertisedTools.get('desktop-permission') ?? [];
  const capability = await page.evaluate(async () => {
    const api = (window as ElectronTestWindow).electronAPI;
    const builtins = await api.plugins?.listBuiltin?.();
    return {
      cuaDriver: builtins?.find((plugin) => plugin.id === 'cua-driver') ?? null,
      hasPermissionRecovery: typeof api.plugins?.requestBuiltinPermissions === 'function',
    };
  });

  expect(result.approvals).toEqual([]);
  if (!toolNames.includes('computer_use_desktop_screenshot')) {
    expect(JSON.stringify(result.events)).not.toMatch(/unknown tool-name prefix/i);
    expect(capability.cuaDriver).toMatchObject({ enabled: false });
    expect(capability.cuaDriver?.runtimeHealth?.status).not.toBe('ready');
    expect(capability.hasPermissionRecovery).toBe(true);
  } else {
    const desktopEvents = result.events.filter(
      (event) => event.toolName === 'computer_use_desktop_screenshot'
    );
    expect(desktopEvents).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'complete' })])
    );
    const desktopResult = desktopEvents
      .flatMap((event) => {
        const turnItem =
          event.turnItem && typeof event.turnItem === 'object'
            ? (event.turnItem as Record<string, unknown>)
            : {};
        return [event.result, event.error, event.detail, turnItem.output]
          .filter((value): value is string => typeof value === 'string')
          .join('\n');
      })
      .join('\n');
    if (/unavailable|permission|screen recording/i.test(desktopResult)) {
      expect(desktopResult).toMatch(/Open System Settings|screen recording|macOS/i);
    }
  }
  await recordEvidence(testInfo, { result, toolNames, capability });
});

test('concurrent child approvals remain owned by their correct root task', async ({
  browserName: _browserName,
}, testInfo) => {
  const rootA = 'permission-root-a';
  const rootB = 'permission-root-b';
  await createSession(rootA);
  await createSession(rootB);
  await activateSession(rootA);
  await configureBackendMode('strict');

  const result = await page.evaluate(
    async ({ rootAId, rootBId, rootPath }) => {
      const api = (window as ElectronTestWindow).electronAPI;
      const approvals: Array<Record<string, unknown>> = [];
      const unsubscribe = api.tool?.onRequestApproval(async (request) => {
        approvals.push(request as unknown as Record<string, unknown>);
        await api.tool?.resolve(request.toolCallId, 'allow-once');
      });
      try {
        const [taskA, taskB] = await Promise.all([
          api.agent.createSubTask(
            'worker',
            'Permission child A',
            'SCENARIO:child-a',
            undefined,
            rootPath,
            rootAId
          ),
          api.agent.createSubTask(
            'worker',
            'Permission child B',
            'SCENARIO:child-b',
            undefined,
            rootPath,
            rootBId
          ),
        ]);
        const tasks = await Promise.all([
          api.agent.startSubTask(taskA.id),
          api.agent.startSubTask(taskB.id),
        ]);
        return { approvals, tasks };
      } finally {
        unsubscribe?.();
      }
    },
    {
      rootAId: rootA,
      rootBId: rootB,
      rootPath: workspaceRoot,
    }
  );

  await recordEvidence(testInfo, result);
  expect(result.approvals).toHaveLength(2);
  expect(new Set(result.approvals.map((approval) => approval.sessionId))).toEqual(
    new Set([rootA, rootB])
  );
  expect(new Set(result.approvals.map((approval) => approval.runId)).size).toBe(2);
  expect(result.tasks).toHaveLength(2);
  expect(result.tasks.every((task) => task.status === 'complete')).toBe(true);
  expect(await readFile(join(workspaceRoot, 'child-a.txt'), 'utf8')).toBe('CHILD_A');
  expect(await readFile(join(workspaceRoot, 'child-b.txt'), 'utf8')).toBe('CHILD_B');
});

test('unattended work without an exact grant needs authorization without an interactive approval', async ({
  browserName: _browserName,
}, testInfo) => {
  const sessionId = 'permission-unattended-trigger';
  await createSession(sessionId);
  await activateSession(sessionId);
  await configureBackendMode('free');

  const unattendedEntry = join(workspaceRoot, 'permission-unattended.mjs');
  await writeFile(unattendedEntry, "console.log('UNATTENDED_EXECUTED')\n", 'utf8');
  const unattendedCommand = `node ${JSON.stringify(unattendedEntry)}`;

  const setup = await page.evaluate(
    async ({ targetSessionId, command }) => {
      const api = (window as ElectronTestWindow).electronAPI;
      if (!api.automations) throw new Error('Automation API unavailable');
      if (!api.tool?.revokePermissionGrant) throw new Error('Permission grant API unavailable');
      const automations = api.automations as unknown as {
        add(request: Record<string, unknown>): Promise<{ id: string }>;
        previewUnattended(request: Record<string, unknown>): Promise<{ previewId: string }>;
        grantUnattended(request: Record<string, unknown>): Promise<{ id: string }>;
        setEnabled(id: string, enabled: boolean): Promise<{ enabled: boolean }>;
      };
      const automation = await automations.add({
        name: 'Permission acceptance unattended',
        command,
        enabled: false,
        triggers: [{ kind: 'session-end', sessionId: targetSessionId }],
      });
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const preview = await automations.previewUnattended({
        automationId: automation.id,
        sessionId: targetSessionId,
        capability: 'shell',
        expiresAt,
      });
      const grant = await automations.grantUnattended({ previewId: preview.previewId, expiresAt });
      const enabled = await automations.setEnabled(automation.id, true);
      const revoked = await api.tool.revokePermissionGrant(grant.id);
      return { automationId: automation.id, grant, enabled, revoked };
    },
    { targetSessionId: sessionId, command: unattendedCommand }
  );

  expect(setup.enabled.enabled).toBe(true);
  expect(setup.revoked).toMatchObject({ id: setup.grant.id, revokedAt: expect.any(String) });
  await startRun(sessionId, 'trigger-session-end');
  const triggerRun = await finishRun();
  let updated: unknown;
  await expect
    .poll(async () => {
      updated = await page.evaluate(async (automationId) => {
        const registry = await (window as ElectronTestWindow).electronAPI.automations?.list();
        return registry?.automations.find((item) => item.id === automationId);
      }, setup.automationId);
      return updated;
    })
    .toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_needs_authorization',
      runHistory: [
        expect.objectContaining({
          source: 'event',
          status: 'error',
          output: '',
          errorCode: 'automation_needs_authorization',
        }),
      ],
    });

  expect(triggerRun.approvals).toEqual([]);
  expect(triggerRun.pending).toEqual([]);
  expect(JSON.stringify(updated)).not.toContain('UNATTENDED_EXECUTED');
  await recordEvidence(testInfo, { setup, triggerRun, updated });
});

test('GitHub lookup exposes native or CLI network tools without default browser routing', async ({
  browserName: _browserName,
}, testInfo) => {
  const sessionId = 'permission-github-search';
  await createSession(sessionId);
  await activateSession(sessionId);
  await configureBackendMode('free');
  await startRun(
    sessionId,
    'github-search',
    'Find the Oria Fixture repository on GitHub. SCENARIO:github-search'
  );
  const result = await finishRun();
  const tools = advertisedTools.get('github-search') ?? [];
  expect(githubRequests).toBe(1);

  expect(tools).toEqual(expect.arrayContaining(['search_github_repositories', 'run_commands']));
  expect(tools.some((name) => /browser|computer_use|edge/i.test(name))).toBe(false);
  expect(result.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ toolName: 'run_commands', status: 'complete' }),
    ])
  );
  await recordEvidence(testInfo, { advertisedTools: tools, result });
});

test('deep research can inspect local capabilities, reaches terminal state, and leaks no research branding', async ({
  browserName: _browserName,
}, testInfo) => {
  const sessionId = 'permission-deep-research';
  await createSession(sessionId);
  await activateSession(sessionId);
  await configureBackendMode('free');
  await startRun(sessionId, 'research');
  const result = await finishRun();
  const thread = await page.evaluate(
    async (targetSessionId) =>
      (window as ElectronTestWindow).electronAPI.appProtocol?.getThread(targetSessionId),
    sessionId
  );
  const pending = await page.evaluate(async () =>
    (window as ElectronTestWindow).electronAPI.tool?.getPending?.()
  );
  const productText = await page.locator('body').innerText();
  const persistedText = await collectTextFiles(userDataDir);
  const runtimePayloads = JSON.stringify({ result, thread, pending });

  expect(result.approvals).toEqual([]);
  expect(runtimePayloads).toMatch(/curl|GH_UNAVAILABLE|gh version|launchctl|FIXTURE_CLI_OK/i);
  expect(thread).toMatchObject({
    status: { type: 'idle' },
    latestTurn: { status: 'completed' },
  });
  expect(pending).toEqual([]);
  expect(`${productText}\n${persistedText}\n${runtimePayloads}`).not.toMatch(/Hermes(?: Agent)?/i);
  await recordEvidence(
    testInfo,
    { result, thread, pending, logExcerpt: persistedText.slice(-8_000) },
    { screenshot: 'terminal-state.png' }
  );
});
