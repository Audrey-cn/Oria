import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumePendingConnectorInspect } from '../../src/shared/lib/connectorNavigation';
import { McpProfileContext } from '../../src/shared/lib/mcpProfile';
import { SearchConnections } from '../../src/widgets/settings-shell/ui/SearchConnections';
import { ToolsetsSettingsSection } from '../../src/widgets/settings-shell/ui/ToolsetsSettingsSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tool = (name: string, enabled = false) => ({
  name,
  label: name,
  enabled,
  configured: true,
  available: enabled,
});
const providers = [
  { name: 'A', webBackend: 'a', capabilities: ['search'], status: 'ready' },
  { name: 'B', webBackend: 'b', capabilities: ['extract'], status: 'ready' },
  { name: 'C', webBackend: 'c', capabilities: ['search', 'extract'], status: 'needs_keys' },
];
function setup() {
  let enabled = false;
  const api = {
    listToolsets: vi.fn(async () => [
      tool('browser'),
      tool('web', enabled),
      tool('x_search', true),
    ]),
    setToolsetEnabled: vi.fn(async (input: { enabled: boolean }) => {
      enabled = input.enabled;
      return { ok: true, ...input };
    }),
    getToolsetConfig: vi.fn(async ({ name }: { name: string }) =>
      name === 'web'
        ? { name, providers, activeSearchBackend: 'old-provider', activeExtractBackend: 'b' }
        : { name, providers: [{ status: 'needs_auth' }] }
    ),
    selectToolsetProvider: vi.fn(async () => ({ ok: true })),
    getToolsetModels: vi.fn(),
  };
  vi.stubGlobal('electronAPI', { oriaCore: api });
  return api;
}

describe('SearchConnections', () => {
  it('shows only listed search tools and writes switches to the selected profile', async () => {
    const api = setup();
    const event = vi.fn();
    window.addEventListener('oria-core:invalidate', event, { once: true });
    render(<SearchConnections language="zh" profile="alpha" />);
    const toggle = await screen.findByRole('switch', { name: '网页搜索与内容提取' });
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    expect(api.getToolsetConfig).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(api.setToolsetEnabled).toHaveBeenCalledWith({
      profile: 'alpha',
      name: 'web',
      enabled: true,
    });
    expect(event.mock.calls[0][0].detail).toEqual(['config']);
    expect(api.getToolsetModels).not.toHaveBeenCalled();
  });

  it('separates web capabilities and keeps unavailable current backends without writing defaults', async () => {
    const api = setup();
    render(<SearchConnections language="en" profile="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Web search and extraction' }));
    const dialog = within(await screen.findByRole('dialog'));
    const search = await dialog.findByRole('combobox', { name: 'Web search' });
    const extract = dialog.getByRole('combobox', { name: 'Content extraction' });
    expect(api.getToolsetConfig).toHaveBeenCalledWith({ profile: 'p1', name: 'web' });
    expect(api.getToolsetModels).not.toHaveBeenCalled();
    expect(dialog.getByText(/old-provider/)).toBeTruthy();
    expect(dialog.getByText(/Key required.*C/)).toBeTruthy();
    expect(within(search).queryByText('B')).toBeNull();
    expect(within(extract).queryByText('A')).toBeNull();
    expect(within(search).queryByText('C')).toBeNull();
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: 'A' } });
    await waitFor(() => expect(api.getToolsetConfig).toHaveBeenCalledTimes(2));
    expect(api.selectToolsetProvider).toHaveBeenCalledWith({
      name: 'web',
      profile: 'p1',
      provider: 'A',
      capability: 'search',
    });
    fireEvent.change(extract, { target: { value: 'B' } });
    await waitFor(() =>
      expect(api.selectToolsetProvider).toHaveBeenCalledWith({
        name: 'web',
        profile: 'p1',
        provider: 'B',
        capability: 'extract',
      })
    );
  });

  it('offers a scoped reset for a missing pinned service and leaves the shared backend alone', async () => {
    const api = setup();
    Object.assign(api, {
      getToolsetConfig: vi.fn(async () => ({
        name: 'web',
        providers,
        activeSearchBackend: 'gone',
        searchPinned: true,
        extractPinned: false,
        activeExtractBackend: 'b',
      })),
    });
    render(<SearchConnections language="en" profile="work" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Web search and extraction' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Pinned')).toBeTruthy();
    expect(dialog.getByText('Following default')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Use default' }));
    await waitFor(() =>
      expect(api.selectToolsetProvider).toHaveBeenCalledExactlyOnceWith({
        profile: 'work',
        name: 'web',
        provider: '__inherit__',
        capability: 'search',
      })
    );
  });

  it('does not mistake the X switch for credentials or expose a fake provider picker', async () => {
    const api = setup();
    render(<SearchConnections language="en" profile={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'X search' }));
    expect(await screen.findByText('No xAI credentials detected.')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(api.getToolsetModels).not.toHaveBeenCalled();
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
  });

  it('isolates stale profile loads and refreshes the full settings surface on config invalidation', async () => {
    const api = setup();
    const old = Promise.withResolvers<ReturnType<typeof tool>[]>();
    api.listToolsets.mockReturnValueOnce(old.promise).mockResolvedValueOnce([tool('search')]);
    const settings = (profile: string) => (
      <McpProfileContext.Provider value={profile}>
        <ToolsetsSettingsSection language="en" />
      </McpProfileContext.Provider>
    );
    const view = render(settings('old'));
    view.rerender(settings('active'));
    await screen.findByRole('switch', { name: 'Web search' });
    await act(async () => old.resolve([tool('private')]));
    expect(screen.queryByText('private')).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent('oria-core:invalidated', { detail: ['config'] }));
    });
    await screen.findByRole('switch', { name: 'browser' });
    expect(api.listToolsets).toHaveBeenLastCalledWith({ profile: 'active' });
  });

  it('recovers from a failed detail read and rejects provider writes without masking the prior value', async () => {
    const api = setup();
    api.getToolsetConfig.mockRejectedValueOnce(new Error('SQLITE_BUSY: /fixture/private/config'));
    api.selectToolsetProvider.mockResolvedValueOnce({ ok: false });
    render(<SearchConnections language="en" profile="p2" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Web search and extraction' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((await dialog.findByRole('alert')).textContent).not.toContain('private');
    fireEvent.click(dialog.getByRole('button', { name: 'Refresh toolsets' }));
    const select = await dialog.findByRole('combobox', { name: 'Web search' });
    fireEvent.change(select, { target: { value: 'A' } });
    expect((await dialog.findByRole('alert')).textContent).toContain('Could not save');
    expect(dialog.getByText(/old-provider/)).toBeTruthy();
    expect(select.hasAttribute('disabled')).toBe(false);
  });

  it('keeps prior values on refresh failure and supports retry without writing', async () => {
    const api = setup();
    render(<SearchConnections language="en" profile={null} />);
    const toggle = await screen.findByRole('switch', { name: 'X search' });
    api.listToolsets.mockRejectedValueOnce(new Error('SQLITE_BUSY: /fixture/private/config'));
    const reload = screen.getByRole('button', { name: 'Refresh toolsets' });
    fireEvent.click(reload);
    expect((await screen.findByRole('alert')).textContent).not.toContain('private');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.hasAttribute('disabled')).toBe(true);
    fireEvent.click(reload);
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
    expect(api.setToolsetEnabled).not.toHaveBeenCalled();
  });
});

describe('search credentials', () => {
  const tavily = {
    name: 'Tavily',
    webBackend: 'tavily',
    status: 'ready',
    capabilities: ['search', 'extract'],
    envVars: [{ key: 'TAVILY_API_KEY', isSet: false, url: 'https://example.invalid/ignored' }],
  };
  const saved = {
    ...tavily,
    envVars: [{ ...tavily.envVars[0], isSet: true }],
  };

  function serviceSetup(initial = [tavily]) {
    const api = setup();
    let rows = initial;
    const details = (name: string) => ({
      name,
      providers: rows,
      activeSearchBackend: 'original',
      activeExtractBackend: 'shared',
      searchPinned: true,
      extractPinned: false,
    });
    const bridge = Object.assign(api, {
      getToolsetConfig: vi.fn(async ({ name }: { name: string }) => details(name)),
      setEnvVar: vi.fn(async () => {
        rows = [saved];
        return { ok: true };
      }),
      revealEnvVar: vi.fn(),
      deleteEnvVar: vi.fn(),
    });
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { oriaCore: bridge, openExternalUrl });
    return { ...bridge, openExternalUrl, update: (next: typeof rows) => (rows = next) };
  }

  async function showWeb() {
    const view = render(<SearchConnections language="en" profile="work" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Web search and extraction' }));
    await screen.findByRole('combobox', { name: 'Web search' });
    return view;
  }

  async function editKey() {
    fireEvent.click(await screen.findByRole('button', { name: /^Tavily/ }));
    const input = screen.getByLabelText('Tavily API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.hasAttribute('data-sensitive')).toBe(true);
    const save = screen.getByRole('button', { name: 'Save key' });
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.change(input, { target: { value: ' fixture-only ' } });
    return { input, save };
  }

  it('offers keyless Tavily only on an explicitly ready row, keeping the current scope and defaults', async () => {
    const api = serviceSetup();
    await showWeb();
    expect(screen.getByText(/Usage is limited/)).toBeTruthy();
    expect(screen.getByText('Following default')).toBeTruthy();
    expect(screen.getByText('Pinned')).toBeTruthy();
    expect(screen.getAllByRole('option', { name: /Tavily.*without a key/ })).toHaveLength(2);
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Content extraction' }), {
      target: { value: 'Tavily' },
    });
    await waitFor(() =>
      expect(api.selectToolsetProvider).toHaveBeenCalledExactlyOnceWith({
        name: 'web',
        provider: 'Tavily',
        capability: 'extract',
        profile: 'work',
      })
    );
    expect(api.setEnvVar).not.toHaveBeenCalled();
    expect(api.openExternalUrl).not.toHaveBeenCalled();
  });

  it('opens only the bundled dashboard on request, clears canceled input and saves only the selected key', async () => {
    const api = serviceSetup([{ ...tavily, status: 'needs_keys' }]);
    const view = await showWeb();
    expect(screen.queryByRole('option', { name: /Tavily/ })).toBeNull();
    expect(screen.queryByText(/Usage is limited/)).toBeNull();
    const { input } = await editKey();
    expect(api.openExternalUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'Get a key' }));
    expect(api.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://app.tavily.com/home');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(input.value).toBe('');
    expect(api.setEnvVar).not.toHaveBeenCalled();
    const next = await editKey();
    fireEvent.click(next.save);
    expect(await screen.findByText('Tavily key saved. Connection untested.')).toBeTruthy();
    await screen.findAllByRole('option', { name: 'Tavily' });
    expect(next.input.value).toBe('');
    expect(view.container.innerHTML).not.toContain('fixture-only');
    expect(api.setEnvVar).toHaveBeenCalledExactlyOnceWith({
      profile: 'work',
      key: 'TAVILY_API_KEY',
      value: 'fixture-only',
    });
    expect(api.revealEnvVar).not.toHaveBeenCalled();
    expect(api.deleteEnvVar).not.toHaveBeenCalled();
    expect(api.setToolsetEnabled).not.toHaveBeenCalled();
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Tavily/ })).toBeNull();
    expect(screen.getByText(/original/)).toBeTruthy();
  });

  it('does not overwrite a key added in another window while the editor was open', async () => {
    const api = serviceSetup();
    await showWeb();
    const { input, save } = await editKey();
    api.update([saved]);
    fireEvent.click(save);
    await screen.findByText(/Existing credentials were kept/);
    expect(input.value).toBe('');
    expect(api.setEnvVar).not.toHaveBeenCalled();
    expect(api.revealEnvVar).not.toHaveBeenCalled();
  });

  it('stops a pending key check when the profile changes and clears the password input', async () => {
    const api = serviceSetup();
    const view = await showWeb();
    const { input, save } = await editKey();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.getToolsetConfig>>>();
    api.getToolsetConfig.mockReturnValueOnce(pending.promise);
    fireEvent.click(save);
    view.rerender(<SearchConnections language="en" profile="home" />);
    await act(async () =>
      pending.resolve({
        name: 'web',
        providers: [tavily],
        activeSearchBackend: 'original',
        activeExtractBackend: 'shared',
        searchPinned: true,
        extractPinned: false,
      })
    );
    expect(input.value).toBe('');
    expect(api.setEnvVar).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('fails closed on a check error, redacts failed writes, and allows an explicit retry', async () => {
    const api = serviceSetup();
    await showWeb();
    const { save } = await editKey();
    api.getToolsetConfig.mockRejectedValueOnce(new Error('private/path'));
    fireEvent.click(save);
    expect((await screen.findByRole('alert')).textContent).not.toContain('private');
    expect(api.setEnvVar).not.toHaveBeenCalled();
    api.setEnvVar.mockRejectedValueOnce(new Error('fixture-only'));
    fireEvent.click(save);
    expect((await screen.findByRole('alert')).textContent).not.toContain('fixture-only');
    expect(api.setEnvVar).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    await screen.findByText(/key saved/i);
    expect(api.setEnvVar).toHaveBeenCalledTimes(2);
  });

  it('opens the separate Tavily MCP inspector without granting access or modifying search settings', async () => {
    const api = serviceSetup([saved]);
    const inspect = vi.fn();
    window.addEventListener('oria:inspect-connector', inspect, { once: true });
    await showWeb();
    expect(screen.getByText(/does not add a key for built-in search/)).toBeTruthy();
    expect(screen.queryByText(/without a key/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Tavily MCP' }));
    expect(inspect.mock.calls[0][0].detail).toEqual({ connectorId: 'tavily', profile: 'work' });
    expect(consumePendingConnectorInspect(null)).toBeNull();
    expect(consumePendingConnectorInspect('work')).toBe('tavily');
    expect(api.openExternalUrl).not.toHaveBeenCalled();
    expect(api.setEnvVar).not.toHaveBeenCalled();
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
  });

  it('does not treat a self-hosted address or a mismatched plugin credential as a supported API key', async () => {
    const api = serviceSetup([
      { ...tavily, status: 'needs_keys', name: 'Other', webBackend: 'third-party' },
      {
        ...tavily,
        status: 'needs_keys',
        name: 'SearXNG',
        webBackend: 'searxng',
        envVars: [{ ...tavily.envVars[0], key: 'SEARXNG_URL' }],
      },
      {
        ...tavily,
        status: 'needs_keys',
        name: 'Brave Search (Free)',
        webBackend: 'brave-free',
        envVars: [{ ...tavily.envVars[0], key: 'BRAVE_SEARCH_API_KEY' }],
      },
    ]);
    await showWeb();
    expect(screen.getByText(/Server URL required.*SearXNG/)).toBeTruthy();
    expect(screen.getByText(/Key required.*Other/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Tavily/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Brave Search' }));
    expect(screen.getByLabelText('Brave Search API key')).toBeTruthy();
    expect(api.setEnvVar).not.toHaveBeenCalled();
  });

  it('offers one backend pin when the engine has separate keyless and paid rows for the same service', async () => {
    const api = serviceSetup([
      { ...tavily, name: 'Exa · Free (keyless)', webBackend: 'exa', envVars: [] },
      {
        ...saved,
        name: 'Exa · Paid (API key)',
        webBackend: 'exa',
        envVars: [{ ...saved.envVars[0], key: 'EXA_API_KEY' }],
      },
    ]);
    await showWeb();
    const choices = within(screen.getByRole('combobox', { name: 'Web search' }));
    expect(choices.getAllByRole('option', { name: /Exa/ })).toHaveLength(1);
    expect(choices.getByRole('option', { name: 'Exa' })).toBeTruthy();
    expect(api.setEnvVar).not.toHaveBeenCalled();
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
  });

  it('explains xAI key precedence for X before saving without enabling the tool', async () => {
    const api = serviceSetup([
      { ...tavily, status: 'needs_auth', name: 'xAI Grok OAuth', envVars: [] },
      {
        ...tavily,
        status: 'needs_keys',
        name: 'xAI API key',
        envVars: [{ ...tavily.envVars[0], key: 'XAI_API_KEY' }],
      },
    ]);
    render(<SearchConnections language="zh" profile={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'X 搜索' }));
    fireEvent.click(await screen.findByRole('button', { name: 'xAI' }));
    expect(screen.getByText(/优先使用此密钥/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('xAI API 密钥'), { target: { value: 'fixture-x' } });
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
    await screen.findByText(/xAI 密钥已保存/);
    expect(api.setEnvVar).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      key: 'XAI_API_KEY',
      value: 'fixture-x',
    });
    expect(api.selectToolsetProvider).not.toHaveBeenCalled();
    expect(api.setToolsetEnabled).not.toHaveBeenCalled();
  });
});
