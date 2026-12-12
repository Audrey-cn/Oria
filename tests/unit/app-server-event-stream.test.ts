import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  title: 'Initial thread',
}));

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));

vi.mock('@electron/modules/app-protocol/service', () => ({
  appProtocolService: {
    getAppSnapshot: async () => ({
      schemaVersion: 1,
      generatedAt: '2026-08-02T00:00:00.000Z',
      threads: [
        {
          schemaVersion: 1,
          id: 'thread-1',
          title: harness.title,
          description: '',
          mode: 'code',
          updatedAt: '2026-08-02T00:00:00.000Z',
          status: { type: harness.title === 'Active thread' ? 'active' : 'idle', activeFlags: [] },
          pendingApprovalCount: 0,
          subagents: [],
          secret: 'thread-secret',
        },
      ],
      capabilities: {
        schemaVersion: 1,
        generatedAt: '2026-08-02T00:00:00.000Z',
        entries: [],
      },
      secret: 'snapshot-secret',
    }),
    listThreadSnapshots: async () => [],
    getThreadSnapshot: async () => undefined,
  },
}));

vi.mock('@electron/modules/app-protocol/capabilities', () => ({
  setAppServerCapabilityRunning: vi.fn(),
}));
vi.mock('@electron/modules/agent-bridge', () => ({
  agentBridgeService: { sendMessage: vi.fn() },
}));
vi.mock('@electron/modules/model-settings', () => ({
  modelSettingsService: { get: vi.fn(), set: vi.fn() },
}));
vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: { list: vi.fn(), setEnabled: vi.fn() },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: vi.fn() },
}));

import {
  getAppServerConfig,
  startAppServer,
  stopAppServer,
} from '@electron/modules/app-server/service';
import { appProtocolPublisher } from '@electron/modules/app-protocol/ipc';

type SseFrame = { id?: string; event?: string; data?: unknown };

async function readFrame(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<SseFrame> {
  const decoder = new TextDecoder();
  let buffer = '';
  while (!buffer.includes('\n\n')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('SSE stream ended before a complete frame.');
    buffer += decoder.decode(chunk.value, { stream: true });
  }
  const frame: SseFrame = {};
  for (const line of buffer.slice(0, buffer.indexOf('\n\n')).split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const field = line.slice(0, separator);
    const value = line.slice(separator + 1).trimStart();
    if (field === 'id') frame.id = value;
    if (field === 'event') frame.event = value;
    if (field === 'data') frame.data = JSON.parse(value);
  }
  return frame;
}

describe('Local Control App Protocol event stream', () => {
  beforeEach(async () => {
    harness.title = 'Initial thread';
    await startAppServer({ port: 0, host: '127.0.0.1', authToken: 'test-token' });
  });

  afterEach(async () => {
    await stopAppServer();
  });

  it('requires bearer auth and rejects non-allowlisted event query fields', async () => {
    const { port } = getAppServerConfig();
    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/events`);
    expect(unauthorized.status).toBe(401);

    const extra = await fetch(`http://127.0.0.1:${port}/api/events?redirect=https://example.com`, {
      headers: { Authorization: 'Bearer test-token' },
    });
    expect(extra.status).toBe(400);
    await expect(extra.json()).resolves.toEqual({ error: 'Invalid event stream query' });
  });

  it('replays from an SSE cursor then keeps the same connection on live revisions', async () => {
    const { port } = getAppServerConfig();
    const firstResponse = await fetch(`http://127.0.0.1:${port}/api/events`, {
      headers: { Authorization: 'Bearer test-token' },
    });
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get('content-type')).toContain('text/event-stream');
    const firstReader = firstResponse.body!.getReader();
    const first = await readFrame(firstReader);
    expect(first).toMatchObject({
      event: 'app-protocol.reset',
      data: { epoch: expect.any(String), revision: 1 },
    });
    expect(JSON.stringify(first.data)).not.toContain('secret');
    await firstReader.cancel();

    harness.title = 'Active thread';
    await appProtocolPublisher.invalidate('active');
    const replayResponse = await fetch(
      `http://127.0.0.1:${port}/api/events?cursor=${encodeURIComponent(first.id!)}`,
      { headers: { Authorization: 'Bearer test-token' } }
    );
    const replayReader = replayResponse.body!.getReader();
    const replayed = await readFrame(replayReader);
    expect(replayed).toMatchObject({
      event: 'app-protocol.snapshot',
      data: { revision: 2, snapshot: { threads: [{ status: { type: 'active' } }] } },
    });

    harness.title = 'Completed thread';
    await appProtocolPublisher.invalidate('complete');
    const live = await readFrame(replayReader);
    expect(live).toMatchObject({
      event: 'app-protocol.snapshot',
      data: { revision: 3, snapshot: { threads: [{ title: 'Completed thread' }] } },
    });
    await replayReader.cancel();
  });
});
