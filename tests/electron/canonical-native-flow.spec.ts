import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { createServer, type Server } from 'node:http';
import { launchElectronApp } from './electron-launch';

let page: Page;
let cleanup: () => Promise<void>;
let modelServer: Server;
let modelBaseUrl = '';

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

test.beforeAll(async () => {
  const structuredPlan = JSON.stringify({
    kind: 'plan',
    summary: 'Stabilize the stream',
    steps: [
      { description: 'Inspect the event flow' },
      { description: 'Verify canonical persistence' },
      { description: 'Reload and confirm one response' },
    ],
  });
  modelServer = createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
      'Cache-Control': 'no-cache',
    });
    response.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: structuredPlan } }] })}\n\n`
    );
    response.end(`data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }] })}\n\n`);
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
});

test('native structured output persists and reloads as one canonical assistant row', async () => {
  const result = await page.evaluate(async (baseUrl) => {
    const api = (window as ElectronTestWindow).electronAPI;
    const sessionId = 'electron-native-canonical';
    const userId = 'electron-native-user';
    const assistantId = 'electron-native-assistant';
    await api.database?.createSession({
      id: sessionId,
      title: 'Native canonical flow',
      description: '',
      mode: 'plan',
    });
    await api.database?.createMessage({
      id: userId,
      session_id: sessionId,
      role: 'user',
      content: 'Plan the stream fix',
    });
    await api.modelSettings?.setProviderConfig({
      providerId: 'fixture-openai',
      providerType: 'openai-compatible',
      displayName: 'Fixture OpenAI',
      baseUrl,
      chatCompletionPath: '/v1/chat/completions',
      models: [{ id: 'fixture-model', name: 'Fixture model' }],
    });
    await api.modelSettings?.set({
      modelProvider: 'fixture-openai',
      modelName: 'fixture-model',
    });

    const runEvents: Array<Parameters<Parameters<typeof api.agent.onRunEvent>[0]>[0]> = [];
    const unsubscribe = api.agent.onRunEvent((event) => {
      if (event.sessionId === sessionId) runEvents.push(event);
    });

    const response = await api.agent
      .sendMessage({
        sessionId,
        message: 'Plan the stream fix',
        mode: 'plan',
        messageIds: { user: userId, assistant: assistantId },
        modelProvider: 'fixture-openai',
        modelName: 'fixture-model',
      })
      .finally(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    unsubscribe();
    if (!response) throw new Error('Agent response missing');

    // Simulate the renderer replay that enriches the canonical row with plan metadata.
    await api.database?.createMessage({
      id: assistantId,
      session_id: sessionId,
      role: 'assistant',
      content: response.content,
      plan_steps: JSON.stringify([{ id: 'step-1', description: 'Inspect', completed: false }]),
      source: response.source,
    });
    const firstLoad = await api.database?.getMessages(sessionId);
    const reload = await api.database?.getMessages(sessionId);
    return { response, firstLoad, reload, runEvents };
  }, modelBaseUrl);

  expect(result.response.id).toBe('electron-native-assistant');
  expect(result.response.content).toContain('Inspect the event flow');
  expect(result.response.content).not.toContain('"kind":"plan"');
  const nativeRuntimeEvents = result.runEvents.filter((event) =>
    event.id.startsWith(`runtime:${event.runId}:`)
  );
  expect(nativeRuntimeEvents.length).toBeGreaterThan(0);
  for (const event of nativeRuntimeEvents) {
    expect(event).not.toHaveProperty('runtimeEventMeta');
    expect(Number.isNaN(Date.parse(event.timestamp))).toBe(false);
  }
  for (const messages of [result.firstLoad, result.reload]) {
    expect(messages?.filter((message) => message.role === 'assistant')).toEqual([
      expect.objectContaining({
        id: 'electron-native-assistant',
        content: result.response.content,
        source: 'newcc-native',
      }),
    ]);
  }
});
