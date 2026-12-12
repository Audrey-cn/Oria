import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemorySettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';
import { SshHostSettings } from '../../src/widgets/settings-shell/ui/SshHostSettings';
import { OpsSettingsSection } from '../../src/modules/oria-shell/components/OpsSettingsSection';
import { i18nEn } from '../../src/widgets/settings-shell/model/i18n.en';

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('MemorySettingsSection', () => {
  it('renders a fail-closed unavailable state without the Hermes bridge', () => {
    vi.stubGlobal('window', { electronAPI: undefined });

    const html = renderToStaticMarkup(<MemorySettingsSection language="en" />);

    expect(html).toContain('Oria Core runtime is unavailable.');
  });

  it('renders a shared loading row before the memory configuration resolves', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<MemorySettingsSection language="en" />);

    expect(html).toContain('data-oria-core-memory-settings');
    expect(html).toContain('Memory &amp; Context');
    expect(html).toContain('Loading');
    expect(html).toContain('data-settings-card="default"');
  });

  it('uses one shared card and row stack for the memory draft fields', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<MemorySettingsSection language="en" />);

    expect(html.match(/data-settings-card="default"/g)?.length).toBeGreaterThanOrEqual(1);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('rounded-lg border border-border-subtle bg-control/40 p-3');
  });

  it('renders localized zh copy', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<MemorySettingsSection language="zh" />);

    expect(html).toContain('记忆与上下文');
    expect(html).toContain('加载中');
  });
});

it('offers a workspace jump without embedding the memory explorer', () => {
  vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });
  const html = renderToStaticMarkup(<MemorySettingsSection language="zh" />);
  expect(html).toContain('进入记忆星图');
  expect(html).toContain('~/.oria/memory-vault/');
  expect(html).not.toContain('Oria 记住了什么');
});

it('shows the runtime vault path and opens its folder without scanning legacy agents', async () => {
  const list = vi.fn(async () => ({ vaultPath: '/tmp/oria-vault', notes: [] }));
  const openFolder = vi.fn(async () => {});
  const scanAgents = vi.fn();
  vi.stubGlobal('electronAPI', { memoryVault: { list, openFolder, scanAgents } });
  render(<MemorySettingsSection language="zh" />);

  expect(await screen.findByText('/tmp/oria-vault')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '在 Finder 中打开' }));
  expect(openFolder).toHaveBeenCalledExactlyOnceWith();
  expect(list).toHaveBeenCalledTimes(1);
  expect(scanAgents).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toMatch(/hermes/i);
});

it('opens the standalone Memory Starmap workspace even when the vault bridge is unavailable', () => {
  vi.stubGlobal('electronAPI', undefined);
  const opened = vi.fn();
  window.addEventListener('oria:open-memory-starmap', opened);
  try {
    render(<MemorySettingsSection language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Memory Starmap →' }));
    expect(opened).toHaveBeenCalledOnce();
    expect(screen.getByText('~/.oria/memory-vault/')).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
  } finally {
    window.removeEventListener('oria:open-memory-starmap', opened);
  }
});

it('persists one SSH host default across saved and discovered rows and can clear it', async () => {
  let settings: Record<string, unknown> = {};
  const saveSettings = vi.fn(async (patch: Record<string, unknown>) => {
    settings = { ...settings, ...patch };
    return settings;
  });
  vi.stubGlobal('electronAPI', {
    featureFlags: { isEnabled: async () => true },
    store: { getSettings: async () => settings, saveSettings },
    ssh: {
      list: async () => ({
        connections: [
          {
            id: 'saved-id',
            name: 'Saved build host',
            host: 'saved.example',
            port: 22,
            username: 'dev',
          },
        ],
      }),
      onStatusChanged: () => () => {},
      discoverLocalHosts: async () => [
        { source: 'ssh-config', name: 'Discovered build host', host: 'build', username: 'dev' },
      ],
    },
  });
  const button = (name: string) => screen.findByRole('button', { name: `Default host: ${name}` });
  const saved = 'Saved build host';
  const discovered = 'Discovered build host';
  const view = render(<SshHostSettings labels={i18nEn} />);

  fireEvent.click(await button(saved));
  await waitFor(() =>
    expect(settings.defaultRemoteHost).toEqual({ source: 'saved', id: 'saved-id' })
  );
  fireEvent.click(await button(discovered));
  await waitFor(() =>
    expect(settings.defaultRemoteHost).toEqual({ source: 'ssh-config', host: 'build' })
  );
  expect((await button(saved)).getAttribute('aria-pressed')).toBe('false');
  expect((await button(discovered)).getAttribute('aria-pressed')).toBe('true');

  view.unmount();
  render(<SshHostSettings labels={i18nEn} />);
  expect((await button(discovered)).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(await button(discovered));
  await waitFor(() => expect(settings.defaultRemoteHost).toBeNull());
});

it.each([
  ['en', 'Oria Core imports existing local data in read-only mode.'],
  ['zh', 'Oria Core 以只读方式导入已有的本地数据。'],
] as const)('uses neutral copy in the existing data import panel (%s)', async (language, copy) => {
  vi.stubGlobal('electronAPI', {
    oriaCoreInitialization: {
      status: async () => ({ initialized: true, busy: false, sourceAvailable: true }),
    },
  });

  render(
    <>
      <MemorySettingsSection language={language} />
      <OpsSettingsSection language={language} />
    </>
  );

  expect(await screen.findByText(copy)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/hermes/i);
});
