import { describe, expect, it, vi } from 'vitest';

import { createOriaCoreCapabilityHubService } from '../../electron/modules/oria-engine/service-capability-hubs';
import type { OriaCoreHubRestRequest } from '../../electron/modules/oria-engine/service-rest';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(failure?: 'GET' | 'PUT' | 'receipt') {
  const firstPut = deferred();
  const releaseFirstPut = deferred();
  const records = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  let first = true;
  let fail = failure;
  const hubRest: OriaCoreHubRestRequest = async <T>(path: string, options = {}) => {
    const profile = options.profile ?? 'default';
    const method = options.method ?? 'GET';
    calls.push(`${profile}:${method}`);
    if (fail === method) {
      fail = undefined;
      throw new Error('Config request failed');
    }
    if (method === 'GET') {
      return structuredClone(records.get(profile) ?? { untouched: { keep: true } }) as T;
    }
    if (path === '/api/tools/terminal/backend') {
      const { backend } = options.body as { backend: string };
      const record = records.get(profile) ?? {};
      records.set(profile, { ...record, terminal: { ...(record.terminal as object), backend } });
      return { ok: true, backend } as T;
    }
    const rejectedReceipt = fail === 'receipt';
    if (rejectedReceipt) fail = undefined;
    if (first) {
      first = false;
      firstPut.resolve();
      await releaseFirstPut.promise;
    }
    if (rejectedReceipt) {
      return { ok: false } as T;
    }
    records.set(
      profile,
      structuredClone((options.body as { config: Record<string, unknown> }).config)
    );
    return { ok: true } as T;
  };
  const supervisor: OriaCoreSupervisorPort = {
    start: vi.fn(),
    getStatus: vi.fn(),
    request: vi.fn(),
    authorizeManagedWorktree: vi.fn(),
    stop: vi.fn(),
    onGatewayEvent: vi.fn(),
    onStatus: vi.fn(),
  };
  const service = createOriaCoreCapabilityHubService({
    supervisor,
    hubRest,
    opsRunner: undefined,
    requireOwner: vi.fn(),
    sessionCwds: new Map(),
  });
  return { service, calls, records, firstPut, releaseFirstPut };
}

describe('Oria Core profile config write serialization', () => {
  it('preserves a backend switch made during a workspace config save', async () => {
    const { service, records, firstPut, releaseFirstPut } = fixture();
    records.set('work', { terminal: { backend: 'local' } });
    const save = service.saveOriaCoreWorkspaceConfig(1, {
      profile: 'work',
      patch: { dockerImage: 'alpine:3.20' },
    });
    await firstPut.promise;
    const select = service.selectTerminalBackend(1, { profile: 'work', backend: 'docker' });
    releaseFirstPut.resolve();
    await Promise.all([save, select]);
    expect(records.get('work')).toMatchObject({
      terminal: { docker_image: 'alpine:3.20', backend: 'docker' },
    });
  });

  it('preserves concurrent updates across all five settings slices in invocation order', async () => {
    const { service, calls, records, firstPut, releaseFirstPut } = fixture();
    const saves = Promise.all([
      service.saveOriaCoreWorkspaceConfig(1, {
        profile: 'writer',
        patch: { terminalCwd: '/workspace' },
      }),
      service.saveChatConfig(2, { profile: 'writer', patch: { showReasoning: false } }),
      service.saveSafetyConfig(1, { profile: 'writer', patch: { approvalsMode: 'manual' } }),
      service.saveMemoryConfig(1, { profile: 'writer', patch: { memoryEnabled: false } }),
      service.saveAdvancedConfig(1, { profile: 'writer', patch: { agentMaxTurns: 42 } }),
    ]);
    await firstPut.promise;
    try {
      expect(calls).toEqual(['writer:GET', 'writer:PUT']);
    } finally {
      releaseFirstPut.resolve();
      await saves;
    }
    expect(calls).toEqual(Array.from({ length: 5 }, () => ['writer:GET', 'writer:PUT']).flat());
    expect(records.get('writer')).toEqual({
      untouched: { keep: true },
      terminal: { cwd: '/workspace' },
      display: { show_reasoning: false },
      approvals: { mode: 'manual' },
      memory: { memory_enabled: false },
      agent: { max_turns: 42 },
    });
  });

  it('serializes null and explicit default scopes together without blocking other profiles', async () => {
    const { service, records, firstPut, releaseFirstPut } = fixture();
    const first = service.saveChatConfig(1, { profile: null, patch: { timezone: 'UTC' } });
    await firstPut.promise;
    const second = service.saveChatConfig(1, {
      profile: 'default',
      patch: { showReasoning: false },
    });
    try {
      await service.saveChatConfig(1, { profile: 'other', patch: { timezone: 'Asia/Shanghai' } });
      expect(records.get('other')).toMatchObject({ timezone: 'Asia/Shanghai' });
      expect(records.has('default')).toBe(false);
    } finally {
      releaseFirstPut.resolve();
      await Promise.all([first, second]);
    }
    expect(records.get('default')).toMatchObject({
      timezone: 'UTC',
      display: { show_reasoning: false },
    });
  });

  it.each(['GET', 'PUT', 'receipt'] as const)(
    'continues queued and subsequent saves after a failed %s',
    async (failure) => {
      const { service, records, releaseFirstPut } = fixture(failure);
      releaseFirstPut.resolve();
      const failed = service.saveChatConfig(1, { profile: 'writer', patch: { timezone: 'UTC' } });
      const rejected = expect(failed).rejects.toThrow(
        failure === 'receipt' ? /rejected/ : /request failed/
      );
      const next = service.saveMemoryConfig(1, {
        profile: 'writer',
        patch: { memoryEnabled: true },
      });
      await rejected;
      await expect(next).resolves.toMatchObject({ ok: true });
      await service.saveChatConfig(1, { profile: 'writer', patch: { timezone: 'Asia/Shanghai' } });
      expect(records.get('writer')).toMatchObject({
        memory: { memory_enabled: true },
        timezone: 'Asia/Shanghai',
      });
    }
  );
});
