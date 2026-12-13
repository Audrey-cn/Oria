import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
