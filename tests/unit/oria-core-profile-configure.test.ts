import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOriaCoreProfileService } from '@electron/modules/oria-engine/service-profiles';
import { createOriaCoreRuntimeApi } from '@electron/preload-api/oria-engine';
import { registerOriaCoreProfileHandlers } from '@electron/modules/oria-engine/ipc-profile-handlers';
import { INVOKE_CHANNELS, ON_CHANNELS } from '@electron/shared/ipc-channels';
import { createProfileMockHandlers } from '../../src/dev/mock-data/handlers-profiles';
import { gateOriaCoreInitialization } from '@electron/modules/oria-engine/initialization-gate';
import type { OriaCoreHubRestRequest } from '@electron/modules/oria-engine/service-rest';

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windowType: 'main',
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipc.handlers.set(channel, handler),
  },
  dialog: {},
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: () => ({ type: ipc.windowType }) },
}));

const catalogEntry = {
  name: 'writer',
  path: '/profiles/writer',
  is_default: false,
  gateway_running: false,
  model: null,
  provider: null,
  skill_count: 0,
  description: '',
  description_auto: false,
};

function fixture(hubRest?: OriaCoreHubRestRequest) {
  const request = vi.fn(
    async (_method: string, _params: Record<string, unknown>): Promise<unknown> => ({})
  );
  const notifyProfilesChanged = vi.fn();
  const service = createOriaCoreProfileService({
    supervisor: { request } as never,
    requestVoid: vi.fn(),
    parseProfileListResponse: vi.fn(),
    notifyProfilesChanged,
    hubRest,
  });
  return { service, request, notifyProfilesChanged };
}

describe('Hermes Profile default reasoning REST persistence', () => {
  it.each([undefined, null])(
    'reads saved reasoning from the requested Profile when the RPC returns %j',
    async (reasoningEffort) => {
      const hubRest = vi.fn().mockResolvedValue({ agent: { reasoning_effort: 'medium' } });
      const { service, request } = fixture(hubRest);
      request.mockResolvedValue({ name: 'writer', reasoning_effort: reasoningEffort });
      await expect(service.describeProfile(1, { profile: 'writer' })).resolves.toMatchObject({
        reasoningEffort: 'medium',
      });
      expect(hubRest).toHaveBeenCalledWith('/api/config?include_defaults=false', {
        profile: 'writer',
      });
    }
  );

  it.each(['default', null, '', '   '])('scopes %j config reads to default', async (profile) => {
    const hubRest = vi.fn().mockResolvedValue({ agent: { reasoning_effort: 'none' } });
    const { service } = fixture(hubRest);
    await expect(service.describeProfile(1, { profile })).resolves.toMatchObject({
      reasoningEffort: 'none',
    });
    expect(hubRest).toHaveBeenCalledWith('/api/config?include_defaults=false', {
      profile: 'default',
    });
  });

  it('preserves an explicit RPC value without reading REST config', async () => {
    const hubRest = vi.fn();
    const { service, request } = fixture(hubRest);
    request.mockResolvedValue({ reasoning_effort: 'none' });
    await expect(service.describeProfile(1, { profile: 'writer' })).resolves.toMatchObject({
      reasoningEffort: 'none',
    });
    expect(hubRest).not.toHaveBeenCalled();
  });

  it.each([{}, { agent: null }, { agent: { reasoning_effort: null } }])(
    'leaves an unset config effort unset: %j',
    async (config) => {
      const { service } = fixture(vi.fn().mockResolvedValue(config));
      expect(
        (await service.describeProfile(1, { profile: 'writer' })).reasoningEffort ?? null
      ).toBeNull();
    }
  );

  it.each(['writer', null])(
    'persists reasoning-only changes for %j without calling the unsupported RPC',
    async (profile) => {
      const hubRest = vi.fn().mockResolvedValue({ ok: true });
      const { service, request, notifyProfilesChanged } = fixture(hubRest);
      await expect(
        service.configureProfile(1, { profile, reasoningEffort: 'high' })
      ).resolves.toEqual({
        ok: true,
        applied: { reasoning: true },
      });
      // A narrow patch lets native deep-merge preserve all other agent/config fields.
      expect(hubRest).toHaveBeenCalledExactlyOnceWith('/api/config', {
        method: 'PUT',
        profile: profile ?? 'default',
        body: { config: { agent: { reasoning_effort: 'high' } } },
      });
      expect(request).not.toHaveBeenCalled();
      expect(notifyProfilesChanged).toHaveBeenCalledOnce();
    }
  );

  it('combines native fields with REST reasoning and retains model confirmation', async () => {
    const hubRest = vi.fn().mockResolvedValue({ ok: true });
    const { service, request, notifyProfilesChanged } = fixture(hubRest);
    request.mockResolvedValue({
      ok: true,
      applied: { soul: true },
      confirm_required: true,
      confirm_message: 'Expensive model',
    });
    await expect(
      service.configureProfile(1, {
        profile: 'writer',
        soul: '# Soul',
        model: 'costly',
        reasoningEffort: 'none',
      })
    ).resolves.toEqual({
      ok: true,
      applied: { soul: true, reasoning: true },
      confirmRequired: true,
      confirmMessage: 'Expensive model',
    });
    expect(request).toHaveBeenCalledExactlyOnceWith('profiles.configure', {
      name: 'writer',
      soul: '# Soul',
      model: 'costly',
    });
    expect(hubRest).toHaveBeenCalledWith('/api/config', {
      method: 'PUT',
      profile: 'writer',
      body: { config: { agent: { reasoning_effort: 'none' } } },
    });
    expect(notifyProfilesChanged).toHaveBeenCalledOnce();
  });

  it.each([{ ok: false }, {}, { ok: 'true' }])(
    'does not acknowledge a rejected or invalid REST save: %j',
    async (receipt) => {
      const { service, request, notifyProfilesChanged } = fixture(
        vi.fn().mockResolvedValue(receipt)
      );
      await expect(
        service.configureProfile(1, {
          profile: 'writer',
          reasoningEffort: 'high',
        })
      ).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
      expect(notifyProfilesChanged).not.toHaveBeenCalled();
    }
  );

  it('rejects an unavailable REST backend without sending reasoning through the RPC', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    await expect(
      service.configureProfile(1, {
        profile: 'writer',
        reasoningEffort: 'high',
      })
    ).rejects.toThrow(/not available/i);
    expect(request).not.toHaveBeenCalled();
    expect(notifyProfilesChanged).not.toHaveBeenCalled();
  });

  it('recovers after a failed REST write and applies later writes in order', async () => {
    const hubRest = vi
      .fn()
      .mockRejectedValueOnce(new Error('Save failed'))
      .mockResolvedValue({ ok: true });
    const { service } = fixture(hubRest);
    const failed = service.configureProfile(1, { profile: 'writer', reasoningEffort: 'high' });
    const next = service.configureProfile(1, { profile: 'writer', reasoningEffort: 'none' });
    await expect(failed).rejects.toThrow('Save failed');
    await expect(next).resolves.toEqual({ ok: true, applied: { reasoning: true } });
    expect(hubRest.mock.calls.map(([, options]) => options.body)).toEqual([
      { config: { agent: { reasoning_effort: 'high' } } },
      { config: { agent: { reasoning_effort: 'none' } } },
    ]);
  });

  it('notifies native partial changes even when the accompanying reasoning save fails', async () => {
    const { service, request, notifyProfilesChanged } = fixture(
      vi.fn().mockRejectedValue(new Error('Save failed'))
    );
    request.mockResolvedValue({ ok: true, applied: { soul: true } });
    await expect(
      service.configureProfile(1, {
        profile: 'writer',
        soul: '# Soul',
        reasoningEffort: 'high',
      })
    ).rejects.toThrow('Save failed');
    expect(notifyProfilesChanged).toHaveBeenCalledOnce();
  });
});

describe('native Hermes profile editor RPCs', () => {
  it('reads an explicit Profile main reasoning effort from the native editor bridge', async () => {
    const { service, request } = fixture();
    request.mockResolvedValueOnce({ name: 'writer', reasoning_effort: 'medium' });
    await expect(service.describeProfile(1, { profile: 'writer' })).resolves.toMatchObject({
      reasoningEffort: 'medium',
    });
  });
  it('maps the editor snapshot from native snake_case fields', async () => {
    const { service, request } = fixture();
    request.mockResolvedValue({
      name: 'writer',
      description: 'Writes stories',
      soul: '# Writer',
      model: { provider: 'anthropic', default: 'sonnet' },
      skills: [{ name: 'writing', enabled: false }],
      toolsets: [{ name: 'terminal', enabled: true }],
      toolsets_pinned: true,
      mcp_servers: [{ name: 'search', enabled: false, transport: 'http' }],
    });
    await expect(service.describeProfile(1, { profile: 'writer' })).resolves.toEqual({
      name: 'writer',
      description: 'Writes stories',
      soul: '# Writer',
      model: { provider: 'anthropic', default: 'sonnet' },
      skills: [{ name: 'writing', enabled: false }],
      toolsets: [{ name: 'terminal', enabled: true }],
      toolsetsPinned: true,
      mcpServers: [{ name: 'search', enabled: false, transport: 'http' }],
    });
    expect(request).toHaveBeenCalledWith('profiles.describe', { name: 'writer' });
  });

  it.each(['default', null, '', '   '])(
    'normalizes %j to default and tolerates absent fields',
    async (profile) => {
      const { service, request } = fixture();
      request.mockResolvedValue({ name: '', model: null, skills: null, mcp_servers: [] });
      await expect(service.describeProfile(1, { profile })).resolves.toEqual({
        name: 'default',
        description: '',
        soul: '',
        model: { provider: '', default: '' },
        skills: [],
        toolsets: [],
        toolsetsPinned: false,
        mcpServers: [],
      });
      expect(request).toHaveBeenCalledWith('profiles.describe', { name: 'default' });
    }
  );

  it('sends only defined configure fields and preserves explicit empty values', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    request.mockResolvedValue({ ok: true, applied: { soul: true, description: true } });
    await expect(
      service.configureProfile(1, {
        profile: 'writer',
        description: '',
        soul: '',
        model: 'sonnet',
        provider: 'anthropic',
        disabledSkills: [],
        enabledToolsets: ['terminal'],
        enabledMcpServers: [],
        confirmExpensiveModel: false,
      })
    ).resolves.toEqual({ ok: true, applied: { soul: true, description: true } });
    expect(request).toHaveBeenCalledWith('profiles.configure', {
      name: 'writer',
      description: '',
      soul: '',
      model: 'sonnet',
      provider: 'anthropic',
      disabled_skills: [],
      enabled_toolsets: ['terminal'],
      enabled_mcp_servers: [],
      confirm_expensive_model: false,
    });
    expect(notifyProfilesChanged).toHaveBeenCalledOnce();
    request.mockClear();
    await service.configureProfile(1, { profile: null, soul: undefined });
    expect(request).toHaveBeenCalledWith('profiles.configure', { name: 'default' });
  });

  it('preserves confirmation and partial application without reporting full success', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    request.mockResolvedValue({
      ok: true,
      applied: {},
      confirm_required: true,
      confirm_message: 'Expensive model',
    });
    await expect(
      service.configureProfile(1, { profile: '', model: 'costly', provider: 'provider' })
    ).resolves.toEqual({
      ok: true,
      applied: {},
      confirmRequired: true,
      confirmMessage: 'Expensive model',
    });
    expect(notifyProfilesChanged).not.toHaveBeenCalled();
    request.mockResolvedValue({
      ok: true,
      applied: { soul: true },
      confirm_required: true,
      confirm_message: 'Expensive model',
    });
    await service.configureProfile(1, {
      profile: 'writer',
      soul: '# New soul',
      model: 'costly',
      provider: 'provider',
    });
    expect(notifyProfilesChanged).toHaveBeenCalledOnce();
    request.mockResolvedValue({ ok: false, applied: { soul: true, description: false } });
    await expect(
      service.configureProfile(1, { profile: 'writer', soul: '# New soul', description: 'Writer' })
    ).resolves.toEqual({ ok: false, applied: { soul: true, description: false } });
    expect(notifyProfilesChanged).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid configure receipts and propagates RPC errors without mutation events', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    request.mockResolvedValue({ ok: 'true', applied: { soul: true } });
    await expect(service.configureProfile(1, { profile: 'writer' })).rejects.toThrow(/invalid/i);
    request.mockResolvedValue({ ok: true, applied: { soul: 'true' } });
    await expect(service.configureProfile(1, { profile: 'writer' })).rejects.toThrow(/invalid/i);
    request.mockRejectedValue(new Error('RPC unavailable'));
    await expect(service.configureProfile(1, { profile: 'writer' })).rejects.toThrow(
      'RPC unavailable'
    );
    expect(notifyProfilesChanged).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'writer' },
    { name: 'writer', cloneSource: { kind: 'none' } },
    {
      name: 'writer',
      cloneSource: { kind: 'profile', profile: null },
      description: 'Writer',
      soul: '# Writer',
      model: 'sonnet',
      provider: 'anthropic',
    },
  ] as const)(
    'creates with native optional fields and retains catalog validation: %j',
    async (input) => {
      const { service, request, notifyProfilesChanged } = fixture();
      request
        .mockResolvedValueOnce({ ok: true, name: 'writer', path: '/profiles/writer' })
        .mockResolvedValueOnce({ profiles: [catalogEntry] });
      await expect(service.createProfile(1, input)).resolves.toMatchObject({ profile: 'writer' });
      expect(request).toHaveBeenNthCalledWith(1, 'profiles.create', {
        name: 'writer',
        clone_from:
          'cloneSource' in input && input.cloneSource.kind === 'profile' ? 'default' : null,
        ...('description' in input
          ? {
              description: input.description,
              soul: input.soul,
              model: input.model,
              provider: input.provider,
            }
          : {}),
      });
      expect(notifyProfilesChanged).toHaveBeenCalledOnce();
    }
  );

  it('notifies validated rename/delete successes and suppresses failed acknowledgements', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    request.mockResolvedValueOnce({ profile: catalogEntry });
    await service.renameProfile(1, { profile: 'old', newName: 'writer' });
    request.mockResolvedValueOnce({ name: 'writer', path: '/profiles/writer' });
    await service.deleteProfile(1, { profile: 'writer' });
    expect(notifyProfilesChanged).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce({ name: 'wrong', path: '/profiles/wrong' });
    await expect(service.deleteProfile(1, { profile: 'writer' })).rejects.toThrow(/mismatched/i);
    expect(notifyProfilesChanged).toHaveBeenCalledTimes(2);
  });

  it('invalidates a durable create even if the subsequent catalog refresh fails', async () => {
    const { service, request, notifyProfilesChanged } = fixture();
    request
      .mockResolvedValueOnce({ ok: true, name: 'writer', path: '/profiles/writer' })
      .mockRejectedValueOnce(new Error('Catalog unavailable'));
    await expect(service.createProfile(1, { name: 'writer' })).rejects.toThrow(
      'Catalog unavailable'
    );
    expect(notifyProfilesChanged).toHaveBeenCalledOnce();
  });
});

describe('profile editor IPC and preload wiring', () => {
  beforeEach(() => {
    ipc.handlers.clear();
    ipc.windowType = 'main';
  });

  it('keeps profile subscriptions synchronous through the initialization gate before first run', async () => {
    const unsubscribe = vi.fn();
    const onProfilesChanged = vi.fn(() => unsubscribe);
    const status = vi.fn(async () => ({ initialized: false }));
    const gated = gateOriaCoreInitialization({ onProfilesChanged } as never, { status });
    const listener = vi.fn();
    const result = gated.onProfilesChanged(listener);
    // Consume a wrongly gated Promise so the regression does not leave an unhandled rejection.
    if (typeof result !== 'function') await Promise.resolve(result).catch(() => undefined);
    expect(result).toBe(unsubscribe);
    expect(status).not.toHaveBeenCalled();
    expect(onProfilesChanged).toHaveBeenCalledWith(listener);
    result();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('validates native editor requests and requires the main window for configure', async () => {
    const describeProfile = vi.fn(async () => ({}));
    const configureProfile = vi.fn(async () => ({ ok: true, applied: {} }));
    const createProfile = vi.fn(async () => ({}));
    registerOriaCoreProfileHandlers({
      service: { describeProfile, configureProfile, createProfile } as never,
      rememberSender: () => 42,
      readForOwner: (_event, read) => read(42),
    });
    const event = { sender: { id: 42 } };
    const describe = ipc.handlers.get('oria-engine:describe-profile')!;
    const configure = ipc.handlers.get('oria-engine:configure-profile')!;
    expect(describe).toBeTypeOf('function');
    expect(configure).toBeTypeOf('function');
    for (const profile of ['default', '', null]) {
      await describe(event, { profile });
      await configure(event, { profile, soul: '' });
    }
    expect(configureProfile).toHaveBeenLastCalledWith(42, { profile: 'default', soul: '' });
    await ipc.handlers.get('oria-engine:create-profile')!(event, {
      name: 'writer',
      description: 'Writer',
      soul: '# Writer',
      model: 'sonnet',
      provider: 'anthropic',
    });
    expect(createProfile).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ soul: '# Writer', description: 'Writer' })
    );
    for (const input of [
      { profile: '../escape' },
      { profile: 'writer', disabledSkills: 'bad' },
      { profile: 'writer', confirmExpensiveModel: 'true' },
      { profile: 'writer', extra: true },
    ])
      expect(() => configure(event, input)).toThrow(/invalid/i);
    configureProfile.mockClear();
    ipc.windowType = 'chat';
    expect(() => configure(event, { profile: 'writer' })).toThrow(/Main window/);
    expect(configureProfile).not.toHaveBeenCalled();
    await describe(event, { profile: 'default' });
    expect(describeProfile).toHaveBeenLastCalledWith(42, { profile: 'default' });
  });

  it('exposes typed channels, native editor calls and removable profile event listeners', async () => {
    const invoke = vi.fn(async () => ({ ok: true, applied: {} }));
    const on = vi.fn();
    const removeListener = vi.fn();
    const api = createOriaCoreRuntimeApi({ invoke, on, removeListener } as never);
    await api.describeProfile({ profile: 'default' });
    await api.configureProfile({ profile: 'writer', enabledToolsets: [] });
    expect(invoke.mock.calls).toEqual([
      ['oria-engine:describe-profile', { profile: 'default' }],
      ['oria-engine:configure-profile', { profile: 'writer', enabledToolsets: [] }],
    ]);
    const listener = vi.fn();
    const unsubscribe = api.onProfilesChanged(listener);
    const [channel, wrapped] = on.mock.calls[0];
    const payload = { reason: 'mutation', timestamp: 123 };
    wrapped({}, payload);
    expect(listener).toHaveBeenCalledWith(payload);
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('oria-engine:profiles-changed', wrapped);
    expect(channel).toBe('oria-engine:profiles-changed');
    expect(INVOKE_CHANNELS).toHaveProperty('oria-engine:describe-profile');
    expect(INVOKE_CHANNELS).toHaveProperty('oria-engine:configure-profile');
    expect(ON_CHANNELS).toHaveProperty('oria-engine:profiles-changed');
  });
});

describe('profile editor development mock', () => {
  it('round-trips Profile main reasoning effort independently for each Profile', async () => {
    const mock = createProfileMockHandlers();
    await expect(
      mock.configureProfile({ profile: 'writer', reasoningEffort: 'high' })
    ).resolves.toEqual({ ok: true, applied: { reasoning: true } });
    await expect(mock.describeProfile({ profile: 'writer' })).resolves.toMatchObject({
      reasoningEffort: 'high',
    });
    expect((await mock.describeProfile({ profile: null })).reasoningEffort).not.toBe('high');
  });
  it('round-trips create/configure editor fields and signals mutations', async () => {
    const notify = vi.fn();
    const mock = createProfileMockHandlers(notify);
    await mock.createProfile({
      name: 'writer',
      description: 'Writes stories',
      soul: '# Soul',
      model: 'sonnet',
      provider: 'anthropic',
    });
    await expect(mock.describeProfile({ profile: 'writer' })).resolves.toMatchObject({
      name: 'writer',
      description: 'Writes stories',
      soul: '# Soul',
      model: { provider: 'anthropic', default: 'sonnet' },
    });
    await mock.configureProfile({
      profile: 'writer',
      description: '',
      soul: '',
      enabledToolsets: [],
    });
    await expect(mock.describeProfile({ profile: 'writer' })).resolves.toMatchObject({
      description: '',
      soul: '',
      toolsets: [],
      toolsetsPinned: false,
    });
    expect(notify).toHaveBeenCalledTimes(2);
    await expect(mock.describeProfile({ profile: null })).resolves.toMatchObject({
      name: 'default',
    });
  });
});
