import { describe, expect, it, vi } from 'vitest';

import {
  parseOriaCoreTerminalBackendStatePayload,
  parseOriaCoreToolsetConfigPayload,
  parseOriaCoreToolsetListPayload,
  parseOriaCoreToolsetModelsPayload,
} from '../../electron/modules/oria-engine/capability-hubs';
import type {
  OriaCoreGatewayEvent,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubSupervisor() {
  const eventListeners = new Set<(event: OriaCoreGatewayEvent) => void>();
  const statusListeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  const status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  };
  return {
    port: {
      start: vi.fn(async () => status),
      getStatus: vi.fn(() => status),
      request: vi.fn(async () => ({})),
      stop: vi.fn(async () => undefined),
      onGatewayEvent(listener: (event: OriaCoreGatewayEvent) => void) {
        eventListeners.add(listener);
        return () => eventListeners.delete(listener);
      },
      onStatus(listener: (status: OriaCoreRuntimeStatus) => void) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    },
  };
}

function restBackend(): OriaCoreRestBackendPort {
  return {
    resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'tok' }),
    stop: vi.fn(async () => undefined),
  };
}

describe('Hermes runtime settings parsers', () => {
  it('converts terminal backend snake_case rows to camelCase and validates identity', () => {
    expect(
      parseOriaCoreTerminalBackendStatePayload({
        active: 'local',
        backends: [
          {
            name: 'local',
            label: 'Local',
            description: 'Run directly',
            active: true,
            status: 'ready',
            detail: '',
          },
          {
            name: 'docker',
            label: 'Docker',
            description: 'Isolated',
            active: false,
            status: 'needs_setup',
            detail: 'Install Docker CLI.',
          },
        ],
      })
    ).toEqual({
      active: 'local',
      backends: [
        {
          name: 'local',
          label: 'Local',
          description: 'Run directly',
          active: true,
          status: 'ready',
          detail: '',
        },
        {
          name: 'docker',
          label: 'Docker',
          description: 'Isolated',
          active: false,
          status: 'needs_setup',
          detail: 'Install Docker CLI.',
        },
      ],
    });

    expect(() =>
      parseOriaCoreTerminalBackendStatePayload({
        active: 'local',
        backends: [
          { name: 'local', active: false, status: 'ready' },
          { name: 'docker', active: true, status: 'ready' },
        ],
      })
    ).toThrow(/invalid terminal backend state/);
  });

  it('parses toolset inventory, config, and model catalogs defensively', () => {
    expect(
      parseOriaCoreToolsetListPayload([
        {
          name: 'terminal',
          label: 'Terminal',
          description: 'Run commands',
          platform: 'cli',
          platform_label: 'CLI',
          enabled: true,
          available: true,
          configured: true,
          tools: ['run_shell'],
        },
      ])
    ).toEqual([
      {
        name: 'terminal',
        label: 'Terminal',
        description: 'Run commands',
        platform: 'cli',
        platformLabel: 'CLI',
        enabled: true,
        available: true,
        configured: true,
        tools: ['run_shell'],
      },
    ]);

    expect(
      parseOriaCoreToolsetConfigPayload(
        {
          name: 'web',
          has_category: true,
          providers: [
            {
              name: 'basic',
              badge: 'Basic',
              tag: 'default',
              env_vars: [
                { key: 'WEB_API_KEY', prompt: 'API key', url: null, default: null, is_set: true },
              ],
              post_setup: null,
              requires_nous_auth: false,
              is_active: true,
              status: 'ready',
            },
          ],
          active_provider: 'basic',
          active_search_backend: 'basic',
          active_extract_backend: null,
        },
        'web'
      )
    ).toMatchObject({
      name: 'web',
      hasCategory: true,
      activeProvider: 'basic',
      activeSearchBackend: 'basic',
      activeExtractBackend: null,
      providers: [
        {
          name: 'basic',
          badge: 'Basic',
          tag: 'default',
          requiresNousAuth: false,
          isActive: true,
          status: 'ready',
          envVars: [{ key: 'WEB_API_KEY', prompt: 'API key', isSet: true }],
        },
      ],
    });

    expect(
      parseOriaCoreToolsetModelsPayload(
        {
          name: 'image_gen',
          has_models: true,
          provider: 'fal',
          plugin: 'fal',
          models: [{ id: 'flux', display: 'Flux', speed: 'fast', strengths: 'detail', price: '' }],
          current: 'flux',
          default: 'flux',
        },
        'image_gen'
      )
    ).toMatchObject({
      name: 'image_gen',
      hasModels: true,
      provider: 'fal',
      plugin: 'fal',
      current: 'flux',
      default: 'flux',
      models: [{ id: 'flux', display: 'Flux', speed: 'fast', strengths: 'detail', price: '' }],
    });
  });
});

describe('OriaCoreRuntimeService desktop settings slice', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getTerminalBackends(1, { profile: null })).rejects.toThrow(
      /not available/
    );
    await expect(service.listToolsets(1, { profile: null })).rejects.toThrow(/not available/);
  });

  it('reads and selects terminal backends through the narrow REST paths', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, _init?: RequestInit) => {
      if (url.pathname === '/api/tools/terminal/backends') {
        return jsonResponse(200, {
          active: 'local',
          backends: [{ name: 'local', label: 'Local', active: true, status: 'ready' }],
        });
      }
      return jsonResponse(200, { ok: true, backend: 'docker' });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const state = await service.getTerminalBackends(1, { profile: 'work' });
      expect(state.active).toBe('local');
      expect((fetchImpl.mock.calls[0]![0] as URL).searchParams.get('profile')).toBe('work');

      await service.selectTerminalBackend(1, { profile: null, backend: 'docker' });
      const [, init] = fetchImpl.mock.calls[1]!;
      expect(init).toMatchObject({ method: 'PUT' });
      expect(JSON.parse(init.body as string)).toEqual({ backend: 'docker' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('restarts the gateway and polls the action status', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, _init?: RequestInit) => {
      if (url.pathname === '/api/gateway/restart') {
        return jsonResponse(200, { ok: true, pid: 42, name: 'gateway-restart' });
      }
      return jsonResponse(200, {
        name: 'gateway-restart',
        running: true,
        exit_code: null,
        pid: 42,
        lines: ['starting'],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const action = await service.restartOriaCoreGateway(1);
      expect(action).toMatchObject({ name: 'gateway-restart', ok: true, pid: 42 });
      expect(initMethod(fetchImpl.mock.calls[0]![1])).toBe('POST');

      const status = await service.getHubActionStatus(1, {
        profile: null,
        name: 'gateway-restart',
        lines: 20,
      });
      expect(status).toMatchObject({ name: 'gateway-restart', running: true, pid: 42 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('lists and toggles toolsets', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, _init?: RequestInit) => {
      if (url.pathname === '/api/tools/toolsets') {
        return jsonResponse(200, [
          {
            name: 'terminal',
            label: 'Terminal',
            description: 'Run commands',
            platform: 'cli',
            platform_label: 'CLI',
            enabled: true,
            available: true,
            configured: true,
            tools: ['run_shell'],
          },
        ]);
      }
      return jsonResponse(200, { ok: true, name: 'terminal', platform: 'cli', enabled: false });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const toolsets = await service.listToolsets(1, { profile: null });
      expect(toolsets[0]).toMatchObject({ name: 'terminal', enabled: true });

      const result = await service.setToolsetEnabled(1, {
        profile: null,
        name: 'terminal',
        enabled: false,
      });
      expect(result).toEqual({ ok: true, name: 'terminal', platform: 'cli', enabled: false });
      expect(initMethod(fetchImpl.mock.calls[1]![1])).toBe('PUT');
      expect(JSON.parse(fetchImpl.mock.calls[1]![1]!.body as string)).toEqual({
        enabled: false,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function initMethod(init?: RequestInit): string | undefined {
  return init?.method;
}
