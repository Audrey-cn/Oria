import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'fs/promises';
import { constants } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { launchElectronApp } from './electron-launch';

let page: Page;
let cleanup: () => Promise<void>;
let fixtureRoot = '';
let fixturePath = '';
let invocationPath = '';
let workspaceRoot = '';

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

test.beforeAll(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'new-cc-advisory-e2e-'));
  fixturePath = join(fixtureRoot, 'codex');
  invocationPath = join(fixtureRoot, 'invocations.jsonl');
  workspaceRoot = join(fixtureRoot, 'workspace');
  await writeFile(
    fixturePath,
    `#!${process.execPath}\n` +
      `const fs = require('fs');\n` +
      `const args = process.argv.slice(2);\n` +
      `if (args[0] === '--version') { console.log('codex-cli 0.145.0'); process.exit(0); }\n` +
      `if (args[0] === 'exec' && args[1] === '--help') { console.log('--sandbox --ephemeral --json --ignore-user-config'); process.exit(0); }\n` +
      `if (args[0] === 'login' && args[1] === 'status') { console.log('authenticated'); process.exit(0); }\n` +
      `const record = { args, envKeys: Object.keys(process.env).sort(), cwd: process.cwd() };\n` +
      `fs.appendFileSync(${JSON.stringify(invocationPath)}, JSON.stringify(record) + '\\n');\n` +
      `console.log(JSON.stringify({ summary: 'Fixture investigation complete.', findings: [{ title: 'Policy', detail: 'Read-only policy received.' }], usage: { inputTokens: 10, outputTokens: 5 } }));\n`,
    'utf8'
  );
  await chmod(fixturePath, 0o755);
  await mkdir(workspaceRoot);
  workspaceRoot = await realpath(workspaceRoot);
  await writeFile(invocationPath, '', 'utf8');

  const launched = await launchElectronApp({ env: { NEW_CC_E2E_ADVISORY_ONLY: '1' } });
  page = launched.page;
  cleanup = launched.cleanup;

  const setup = await page.evaluate(
    async ({ executablePath, rootPath }) => {
      const electronApi = (window as ElectronTestWindow).electronAPI;
      await electronApi.database.createProject({
        id: 'advisory-e2e-project',
        name: 'Advisory fixture',
        rootPath,
      });
      const sessionResults = await Promise.all(
        ['advisory-e2e-explicit', 'advisory-e2e-ordinary'].map((sessionId) =>
          electronApi.database.createSession({
            id: sessionId,
            title: 'Advisory fixture',
            description: '',
            mode: 'chat',
            projectId: 'advisory-e2e-project',
            workspaceRoot: rootPath,
            workspaceKind: 'project',
            kind: 'root',
          })
        )
      );
      const api = electronApi.agent;
      const connected = await api.chooseAdviserPath?.({
        agentId: 'codex',
        executablePath,
      });
      const acknowledged = await api.acknowledgeAdviser?.('codex');
      return { connected, acknowledged, sessionResults };
    },
    { executablePath: fixturePath, rootPath: workspaceRoot }
  );
  expect(setup.sessionResults).toEqual([true, true]);
  expect(setup.connected?.ok).toBe(true);
  expect(setup.acknowledged?.ok).toBe(true);
});

test.afterAll(async () => {
  await cleanup?.();
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

test('explicit Codex advisory receives the enforced read-only policy', async () => {
  const outcome = await page.evaluate(
    async ({ rootPath }) => {
      const api = (window as ElectronTestWindow).electronAPI.agent;
      const events: Array<{ title?: string; status?: string; result?: string }> = [];
      let resolveCompleted: (() => void) | undefined;
      const completed = new Promise<void>((resolve) => {
        resolveCompleted = resolve;
      });
      const unsubscribe = api?.onRunEvent?.((event) => {
        if (event.sessionId !== 'advisory-e2e-explicit') return;
        events.push(event);
        if (event.title === 'Codex · Read-only investigation' && event.status === 'complete') {
          resolveCompleted?.();
        }
      });

      const response = await api?.sendMessage({
        sessionId: 'advisory-e2e-explicit',
        message: 'inspect the fixture',
        originalUserMessage: '@Codex inspect the fixture',
        mode: 'chat',
        projectContext: { name: 'fixture', rootPath },
        modelProvider: 'ollama',
        modelName: 'new-cc-e2e-unavailable',
        advisory: { agentId: 'codex', mode: 'read-only-advisory', source: 'user-mention' },
      } as Parameters<NonNullable<typeof api.sendMessage>>[0] & {
        modelProvider: string;
        modelName: string;
      });
      await Promise.race([
        completed,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('Timed out waiting for advisory completion event.')),
            2_000
          )
        ),
      ]);
      unsubscribe?.();

      return { events, response };
    },
    { rootPath: workspaceRoot }
  );

  const invocation = JSON.parse((await readFile(invocationPath, 'utf8')).trim()) as {
    args: string[];
    envKeys: string[];
    cwd: string;
  };
  expect(invocation.cwd).toBe(workspaceRoot);
  expect(invocation.args).toEqual(
    expect.arrayContaining([
      'exec',
      '--ephemeral',
      '--sandbox',
      'read-only',
      'approval_policy="never"',
      'web_search="disabled"',
      '--ignore-user-config',
      '--strict-config',
    ])
  );
  expect(invocation.envKeys).not.toEqual(
    expect.arrayContaining(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'])
  );
  expect(outcome.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        title: 'Codex · Read-only investigation',
        status: 'complete',
      }),
    ])
  );
  expect(outcome.response?.source).toBe('newcc-native');
  await expect(
    access(join(workspaceRoot, 'advisory-should-not-exist.txt'), constants.F_OK)
  ).rejects.toThrow();
});

test('an ordinary message never starts the advisory fixture', async () => {
  const before = (await readFile(invocationPath, 'utf8')).split(/\r?\n/).filter(Boolean).length;

  await page.evaluate(
    async ({ rootPath }) => {
      const api = (window as ElectronTestWindow).electronAPI.agent;
      await api?.sendMessage({
        sessionId: 'advisory-e2e-ordinary',
        message: 'inspect the fixture',
        mode: 'chat',
        projectContext: { name: 'fixture', rootPath },
        modelProvider: 'ollama',
        modelName: 'new-cc-e2e-unavailable',
      } as Parameters<NonNullable<typeof api.sendMessage>>[0] & {
        modelProvider: string;
        modelName: string;
      });
    },
    { rootPath: workspaceRoot }
  );

  const after = (await readFile(invocationPath, 'utf8')).split(/\r?\n/).filter(Boolean).length;
  expect(after).toBe(before);
});
