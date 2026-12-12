import {
  botShellPromptWithContext,
  botShellVisiblePrompt,
} from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { SshHostSettings } from '../../src/widgets/settings-shell/ui/SshHostSettings';

const configuredHost = {
  source: 'ssh-config',
  name: 'build',
  alias: 'build',
  host: 'build',
  hostName: 'build.example.test',
  port: 2222,
  username: 'deploy',
  proxyJump: 'bastion',
} as const;

const savedHost = {
  id: 'saved-build',
  name: 'Saved Build',
  host: 'saved-build.example.test',
  port: 2222,
  username: 'deploy',
  authMethod: 'key',
  keyPath: '/home/local/.ssh/build',
  status: 'disconnected',
};

function installSshApi(initialEnabled = false, connections: (typeof savedHost)[] = []) {
  let enabled = initialEnabled;
  const listeners = new Set<(enabled: boolean) => void>();
  const scan = vi.fn(async () => [
    configuredHost,
    { source: 'tailscale', name: 'backup', host: '100.100.10.2', username: 'local' },
  ]);
  const test = vi.fn(async () => ({ ok: true }));
  const add = vi.fn(async (_host: unknown) => ({}));
  const openTerminal = vi.fn(async () => ({ sessionId: 'ssh-pty-1', exited: false }));
  const kill = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', {
    featureFlags: {
      isEnabled: async () => enabled,
      set: async (_flag: string, next: boolean) => {
        enabled = next;
        for (const listener of listeners) listener(next);
        return true;
      },
    },
    store: { saveSettings: async () => ({}) },
    ssh: {
      list: async () => ({ connections }),
      onStatusChanged: () => () => {},
      discoverLocalHosts: scan,
      onDiscoveryAvailabilityChanged: (listener: (enabled: boolean) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      test,
      add,
      openTerminal,
    },
    terminal: { onData: () => () => {}, onExit: () => () => {}, kill },
  });
  return { scan, test, add, openTerminal, kill };
}

function renderSshSettings(initialEnabled = false) {
  const api = installSshApi(initialEnabled);
  render(<SshHostSettings labels={i18n.en} />);
  return api;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SSH host settings', () => {
  it('opens an interactive terminal for a discovered alias and closes its PTY', async () => {
    const { openTerminal, kill } = renderSshSettings(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Open SSH terminal: build' }));
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ source: 'ssh-config', host: 'build' });
    fireEvent.click(await screen.findByRole('button', { name: 'Close SSH terminal' }));
    await waitFor(() => expect(kill).toHaveBeenCalledExactlyOnceWith('ssh-pty-1'));
  });

  it('sends only the saved host reference and cleans up when settings close during launch', async () => {
    const { openTerminal, kill } = installSshApi(true, [savedHost]);
    const launch = Promise.withResolvers<{ sessionId: string; exited: boolean }>();
    openTerminal.mockReturnValueOnce(launch.promise);
    const { unmount } = render(<SshHostSettings labels={i18n.en} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open SSH terminal: Saved Build' }));
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ source: 'saved', id: 'saved-build' });
    unmount();
    launch.resolve({ sessionId: 'late-ssh-pty', exited: false });
    await waitFor(() => expect(kill).toHaveBeenCalledExactlyOnceWith('late-ssh-pty'));
  });

  it('includes desktop awareness without the memory vault or a bot roster', () => {
    vi.stubGlobal('electronAPI', {});
    const prompt = botShellPromptWithContext('Hello', null, true, []);
    expect(prompt).toContain('Bot-Computer');
    expect(prompt).toContain('Pocket Server');
    expect(prompt).toContain('Daemon Sync');
    expect(botShellVisiblePrompt(prompt)).toBe('Hello');
  });
  it('scans only while enabled and refreshes the host list without a connection', async () => {
    const { scan, test } = renderSshSettings();
    expect(scan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch'));
    await screen.findByText('build');
    expect(screen.getByText('~/.ssh/config')).toBeTruthy();
    expect(screen.getByText('Tailscale')).toBeTruthy();
    expect(await screen.findByText('Manual')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add manually' })).toBeTruthy();
    expect(test).not.toHaveBeenCalled();

    scan.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByText('build')).toBeNull());
    expect(scan).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull());
  });

  it('tests a discovered alias using the native SSH config', async () => {
    const { test } = renderSshSettings(true);
    await screen.findByText('build');
    fireEvent.click(screen.getByRole('button', { name: 'Test connection: build' }));
    await waitFor(() =>
      expect(test).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'build',
          authMethod: 'agent',
          useSshConfig: true,
        })
      )
    );
  });

  it('scans on open and offers one-click import for a discovered host', async () => {
    const { scan, add } = renderSshSettings(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Import host: build' }));
    await screen.findByRole('button', { name: 'Host imported: build' });
    expect(scan).toHaveBeenCalledOnce();
    expect(add).toHaveBeenCalledWith({
      name: 'build',
      host: 'build',
      username: 'deploy',
      port: 2222,
      authMethod: 'agent',
    });
  });

  it('offers Agent setup and manual entry after an empty scan on open', async () => {
    const { scan } = installSshApi(true);
    scan.mockResolvedValueOnce([]);
    const prefill = vi.fn();
    window.addEventListener('oria:start-task', prefill);
    try {
      render(<SshHostSettings labels={i18n.en} />);
      const guide = await screen.findByRole('button', { name: 'Ask Oria to configure SSH host' });
      expect(scan).toHaveBeenCalledOnce();
      fireEvent.click(guide);
      expect(prefill).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: { prompt: expect.stringMatching(/IP address.*key.*verify/s) },
        })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
      expect(screen.getByRole('textbox', { name: 'Host' })).toBeTruthy();
    } finally {
      window.removeEventListener('oria:start-task', prefill);
    }
  });

  it('closes Settings and hands a setup prompt to the Workbench', async () => {
    const { scan } = installSshApi(true);
    scan.mockResolvedValueOnce([]);
    const close = vi.fn();
    try {
      render(
        <SettingsPanel
          isOpen
          initialSection="ssh"
          onClose={close}
          onUpdate={vi.fn()}
          settings={{ ...useAppStore.getState().settings, language: 'en' }}
        />
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Ask Oria to configure SSH host' })
      );
      expect(close).toHaveBeenCalledOnce();
      const task = useAppStore.getState().consumePendingLaunchTask('workbench');
      expect(task?.prompt).toContain('~/.ssh/config');
      expect(task?.prompt).toContain('Tailscale');
    } finally {
      useAppStore.getState().setPendingLaunchTask(null);
    }
  });
});
