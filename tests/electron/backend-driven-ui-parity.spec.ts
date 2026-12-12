import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { createServer, type Server } from 'node:http';
import { launchElectronApp } from './electron-launch';

const sessionId = 'backend-driven-ui-parity';
let page: Page;
let cleanup: () => Promise<void>;
let modelServer: Server;
let modelBaseUrl = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  modelServer = createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
      'Cache-Control': 'no-cache',
    });
    response.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Live protocol completion' } }] })}\n\n`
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

  await page.evaluate(async (targetSessionId) => {
    const api = window.electronAPI;
    if (!api.database || !api.modelSettings) throw new Error('Required desktop APIs unavailable');
    await api.modelSettings.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'openai-compatible',
      displayName: 'DeepSeek parity fixture',
      baseUrl: 'https://api.deepseek.com',
      contextWindowOverride: 1_000_000,
      models: [
        {
          id: 'deepseek-v4-flash',
          name: 'DeepSeek V4 Flash',
          contextWindowTokens: 1_000_000,
        },
      ],
    });
    await api.modelSettings.set({
      modelProvider: 'deepseek',
      modelName: 'deepseek-v4-flash',
    });
    await api.database.createSession({
      id: targetSessionId,
      title: 'Backend driven parity',
      description: '',
      mode: 'agent',
    });
    const timestamp = '2026-07-23T07:14:46.010Z';
    await api.database.appendRunEvents(targetSessionId, [
      {
        id: 'parity-context-snapshot',
        event_json: JSON.stringify({
          id: 'parity-context-snapshot',
          sessionId: targetSessionId,
          runId: 'parity-run',
          eventType: 'run:context',
          kind: 'context',
          title: 'Context snapshot',
          status: 'complete',
          timestamp,
          contextPack: {
            version: 1,
            createdAt: timestamp,
            model: {
              providerId: 'deepseek',
              modelId: 'deepseek-v4-flash',
              contextWindowTokens: 78_643,
              contextWindowSource: 'fallback',
            },
            summary: 'Historical context using an obsolete denominator.',
            budget: {
              budgetTokens: 78_643,
              estimatedTokens: 700,
              remainingTokens: 77_943,
              usageRatio: 700 / 78_643,
              warningThreshold: 0.7,
              compactThreshold: 0.9,
              pressure: 'normal',
              itemCount: 0,
              truncatedItemCount: 0,
              byKind: {},
              byBucket: {},
            },
            items: [],
          },
        }),
        timestamp,
        created_at: timestamp,
      },
      {
        id: 'parity-provider-usage',
        event_json: JSON.stringify({
          id: 'parity-provider-usage',
          sessionId: targetSessionId,
          runId: 'parity-run',
          eventType: 'run:tool-result',
          kind: 'usage',
          title: 'Token usage',
          status: 'complete',
          timestamp: '2026-07-23T07:14:46.020Z',
          tokenUsage: {
            inputTokens: 700,
            outputTokens: 50,
            totalTokens: 750,
            cachedInputTokens: 400,
            cacheWriteInputTokens: 0,
            modelContextWindow: 1_000_000,
            source: 'provider',
          },
        }),
        timestamp: '2026-07-23T07:14:46.020Z',
        created_at: '2026-07-23T07:14:46.020Z',
      },
    ]);
  }, sessionId);

  const url = new URL(page.url());
  url.searchParams.set('sessionId', sessionId);
  await page.goto(url.toString());
});

test.afterAll(async () => {
  await cleanup?.();
  await new Promise<void>((resolve, reject) =>
    modelServer.close((error) => (error ? reject(error) : resolve()))
  );
});

test('real Agent runtime events persist to SQLite and advance the live App Protocol publisher', async () => {
  const liveSessionId = 'backend-driven-live-agent';
  await page.evaluate(
    async ({ targetSessionId, baseUrl }) => {
      const api = window.electronAPI;
      if (!api.database || !api.modelSettings || !api.appProtocol || !api.agent) {
        throw new Error('Required desktop APIs unavailable');
      }
      await api.modelSettings.setProviderConfig({
        providerId: 'app-protocol-fixture',
        providerType: 'openai-compatible',
        displayName: 'App Protocol fixture',
        baseUrl,
        chatCompletionPath: '/v1/chat/completions',
        models: [{ id: 'fixture-model', name: 'Fixture model' }],
      });
      await api.modelSettings.set({
        modelProvider: 'app-protocol-fixture',
        modelName: 'fixture-model',
      });
      await api.database.createSession({
        id: targetSessionId,
        title: 'Live Agent protocol path',
        description: '',
        mode: 'chat',
      });
      await api.database.createMessage({
        id: 'backend-driven-live-user',
        session_id: targetSessionId,
        role: 'user',
        content: 'Exercise the real Agent event path',
      });
      await api.appProtocol.getSnapshot();
    },
    { targetSessionId: liveSessionId, baseUrl: modelBaseUrl }
  );

  const result = await page.evaluate(async (targetSessionId) => {
    const api = window.electronAPI;
    if (!api.database || !api.appProtocol || !api.agent) {
      throw new Error('Required desktop APIs unavailable');
    }
    const pushed: Array<Awaited<ReturnType<typeof api.appProtocol.getSnapshot>>> = [];
    const unsubscribe = api.appProtocol.onSnapshotChanged((snapshot) => pushed.push(snapshot));
    try {
      const beforeRun = await api.appProtocol.getSnapshot();
      const response = await api.agent.sendMessage({
        sessionId: targetSessionId,
        message: 'Exercise the real Agent event path',
        mode: 'chat',
        modelProvider: 'app-protocol-fixture',
        modelName: 'fixture-model',
        messageIds: {
          user: 'backend-driven-live-user',
          assistant: 'backend-driven-live-assistant',
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      const [persistedEvents, detail, finalEnvelope, pendingApprovals] = await Promise.all([
        api.database.getRunEvents(targetSessionId),
        api.appProtocol.getThread(targetSessionId),
        api.appProtocol.getSnapshot(),
        api.tool?.getPending?.() ?? Promise.resolve([]),
      ]);
      const replay = await api.appProtocol.reconnect({
        epoch: beforeRun.epoch,
        revision: beforeRun.revision,
      });
      return {
        response,
        persistedEventTypes: persistedEvents.map((record) => {
          try {
            const event = JSON.parse(record.event_json) as { eventType?: string; type?: string };
            return event.eventType ?? event.type;
          } catch {
            return undefined;
          }
        }),
        detail,
        finalEnvelope,
        pendingApprovals,
        replay: {
          reset: replay.reset,
          cursor: replay.cursor,
          events: replay.events.map((envelope) => ({
            epoch: envelope.epoch,
            revision: envelope.revision,
            thread: envelope.snapshot.threads.find((thread) => thread.id === targetSessionId),
          })),
        },
        pushed: pushed.map((envelope) => ({
          epoch: envelope.epoch,
          revision: envelope.revision,
          thread: envelope.snapshot.threads.find((thread) => thread.id === targetSessionId),
        })),
      };
    } finally {
      unsubscribe();
      await api.modelSettings?.set({
        modelProvider: 'deepseek',
        modelName: 'deepseek-v4-flash',
      });
    }
  }, liveSessionId);

  expect(result.response?.content).toContain('Live protocol completion');
  expect(result.persistedEventTypes).toEqual(expect.arrayContaining(['run:start', 'run:complete']));
  expect(result.detail).toMatchObject({
    id: liveSessionId,
    status: { type: 'idle' },
    latestTurn: { status: 'completed' },
  });
  expect(result.pendingApprovals).toEqual([]);
  expect(result.pushed.length).toBeGreaterThan(0);
  expect(
    [...result.pushed, ...result.replay.events].some(
      (snapshot) => snapshot.thread?.status.type === 'active'
    )
  ).toBe(true);
  expect(
    result.pushed.some((snapshot) => snapshot.thread?.latestTurn?.status === 'completed')
  ).toBe(true);
  expect(result.pushed.every((snapshot) => snapshot.epoch === result.finalEnvelope.epoch)).toBe(
    true
  );
  expect(result.pushed.map((snapshot) => snapshot.revision)).toEqual(
    [...result.pushed.map((snapshot) => snapshot.revision)].sort((left, right) => left - right)
  );
  expect(result.pushed.at(-1)?.revision).toBeLessThanOrEqual(result.finalEnvelope.revision);
  expect(result.replay.reset).toBe(false);
  expect(result.replay.cursor).toEqual({
    epoch: result.finalEnvelope.epoch,
    revision: result.finalEnvelope.revision,
  });
  expect(result.replay.events.map((snapshot) => snapshot.revision)).toEqual(
    [...result.replay.events.map((snapshot) => snapshot.revision)].sort(
      (left, right) => left - right
    )
  );

  // The backend contract does not require a mounted chat renderer.
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.electronAPI.modelSettings!.get()).modelProvider)
    )
    .toBe('deepseek');
});

test('App Protocol reports measured usage instead of stale Context estimates and lists capabilities', async () => {
  await page.reload();
  const protocol = await page.evaluate(async (targetSessionId) => {
    const api = window.electronAPI.appProtocol;
    if (!api) throw new Error('App protocol preload API unavailable');
    const [envelope, threads, detail, capabilities] = await Promise.all([
      api.getSnapshot(),
      api.listThreads(),
      api.getThread(targetSessionId),
      api.getCapabilities(),
    ]);
    return {
      status: threads.find((thread) => thread.id === targetSessionId)?.status,
      revision: envelope.revision,
      epoch: envelope.epoch,
      detailId: detail?.id,
      measurement: detail?.context?.measurement,
      measuredTokens: detail?.context?.estimatedTokens,
      capabilityIds: capabilities.entries.map((entry) => entry.id),
    };
  }, sessionId);
  expect(protocol).toMatchObject({
    status: { type: 'idle' },
    detailId: sessionId,
    measurement: 'provider-reported',
    measuredTokens: 750,
  });
  expect(protocol.revision).toBeGreaterThan(0);
  expect(protocol.epoch).toMatch(/^[0-9a-f-]{36}$/i);
  expect(protocol.capabilityIds).toEqual(
    expect.arrayContaining(['plugins', 'mcp', 'automations', 'buddy-subagents'])
  );
});
