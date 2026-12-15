import { describe, expect, it, vi } from 'vitest';

import type {
  OriaCoreGatewayEvent,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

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
    resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'rest-token' }),
    stop: vi.fn(async () => undefined),
  };
}

describe('OriaCoreRuntimeService capability hubs', () => {
  it('fails closed when no REST backend is available', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.listHubSkills(1, { profile: null })).rejects.toThrow(/not available/);
  });

  it.each(['writer', null])(
    'wires Profile %j reasoning reads and saves to the scoped config REST backend',
    async (profile) => {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port, restBackend());
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, { agent: { reasoning_effort: 'low' } }))
        .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
        .mockResolvedValueOnce(jsonResponse(200, { agent: { reasoning_effort: 'high' } }));
      vi.stubGlobal('fetch', fetchImpl);
      try {
        await expect(service.describeProfile(1, { profile })).resolves.toMatchObject({
          reasoningEffort: 'low',
        });
        await expect(
          service.configureProfile(1, { profile, reasoningEffort: 'high' })
        ).resolves.toEqual({ ok: true, applied: { reasoning: true } });
        await expect(service.describeProfile(1, { profile })).resolves.toMatchObject({
          reasoningEffort: 'high',
        });
        const scope = profile ?? 'default';
        expect(
          fetchImpl.mock.calls.map(([url, options]) => ({
            path: `${url.pathname}${url.search}`,
            method: options.method,
          }))
        ).toEqual([
          { path: `/api/config?include_defaults=false&profile=${scope}`, method: 'GET' },
          { path: `/api/config?profile=${scope}`, method: 'PUT' },
          { path: `/api/config?include_defaults=false&profile=${scope}`, method: 'GET' },
        ]);
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({
          config: { agent: { reasoning_effort: 'high' } },
        });
        expect(stub.port.request.mock.calls).toEqual([
          ['profiles.describe', { name: scope }],
          ['profiles.describe', { name: scope }],
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('lists skills through the REST backend', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, [
        { name: 'alpha', description: 'First', enabled: true, usage: 3, provenance: 'hub' },
        { name: 'beta', description: '', enabled: false, provenance: 'bundled' },
      ])
    );
    const service = createOriaCoreRuntimeService(stubSupervisor().port, {
      resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'tok' }),
      stop: async () => undefined,
    });
    // The service builds its own client per call; assert via a fetch stub on global.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const skills = await service.listHubSkills(1, { profile: 'work' });
      expect(skills).toEqual([
        {
          name: 'alpha',
          description: 'First',
          category: null,
          enabled: true,
          usage: 3,
          provenance: 'hub',
        },
        {
          name: 'beta',
          description: '',
          category: null,
          enabled: false,
          usage: 0,
          provenance: 'bundled',
        },
      ]);
      const [url] = fetchImpl.mock.calls[0]!;
      expect((url as URL).toString()).toBe('http://127.0.0.1:41999/api/skills?profile=work');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('gets skill detail and rejects mismatched identities', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, { name: 'other', content: 'md', path: '/p' })
    ) as never;
    try {
      await expect(service.getHubSkillDetail(1, { profile: null, name: 'alpha' })).rejects.toThrow(
        /mismatched skill detail/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('lists cron jobs scoped to the default profile when none is selected', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, [
        {
          id: 'job-1',
          name: 'Nightly',
          enabled: true,
          last_status: 'error',
          schedule: { kind: 'cron', expr: '0 9 * * *', display: 'daily 9am' },
        },
      ])
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const jobs = await service.listHubCronJobs(1, { profile: null });
      expect(jobs[0]).toMatchObject({
        id: 'job-1',
        name: 'Nightly',
        enabled: true,
        schedule: { kind: 'cron', expr: '0 9 * * *', display: 'daily 9am' },
        workdir: null,
        lastStatus: 'error',
        lastError: null,
      });
      const [url] = fetchImpl.mock.calls[0]!;
      expect((url as URL).searchParams.get('profile')).toBe('default');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('merges MCP servers and catalog into one state', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/mcp/servers') {
        return jsonResponse(200, {
          servers: [
            { name: 'fs', transport: 'stdio', command: 'npx', args: ['-y', 'fs'], enabled: true },
          ],
        });
      }
      return jsonResponse(200, {
        entries: [
          {
            name: 'github',
            installed: true,
            enabled: true,
            needs_install: false,
            required_env: [
              { name: 'GITHUB_TOKEN', prompt: 'GitHub token', required: true },
              { name: 'GITHUB_ORG', prompt: 'GitHub org', required: false },
            ],
          },
        ],
        diagnostics: [{ name: 'github', kind: 'warn', message: 'slow' }],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const state = await service.getHubMcpCatalog(1, { profile: null });
      expect(state.servers).toHaveLength(1);
      expect(state.entries).toEqual([
        {
          name: 'github',
          description: '',
          source: '',
          transport: 'stdio',
          authType: 'none',
          installed: true,
          enabled: true,
          needsInstall: false,
          requiredEnv: [
            { name: 'GITHUB_TOKEN', prompt: 'GitHub token', required: true },
            { name: 'GITHUB_ORG', prompt: 'GitHub org', required: false },
          ],
        },
      ]);
      expect(state.diagnostics).toEqual([{ name: 'github', kind: 'warn', message: 'slow' }]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('defaults MCP catalog required env to an empty list when not declared', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/mcp/servers') {
        return jsonResponse(200, { servers: [] });
      }
      return jsonResponse(200, {
        entries: [{ name: 'plain', installed: false, enabled: false, needs_install: true }],
        diagnostics: [],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const state = await service.getHubMcpCatalog(1, { profile: null });
      expect(state.entries[0]).toMatchObject({
        name: 'plain',
        needsInstall: true,
        requiredEnv: [],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects malformed MCP catalog required env', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/mcp/servers') {
        return jsonResponse(200, { servers: [] });
      }
      return jsonResponse(200, {
        entries: [
          {
            name: 'broken',
            installed: false,
            enabled: false,
            needs_install: true,
            required_env: 'SENTRY_AUTH_TOKEN',
          },
        ],
        diagnostics: [],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(service.getHubMcpCatalog(1, { profile: null })).rejects.toThrow(
        /invalid mcp catalog entry\[0\]\.required_env/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('tolerates null prompts in MCP catalog required env', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/mcp/servers') {
        return jsonResponse(200, { servers: [] });
      }
      return jsonResponse(200, {
        entries: [
          {
            name: 'plain',
            installed: false,
            enabled: false,
            needs_install: true,
            required_env: [{ name: 'PLAIN_TOKEN', prompt: null, required: true }],
          },
        ],
        diagnostics: [],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const state = await service.getHubMcpCatalog(1, { profile: null });
      expect(state.entries[0].requiredEnv).toEqual([
        { name: 'PLAIN_TOKEN', prompt: null, required: true },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reads memory status and provider config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/memory') {
        return jsonResponse(200, {
          active: 'hindsight',
          providers: [{ name: 'hindsight', description: 'd', configured: true }],
          builtin_files: { memory: 10, user: 20 },
        });
      }
      return jsonResponse(200, {
        name: 'hindsight',
        label: 'Hindsight',
        docs_url: '',
        fields: [{ key: 'mode', label: 'Mode', kind: 'select', is_set: true, value: 'cloud' }],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const status = await service.getHubMemoryStatus(1, { profile: null });
      expect(status).toEqual({
        active: 'hindsight',
        providers: [{ name: 'hindsight', description: 'd', configured: true }],
        builtinMemoryBytes: 10,
        builtinUserBytes: 20,
      });
      const config = await service.getHubMemoryProviderConfig(1, {
        profile: null,
        name: 'hindsight',
      });
      expect(config.fields[0]).toMatchObject({ key: 'mode', isSet: true, value: 'cloud' });
      const [configUrl] = fetchImpl.mock.calls[1]!;
      expect((configUrl as URL).pathname).toBe('/api/memory/providers/hindsight/config');
      expect((configUrl as URL).searchParams.get('surface')).toBe('declared');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reads webhook catalog and route detail from the REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        enabled: true,
        base_url: 'http://localhost:8644',
        subscriptions: [
          {
            name: 'deploy',
            description: 'Deployment hook',
            events: ['push'],
            deliver: 'log',
            deliver_only: false,
            prompt: 'Review the deployment.',
            script: '',
            skills: [],
            created_at: '2026-08-18T12:00:00Z',
            url: 'http://localhost:8644/webhooks/deploy',
            secret_set: true,
            enabled: true,
          },
        ],
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const catalog = await service.listWebhooks(1, { profile: null });
      expect(catalog).toEqual({
        enabled: true,
        baseUrl: 'http://localhost:8644',
        subscriptions: [
          {
            name: 'deploy',
            description: 'Deployment hook',
            events: ['push'],
            deliver: 'log',
            deliverOnly: false,
            prompt: 'Review the deployment.',
            script: '',
            skills: [],
            createdAt: '2026-08-18T12:00:00Z',
            url: 'http://localhost:8644/webhooks/deploy',
            secretSet: true,
            enabled: true,
          },
        ],
      });
      const [listUrl] = fetchImpl.mock.calls[0]!;
      expect((listUrl as URL).pathname).toBe('/api/webhooks');

      const detail = await service.getWebhookDetail(1, { profile: null, name: 'deploy' });
      expect(detail.name).toBe('deploy');
      const [detailUrl] = fetchImpl.mock.calls[1]!;
      expect((detailUrl as URL).pathname).toBe('/api/webhooks');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects webhook detail when the route is missing', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, { enabled: true, base_url: 'http://localhost:8644', subscriptions: [] })
    ) as never;
    try {
      await expect(service.getWebhookDetail(1, { profile: null, name: 'missing' })).rejects.toThrow(
        /webhook route missing not found/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('fails closed for hub mutations when no REST backend is available', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(
      service.toggleHubSkill(1, { profile: null, name: 'alpha', enabled: false })
    ).rejects.toThrow(/not available/);
    await expect(
      service.createHubCronJob(1, {
        profile: null,
        payload: {
          prompt: 'Summarize',
          schedule: '0 9 * * *',
        },
      })
    ).rejects.toThrow(/not available/);
    await expect(
      service.installHubMcpEntry(1, { profile: null, name: 'github', env: {} })
    ).rejects.toThrow(/not available/);
    await expect(
      service.createHubWebhook(1, { profile: null, payload: { name: 'deploy' } })
    ).rejects.toThrow(/not available/);
  });

  it('allows the cold index fetch and fallback within the bounded marketplace timeout', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const timeoutSignal = vi.spyOn(AbortSignal, 'timeout');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
    );
    try {
      await expect(service.listHubSkillSources(1, { profile: 'work' })).rejects.toThrow(
        /\/api\/skills\/hub\/sources timed out after 45000ms/
      );
      expect(timeoutSignal).toHaveBeenCalledWith(45_000);
    } finally {
      timeoutSignal.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('toggles a hub skill and scans the skills hub through REST', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/skills/toggle') {
        return jsonResponse(200, { ok: true, name: 'alpha', enabled: false });
      }
      if (url.pathname === '/api/skills/hub/sources') {
        return jsonResponse(200, {
          sources: [{ id: 'github', label: 'GitHub', rate_limited: false, searchable: true }],
          index_available: true,
          featured: [
            {
              name: 'f',
              description: 'd',
              source: 'index',
              identifier: 'idx/f',
              trust_level: 'trusted',
              repo: null,
              tags: [],
            },
          ],
          installed: {},
        });
      }
      if (url.pathname === '/api/skills/hub/scan') {
        return jsonResponse(200, {
          name: 'alpha',
          identifier: 'github/alpha',
          source: 'github',
          trust_level: 'community',
          verdict: 'clean',
          summary: 'No issues.',
          policy: 'allow',
          policy_reason: 'trusted',
          findings: [],
          severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
        });
      }
      return jsonResponse(404, { detail: 'unexpected path' });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const receipt = await service.toggleHubSkill(1, {
        profile: 'work',
        name: 'alpha',
        enabled: false,
      });
      expect(receipt).toEqual({ ok: true, name: 'alpha', enabled: false });
      const [toggleUrl, toggleInit] = fetchImpl.mock.calls[0]!;
      expect((toggleUrl as URL).toString()).toBe(
        'http://127.0.0.1:41999/api/skills/toggle?profile=work'
      );
      expect(toggleInit).toMatchObject({ method: 'PUT' });
      expect(JSON.parse(toggleInit.body as string)).toEqual({ name: 'alpha', enabled: false });

      const sources = await service.listHubSkillSources(1, { profile: null });
      expect(sources.sources[0]).toMatchObject({ id: 'github', rateLimited: false });
      expect(sources.featured[0].identifier).toBe('idx/f');

      const scan = await service.scanSkillHub(1, { profile: null, identifier: 'github/alpha' });
      expect(scan).toMatchObject({ policy: 'allow', severityCounts: { high: 0 } });
      const [scanUrl] = fetchImpl.mock.calls[2]!;
      expect((scanUrl as URL).searchParams.get('identifier')).toBe('github/alpha');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('installs, uninstalls, and updates hub skills as background actions', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { ok: true, pid: 123, name: 'install-alpha', action_id: 'act-1' })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const action = await service.installSkillFromHub(1, {
        profile: null,
        identifier: 'github/alpha',
      });
      expect(action).toEqual({
        ok: true,
        pid: 123,
        name: 'install-alpha',
        actionId: 'act-1',
        alreadyRunning: false,
      });
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect((url as URL).pathname).toBe('/api/skills/hub/install');
      expect(JSON.parse(init.body as string)).toEqual({ identifier: 'github/alpha' });

      await service.uninstallSkillFromHub(1, { profile: null, name: 'alpha' });
      expect(JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string)).toEqual({
        name: 'alpha',
      });

      await service.updateSkillsFromHub(1, { profile: null });
      expect((fetchImpl.mock.calls[2][0] as URL).pathname).toBe('/api/skills/hub/update');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('deletes an Agent or Oria Core-learned skill through the learning endpoint', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) =>
      url.pathname === '/api/skills'
        ? jsonResponse(200, [{ name: 'learned-skill', provenance: 'agent' }])
        : jsonResponse(200, { ok: true, message: 'deleted' })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(
        service.deleteLocalSkill(1, { profile: 'work', name: 'learned-skill' })
      ).resolves.toEqual({ ok: true, message: 'deleted' });
      const [url, init] = fetchImpl.mock.calls[1]!;
      expect((url as URL).pathname).toBe('/api/learning/node');
      expect(init).toMatchObject({ method: 'DELETE' });
      expect(JSON.parse(init.body as string)).toEqual({ id: 'learned-skill', profile: 'work' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('refuses to delete a bundled skill even when the learning endpoint could archive it', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, [{ name: 'bundled-skill', provenance: 'bundled' }])
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(
        service.deleteLocalSkill(1, { profile: null, name: 'bundled-skill' })
      ).rejects.toThrow(/only Agent or Oria Core-learned skills can be deleted/i);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect((fetchImpl.mock.calls[0]![0] as URL).pathname).toBe('/api/skills');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('treats a negative local-skill delete receipt as a failure', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) =>
      url.pathname === '/api/skills'
        ? jsonResponse(200, [{ name: 'pinned-skill', provenance: 'agent' }])
        : jsonResponse(200, { ok: false, message: 'unpin it first' })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(
        service.deleteLocalSkill(1, { profile: null, name: 'pinned-skill' })
      ).rejects.toThrow('unpin it first');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('parses the optional cron redelivery receipt and rejects malformed states', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (_url: URL) =>
      jsonResponse(200, {
        id: 'job-1',
        name: 'Nightly',
        enabled: true,
        redelivery: { execution_id: 'exec-1', state: 'available' },
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const job = await service.getHubCronJob(1, { profile: null, name: 'job-1' });
      expect(job.redelivery).toEqual({ executionId: 'exec-1', state: 'available' });
      expect((fetchImpl.mock.calls[0][0] as URL).pathname).toBe('/api/cron/jobs/job-1');
      await expect(
        service.redeliverHubCronJob(1, { profile: null, id: 'job-1', executionId: '  ' })
      ).rejects.toThrow(/execution id/i);
      fetchImpl.mockImplementationOnce(async () =>
        jsonResponse(200, {
          id: 'job-1',
          enabled: true,
          redelivery: { execution_id: 'exec-1', state: 'bogus' },
        })
      );
      await expect(
        service.redeliverHubCronJob(1, { profile: null, id: 'job-1', executionId: 'exec-1' })
      ).rejects.toThrow(/redelivery/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reads cron delivery targets and blueprints through REST', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/cron/delivery-targets') {
        return jsonResponse(200, {
          targets: [
            { id: 'local', name: 'Local (save only)', home_target_set: true, home_env_var: null },
            { id: 'telegram', name: 'Telegram', home_target_set: false, home_env_var: 'TG_CHAT' },
          ],
        });
      }
      return jsonResponse(200, {
        blueprints: [
          {
            key: 'daily',
            title: 'Daily digest',
            description: 'd',
            category: 'digest',
            tags: ['daily'],
            command: 'daily',
            app_url: 'https://example.test/daily',
            fields: [
              {
                name: 'deliver',
                type: 'enum',
                label: 'Deliver',
                default: 'local',
                options: ['local'],
                optional: false,
                strict: true,
                help: 'h',
              },
            ],
          },
        ],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const targets = await service.getCronDeliveryTargets(1, { profile: null });
      expect(targets[1]).toMatchObject({
        id: 'telegram',
        homeTargetSet: false,
        homeEnvVar: 'TG_CHAT',
      });
      const blueprints = await service.getAutomationBlueprints(1, { profile: null });
      expect(blueprints.blueprints[0]).toMatchObject({
        key: 'daily',
        appUrl: 'https://example.test/daily',
      });
      expect(blueprints.blueprints[0].fields[0]).toMatchObject({
        type: 'enum',
        options: ['local'],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('creates, updates, pauses, triggers, and deletes cron jobs', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        id: 'job-1',
        name: 'Nightly',
        enabled: true,
        workdir: '/projects/work',
        approval_policy: 'deny',
        terminal_backend: 'local',
        schedule: { kind: 'cron', expr: '0 9 * * *', display: 'daily 9am' },
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const created = await service.createHubCronJob(1, {
        profile: 'work',
        payload: {
          prompt: 'Summarize',
          schedule: '0 9 * * *',
          deliver: 'local',
          workdir: '/projects/work',
          approval_policy: 'deny',
          terminal_backend: 'local',
        },
      });
      expect(created).toMatchObject({
        id: 'job-1',
        workdir: '/projects/work',
        approvalPolicy: 'deny',
        terminalBackend: 'local',
      });
      const [createUrl, createInit] = fetchImpl.mock.calls[0]!;
      expect((createUrl as URL).toString()).toBe(
        'http://127.0.0.1:41999/api/cron/jobs?profile=work'
      );
      expect(JSON.parse(createInit.body as string)).toEqual({
        prompt: 'Summarize',
        schedule: '0 9 * * *',
        deliver: 'local',
        workdir: '/projects/work',
        approval_policy: 'deny',
        terminal_backend: 'local',
      });

      await service.updateHubCronJob(1, {
        profile: null,
        id: 'job-1',
        updates: {
          prompt: 'Edited',
          enabled: false,
          workdir: null,
          approval_policy: null,
          terminal_backend: null,
        },
      });
      const [updateUrl, updateInit] = fetchImpl.mock.calls[1]!;
      expect((updateUrl as URL).pathname).toBe('/api/cron/jobs/job-1');
      expect(JSON.parse(updateInit.body as string)).toEqual({
        updates: {
          prompt: 'Edited',
          enabled: false,
          workdir: null,
          approval_policy: null,
          terminal_backend: null,
        },
      });

      await service.pauseHubCronJob(1, { profile: null, id: 'job-1' });
      expect((fetchImpl.mock.calls[2][0] as URL).pathname).toBe('/api/cron/jobs/job-1/pause');
      await service.resumeHubCronJob(1, { profile: null, id: 'job-1' });
      expect((fetchImpl.mock.calls[3][0] as URL).pathname).toBe('/api/cron/jobs/job-1/resume');
      await service.triggerHubCronJob(1, { profile: null, id: 'job-1' });
      expect((fetchImpl.mock.calls[4][0] as URL).pathname).toBe('/api/cron/jobs/job-1/trigger');
      expect((fetchImpl.mock.calls[4][1] as RequestInit).method).toBe('POST');
      // Run-once-paused is a dedicated route so an old kernel rejects it instead of resuming.
      fetchImpl.mockResolvedValueOnce(
        jsonResponse(200, { id: 'job-1', enabled: false, can_run_once_paused: true })
      );
      const paused = await service.runOncePausedHubCronJob(1, { profile: 'studio', id: 'job-1' });
      expect((fetchImpl.mock.calls[5][0] as URL).pathname).toBe(
        '/api/cron/jobs/job-1/run-once-paused'
      );
      expect((fetchImpl.mock.calls[5][0] as URL).searchParams.get('profile')).toBe('studio');
      expect((fetchImpl.mock.calls[5][1] as RequestInit).method).toBe('POST');
      expect(paused.canRunOncePaused).toBe(true);
      await service.redeliverHubCronJob(1, {
        profile: null,
        id: 'job-1',
        executionId: 'exec-9',
      });
      expect((fetchImpl.mock.calls[6][0] as URL).pathname).toBe('/api/cron/jobs/job-1/redeliver');
      expect((fetchImpl.mock.calls[6][1] as RequestInit).method).toBe('POST');
      expect(JSON.parse((fetchImpl.mock.calls[6][1] as RequestInit).body as string)).toEqual({
        execution_id: 'exec-9',
      });
      await service.deleteHubCronJob(1, { profile: null, id: 'job-1' });
      expect((fetchImpl.mock.calls[7][0] as URL).pathname).toBe('/api/cron/jobs/job-1');
      expect((fetchImpl.mock.calls[7][1] as RequestInit).method).toBe('DELETE');
      expect((fetchImpl.mock.calls[6][0] as URL).searchParams.get('profile')).toBe('default');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects run-once-paused responses that resumed the schedule or targeted another job', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    const cases = [
      { body: { id: 'job-1', enabled: true }, match: /resumed/ },
      { body: { id: 'job-2', enabled: false }, match: /different cron job/ },
    ];
    for (const { body, match } of cases) {
      const fetchImpl = vi.fn(async () => jsonResponse(200, body));
      globalThis.fetch = fetchImpl as never;
      try {
        await expect(
          service.runOncePausedHubCronJob(1, { profile: null, id: 'job-1' })
        ).rejects.toThrow(match);
        expect(fetchImpl).toHaveBeenCalledOnce();
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
    const fetchImpl = vi.fn(async () => jsonResponse(404, { detail: 'Not Found' }));
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(
        service.runOncePausedHubCronJob(1, { profile: null, id: 'job-1' })
      ).rejects.toThrow(/does not support running a paused routine/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('instantiates an automation blueprint scoped to the selected profile', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { id: 'job-2', name: 'Daily', enabled: true })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const job = await service.instantiateAutomationBlueprint(1, {
        profile: 'work',
        blueprint: 'daily',
        values: { deliver: 'local' },
      });
      expect(job.id).toBe('job-2');
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect((url as URL).toString()).toBe(
        'http://127.0.0.1:41999/api/cron/blueprints/instantiate?profile=work'
      );
      expect(JSON.parse(init.body as string)).toEqual({
        blueprint: 'daily',
        values: { deliver: 'local' },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('tests, toggles, installs, and OAuth-connects MCP servers', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/mcp/servers/github/test') {
        return jsonResponse(200, {
          ok: true,
          tools: [{ name: 'list_issues', description: 'List issues' }],
          prompts: 2,
          resources: 1,
        });
      }
      if (url.pathname === '/api/mcp/servers/github/enabled') {
        return jsonResponse(200, { ok: true, name: 'github', enabled: false });
      }
      if (url.pathname === '/api/mcp/catalog/install') {
        return jsonResponse(200, {
          ok: true,
          name: 'github',
          background: true,
          action: 'mcp-install-github',
        });
      }
      if (url.pathname === '/api/mcp/servers/github/auth') {
        return jsonResponse(200, {
          flow_id: 'flow-1',
          server_name: 'github',
          status: 'authorization_required',
          authorization_url: 'https://auth.example/start',
          error: null,
        });
      }
      return jsonResponse(200, {
        flow_id: 'flow-1',
        server_name: 'github',
        status: 'approved',
        authorization_url: null,
        error: null,
        tools: [],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const test = await service.testMcpServer(1, { profile: null, name: 'github' });
      expect(test).toMatchObject({ ok: true, prompts: 2, resources: 1 });
      expect(test.tools[0].name).toBe('list_issues');

      const enabled = await service.setMcpServerEnabled(1, {
        profile: null,
        name: 'github',
        enabled: false,
      });
      expect(enabled).toEqual({ ok: true, name: 'github', enabled: false });
      expect(JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string)).toEqual({
        enabled: false,
      });

      const install = await service.installHubMcpEntry(1, {
        profile: null,
        name: 'github',
        env: { GITHUB_TOKEN: 'x' },
      });
      expect(install).toMatchObject({ background: true, action: 'mcp-install-github' });
      expect(JSON.parse((fetchImpl.mock.calls[2][1] as RequestInit).body as string)).toEqual({
        name: 'github',
        env: { GITHUB_TOKEN: 'x' },
        enable: true,
      });

      const flow = await service.authMcpServer(1, { profile: null, name: 'github' });
      expect(flow).toMatchObject({ flowId: 'flow-1', status: 'authorization_required' });
      expect(flow.authorizationUrl).toBe('https://auth.example/start');

      const polled = await service.getMcpOAuthFlow(1, { profile: null, flowId: 'flow-1' });
      expect(polled.status).toBe('approved');
      expect((fetchImpl.mock.calls[4][0] as URL).pathname).toBe('/api/mcp/oauth/flows/flow-1');
      await service.installHubMcpEntry(1, {
        profile: 'work',
        name: 'gmail',
        env: {},
        browserSignIn: true,
      });
      const [target, init] = fetchImpl.mock.calls[5];
      expect((target as URL).searchParams.get('profile')).toBe('work');
      expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({
        name: 'gmail',
        env: {},
        browser_sign_in: true,
        enable: true,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('resets memory and drives memory provider OAuth', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/memory/reset') {
        return jsonResponse(200, { ok: true, deleted: ['MEMORY.md'] });
      }
      return jsonResponse(200, {
        auth: 'oauth',
        connected: true,
        detail: 'connected',
        state: 'connected',
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const reset = await service.resetHubMemory(1, { profile: 'work', target: 'memory' });
      expect(reset).toEqual({ ok: true, deleted: ['MEMORY.md'] });
      expect(JSON.parse((fetchImpl.mock.calls[0][1] as RequestInit).body as string)).toEqual({
        target: 'memory',
      });

      const start = await service.startMemoryProviderOAuth(1, {
        profile: null,
        provider: 'hindsight',
      });
      expect(start).toMatchObject({ auth: 'oauth', state: 'connected' });
      expect((fetchImpl.mock.calls[1][0] as URL).pathname).toBe(
        '/api/memory/providers/hindsight/oauth/start'
      );

      const status = await service.getMemoryProviderOAuthStatus(1, {
        profile: null,
        provider: 'hindsight',
      });
      expect(status.connected).toBe(true);
      expect((fetchImpl.mock.calls[2][0] as URL).pathname).toBe(
        '/api/memory/providers/hindsight/oauth/status'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enables webhooks and returns the one-time create secret', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/webhooks/enable') {
        return jsonResponse(200, {
          ok: true,
          platform: 'webhook',
          enabled: true,
          needs_restart: true,
          restart_started: false,
        });
      }
      if (url.pathname === '/api/webhooks') {
        return jsonResponse(200, {
          name: 'deploy',
          description: 'Deploy hook',
          events: ['push'],
          deliver: 'log',
          deliver_only: false,
          prompt: 'Review.',
          script: '',
          skills: [],
          created_at: '2026-08-18T12:00:00Z',
          url: 'http://localhost:8644/webhooks/deploy',
          secret_set: true,
          enabled: true,
          secret: 'one-time-secret',
        });
      }
      return jsonResponse(200, { ok: true, name: 'deploy', enabled: false });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const enabled = await service.enableHubWebhooks(1, { profile: null });
      expect(enabled).toMatchObject({ enabled: true, needsRestart: true, restartStarted: false });

      const created = await service.createHubWebhook(1, {
        profile: null,
        payload: {
          name: 'Deploy Hook',
          description: 'Deploy hook',
          events: ['push'],
          prompt: 'Review.',
          deliverOnly: false,
        },
      });
      expect(created.name).toBe('deploy');
      expect(created.secret).toBe('one-time-secret');
      const [createUrl, createInit] = fetchImpl.mock.calls[1]!;
      expect((createUrl as URL).pathname).toBe('/api/webhooks');
      expect(JSON.parse(createInit.body as string)).toMatchObject({
        name: 'deploy-hook',
        deliver_only: false,
      });

      await service.deleteHubWebhook(1, { profile: null, name: 'deploy' });
      expect((fetchImpl.mock.calls[2][1] as RequestInit).method).toBe('DELETE');

      const toggle = await service.setHubWebhookEnabled(1, {
        profile: null,
        name: 'deploy',
        enabled: false,
      });
      expect(toggle).toEqual({ ok: true, name: 'deploy', enabled: false });
      expect(JSON.parse((fetchImpl.mock.calls[3][1] as RequestInit).body as string)).toEqual({
        enabled: false,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reads curator state and runs background curator/action-status flows', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/curator') {
        return jsonResponse(200, {
          enabled: true,
          paused: false,
          interval_hours: 24,
          last_run_at: null,
          min_idle_hours: 2,
          stale_after_days: 30,
          archive_after_days: 90,
        });
      }
      if (url.pathname === '/api/curator/paused') {
        return jsonResponse(200, { ok: true, paused: true });
      }
      if (url.pathname === '/api/curator/run') {
        return jsonResponse(200, { ok: true, pid: 77, name: 'curator-run' });
      }
      return jsonResponse(200, {
        name: 'curator-run',
        running: false,
        exit_code: 0,
        pid: 77,
        lines: ['done'],
      });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const status = await service.getCuratorStatus(1, { profile: null });
      expect(status).toMatchObject({ enabled: true, intervalHours: 24, staleAfterDays: 30 });

      const paused = await service.setCuratorPaused(1, { profile: null, paused: true });
      expect(paused).toEqual({ ok: true, paused: true });
      expect(JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string)).toEqual({
        paused: true,
      });

      const action = await service.runCurator(1, { profile: null });
      expect(action).toMatchObject({ name: 'curator-run', pid: 77 });

      const actionStatus = await service.getHubActionStatus(1, {
        profile: null,
        name: 'curator-run',
        lines: 50,
      });
      expect(actionStatus).toMatchObject({ running: false, exitCode: 0, lines: ['done'] });
      const [statusUrl] = fetchImpl.mock.calls[3]!;
      expect((statusUrl as URL).toString()).toBe(
        'http://127.0.0.1:41999/api/actions/curator-run/status?lines=50'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('surfaces REST failures for hub mutations', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(404, { detail: "Server 'gh' not found" })
    ) as never;
    try {
      await expect(service.testMcpServer(1, { profile: null, name: 'gh' })).rejects.toThrow(
        /404.*Server 'gh' not found/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects oversized or blank hub detail names', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    await expect(service.getHubSkillDetail(1, { profile: null, name: '   ' })).rejects.toThrow(
      /Invalid Oria Core skill name/
    );
  });

  it('stops the REST backend on shutdown', async () => {
    const supervisor = stubSupervisor().port;
    const stop = vi.fn(async () => undefined);
    const backend: OriaCoreRestBackendPort = {
      resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:7', token: 'x' }),
      stop,
    };
    const service = createOriaCoreRuntimeService(supervisor, backend);
    await service.shutdown();
    expect(supervisor.stop).toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
  });

  it('reads the kanban board and scopes the board query', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        columns: [
          {
            name: 'todo',
            tasks: [
              {
                id: 't1',
                title: 'Ship the bridge',
                body: null,
                status: 'todo',
                assignee: 'worker',
                comment_count: 2,
                link_counts: { parents: 0, children: 1 },
                progress: { done: 1, total: 2 },
              },
            ],
          },
        ],
        tenants: [],
        assignees: ['worker'],
        latest_event_id: 42,
        now: 100,
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const board = await service.getKanbanBoard(1, { board: 'core' });
      expect(board.columns[0].tasks[0]).toMatchObject({
        id: 't1',
        title: 'Ship the bridge',
        commentCount: 2,
        linkCounts: { parents: 0, children: 1 },
        progress: { done: 1, total: 2 },
      });
      const [url] = fetchImpl.mock.calls[0]!;
      expect((url as URL).pathname).toBe('/api/plugins/kanban/board');
      expect((url as URL).searchParams.get('board')).toBe('core');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('lists kanban boards with current pointer', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, {
        boards: [
          {
            slug: 'core',
            name: 'Core',
            is_current: true,
            total: 3,
            default_workspace_kind: 'worktree',
          },
        ],
        current: 'core',
      })
    ) as never;
    try {
      const response = await service.listKanbanBoards(1);
      expect(response).toEqual({
        boards: [
          {
            slug: 'core',
            name: 'Core',
            description: null,
            isCurrent: true,
            total: 3,
            defaultWorkdir: null,
            defaultWorkspaceKind: 'worktree',
            projectId: null,
            projectName: null,
          },
        ],
        current: 'core',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('parses kanban stats', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, {
        by_status: { todo: 2, running: 1 },
        by_assignee: { worker: { running: 1 } },
        oldest_ready_age_seconds: 30,
        now: 100,
      })
    ) as never;
    try {
      const stats = await service.getKanbanStats(1, {});
      expect(stats).toEqual({
        byStatus: { todo: 2, running: 1 },
        byAssignee: { worker: { running: 1 } },
        oldestReadyAgeSeconds: 30,
        now: 100,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('loads achievements with scan status', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, {
        achievements: [
          {
            id: 'let_him_cook',
            name: 'Let Him Cook',
            description: 'Run a serious autonomous tool chain.',
            category: 'Agent Autonomy',
            kind: 'best_session',
            icon: 'flame',
            state: 'unlocked',
            unlocked: true,
            tier: 'Copper',
            progress: 250,
            progress_pct: 12,
            next_tier: 'Silver',
            next_threshold: 500,
            unlocked_at: 123,
            criteria: '200 tool calls in one session',
            tiers: [
              { name: 'Copper', threshold: 200 },
              { name: 'Silver', threshold: 500 },
            ],
          },
        ],
        unlocked_count: 1,
        discovered_count: 1,
        secret_count: 0,
        total_count: 2,
        error: null,
        generated_at: 456,
        is_stale: false,
        scan_meta: {
          status: {
            state: 'idle',
            started_at: null,
            finished_at: null,
            last_error: null,
            last_duration_ms: 10,
            run_count: 1,
            ttl_seconds: 120,
            snapshot_generated_at: 456,
            snapshot_age_seconds: 0,
            snapshot_stale: false,
          },
        },
      })
    ) as never;
    try {
      const state = await service.getAchievements(1);
      expect(state.unlockedCount).toBe(1);
      expect(state.achievements[0]).toMatchObject({
        id: 'let_him_cook',
        tier: 'Copper',
        progressPct: 12,
        unlockedAt: 123,
      });
      expect(state.scanStatus).toMatchObject({ state: 'idle', runCount: 1 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reads achievement scan status and recent unlocks', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/api/plugins/hermes-achievements/scan-status') {
        return jsonResponse(200, {
          state: 'scanning',
          started_at: 10,
          finished_at: null,
          last_error: null,
          last_duration_ms: null,
          run_count: 2,
          ttl_seconds: 120,
          snapshot_generated_at: null,
          snapshot_age_seconds: null,
          snapshot_stale: true,
        });
      }
      return jsonResponse(200, [
        {
          id: 'let_him_cook',
          name: 'Let Him Cook',
          description: 'Run.',
          category: 'Agent Autonomy',
          kind: 'best_session',
          icon: 'flame',
          state: 'unlocked',
          unlocked: true,
          unlocked_at: 123,
        },
      ]);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const status = await service.getAchievementScanStatus(1);
      expect(status).toMatchObject({ state: 'scanning', runCount: 2, snapshotStale: true });
      const unlocks = await service.getAchievementRecentUnlocks(1);
      expect(unlocks[0]).toMatchObject({ id: 'let_him_cook', unlockedAt: 123 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rescans achievements via POST', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        ok: true,
        achievements: [],
        unlocked_count: 0,
        discovered_count: 0,
        secret_count: 0,
        total_count: 0,
        error: null,
        generated_at: 1,
        is_stale: false,
        scan_meta: {
          status: { state: 'idle', run_count: 3 },
        },
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const state = await service.rescanAchievements(1);
      expect(state.totalCount).toBe(0);
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect((url as URL).pathname).toBe('/api/plugins/hermes-achievements/rescan');
      expect((init as RequestInit).method).toBe('POST');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects malformed kanban boards fail-closed', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(200, { boards: [{ slug: '' }], current: 'x' })
    ) as never;
    try {
      await expect(service.listKanbanBoards(1)).rejects.toThrow(
        /invalid kanban board list|invalid kanban board meta/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('revalidates connection truthfully from supervisor state', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    await expect(service.revalidateConnection(1)).resolves.toEqual({ ok: true, rebuilt: false });
  });
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OriaCoreRuntimeService Gateway MCP tool list shapes', () => {
  it('normalizes names from Gateway strings and descriptors while preserving unavailable names', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL) =>
      url.pathname === '/api/mcp/servers'
        ? jsonResponse(200, {
            servers: [
              {
                name: 'named',
                tools: ['read_file', { name: 'write_file', description: 'Write a file' }],
              },
              { name: 'none', tools: [] },
              { name: 'counted', tools: 3 },
              { name: 'zero', tools: 0 },
              { name: 'all', tools: null },
              { name: 'unfiltered', tools: {} },
              { name: 'missing' },
              { name: 'filtered-exclude', tools: { exclude: ['fixture_tools__run-script'] } },
              { name: 'filtered-include', tools: { include: ['search_docs', 'read_doc'] } },
              { name: 'filtered-utilities', tools: { resources: false, prompts: true } },
            ],
          })
        : jsonResponse(200, { entries: [], diagnostics: [] })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(service.getHubMcpCatalog(1, { profile: null })).resolves.toMatchObject({
        servers: [
          { name: 'named', tools: ['read_file', 'write_file'] },
          { name: 'none', tools: [] },
          { name: 'counted', tools: null },
          { name: 'zero', tools: null },
          { name: 'all', tools: null },
          { name: 'unfiltered', tools: null },
          { name: 'missing', tools: null },
          { name: 'filtered-exclude', tools: null },
          { name: 'filtered-include', tools: ['search_docs', 'read_doc'] },
          { name: 'filtered-utilities', tools: null },
        ],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it.each([
    -1,
    1.5,
    '3',
    true,
    { unknown: [] },
    { include: 3 },
    [null],
    [1],
    [{}],
    [{ name: '' }],
    [{ name: 'read_file', description: 3 }],
  ])('rejects malformed Gateway MCP tools: %j', async (tools) => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: URL) =>
      url.pathname === '/api/mcp/servers'
        ? jsonResponse(200, { servers: [{ name: 'invalid', tools }] })
        : jsonResponse(200, { entries: [], diagnostics: [] })
    ) as never;
    try {
      await expect(service.getHubMcpCatalog(1, { profile: null })).rejects.toThrow(
        /invalid mcp server\[0\]\.tools/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
