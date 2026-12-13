import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { configureDefaultConnectorToolPruningStore } from '@electron/modules/connectors/connector-permission-policy';
import { registerConnectorIpc } from '@electron/modules/connectors/ipc';
import { createOriaCoreRuntimeService } from '@electron/modules/oria-engine/service';
import { createConnectorsApi } from '@electron/preload-api/connectors';
import { createPreviewSupervisor } from './helpers/oria-core-preview-supervisor';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const desktop = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  userData: '',
  send: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => desktop.userData },
  ipcMain: {
    handle: (channel: string, handler: Handler) => desktop.handlers.set(channel, handler),
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: desktop.send },
      },
    ],
  },
}));
vi.mock('@electron/modules/window-registry/service', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => (id === 1 ? { type: 'main' } : null),
  },
}));

const api = createConnectorsApi({
  invoke: async (channel: string, ...args: unknown[]) =>
    desktop.handlers.get(channel)!({ sender: { id: 1, isDestroyed: () => false } }, ...args),
} as Parameters<typeof createConnectorsApi>[0]);

beforeAll(() => {
  registerConnectorIpc({ getSnapshot: () => undefined, subscribe: () => () => undefined });
});

function createRuntime() {
  const request = vi.fn(async () => ({}));
  const resolveEndpoint = vi.fn(async (_profile?: string | null) => ({
    baseUrl: 'http://127.0.0.1:41999',
    token: 'fixture',
  }));
  const service = createOriaCoreRuntimeService(createPreviewSupervisor(request), {
    resolveEndpoint,
    stop: async () => undefined,
  });
  const fetch = vi.fn<(url: URL, options: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', fetch);
  const send = vi.fn((payload: unknown) => desktop.send('oria-engine:event', payload));
  service.subscribeIpcEvents(1, send);
  return { service, fetch, request, resolveEndpoint, send };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  desktop.send.mockClear();
  configureDefaultConnectorToolPruningStore();
});

const invalidation = (ownerId: number) => ({
  ownerId,
  type: 'mcp.changed',
  receivedAt: expect.any(Number),
  payload: null,
});

describe('MCP synchronization across live owners', () => {
  it('sends one metadata-only invalidation to each live owner and tolerates a closing window', async () => {
    const { service, fetch, request, send } = createRuntime();
    const removed = vi.fn();
    service.subscribeIpcEvents(2, removed).dispose();
    service.subscribeIpcEvents(3, () => {
      throw new Error('window closed');
    });
    const other = vi.fn();
    service.subscribeIpcEvents(4, other);
    fetch.mockResolvedValueOnce(
      Response.json({ ok: true, name: 'private-label', account: 'secret' })
    );
    await service.installHubMcpEntry(1, {
      profile: 'writer',
      name: 'private-label',
      env: { TOKEN: 'secret' },
    });
    expect(send.mock.calls).toEqual([[invalidation(1)]]);
    expect(other.mock.calls).toEqual([[invalidation(4)]]);
    expect(removed).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledExactlyOnceWith('reload.mcp', { confirm: true });
  });

  it('refreshes search settings in other windows only after verified toolset changes', async () => {
    const { service, fetch, send } = createRuntime();
    const viewer = vi.fn();
    service.subscribeIpcEvents(5, viewer);
    const settings = {
      name: 'web',
      profile: 'research',
      provider: 'brave',
      capability: 'search' as const,
    };
    fetch
      .mockResolvedValueOnce(Response.json({ ...settings, ok: false }))
      .mockResolvedValueOnce(Response.json({ ...settings, ok: true }));
    await expect(service.selectToolsetProvider(1, settings)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await service.selectToolsetProvider(1, settings);
    expect(viewer).toHaveBeenCalledExactlyOnceWith({ ...invalidation(5), type: 'config.changed' });
    expect(send).toHaveBeenCalledExactlyOnceWith({ ...invalidation(1), type: 'config.changed' });
  });

  it('keeps denied changes and negative receipts silent', async () => {
    const { service, fetch, request, send } = createRuntime();
    fetch
      .mockResolvedValueOnce(Response.json({ detail: 'Denied' }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ ok: false, name: 'sample' }));
    const target = { name: 'sample', profile: 'writer' };
    await expect(service.removeHubMcpServer(1, target)).rejects.toThrow('Denied');
    await expect(
      service.setMcpServerEnabled(1, { ...target, enabled: true })
    ).resolves.toMatchObject({ ok: false });
    expect(request).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not deliver a late mutation response to a shut down renderer', async () => {
    const { service, fetch, send } = createRuntime();
    const response = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    fetch.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const pending = service.addHubMcpServer(1, {
      name: 'private-label',
      profile: 'writer',
      url: 'https://example.test/mcp',
    });
    await started.promise;
    await service.shutdown();
    response.resolve(Response.json({ name: 'private-label' }));
    await pending;
    expect(send).not.toHaveBeenCalled();
  });

  it('deduplicates OAuth approval per profile, including immediate authorization', async () => {
    const { service, fetch, request, send } = createRuntime();
    const flow = { flow_id: 'shared', server_name: 'private-label', status: 'approved' };
    fetch.mockImplementation(async () => Response.json(flow));
    for (const profile of ['writer', 'editor']) {
      await service.authMcpServer(1, { profile, name: flow.server_name });
      await service.getMcpOAuthFlow(1, { profile, flowId: flow.flow_id });
    }
    expect(send.mock.calls).toEqual([[invalidation(1)], [invalidation(1)]]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('only consumes completed background installs in the matching profile', async () => {
    const { service, fetch, request, send } = createRuntime();
    const name = 'install-sample';
    fetch.mockImplementation(async () =>
      Response.json({ ok: true, action: name, background: true })
    );
    for (const profile of ['writer', 'editor', 'failed']) {
      await service.installHubMcpEntry(1, { name: 'sample', profile, env: {} });
    }
    const poll = async (profile: string, running = false, exit_code: number | null = 0) => {
      fetch.mockResolvedValueOnce(Response.json({ name, running, exit_code, lines: [] }));
      await service.getHubActionStatus(1, { name, profile });
    };
    await poll('unrelated');
    await poll('editor', true, null);
    await poll('failed', false, 1);
    await poll('failed');
    expect(send).not.toHaveBeenCalled();
    await poll('writer');
    await poll('writer');
    expect(send).toHaveBeenCalledOnce();
    await poll('editor');
    expect(send).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('scopes OAuth cancellation at both grant and HTTP boundaries and only ignores missing flows', async () => {
    const { fetch, resolveEndpoint, send } = createRuntime();
    fetch
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ detail: 'Denied' }, { status: 403 }));
    await api.cancelMcpOAuthFlow({ flowId: 'shared', profile: 'writer' });
    await expect(api.cancelMcpOAuthFlow({ flowId: 'shared', profile: 'editor' })).rejects.toThrow(
      'Denied'
    );
    await expect(
      api.cancelMcpOAuthFlow({ flowId: 'shared', profile: '../editor' })
    ).rejects.toThrow();
    expect(resolveEndpoint.mock.calls).toEqual([['writer'], ['editor']]);
    expect(
      fetch.mock.calls.map(([url, options]) => [options.method, url.pathname, url.search])
    ).toEqual([
      ['DELETE', '/api/mcp/oauth/flows/shared', '?profile=writer'],
      ['DELETE', '/api/mcp/oauth/flows/shared', '?profile=editor'],
    ]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('profile-scoped connector tool pruning', () => {
  const target = (profile: string | null) => ({ connectorId: 'sample', profile });
  const config = (profile: string | null) =>
    join(desktop.userData, 'engine', ...(profile ? ['profiles', profile] : []), 'config.yaml');
  const filters = (profile: string | null) =>
    parse(readFileSync(config(profile), 'utf8')).mcp_servers.sample.tools.exclude;
  const initial = 'mcp_servers:\n  sample:\n    tools:\n      exclude: [manual]\n';
  beforeEach(() => {
    desktop.userData = mkdtempSync(join(tmpdir(), 'oria-profile-tools-'));
    const home = join(desktop.userData, 'engine');
    vi.stubEnv('ORIA_ENGINE_HOME', home);
    for (const profile of ['editor', 'writer']) {
      mkdirSync(join(home, 'profiles', profile), { recursive: true });
      writeFileSync(config(profile), initial);
    }
    writeFileSync(config(null), initial);
    writeFileSync(join(home, 'active_profile'), 'editor');
  });

  afterEach(() => {
    rmSync(desktop.userData, { recursive: true, force: true });
  });

  it('keeps explicit profiles and the default independent of the active profile', async () => {
    createRuntime();
    await api.setDisabledTools(target('writer'), ['write']);
    await api.setDisabledTools(target(null), ['remove']);
    await expect(api.getDisabledTools(target('writer'))).resolves.toEqual(['write']);
    await expect(api.getDisabledTools(target('default'))).resolves.toEqual(['remove']);
    await expect(api.getDisabledTools(target('editor'))).resolves.toEqual([]);
    expect(filters('writer')).toEqual(['manual', 'write']);
    expect(filters(null)).toEqual(['manual', 'remove']);
    expect(filters('editor')).toEqual(['manual']);
  });

  it('uses the active profile for legacy requests and protects internal storage keys', async () => {
    createRuntime();
    await api.setDisabledTools('sample', ['remove']);
    expect(filters('editor')).toEqual(['manual', 'remove']);
    await expect(api.getDisabledTools(target('editor'))).resolves.toEqual(['remove']);
    await expect(api.getDisabledTools(target(null))).resolves.toEqual([]);
    await expect(api.getDisabledTools('profile:' + '0'.repeat(64))).rejects.toThrow();
  });

  it('rejects missing or mismatched homes without falling back and recovers after reinstall', async () => {
    const { request } = createRuntime();
    const writer = target('writer');
    await api.setDisabledTools(writer, ['write']);
    request.mockClear();
    desktop.send.mockClear();
    const stale = 'mcp_servers:\n  different: {}\n';
    writeFileSync(config('writer'), stale);
    await expect(api.setDisabledTools(writer, ['remove'])).rejects.toThrow();
    await expect(api.setDisabledTools(target('absent'), ['remove'])).rejects.toThrow();
    await expect(api.setDisabledTools(target('../editor'), ['remove'])).rejects.toThrow();
    await expect(api.getDisabledTools(writer)).resolves.toEqual(['write']);
    await expect(api.getDisabledTools(target('absent'))).resolves.toEqual([]);
    expect(readFileSync(config('writer'), 'utf8')).toBe(stale);
    expect(filters('editor')).toEqual(['manual']);
    expect(filters(null)).toEqual(['manual']);
    expect(request).not.toHaveBeenCalled();
    expect(desktop.send).not.toHaveBeenCalled();
    writeFileSync(config('writer'), initial);
    await api.setDisabledTools(writer, ['remove']);
    expect(filters('writer')).toEqual(['manual', 'remove']);
    await expect(api.getDisabledTools(writer)).resolves.toEqual(['remove']);
  });

  it('rejects a profile directory that points to another profile', async () => {
    const { request } = createRuntime();
    const profiles = join(desktop.userData, 'engine', 'profiles');
    symlinkSync(join(profiles, 'writer'), join(profiles, 'alias'), 'junction');
    await expect(api.setDisabledTools(target('alias'), ['write'])).rejects.toThrow();
    expect(filters('writer')).toEqual(['manual']);
    await expect(api.getDisabledTools(target('alias'))).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(desktop.send).not.toHaveBeenCalled();
  });

  it('delivers only one invalidation when the main window already subscribes to engine events', async () => {
    createRuntime();
    await api.setDisabledTools(target('writer'), ['write']);
    expect(desktop.send.mock.calls).toEqual([['oria-engine:event', invalidation(1)]]);
  });
});
