import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindSshHostToBot } from '../../src/shared/lib/bindSshHostToBot';
import { UseHostForBot } from '../../src/widgets/settings-shell/ui/UseHostForBot';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stub(overrides: Record<string, unknown> = {}, probe: unknown = { ok: true }) {
  const runtime = {
    getTerminalBackends: vi.fn(async () => ({ active: 'local', backends: [{ name: 'ssh' }] })),
    getWorkspaceConfig: vi.fn(async () => ({ values: { sshHost: '' } })),
    saveWorkspaceConfig: vi.fn(async () => ({ ok: true })),
    selectTerminalBackend: vi.fn(async () => ({ ok: true, backend: 'ssh' })),
    getProfileCatalog: vi.fn(async () => ({
      profiles: [
        { name: 'Oria', profile: null, isDefault: true },
        { name: 'Scout', profile: 'scout', isDefault: false },
      ],
    })),
    ...overrides,
  };
  vi.stubGlobal('electronAPI', {
    oriaCoreRuntime: runtime,
    ssh: { test: vi.fn(async () => probe) },
  });
  return runtime;
}

const target = { alias: 'sv1', label: 'SV-host', user: 'me', port: 2222 };

describe('bindSshHostToBot', () => {
  it('writes alias-based terminal.ssh_* and routes the Bot terminal to ssh', async () => {
    const runtime = stub();
    const changed = vi.fn();
    window.addEventListener('oria:bot-companion-changed', changed);
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: true });
    expect(runtime.saveWorkspaceConfig).toHaveBeenCalledWith({
      profile: 'scout',
      patch: {
        sshHost: 'sv1',
        sshUser: 'me',
        sshPort: 2222,
        sshKey: '',
        deviceAlias: 'SV-host',
        remoteVncPort: 5900,
      },
    });
    expect(runtime.selectTerminalBackend).toHaveBeenCalledWith({
      profile: 'scout',
      backend: 'ssh',
    });
    expect(changed).toHaveBeenCalled();
    window.removeEventListener('oria:bot-companion-changed', changed);
  });

  it('keeps an existing VNC port when the host is unchanged and writes a key only when given', async () => {
    const runtime = stub({
      getWorkspaceConfig: vi.fn(async () => ({ values: { sshHost: 'SV1' } })),
    });
    await bindSshHostToBot('scout', { ...target, keyPath: '/home/tester/.ssh/id_ed25519' });
    const patch = runtime.saveWorkspaceConfig.mock.calls[0][0].patch;
    expect(patch).not.toHaveProperty('remoteVncPort');
    expect(patch.sshKey).toBe('/home/tester/.ssh/id_ed25519');
  });

  it('targets the default scope for the default Bot', async () => {
    const runtime = stub();
    await bindSshHostToBot(null, target);
    expect(runtime.saveWorkspaceConfig.mock.calls[0][0].profile).toBeNull();
  });

  it('stops before writing when the host key is unconfirmed', async () => {
    const runtime = stub({}, { ok: false, errorClass: 'host-key-unknown' });
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: false, reason: 'host-key' });
    expect(runtime.saveWorkspaceConfig).not.toHaveBeenCalled();
  });

  it('reports a failed save, a failed route and an unavailable runtime', async () => {
    stub({ saveWorkspaceConfig: vi.fn(async () => ({ ok: false })) });
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: false, reason: 'save' });
    stub({
      selectTerminalBackend: vi.fn(async () => {
        throw new Error('x');
      }),
    });
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: false, reason: 'route' });
    stub({ getTerminalBackends: vi.fn(async () => ({ active: 'local', backends: [] })) });
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: false, reason: 'unavailable' });
    vi.stubGlobal('electronAPI', {});
    expect(await bindSshHostToBot('scout', target)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('UseHostForBot', () => {
  it('lists the live roster and binds the chosen Bot', async () => {
    const runtime = stub();
    render(<UseHostForBot target={target} hostName="SV-host" labels={i18n.en} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use for a Bot: SV-host' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Scout' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Scout → SV-host')
    );
    expect(runtime.saveWorkspaceConfig).toHaveBeenCalledTimes(1);
  });

  it('shows a recoverable message and keeps the picker open on failure', async () => {
    stub({}, { ok: false, errorClass: 'host-key-unknown' });
    render(<UseHostForBot target={target} hostName="SV-host" labels={i18n.zh} />);
    fireEvent.click(screen.getByRole('button', { name: '用于 Bot: SV-host' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Oria' }));
    expect((await screen.findByRole('alert')).textContent).toContain('测试连接');
    expect(screen.getByRole('button', { name: 'Scout' })).toBeTruthy();
  });
});
