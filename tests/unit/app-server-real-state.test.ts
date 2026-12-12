import { describe, expect, it, vi } from 'vitest';
import { dispatchAppServerRequest, type AppServerPorts } from '@electron/modules/app-server/routes';
import type { ThreadDetailSnapshot, ThreadSnapshot } from '@electron/modules/app-protocol';

const thread: ThreadSnapshot = {
  schemaVersion: 1,
  id: 'thread-real',
  title: 'Real thread',
  description: '',
  mode: 'code',
  updatedAt: '2026-08-01T08:00:00.000Z',
  status: { type: 'active', activeFlags: [] },
  pendingApprovalCount: 0,
  subagents: [],
};

function createPorts(overrides: Partial<AppServerPorts> = {}): AppServerPorts {
  return {
    listThreads: vi.fn().mockResolvedValue([thread]),
    getThread: vi
      .fn()
      .mockResolvedValue({ ...thread, messages: [] } satisfies ThreadDetailSnapshot),
    getSettings: vi
      .fn()
      .mockResolvedValue({ modelProvider: 'deepseek', modelName: 'deepseek-chat' }),
    updateSettings: vi.fn().mockResolvedValue({ modelProvider: 'openai', modelName: 'gpt-5' }),
    listPlugins: vi.fn().mockResolvedValue([{ id: 'plugin-real', enabled: true }]),
    setPluginEnabled: vi.fn().mockResolvedValue({ id: 'plugin-real', enabled: true }),
    sendMessage: undefined,
    ...overrides,
  };
}

describe('App Server real state routes', () => {
  it('returns the injected authoritative thread snapshots', async () => {
    const ports = createPorts();

    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/threads' }, ports)
    ).resolves.toEqual({ statusCode: 200, body: [thread] });
    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/threads/thread-real' }, ports)
    ).resolves.toMatchObject({ statusCode: 200, body: { id: 'thread-real', messages: [] } });
  });

  it('returns real settings and plugins rather than manufactured empty values', async () => {
    const ports = createPorts();

    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/settings' }, ports)
    ).resolves.toEqual({
      statusCode: 200,
      body: { modelProvider: 'deepseek', modelName: 'deepseek-chat' },
    });
    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/plugins' }, ports)
    ).resolves.toEqual({
      statusCode: 200,
      body: [{ id: 'plugin-real', enabled: true }],
    });
  });

  it('reports an unavailable message command truthfully instead of returning fake sent success', async () => {
    const result = await dispatchAppServerRequest(
      {
        method: 'POST',
        pathname: '/api/threads/thread-real/messages',
        body: { message: 'hello' },
      },
      createPorts()
    );

    expect(result).toEqual({
      statusCode: 503,
      body: {
        error: 'Capability unavailable',
        capability: 'thread-message-send',
      },
    });
  });

  it('maps missing threads and port failures to stable HTTP errors', async () => {
    const missing = createPorts({ getThread: vi.fn().mockResolvedValue(undefined) });
    const broken = createPorts({
      listPlugins: vi.fn().mockRejectedValue(new Error('registry offline')),
    });

    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/threads/missing' }, missing)
    ).resolves.toEqual({ statusCode: 404, body: { error: 'Thread not found' } });
    await expect(
      dispatchAppServerRequest({ method: 'GET', pathname: '/api/plugins' }, broken)
    ).resolves.toEqual({ statusCode: 500, body: { error: 'Failed to list plugins' } });
  });
});
