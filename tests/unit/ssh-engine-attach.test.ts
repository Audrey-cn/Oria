import { describe, expect, it, vi } from 'vitest';
import { attachSshEngine, probeSshEngine } from '../../electron/modules/ssh/ssh-engine-attach';
import { createSharedSshProfileBackend } from '../../electron/modules/ssh/ssh-shared-profile-backend';

const endpoint = {
  api_origin: 'http://127.0.0.1:8443',
  instance_id: 'owner-1',
  profile_id: '/home/user/.oria-core',
  runtime_protocol: 1,
  capabilities: ['session-authority-v1'],
};
const ready = { protocol: 1, kind: 'supported', endpoint };
const unsupported = { protocol: 1, kind: 'unsupported' };

function transport(reply: unknown = ready) {
  const close = vi.fn(async () => {});
  const forward = vi.fn(async () => ({ localPort: 49152, close }));
  const exec = vi.fn(async (_command: string, _signal: AbortSignal): Promise<unknown> => reply);
  return { close, forward, exec };
}

describe('SSH engine attach', () => {
  it.each([
    [ready, 'supported'],
    [unsupported, 'unsupported'],
    [{ protocol: 1, kind: 'indeterminate' }, 'indeterminate'],
    [undefined, 'indeterminate'],
    [
      { ...ready, endpoint: { ...endpoint, api_origin: 'http://192.0.2.10:8443' } },
      'indeterminate',
    ],
    [{ ...ready, protocol: 2 }, 'indeterminate'],
  ])('classifies capability replies as %s → %s', async (reply, kind) => {
    const ssh = transport(reply ?? null);
    expect((await probeSshEngine(ssh)).kind).toBe(kind);
    expect(ssh.forward).not.toHaveBeenCalled();
  });

  it('permits isolated fallback only after explicit unsupported', async () => {
    const openIsolated = vi.fn(async () => ({ mode: 'private' }));
    await expect(attachSshEngine(transport(unsupported), { openIsolated })).resolves.toEqual({
      kind: 'isolated',
      backend: { mode: 'private' },
    });
    const ssh = transport();
    ssh.exec.mockRejectedValueOnce(new Error('connection reset'));
    await expect(attachSshEngine(ssh, { openIsolated })).resolves.toEqual({
      kind: 'indeterminate',
    });
    ssh.exec.mockImplementationOnce(() => new Promise(() => {}));
    await expect(attachSshEngine(ssh, { openIsolated, timeoutMs: 15 })).resolves.toEqual({
      kind: 'indeterminate',
    });
    expect(openIsolated).toHaveBeenCalledTimes(1);
    expect(ssh.forward).not.toHaveBeenCalled();
  });

  it('mints on demand and detaches only its local forward', async () => {
    const ssh = transport();
    ssh.exec
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ protocol: 1, ticket: 'single-use' });
    const result = await attachSshEngine(ssh);
    expect(result.kind).toBe('attached');
    if (result.kind !== 'attached') throw new Error('Expected attachment');
    expect(result.backend.baseUrl).toBe('http://127.0.0.1:49152');
    expect(ssh.forward).toHaveBeenCalledWith('127.0.0.1', 8443);
    expect(ssh.exec).toHaveBeenCalledTimes(1);
    await expect(result.backend.mintTicket('design')).resolves.toBe('single-use');
    await Promise.all([result.backend.detach(), result.backend.detach()]);
    await expect(result.backend.mintTicket()).rejects.toThrow(/detach/i);
    expect(ssh.exec).toHaveBeenCalledTimes(2);
    expect(ssh.close).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight ticket request when the attachment is detached', async () => {
    const ssh = transport();
    const result = await attachSshEngine(ssh);
    if (result.kind !== 'attached') throw new Error('Expected attachment');
    ssh.exec.mockImplementationOnce(() => new Promise(() => {}));
    const pending = result.backend.mintTicket();
    const signal = ssh.exec.mock.lastCall?.[1];
    expect(signal?.aborted).toBe(false);
    const rejected = expect(pending).rejects.toThrow(/detach/i);
    await result.backend.detach();
    await rejected;
    expect(signal?.aborted).toBe(true);
  });

  it('never opens an isolated server when opening the forward fails', async () => {
    const ssh = transport();
    ssh.forward.mockRejectedValueOnce(new Error('forward unavailable'));
    const openIsolated = vi.fn(async () => ({}));
    await expect(attachSshEngine(ssh, { openIsolated })).rejects.toThrow('forward unavailable');
    expect(openIsolated).not.toHaveBeenCalled();
  });

  it('shares one concurrent open and roster read across profile scans', async () => {
    const mintTicket = vi.fn(async (profile?: string) => 'ticket-for-' + profile);
    const backend = {
      baseUrl: 'http://127.0.0.1:49152',
      instanceId: 'owner-1',
      detach: vi.fn(async () => {}),
      mintTicket,
    };
    const open = vi.fn(async () => backend);
    const listProfiles = vi.fn(async () => ['default', 'design', 'work']);
    const shared = createSharedSshProfileBackend(open, listProfiles);
    const profiles = await Promise.all(['design', 'work', 'default', 'design'].map(shared.resolve));
    for (const [index, profile] of ['design', 'work', 'default', 'design'].entries()) {
      expect(profiles[index]).toMatchObject({
        baseUrl: 'http://127.0.0.1:49152',
        instanceId: 'owner-1',
        profile,
        sharedRemote: true,
      });
      await expect(profiles[index].mintTicket()).resolves.toBe('ticket-for-' + profile);
    }
    await expect(shared.resolve('missing')).rejects.toThrow(/profile/i);
    expect(open).toHaveBeenCalledTimes(1);
    expect(listProfiles).toHaveBeenCalledTimes(1);
    await shared.detach();
    expect(backend.detach).toHaveBeenCalledTimes(1);
    await expect(shared.resolve('design')).rejects.toThrow(/detach/i);
    await expect(profiles[0].mintTicket()).rejects.toThrow(/detach/i);
  });

  it('retries a transient roster failure on the same backend', async () => {
    const open = vi.fn(async () => ({
      baseUrl: 'http://127.0.0.1:49152',
      instanceId: 'owner-1',
      detach: async () => {},
      mintTicket: async () => 'ticket',
    }));
    const roster = vi.fn(async () => ['default']).mockRejectedValueOnce(new Error('timeout'));
    const shared = createSharedSshProfileBackend(open, roster);
    await expect(shared.resolve('default')).rejects.toThrow('timeout');
    await expect(shared.resolve('default')).resolves.toMatchObject({ sharedRemote: true });
    expect(open).toHaveBeenCalledTimes(1);
    await shared.detach();
  });
});
