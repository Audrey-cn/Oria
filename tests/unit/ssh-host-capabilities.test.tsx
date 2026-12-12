import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { SshHostSettings } from '../../src/widgets/settings-shell/ui/SshHostSettings';
import { HostCapabilityRow } from '../../src/widgets/settings-shell/ui/HostCapabilityRow';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const onGuide = vi.fn();
  const list = vi.fn(async () => ({
    connections: [
      {
        id: '1',
        name: 'Saved Alpha',
        host: 'alpha.example',
        username: 'alice',
        port: 22,
        authMethod: 'agent',
      },
    ],
  }));
  vi.stubGlobal('electronAPI', {
    featureFlags: { isEnabled: async () => true },
    store: { getSettings: async () => ({}), saveSettings: async () => ({}) },
    ssh: {
      list,
      onStatusChanged: () => () => {},
      discoverLocalHosts: async () => [
        {
          source: 'ssh-config',
          name: 'Build Beta',
          host: 'build',
          hostName: 'beta.example',
          username: 'bob',
        },
      ],
    },
  });
  render(<SshHostSettings labels={i18n.zh} onGuide={onGuide} />);
  return { onGuide, list };
}

describe('per-host capabilities', () => {
  it('includes a custom SSH port in the copyable tunnel', () => {
    render(
      <HostCapabilityRow name="Phone" host="phone" address="phone" source="saved" sshPort={8022} zh>
        <span>Phone</span>
      </HostCapabilityRow>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Bot 桌面: Phone' }));
    fireEvent.click(screen.getByRole('button', { name: '高级 · 手动 VNC 端口' }));
    expect(screen.getByText('ssh -N -L 15901:127.0.0.1:5901 -p 8022 phone')).toBeTruthy();
  });
  it('shows capabilities on saved and discovered hosts and targets each agent setup', async () => {
    const { onGuide: guide, list } = setup();
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /Bot 桌面/ })).toHaveLength(2)
    );
    expect(screen.getAllByText('Saved Alpha')).toHaveLength(1);
    expect(list).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: /默认主机: Saved Alpha/ }).closest('[data-ssh-saved-host]')
    ).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: /Bot 桌面/ });
    expect(screen.getAllByText('SSH 执行')).toHaveLength(2);
    for (const [button, name] of [
      [buttons[0], 'Build Beta'],
      [buttons[1], 'Saved Alpha'],
    ] as const) {
      fireEvent.click(button);
      const row = button.closest('li, [data-ssh-saved-host]')!;
      fireEvent.click(within(row).getByRole('button', { name: '让 Bot 自动配置桌面' }));
      expect(guide).toHaveBeenLastCalledWith(expect.stringContaining(name));
      fireEvent.click(button);
    }
  });

  it('uses a validated manual port in the tunnel and agent handoff', async () => {
    const { onGuide: guide } = setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    fireEvent.click(await screen.findByRole('button', { name: 'Bot 桌面: Build Beta' }));
    fireEvent.click(screen.getByRole('button', { name: '高级 · 手动 VNC 端口' }));
    const input = screen.getByLabelText('VNC 端口');
    fireEvent.change(input, { target: { value: '5902' } });
    expect(screen.getByText('ssh -N -L 15901:127.0.0.1:5902 build')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复制 SSH 隧道命令' }));
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('ssh -N -L 15901:127.0.0.1:5902 build');
    fireEvent.click(screen.getByRole('button', { name: '让 Bot 接入手动端口' }));
    expect(guide).toHaveBeenLastCalledWith(
      expect.stringContaining('按手动端口 5902 接入 Build Beta 的 VNC 桌面')
    );
    fireEvent.change(input, { target: { value: '80' } });
    expect(screen.getByRole('button', { name: '让 Bot 接入手动端口' })).toHaveProperty(
      'disabled',
      true
    );
  });
});
