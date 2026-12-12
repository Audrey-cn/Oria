import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchElectronApp } from './electron-launch';

const execFileAsync = promisify(execFile);

let page: Page;
let cleanup: () => Promise<void>;
let modelServer: Server;
let modelBaseUrl = '';
let workspaceRoot = '';
let modelCallCount = 0;

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

function writeSse(response: ServerResponse, chunks: object[]): void {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    Connection: 'keep-alive',
    'Cache-Control': 'no-cache',
  });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function drainRequest(request: IncomingMessage): Promise<void> {
  for await (const _chunk of request) {
    // The fixture response is driven only by call order; request contents are not retained.
  }
}

test.beforeAll(async () => {
  workspaceRoot = await mkdtemp(join(tmpdir(), 'newcc-professional-coding-'));
  await writeFile(join(workspaceRoot, 'value.txt'), 'before\n', 'utf8');
  await writeFile(
    join(workspaceRoot, 'verify.mjs'),
    "import { readFileSync } from 'node:fs';\nif (readFileSync('value.txt', 'utf8') !== 'after\\n') process.exit(1);\nconsole.log('CODING-VERIFIED');\n",
    'utf8'
  );
  await execFileAsync('git', ['init'], { cwd: workspaceRoot });
  await execFileAsync('git', ['add', 'value.txt', 'verify.mjs'], { cwd: workspaceRoot });
  await execFileAsync(
    'git',
    ['-c', 'user.name=New CC Test', '-c', 'user.email=test@newcc.local', 'commit', '-m', 'fixture'],
    { cwd: workspaceRoot }
  );

  modelServer = createServer(async (request, response) => {
    await drainRequest(request);
    modelCallCount += 1;
    if (modelCallCount === 1) {
      writeSse(response, [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-apply-patch',
                    type: 'function',
                    function: {
                      name: 'apply_patch',
                      arguments: JSON.stringify({
                        input:
                          '*** Begin Patch\n*** Update File: value.txt\n@@\n-before\n+after\n*** End Patch',
                      }),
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
    if (modelCallCount === 2) {
      writeSse(response, [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-run-verification',
                    type: 'function',
                    function: {
                      name: 'run_commands',
                      arguments: JSON.stringify({ command: 'node verify.mjs' }),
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
    writeSse(response, [
      {
        choices: [
          {
            delta: { content: 'Updated value.txt and verified the result with node verify.mjs.' },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]);
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const address = modelServer.address();
  if (!address || typeof address === 'string') throw new Error('Fixture model server failed');
  modelBaseUrl = `http://127.0.0.1:${address.port}`;

  const launched = await launchElectronApp();
  page = launched.page;
  cleanup = launched.cleanup;
});

test.afterAll(async () => {
  await cleanup?.();
  await new Promise<void>((resolve, reject) =>
    modelServer.close((error) => (error ? reject(error) : resolve()))
  );
  if (workspaceRoot) await rm(workspaceRoot, { recursive: true, force: true });
});

test('native code mode completes model-to-patch-to-verify with approvals and a reviewable diff', async () => {
  const result = await page.evaluate(
    async ({ baseUrl, rootPath }) => {
      const api = (window as ElectronTestWindow).electronAPI;
      const sessionId = 'electron-professional-coding-flow';
      await api.database.createProject({
        id: 'electron-professional-coding-project',
        name: 'Professional coding fixture',
        rootPath,
      });
      const sessionCreated = await api.database.createSession({
        id: sessionId,
        title: 'Professional coding flow',
        description: '',
        mode: 'code',
        projectId: 'electron-professional-coding-project',
        workspaceRoot: rootPath,
        workspaceKind: 'project',
        kind: 'root',
      });
      if (sessionCreated !== true) {
        throw new Error(`Unable to persist coding-flow session: ${JSON.stringify(sessionCreated)}`);
      }
      await api.modelSettings?.setProviderConfig({
        providerId: 'fixture-coding-openai',
        providerType: 'openai-compatible',
        displayName: 'Fixture Coding OpenAI',
        baseUrl,
        chatCompletionPath: '/v1/chat/completions',
        models: [{ id: 'fixture-coding-model', name: 'Fixture coding model' }],
      });
      await api.modelSettings?.set({
        modelProvider: 'fixture-coding-openai',
        modelName: 'fixture-coding-model',
      });
      await api.tool?.setRunMode('standard');

      const approvals: Array<{ toolName: string; riskCategory?: string }> = [];
      const events: Array<Parameters<Parameters<typeof api.agent.onRunEvent>[0]>[0]> = [];
      const unsubscribeApproval = api.tool?.onRequestApproval(async (request) => {
        if (request.sessionId !== sessionId) return;
        approvals.push({ toolName: request.toolName, riskCategory: request.riskCategory });
        await api.tool?.resolve(request.toolCallId, 'allow-once');
      });
      const unsubscribeEvents = api.agent.onRunEvent((event) => {
        if (event.sessionId === sessionId) events.push(event);
      });

      try {
        const response = await api.agent.sendMessage({
          sessionId,
          message: 'Change value.txt from before to after, run node verify.mjs, then report it.',
          mode: 'code',
          projectContext: { name: 'fixture', rootPath },
          modelProvider: 'fixture-coding-openai',
          modelName: 'fixture-coding-model',
        });
        return { approvals, events, response };
      } finally {
        unsubscribeApproval?.();
        unsubscribeEvents();
      }
    },
    { baseUrl: modelBaseUrl, rootPath: workspaceRoot }
  );

  expect(await readFile(join(workspaceRoot, 'value.txt'), 'utf8')).toBe('after\n');
  expect(modelCallCount).toBe(3);
  expect(result.response.content).toContain('verified');
  expect(result.approvals).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ toolName: 'apply_patch', riskCategory: 'write' }),
    ])
  );
  expect(result.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ toolName: 'apply_patch', status: 'complete' }),
      expect.objectContaining({ toolName: 'run_commands', status: 'complete' }),
      expect.objectContaining({ eventType: 'run:diff', status: 'complete' }),
    ])
  );
  const diffEvent = result.events.find((event) => event.eventType === 'run:diff');
  expect(diffEvent?.diffSummary?.files).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: 'value.txt', kind: 'modified' })])
  );
});
