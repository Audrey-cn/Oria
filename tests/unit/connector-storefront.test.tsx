import { ConnectorBrowserContext } from '../../src/shared/lib/connectorBrowser';
import { McpProfileContext } from '../../src/shared/lib/mcpProfile';
import { localSourceSelectionKey } from '../../src/widgets/settings-shell/model/local-connector-sources';
import { readFileSync } from 'node:fs';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import {
  CONNECTOR_STOREFRONT,
  CONNECTOR_STOREFRONT_SHELVES,
  getConnectorsByShelf,
  searchConnectors,
} from '../../src/widgets/settings-shell/model/connectorStorefrontCatalog';

import { ConnectorStorefrontSection } from '../../src/widgets/settings-shell/ui/ConnectorStorefrontSection';
import { ComputerUseSettingsSection } from '../../src/widgets/settings-shell/ui/ComputerUseSettingsSection';
import { notifyCapabilitiesChanged } from '../../src/shared/lib/capabilityLifecycle';
import { openConnectorInSettings } from '../../src/shared/lib/connectorNavigation';
import {
  getReducedMotionPreference,
  setReducedMotionPreference,
} from '../../src/shared/motion/useReducedMotion';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Connector Storefront Catalog', () => {
  describe('structure and fixtures', () => {
    it('defines 5 shelves with consistent metadata', () => {
      expect(Object.keys(CONNECTOR_STOREFRONT_SHELVES)).toHaveLength(5);
      for (let shelf = 1; shelf <= 5; shelf++) {
        const shelfMeta = CONNECTOR_STOREFRONT_SHELVES[shelf as 1 | 2 | 3 | 4 | 5];
        expect(shelfMeta).toBeDefined();
        expect(shelfMeta.zhTitle).toBeTruthy();
        expect(shelfMeta.enTitle).toBeTruthy();
        expect(shelfMeta.zhDesc).toBeTruthy();
        expect(shelfMeta.enDesc).toBeTruthy();
      }
    });

    it('contains curated connectors across 5 shelves', () => {
      expect(CONNECTOR_STOREFRONT.length).toBeGreaterThan(20);
      CONNECTOR_STOREFRONT.forEach((item) => {
        expect(item.id).toBeTruthy();
        expect(item.name).toBeTruthy();
        expect(item.zhDescription).toBeTruthy();
        expect(item.enDescription).toBeTruthy();
        expect([1, 2, 3, 4, 5]).toContain(item.shelf);
        expect(['bundled', 'managed', 'mcp']).toContain(item.tier);
        expect(['oria-core-mcp', 'builtin-plugin', 'app']).toContain(item.source);
        expect(item.brandColor).toMatch(/^#[0-9A-F]{6}$/i);
        expect(item.iconKey).toBeTruthy();
      });
    });

    it('distributes connectors across shelves as designed', () => {
      const shelf1 = getConnectorsByShelf(1);
      const shelf2 = getConnectorsByShelf(2);
      const shelf3 = getConnectorsByShelf(3);
      const shelf4 = getConnectorsByShelf(4);
      const shelf5 = getConnectorsByShelf(5);

      expect(shelf1.length).toBeGreaterThan(0); // Official & First-Party
      expect(shelf2.length).toBeGreaterThan(0); // Popular
      expect(shelf3.length).toBeGreaterThan(0); // Productivity & Mail
      expect(shelf4.length).toBeGreaterThan(0); // Design & Ideation
      expect(shelf5.length).toBeGreaterThan(0); // Developer & Cloud
      // All items should be accounted for
      const totalItems =
        shelf1.length + shelf2.length + shelf3.length + shelf4.length + shelf5.length;
      expect(totalItems).toBe(CONNECTOR_STOREFRONT.length);
    });

    it('includes essential popular connectors', () => {
      const names = CONNECTOR_STOREFRONT.map((c) => c.name);
      expect(names).toContain('GitHub');
      expect(names).toContain('Gmail');
      expect(names).toContain('Slack');
      expect(names).toContain('Linear');
      expect(names).toContain('Notion');
      expect(names).toContain('Google Drive');
    });
  });

  describe('search and filter functions', () => {
    it('filters connectors by shelf', () => {
      const githuItems = getConnectorsByShelf(2);
      expect(githuItems.every((c) => c.shelf === 2)).toBe(true);
    });

    it('searches by name', () => {
      const results = searchConnectors('github');
      expect(results.map((c) => c.name)).toContain('GitHub');
      expect(results.length).toBeGreaterThan(0);
    });

    it('searches by description (English)', () => {
      const results = searchConnectors('payment');
      expect(results.some((c) => c.name === 'Stripe')).toBe(true);
    });

    it('searches by description (Chinese)', () => {
      const results = searchConnectors('邮件');
      expect(
        results.some((c) => c.name === 'Gmail' || c.name === 'Outlook' || c.name === 'iCloud Mail')
      ).toBe(true);
    });

    it('searches with shelf filter', () => {
      const results = searchConnectors('design', 4);
      expect(results.every((c) => c.shelf === 4)).toBe(true);
      expect(results.length).toBeGreaterThan(0);
    });

    it('returns empty array for no matches', () => {
      const results = searchConnectors('nonexistentconnector123');
      expect(results).toHaveLength(0);
    });

    it('searches case-insensitively', () => {
      const resultsLower = searchConnectors('github');
      const resultsUpper = searchConnectors('GITHUB');
      const resultsMixed = searchConnectors('GitHUB');
      expect(resultsLower.length).toBe(resultsUpper.length);
      expect(resultsLower.length).toBe(resultsMixed.length);
    });
  });

  describe('metadata consistency', () => {
    it('all MCP connectors have mcpCatalogId', () => {
      const mcpItems = CONNECTOR_STOREFRONT.filter((c) => c.source === 'oria-core-mcp');
      mcpItems.forEach((item) => {
        expect(item.mcpCatalogId).toBeTruthy();
      });
    });

    it('keeps only the four app capabilities in the bundled tier', () => {
      expect(
        CONNECTOR_STOREFRONT.filter((item) => item.tier === 'bundled').map((item) => item.id)
      ).toEqual(['oria-core', 'ponytail', 'playwright-browser', 'rpe-harness']);
    });
  });

  describe('storefront item grouping', () => {
    it('shelf 1 contains first-party items', () => {
      const shelf1 = getConnectorsByShelf(1);
      const names = shelf1.map((c) => c.name);
      expect(names).toContain('RPE-Harness');
      expect(names).not.toContain('CUA Driver');
      expect(names).not.toContain('Superpowers');
      expect(names).toContain('Context7');
    });

    it('shelf 2 contains popular integrations', () => {
      const shelf2 = getConnectorsByShelf(2);
      const names = shelf2.map((c) => c.name);
      expect(names.length).toBeGreaterThanOrEqual(8);
      expect(names).toContain('GitHub');
      expect(names).toContain('Slack');
      expect(names).toContain('Linear');
    });

    it('shelf 5 contains developer & cloud services', () => {
      const shelf5 = getConnectorsByShelf(5);
      const names = shelf5.map((c) => c.name);
      expect(names).toContain('Supabase');
      expect(names).toContain('PostgreSQL');
      expect(names).toContain('Stripe');
      expect(names).toContain('Sentry');
    });
  });

  describe('i18n descriptions', () => {
    it('all connectors have both Chinese and English descriptions', () => {
      CONNECTOR_STOREFRONT.forEach((item) => {
        expect(item.zhDescription.length).toBeGreaterThan(0);
        expect(item.enDescription.length).toBeGreaterThan(0);
        expect(item.zhDescription.length).toBeLessThan(100);
        expect(item.enDescription.length).toBeLessThan(100);
      });
    });
  });
});

function builtin(id: string, installed = false, enabled = installed) {
  return { id, installed, enabled, installable: true, canUninstall: true, canUpdate: true };
}

function server(name: string, enabled = true) {
  return { name, enabled, url: 'https://example.test/mcp', transport: 'http' };
}

function entry(name: string, config = {}) {
  return {
    name,
    authType: 'none',
    transport: 'http',
    requiredEnv: [],
    installed: false,
    ...config,
  };
}

function setup({
  plugins = [builtin('superpowers'), builtin('cua-driver')],
  servers = [] as ReturnType<typeof server>[],
  entries = [] as ReturnType<typeof entry>[],
} = {}) {
  const changePlugin = (id: string, updates: Partial<ReturnType<typeof builtin>>) => {
    plugins = plugins.map((plugin) => (plugin.id === id ? { ...plugin, ...updates } : plugin));
  };
  const api = {
    plugins: {
      listBuiltin: vi.fn(async () => plugins),
      installOrUpdateBuiltin: vi.fn(async (id: string) =>
        changePlugin(id, { installed: true, enabled: true })
      ),
      setBuiltinEnabled: vi.fn(async (id: string, enabled: boolean) =>
        changePlugin(id, { enabled })
      ),
      uninstallBuiltin: vi.fn(async (id: string) =>
        changePlugin(id, { installed: false, enabled: false })
      ),
    },
    oriaCore: {
      getHubMcpCatalog: vi.fn(async () => ({ servers, entries, diagnostics: [] })),
      installHubMcpEntry: vi.fn(async ({ name }: { name: string }) => {
        servers = [...servers, server(name)];
        return { ok: true, background: false };
      }),
      setMcpServerEnabled: vi.fn(async ({ name, enabled }: { name: string; enabled: boolean }) => {
        servers = servers.map((item) => (item.name === name ? { ...item, enabled } : item));
        return { ok: true };
      }),
      testMcpServer: vi.fn(async () => ({ ok: true, tools: [{ name: 'test' }] })),
      authMcpServer: vi.fn(async () => ({ status: 'approved' })),
      removeHubMcpServer: vi.fn(async ({ name }: { name: string }) => {
        servers = servers.filter((item) => item.name !== name);
        return { ok: true };
      }),
      addHubMcpServer: vi.fn(async ({ name }: { name: string }) => {
        servers = [...servers, server(name)];
      }),
    },
  };
  vi.stubGlobal('electronAPI', api);
  return api;
}

function storefront(language: 'zh' | 'en' = 'en') {
  return <ConnectorStorefrontSection language={language} labels={{}} />;
}

describe('Featured connectors', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function renderSpotlight() {
    vi.useFakeTimers();
    const { container } = render(storefront());
    const banner = container.querySelector<HTMLElement>('[data-featured-spotlight]')!;
    const spotlight = within(banner);
    const details = spotlight.getByRole('button', { name: 'Details' });
    const title = spotlight.getByRole('heading');
    const github = spotlight.getByRole('tab', { name: 'GitHub' });
    return { banner, details, title, github };
  }

  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it('opens the original connector after keyboard focus rests on Details', () => {
    const { details } = renderSpotlight();
    act(() => details.focus());
    advance(6000);
    expect(details).toHaveFocus();
    fireEvent.click(details);
    expect(screen.getByRole('dialog', { name: 'RPE-Harness' })).toBeInTheDocument();
  });

  it('holds the Details target across pointer exit and internal focus changes', () => {
    const { banner, details, title, github } = renderSpotlight();
    fireEvent.mouseEnter(banner);
    act(() => details.focus());
    fireEvent.mouseLeave(banner);
    advance(6000);
    expect(title).toHaveTextContent('RPE-Harness');

    act(() => github.focus());
    fireEvent.click(github);
    advance(6000);
    expect(title).toHaveTextContent('GitHub');

    act(() => github.blur());
    advance(5999);
    expect(title).toHaveTextContent('GitHub');
    advance(1);
    expect(title).toHaveTextContent('Notion');
  });

  it('stays paused after focus leaves while the pointer remains over the banner', () => {
    const { banner, details, title } = renderSpotlight();
    act(() => details.focus());
    fireEvent.mouseEnter(banner);
    act(() => details.blur());
    advance(6000);
    expect(title).toHaveTextContent('RPE-Harness');
    fireEvent.mouseLeave(banner);
    advance(6000);
    expect(title).toHaveTextContent('GitHub');
  });

  it('disables automatic rotation under reduced motion and keeps manual selection', () => {
    const previous = getReducedMotionPreference();
    const { github, title } = renderSpotlight();
    try {
      act(() => setReducedMotionPreference(true));
      advance(6000);
      expect(title).toHaveTextContent('RPE-Harness');
      fireEvent.click(github);
      advance(6000);
      expect(title).toHaveTextContent('GitHub');
      act(() => setReducedMotionPreference(false));
      advance(6000);
      expect(title).toHaveTextContent('Notion');
    } finally {
      act(() => setReducedMotionPreference(previous));
    }
  });
});

describe('Connector Storefront lifecycle', () => {
  it('counts the bundled capabilities on a clean installation', () => {
    render(storefront('zh'));
    fireEvent.click(screen.getByText('已安装 (3)'));
    const bundled = within(screen.getByRole('region', { name: '内置基座' }));
    for (const name of ['Oria Core', 'Ponytail', 'Playwright Browser']) {
      expect(bundled.getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
    }
    expect(bundled.getAllByText('已内置')).toHaveLength(3);
    expect(bundled.queryByRole('button', { name: /RPE.Harness/ })).toBeNull();
    fireEvent.click(bundled.getByRole('button', { name: /Ponytail/ }));
    const drawer = within(screen.getByRole('dialog', { name: 'Ponytail' }));
    expect(drawer.getByText('已内置')).toBeInTheDocument();
    expect(drawer.queryByText('卸载')).not.toBeInTheDocument();
  });

  it('keeps managed plugins out of Discover and Installed while merging external MCP identities', async () => {
    const api = setup({
      plugins: [builtin('CUA-Driver', true, false), builtin('Superpowers', true)],
      servers: [server('Google_Drive', false), server('cua-driver'), server('superpowers')],
      entries: [
        entry('google-drive-mcp'),
        entry('extra-mcp'),
        entry('CUA Driver'),
        entry('Superpowers'),
      ],
    });
    render(storefront('zh'));
    expect(await screen.findByRole('button', { name: '管理 Google Drive' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '安装 extra-mcp' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '安装 Google Drive' })).not.toBeInTheDocument();
    expect(screen.queryByText(/CUA Driver|Superpowers/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('已安装 (4)'));
    expect(screen.queryByText(/CUA Driver|Superpowers/i)).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: '已添加的 MCP 服务' })).getByText('Google Drive')
    ).toBeInTheDocument();
    expect(api.plugins.listBuiltin).not.toHaveBeenCalled();
    expect(api.plugins.installOrUpdateBuiltin).not.toHaveBeenCalled();
    expect(api.oriaCore.getHubMcpCatalog).toHaveBeenCalledWith({ profile: null });
  });

  it('offers an install action on every non-bundled curated card in Chinese', async () => {
    setup({
      entries: CONNECTOR_STOREFRONT.filter(({ tier, template }) => tier === 'mcp' && !template).map(
        ({ id }) => {
          const manifest = readFileSync(
            `runtime/oria-engine/optional-mcps/${id}/manifest.yaml`,
            'utf8'
          );
          const name = /^name: ([\w-]+)$/m.exec(manifest)?.[1];
          expect(name).toBeTruthy();
          return entry(name!);
        }
      ),
    });
    render(storefront('zh'));
    await screen.findByRole('button', { name: '安装 Context7' });
    for (const item of CONNECTOR_STOREFRONT) {
      const card = document.querySelector<HTMLElement>(`[data-connector-card="${item.id}"]`)!;
      expect(card).toBeInTheDocument();
      if (item.tier !== 'bundled') {
        expect(within(card).getByRole('button', { name: /^安装 / })).toBeEnabled();
      } else if (item.managedBy === 'rpe-workflow') {
        expect(within(card).getByText('不可用')).toBeInTheDocument();
      } else {
        expect(within(card).getByText('已内置')).toBeInTheDocument();
      }
    }
    expect(screen.queryByText('暂不可安装')).toBeNull();
  });

  it.each(CONNECTOR_STOREFRONT.filter(({ template }) => template))(
    'installs the $name template through the real add-server contract and refreshes',
    async ({ id, name, template, confirmSetup }) => {
      const api = setup();
      render(storefront());
      await act(async () => {});
      const card = within(document.querySelector<HTMLElement>(`[data-connector-card="${id}"]`)!);
      fireEvent.click(card.getByRole('button', { name: `Install ${name}` }));
      const values = Object.fromEntries(
        template!.requiredEnv.map(({ name }) => [name, `test-${name}`])
      );
      if (confirmSetup) {
        const drawer = within(screen.getByRole('dialog', { name }));
        expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
        const install = drawer.getByRole('button', { name: 'Install' });
        expect(install).toBeDisabled();
        fireEvent.click(drawer.getByRole('checkbox'));
        fireEvent.click(install);
      } else if (template!.requiredEnv.length) {
        const drawer = within(screen.getByRole('dialog', { name }));
        const setupApp = drawer.queryByRole('button', { name: 'Set up a developer app' });
        if (setupApp) fireEvent.click(setupApp);
        const install = drawer.getByRole('button', {
          name: template!.transport === 'http' ? 'Save connection' : 'Install',
        });
        fireEvent.click(install);
        expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
        expect(drawer.getByText('Fill in all required fields.')).toBeInTheDocument();
        for (const { name, label, secret } of template!.requiredEnv) {
          const field = drawer.getByLabelText(label.en, { exact: false });
          expect(field).toHaveAttribute('type', secret ? 'password' : 'text');
          fireEvent.change(field, { target: { value: values[name] } });
        }
        fireEvent.click(install);
      } else {
        expect(screen.queryByRole('dialog', { name })).toBeNull();
      }
      const config =
        template!.transport === 'stdio'
          ? { command: template!.command, args: template!.args, env: values }
          : { url: template!.url, auth: 'header', bearer_token: values[template!.bearerTokenEnv] };
      expect(api.oriaCore.addHubMcpServer).toHaveBeenCalledExactlyOnceWith({
        profile: null,
        name: id,
        ...config,
      });
      expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
      expect(await card.findByRole('button', { name: `Manage ${name}` })).toBeInTheDocument();
      expect(api.oriaCore.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    }
  );

  it('installs a catalog entry with declared env and manages it through MCP IPC', async () => {
    const api = setup({
      entries: [
        entry('google-drive-mcp', {
          authType: 'oauth',
          requiredEnv: [{ name: 'DRIVE_TOKEN', prompt: 'Drive token', required: true }],
        }),
      ],
    });
    render(storefront());
    fireEvent.click(await screen.findByRole('button', { name: 'Install Google Drive' }));
    const drawer = within(screen.getByRole('dialog', { name: 'Google Drive' }));
    fireEvent.click(drawer.getByRole('button', { name: 'Install only' }));
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    fireEvent.change(drawer.getByLabelText(/Drive token/), { target: { value: 'test-value' } });
    fireEvent.click(drawer.getByRole('button', { name: 'Install only' }));
    const request = { profile: null, name: 'google-drive-mcp' };
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledWith({
      ...request,
      env: { DRIVE_TOKEN: 'test-value' },
    });
    fireEvent.click(await drawer.findByRole('button', { name: 'Disable' }));
    expect(api.oriaCore.setMcpServerEnabled).toHaveBeenCalledWith({ ...request, enabled: false });
    const enable = await drawer.findByRole('button', { name: 'Enable' });
    expect(drawer.getByRole('button', { name: 'Authorize' })).toBeDisabled();
    fireEvent.click(enable);
    await drawer.findByRole('button', { name: 'Disable' });
    fireEvent.click(drawer.getByRole('button', { name: 'Test connection' }));
    expect(api.oriaCore.testMcpServer).toHaveBeenCalledWith(request);
    expect(await drawer.findByText('Connection passed · 1 tools')).toBeInTheDocument();
    fireEvent.click(drawer.getByRole('button', { name: 'Authorize' }));
    expect(api.oriaCore.authMcpServer).toHaveBeenCalledWith(request);
    await drawer.findByText('Authorized.');
    fireEvent.click(drawer.getByRole('button', { name: 'Remove' }));
    expect(api.oriaCore.removeHubMcpServer).toHaveBeenCalledWith(request);
    expect(await screen.findByText('Installed (3)')).toBeInTheDocument();
  });

  it('installs a no-auth live entry on click and adds a custom server through the profile API', async () => {
    const api = setup({ entries: [entry('no-auth-mcp')] });
    render(storefront());
    fireEvent.click(await screen.findByRole('button', { name: 'Install no-auth-mcp' }));
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledWith({
      profile: null,
      name: 'no-auth-mcp',
      env: {},
    });
    expect(await screen.findByRole('button', { name: 'Manage no-auth-mcp' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add Custom Connector' }));
    fireEvent.click(dialog.getByText('JSON Import'));
    fireEvent.change(dialog.getByRole('textbox'), {
      target: { value: JSON.stringify({ 'cua-driver': { url: 'https://example.test/mcp' } }) },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    expect(await dialog.findByText('Manage this connector in Plugins.')).toBeInTheDocument();
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByRole('textbox'), {
      target: { value: JSON.stringify({ 'my-server': { url: 'https://example.test/mcp' } }) },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    expect(api.oriaCore.addHubMcpServer).toHaveBeenCalledWith({
      profile: null,
      name: 'my-server',
      url: 'https://example.test/mcp',
    });
    expect(await screen.findByRole('button', { name: 'Manage my-server' })).toBeInTheDocument();
  });

  it('uses the live catalog and plugin snapshots after a change from another settings page', async () => {
    const api = setup({ servers: [server('CUA_DRIVER')] });
    render(
      <>
        {storefront()}
        <ComputerUseSettingsSection t={{}} />
      </>
    );
    expect(await screen.findByText('Idle')).toBeInTheDocument();
    api.plugins.listBuiltin
      .mockResolvedValueOnce([builtin('cua-driver', true, false)])
      .mockResolvedValueOnce([builtin('cua-driver', true, false)]);
    const priorLoads = api.oriaCore.getHubMcpCatalog.mock.calls.length;
    act(notifyCapabilitiesChanged);
    await waitFor(() =>
      expect(api.oriaCore.getHubMcpCatalog.mock.calls.length).toBeGreaterThan(priorLoads)
    );
    expect(screen.queryByRole('button', { name: 'Manage CUA Driver' })).not.toBeInTheDocument();
    expect(await screen.findByText('Disabled')).toBeInTheDocument();
  });

  it('keeps a failed external MCP install uninstalled and shows a sanitized error', async () => {
    const api = setup({ entries: [entry('external-mcp')] });
    api.oriaCore.installHubMcpEntry.mockRejectedValueOnce(new Error('Hermes runtime unavailable'));
    render(storefront());
    fireEvent.click(await screen.findByRole('button', { name: 'Install external-mcp' }));
    expect(
      await screen.findByText('The connector could not complete the request. Try again shortly.')
    ).toBeInTheDocument();
    expect(screen.queryByText('Hermes runtime unavailable')).not.toBeInTheDocument();
    expect(screen.getByText('Installed (3)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install external-mcp' })).toBeEnabled();
  });
});

describe('local connections and profile-scoped capability sync', () => {
  afterEach(() => {
    for (const profile of ['work', 'private', null]) {
      window.localStorage.removeItem(localSourceSelectionKey(profile));
    }
  });
  function localSetup() {
    const base = setup({ entries: [entry('notion', { authType: 'oauth' })] });
    const connectors = {
      discoverLocalSources: vi.fn().mockResolvedValue([
        {
          source: 'claude-code',
          status: 'ok',
          items: [{ service: 'notion', kind: 'mcp', disabled: true }],
          skipped: 1,
        },
        {
          source: 'codex',
          status: 'ok',
          items: [
            { service: 'notion', kind: 'mcp', disabled: false },
            { service: 'gmail', kind: 'host', disabled: false },
          ],
          skipped: 0,
        },
        { source: 'cursor', status: 'invalid', items: [], skipped: 0 },
      ]),
      checkCodexApps: vi.fn().mockResolvedValue({
        status: 'ok',
        apps: [
          { service: 'gmail', enabled: true, callable: true },
          { service: 'github', enabled: false, callable: false },
        ],
      }),
      cancelMcpOAuthFlow: vi.fn(async () => {}),
    };
    const api = { ...base, connectors };
    vi.stubGlobal('electronAPI', api);
    return api;
  }
  function scoped(profile: string | null) {
    return (
      <McpProfileContext.Provider value={profile}>{storefront('zh')}</McpProfileContext.Provider>
    );
  }
  it('checks only chosen sources, deduplicates and installs the reviewed entry with independent scope and authorization', async () => {
    const { connectors, oriaCore } = localSetup();
    render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    expect(connectors.discoverLocalSources).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch', { name: 'Claude Desktop' }));
    fireEvent.click(screen.getByText('扫描所选来源'));
    expect(connectors.discoverLocalSources).toHaveBeenCalledExactlyOnceWith([
      'codex',
      'claude-code',
      'antigravity',
      'cursor',
      'hermes',
    ]);
    expect(await screen.findByText('匹配的服务 (2)')).toBeInTheDocument();
    expect(screen.getByText('读取失败，请检查配置')).toBeInTheDocument();
    expect(screen.getByText(/Claude Code · MCP · 来源已停用/)).toBeInTheDocument();
    expect(connectors.checkCodexApps).not.toHaveBeenCalled();
    expect(oriaCore.addHubMcpServer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '在 Oria 设置 Notion' }));
    expect(oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    const modal = within(screen.getByRole('dialog', { name: 'Notion' }));
    const invalidate = vi.fn();
    window.addEventListener('oria-core:invalidate', invalidate);
    try {
      fireEvent.click(modal.getByRole('button', { name: '仅安装' }));
      await modal.findByRole('button', { name: '授权' });
      expect(oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
        profile: 'work',
        name: 'notion',
        env: {},
      });
      expect(oriaCore.authMcpServer).not.toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ detail: ['mcp', 'config'] })
      );
      expect(await screen.findByText('Oria 已启用')).toBeInTheDocument();
      fireEvent.click(modal.getByRole('button', { name: '授权' }));
      await modal.findByText('已授权。');
      expect(oriaCore.authMcpServer).toHaveBeenCalledWith({ profile: 'work', name: 'notion' });
      fireEvent.click(modal.getByRole('button', { name: '停用' }));
      expect(await screen.findByText('Oria 已停用')).toBeInTheDocument();
      expect(oriaCore.setMcpServerEnabled).toHaveBeenCalledWith({
        profile: 'work',
        name: 'notion',
        enabled: false,
      });
      fireEvent.click(modal.getByRole('button', { name: '移除' }));
      await modal.findByRole('button', { name: '仅安装' });
      expect(oriaCore.removeHubMcpServer).toHaveBeenCalledWith({ profile: 'work', name: 'notion' });
    } finally {
      window.removeEventListener('oria-core:invalidate', invalidate);
    }
  });
  it('preserves selected sources across tabs and only discards the deselected source', async () => {
    const { connectors } = localSetup();
    render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    fireEvent.click(screen.getByText('扫描所选来源'));
    await screen.findByText('匹配的服务 (2)');
    fireEvent.click(screen.getByText('启动并检查 Codex'));
    await screen.findByText('Codex 上次检查 · 有可调用工具');
    fireEvent.click(screen.getByRole('switch', { name: 'Claude Code' }));
    expect(screen.queryByText(/Claude Code · MCP/)).toBeNull();
    fireEvent.click(screen.getByText('发现'));
    expect(screen.queryByText('扫描所选来源')).toBeNull();
    fireEvent.click(screen.getByText('本机连接'));
    expect(screen.getByRole('switch', { name: 'Claude Code' })).not.toBeChecked();
    expect(screen.getByText('Codex 上次检查 · 有可调用工具')).toBeInTheDocument();
    expect(screen.getByText('Codex · MCP')).toBeInTheDocument();
    expect(connectors.discoverLocalSources).toHaveBeenCalledTimes(1);
    expect(connectors.checkCodexApps).toHaveBeenCalledTimes(1);
  });
  it('remembers only the selected IDs per profile without rescanning or persisting results', async () => {
    const { connectors, oriaCore } = localSetup();
    const view = render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    fireEvent.click(screen.getByRole('switch', { name: 'Claude Desktop' }));
    fireEvent.click(screen.getByText('扫描所选来源'));
    await screen.findByText('匹配的服务 (2)');
    expect(JSON.parse(window.localStorage.getItem(localSourceSelectionKey('work'))!)).toEqual([
      'codex',
      'claude-code',
      'antigravity',
      'cursor',
      'hermes',
    ]);
    await act(async () => view.rerender(scoped('private')));
    expect(oriaCore.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'private' });
    fireEvent.click(screen.getByText('本机连接'));
    expect(screen.getByRole('switch', { name: 'Claude Desktop' })).toBeChecked();
    await act(async () => view.rerender(scoped('work')));
    expect(oriaCore.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'work' });
    fireEvent.click(screen.getByText('本机连接'));
    expect(screen.getByRole('switch', { name: 'Claude Desktop' })).not.toBeChecked();
    expect(screen.queryByText('匹配的服务 (2)')).toBeNull();
    expect(connectors.discoverLocalSources).toHaveBeenCalledTimes(1);
  });
  it('applies source changes from another window and drops late host checks', async () => {
    const { connectors } = localSetup();
    const key = localSourceSelectionKey('work');
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
      resolve = done;
    });
    connectors.checkCodexApps.mockReturnValueOnce(pending);
    render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    fireEvent.click(screen.getByText('启动并检查 Codex'));
    window.localStorage.setItem(key, JSON.stringify(['cursor', 'untrusted', 'cursor']));
    fireEvent(window, new StorageEvent('storage', { key }));
    await act(async () => {
      resolve({ status: 'ok', apps: [{ service: 'gmail', enabled: true, callable: true }] });
      await pending;
    });
    expect(screen.queryByText(/上次检查|Gmail/)).toBeNull();
    expect(screen.getByRole('switch', { name: 'Codex' })).not.toBeChecked();
    connectors.discoverLocalSources.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByText('扫描所选来源'));
    expect(connectors.discoverLocalSources).toHaveBeenCalledExactlyOnceWith(['cursor']);
    await screen.findByText('匹配的服务 (0)');
  });
  it('does not silently include all sources on corrupt storage and permits a one-time choice', async () => {
    const { connectors } = localSetup();
    window.localStorage.setItem(localSourceSelectionKey('work'), 'bad JSON');
    render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    expect(screen.getByRole('button', { name: '扫描所选来源' })).toBeDisabled();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Codex' }));
    expect(screen.getByText(/无法保存来源选择/)).toBeInTheDocument();
    connectors.discoverLocalSources.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByText('扫描所选来源'));
    expect(connectors.discoverLocalSources).toHaveBeenCalledExactlyOnceWith(['codex']);
    await screen.findByText('匹配的服务 (0)');
  });
  it('separates last known host state from Oria installation, and clears stale checks on rescan, error, and deselection', async () => {
    const { connectors, oriaCore } = localSetup();
    render(scoped(null));
    fireEvent.click(screen.getByText('本机连接'));
    fireEvent.click(screen.getByText('启动并检查 Codex'));
    expect(await screen.findByText('Codex 上次检查 · 有可调用工具')).toBeInTheDocument();
    expect(screen.getByText('Codex 上次检查 · 未启用')).toBeInTheDocument();
    expect(screen.queryByText('Oria 已启用')).toBeNull();
    expect(oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    expect(connectors.discoverLocalSources).not.toHaveBeenCalled();
    connectors.checkCodexApps.mockRejectedValueOnce(new Error('sensitive host path'));
    fireEvent.click(screen.getByText('启动并检查 Codex'));
    await screen.findByText(/无法检查 Codex/);
    expect(screen.queryByText(/有可调用工具|sensitive host path/)).toBeNull();
    fireEvent.click(screen.getByText('扫描所选来源'));
    await screen.findByText('匹配的服务 (2)');
    connectors.discoverLocalSources.mockRejectedValueOnce(new Error('secret'));
    fireEvent.click(screen.getByText('重新扫描'));
    await screen.findByText(/扫描失败/);
    expect(screen.queryByText(/匹配的服务|secret/)).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Codex' }));
    expect(screen.queryByText('启动并检查 Codex')).toBeNull();
  });
  it('does not publish discoveries or catalog replies from the previous profile', async () => {
    const { connectors, oriaCore } = localSetup();
    let resolve!: (value: unknown) => void;
    const wait = new Promise((res) => {
      resolve = res;
    });
    connectors.discoverLocalSources.mockReturnValueOnce(wait);
    const view = render(scoped('work'));
    fireEvent.click(screen.getByText('本机连接'));
    fireEvent.click(screen.getByText('扫描所选来源'));
    view.rerender(scoped('private'));
    fireEvent.click(screen.getByText('本机连接'));
    await act(async () => {
      resolve([
        {
          source: 'codex',
          status: 'ok',
          items: [{ service: 'gmail', kind: 'host', disabled: false }],
          skipped: 0,
        },
      ]);
      await wait;
    });
    expect(screen.queryByText('Gmail')).toBeNull();
    expect(oriaCore.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'private' });
    expect(screen.getByText('当前伙伴 · private')).toBeInTheDocument();
  });
});

describe('Independent connector setup', () => {
  const google = () =>
    entry('gmail', {
      authType: 'oauth',
      requiredEnv: ['GOOGLE_WORKSPACE_MCP_CLIENT_ID', 'GOOGLE_WORKSPACE_MCP_CLIENT_SECRET'].map(
        (name) => ({ name, required: true })
      ),
    });
  const superEntry = () => entry('google-super', { authType: 'oauth' });
  it('does not offer a same-named custom server as Google Super', async () => {
    setup({ entries: [google(), superEntry()], servers: [server('google-super')] });
    render(storefront('zh'));
    act(() => openConnectorInSettings('gmail', null));
    await screen.findByText('手动填写应用凭据');
    expect(screen.queryByText('查看 Google Super')).toBeNull();
    act(() => openConnectorInSettings('google-super', null));
    expect(await screen.findByRole('dialog', { name: 'google-super' })).toBeInTheDocument();
    expect(screen.queryByText(/第三方 Composio 托管/)).toBeNull();
    expect(screen.queryByText('复制连接请求')).toBeNull();
  });

  it('keeps Super separate from Google direct access and prepares the second grant only on request', async () => {
    const api = setup({ entries: [google(), superEntry()] });
    const prepare = vi.fn();
    api.oriaCore.installHubMcpEntry.mockImplementationOnce(async ({ name }) => {
      api.oriaCore.getHubMcpCatalog.mockResolvedValue({
        entries: [google(), superEntry()],
        diagnostics: [],
        servers: [
          { ...server(name), url: 'https://connect.composio.dev/mcp', ...{ auth: 'oauth' } },
        ],
      });
      return { ok: true, background: false };
    });
    render(
      <McpProfileContext.Provider value="work">
        <ConnectorBrowserContext.Provider value={{ prepare }}>
          {storefront('zh')}
        </ConnectorBrowserContext.Provider>
      </McpProfileContext.Provider>
    );
    act(() => openConnectorInSettings('gmail', 'work'));
    const gmail = within(await screen.findByRole('dialog', { name: 'Gmail' }));
    await gmail.findByText('配置 Google 官方直连');
    expect(gmail.queryByText('手动填写应用凭据')).toBeNull();
    fireEvent.click(gmail.getByText('配置 Google 官方直连'));
    expect(gmail.getByText('手动填写应用凭据')).toBeInTheDocument();
    fireEvent.click(gmail.getByText('查看 Google Super'));
    const view = within(await screen.findByRole('dialog', { name: 'Google Super' }));
    expect(view.getByText(/第三方 Composio 托管/)).toBeInTheDocument();
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('连接个人 Composio 账号'));
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledWith({
      profile: 'work',
      name: 'google-super',
      env: {},
    });
    await view.findByText(/已授权 Composio/);
    expect(api.oriaCore.authMcpServer).toHaveBeenCalledWith({
      profile: 'work',
      name: 'google-super',
    });
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(await view.findByText('将 Google 授权请求填入对话'));
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('googlesuper'));
  });

  it.each(['gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets'])(
    'keeps the direct login and opens %s in the shared built-in browser only on request',
    async (id) => {
      const api = setup({
        entries: [{ ...google(), name: id, ...{ browserSignIn: 'google' } }, superEntry()],
      });
      const open = vi.fn().mockResolvedValue(undefined);
      const openExternalUrl = vi.fn();
      Object.assign(api, { openExternalUrl });
      render(
        <ConnectorBrowserContext.Provider value={{ open }}>
          {storefront('zh')}
        </ConnectorBrowserContext.Provider>
      );
      act(() => openConnectorInSettings(id, null));
      const view = within(await screen.findByRole('dialog'));
      await view.findByText('使用 Google 登录');
      expect(view.getByText('查看 Google Super')).toBeInTheDocument();
      fireEvent.click(view.getByText('连接暂不可用？使用网页版'));
      const guidance = view.getByText(/仅读取一次.*允许读取和填写/);
      expect(guidance).toBeVisible();
      expect(guidance).toHaveTextContent(/当前页.*多个文本框.*3 分钟/);
      expect(guidance).toHaveTextContent(/覆盖原文.*自动保存.*提交需另行确认/);
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(view.getByText('在内置浏览器打开'));
      await waitFor(() => expect(open).toHaveBeenCalledWith(id));
      expect(openExternalUrl).not.toHaveBeenCalled();
      expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
      expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['github-mcp', 'github'],
    ['dingtalk', 'dingtalk'],
    ['telegram-mcp', 'telegram'],
  ])('opens %s by canonical ID only after an explicit website click', async (target, id) => {
    const api = setup({
      entries: [
        entry('github', { authType: 'oauth' }),
        entry('dingtalk', {
          transport: 'stdio',
          authType: 'api_key',
          requiredEnv: [{ name: 'DINGTALK_USER_ACCESS_TOKEN', required: true }],
        }),
      ],
    });
    const openExternalUrl = vi.fn();
    Object.assign(api, { openExternalUrl });
    const open = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectorBrowserContext.Provider value={{ open }}>
        {storefront()}
      </ConnectorBrowserContext.Provider>
    );
    await act(async () => openConnectorInSettings(target, null));
    const view = within(await screen.findByRole('dialog'));
    const events = vi.spyOn(window, 'dispatchEvent');
    const fallback = view.getByText('Having trouble connecting? Use the website');
    const website = view.getByText('Open in built-in browser');
    expect(website).not.toBeVisible();
    fireEvent.click(fallback);
    expect(view.getByText(/Partners share the built-in browser sign-in/)).toBeVisible();
    const guidance = view.getByText(/page text once.*Read and fill/);
    expect(guidance).toBeVisible();
    expect(guidance).toHaveTextContent(/up to 3 minutes.*multiple text fields on this page/);
    expect(guidance).toHaveTextContent(/replace existing text.*auto-save.*separate approval/);
    expect(website).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(website);
    await waitFor(() => expect(website).toBeEnabled());
    expect(open).toHaveBeenCalledExactlyOnceWith(id);
    expect(events).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'oria:open-settings' })
    );
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });

  it('requires a manual click for the fixed Notion site when the built-in browser is unavailable', async () => {
    const api = setup({ entries: [entry('notion', { url: 'https://example.test/mcp' })] });
    const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(api, { openExternalUrl });
    render(storefront());
    await act(async () => openConnectorInSettings('notion', null));
    const view = within(await screen.findByRole('dialog'));
    fireEvent.click(view.getByText('Having trouble connecting? Use the website'));
    expect(view.getByText(/built-in browser is unavailable/)).toBeVisible();
    expect(view.queryByText('Open in built-in browser')).toBeNull();
    expect(view.queryByText(/Read and fill/)).toBeNull();
    expect(openExternalUrl).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Open in system browser' }));
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://app.notion.com/');
  });

  it('omits the website option for Tavily and a custom server with a known website ID', async () => {
    setup({ entries: [entry('tavily')], servers: [server('dingtalk')] });
    render(
      <ConnectorBrowserContext.Provider value={{ open: vi.fn() }}>
        {storefront()}
      </ConnectorBrowserContext.Provider>
    );
    for (const name of ['Tavily', 'dingtalk']) {
      await act(async () => openConnectorInSettings(name.toLowerCase(), null));
      const view = within(await screen.findByRole('dialog', { name }));
      expect(view.queryByText('Having trouble connecting? Use the website')).toBeNull();
      expect(view.queryByText('Open in built-in browser')).toBeNull();
      expect(view.queryByText('Open in system browser')).toBeNull();
    }
  });

  it('hides template websites during a catalog outage and after retry reveals a custom server', async () => {
    const api = setup({ servers: [server('telegram')] });
    api.oriaCore.getHubMcpCatalog.mockRejectedValueOnce(new Error('offline'));
    render(
      <ConnectorBrowserContext.Provider value={{ open: vi.fn() }}>
        {storefront()}
      </ConnectorBrowserContext.Provider>
    );
    await act(async () => openConnectorInSettings('telegram', null));
    const view = within(await screen.findByRole('dialog'));
    await view.findByText(/Could not check connection options/);
    expect(view.queryByText('Having trouble connecting? Use the website')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Reload' }));
    await view.findByText(/Not tested this session/);
    expect(view.queryByText('Having trouble connecting? Use the website')).toBeNull();
  });

  it('offers a manual system-browser fallback after a failed preview, without retrying on its own', async () => {
    const api = setup({ entries: [google()] });
    const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(api, { openExternalUrl });
    const open = vi.fn().mockRejectedValue(new Error('preview closed'));
    render(
      <ConnectorBrowserContext.Provider value={{ open }}>
        {storefront()}
      </ConnectorBrowserContext.Provider>
    );
    act(() => openConnectorInSettings('gmail', null));
    const view = within(await screen.findByRole('dialog'));
    fireEvent.click(view.getByText('Having trouble connecting? Use the website'));
    fireEvent.click(view.getByText('Open in built-in browser'));
    await view.findByText(/built-in browser is unavailable/);
    expect(openExternalUrl).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('Open in system browser'));
    expect(openExternalUrl).toHaveBeenCalledWith('https://mail.google.com/');
  });

  it('reuses the saved application only in the chosen profile without reusing a grant', async () => {
    const api = setup({ entries: [google()] });
    const listEnvVars = vi.fn(async () => ({
      GOOGLE_WORKSPACE_MCP_CLIENT_ID: { isSet: true },
      GOOGLE_WORKSPACE_MCP_CLIENT_SECRET: { isSet: true },
    }));
    Object.assign(api.oriaCore, { listEnvVars });
    render(<McpProfileContext.Provider value="work">{storefront()}</McpProfileContext.Provider>);
    await waitFor(() => expect(api.oriaCore.getHubMcpCatalog).toHaveBeenCalled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Install Gmail' })[0]);
    const drawer = within(screen.getByRole('dialog', { name: 'Gmail' }));
    await drawer.findByText(/Reusing this profile/);
    expect(listEnvVars).toHaveBeenCalledWith({ profile: 'work' });
    expect(drawer.queryByText('http://127.0.0.1:27891/callback')).toBeNull();
    expect(drawer.queryByRole('textbox')).toBeNull();
    fireEvent.click(drawer.getByRole('button', { name: 'Install only' }));
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledWith({
      profile: 'work',
      name: 'gmail',
      env: {},
    });
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
    await drawer.findByRole('button', { name: 'Authorize' });
  });
  it('protects saved credentials on lookup failure and allows recovery or the local route', async () => {
    const api = setup({ entries: [google()] });
    const listEnvVars = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    Object.assign(api.oriaCore, { listEnvVars });
    render(storefront());
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Install Gmail' }));
    const drawer = within(screen.getByRole('dialog', { name: 'Gmail' }));
    await drawer.findByText(/Could not check the saved client/);
    expect(drawer.getByRole('button', { name: 'Install only' })).toBeDisabled();
    fireEvent.click(drawer.getByRole('button', { name: 'Retry' }));
    fireEvent.click(
      await drawer.findByRole('button', { name: 'Enter client credentials manually' })
    );
    const field = drawer.getByLabelText(/GOOGLE_WORKSPACE_MCP_CLIENT_ID/);
    fireEvent.change(field, { target: { value: 'test-native' } });
    fireEvent.click(drawer.getByText(/Local Workspace MCP/));
    expect(drawer.getByLabelText(/Google OAuth client ID/)).toHaveValue('');
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
  });
  it('requests only the missing part of a saved Google client and keeps the saved ID', async () => {
    const api = setup({ entries: [google()] });
    Object.assign(api.oriaCore, {
      listEnvVars: async () => ({ GOOGLE_WORKSPACE_MCP_CLIENT_ID: { isSet: true } }),
    });
    render(storefront('zh'));
    act(() => openConnectorInSettings('gmail', null));
    const modal = within(await screen.findByRole('dialog'));
    await modal.findByText(/只需补齐/);
    expect(modal.queryByLabelText(/客户端 ID/)).toBeNull();
    expect(modal.queryByText(/导入 Google/)).toBeNull();
    fireEvent.change(modal.getByLabelText(/客户端密钥/), { target: { value: 'example-only' } });
    fireEvent.click(modal.getByRole('button', { name: '仅安装' }));
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      name: 'gmail',
      profile: null,
      env: { GOOGLE_WORKSPACE_MCP_CLIENT_SECRET: 'example-only' },
    });
    await modal.findByRole('button', { name: '授权' });
  });
  it('recovers when the Google setup site cannot open without submitting anything', async () => {
    const api = setup({ entries: [google()] });
    Object.assign(api, {
      openExternalUrl: vi.fn().mockRejectedValue(new Error('private details')),
    });
    render(storefront('zh'));
    act(() => openConnectorInSettings('gmail', null));
    fireEvent.click(await screen.findByText('还没有配置文件？查看创建步骤'));
    fireEvent.click(await screen.findByText('打开 Google 个人快速设置'));
    expect(await screen.findByRole('alert')).toHaveTextContent('console.cloud.google.com');
    expect(document.body.textContent).not.toContain('private details');
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
  });
  it('filters social services by their familiar names and differentiates no tools from a grant', async () => {
    const api = setup({
      entries: [entry('xiaohongshu', { transport: 'stdio' }), entry('x'), entry('atlassian')],
      servers: [server('xiaohongshu')],
    });
    api.oriaCore.testMcpServer.mockResolvedValue({ ok: true, tools: [] });
    render(storefront('zh'));
    await screen.findByText('小红书');
    fireEvent.click(screen.getByRole('button', { name: '社交与订阅' }));
    expect(screen.queryByText('Jira / Confluence')).toBeNull();
    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: '推特' } });
    expect(screen.getByText('X (Twitter)')).toBeInTheDocument();
    expect(screen.queryByText('小红书')).toBeNull();
    fireEvent.change(box, { target: { value: 'rednote' } });
    fireEvent.click(screen.getByRole('button', { name: '管理 小红书' }));
    const drawer = within(screen.getByRole('dialog', { name: '小红书' }));
    expect(drawer.queryByText('授权')).toBeNull();
    fireEvent.click(drawer.getByText('测试连接'));
    await drawer.findByText('服务已响应，但没有可用工具。');
    act(() => notifyCapabilitiesChanged());
    await waitFor(() => expect(drawer.queryByText('服务已响应，但没有可用工具。')).toBeNull());
    expect(drawer.getByText(/本次尚未测试/)).toBeInTheDocument();
  });
  it('opens the same scoped local library from Obsidian with no installation or picker on entry', async () => {
    const api = setup();
    const knowledgeSources = {
      list: vi.fn(async () => []),
      onChanged: () => () => {},
      preview: vi.fn(),
    };
    Object.assign(api, { knowledgeSources });
    render(
      <McpProfileContext.Provider value="author">{storefront('zh')}</McpProfileContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: '安装 Obsidian' }));
    fireEvent.click(screen.getByText('连接本地资料库'));
    expect(await screen.findByRole('region', { name: '外部知识库' })).toBeInTheDocument();
    expect(knowledgeSources.list).toHaveBeenCalledWith('author');
    expect(knowledgeSources.preview).not.toHaveBeenCalled();
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
});

describe('Setup requirements and consent', () => {
  const googleEntry = () =>
    entry('gmail', {
      authType: 'oauth',
      requiredEnv: ['GOOGLE_WORKSPACE_MCP_CLIENT_ID', 'GOOGLE_WORKSPACE_MCP_CLIENT_SECRET'].map(
        (name) => ({ name, required: true })
      ),
    });
  const app = {
    client_id: 'test.' + 'apps.googleusercontent.com',
    client_secret: 'example-only',
    redirect_uris: ['http://127.0.0.1:27891/callback'],
  };
  const graphEntry = (name = 'microsoft-365') =>
    entry(name, {
      authType: 'api_key',
      transport: 'stdio',
      browserSignIn: 'microsoft',
      requiredEnv: [
        {
          name: name === 'onedrive' ? 'ONEDRIVE_GRAPH_ACCESS_TOKEN' : 'M365_GRAPH_ACCESS_TOKEN',
          required: true,
        },
      ],
    });

  it.each(['gmail', 'microsoft-365', 'onedrive'])(
    'prefers the configured desktop app for %s',
    async (name) => {
      const google = name === 'gmail';
      const api = setup({
        entries: [google ? { ...googleEntry(), browserSignIn: 'google' } : graphEntry(name)],
      });
      render(storefront('zh'));
      await act(async () => {});
      act(() => openConnectorInSettings(name, null));
      const modal = within(await screen.findByRole('dialog'));
      const login = await modal.findByText(google ? '使用 Google 登录' : '使用 Microsoft 登录');
      expect(modal.queryByRole('textbox')).toBeNull();
      expect(modal.queryByText(/导入 Google|自建应用设置|Mail\.ReadBasic|Files\.Read/)).toBeNull();
      expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
      fireEvent.click(login);
      await modal.findByText('已授权。');
      expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
        name,
        profile: null,
        env: {},
        browserSignIn: true,
      });
      expect(api.oriaCore.authMcpServer).toHaveBeenCalledExactlyOnceWith({ name, profile: null });
    }
  );

  it.each([
    ['microsoft-365', 'zh'],
    ['onedrive', 'en'],
  ] as const)('explains how to recover %s when its desktop app changed', async (name, language) => {
    const installed = {
      ...server(name),
      transport: 'stdio',
      url: '',
      auth: 'oauth',
      browserSignInUnavailable: true,
    };
    const api = setup({
      entries: [{ ...graphEntry(name), installed: true }],
      servers: [installed],
    });
    render(storefront(language));
    await act(async () => {});
    act(() => openConnectorInSettings(name, null));
    const modal = within(await screen.findByRole('dialog'));
    const zh = language === 'zh';
    await modal.findByText(
      zh ? /原来的 Microsoft.*Graph 访问令牌/ : /original Microsoft.*Graph access token/
    );
    expect(modal.queryByRole('button', { name: zh ? '授权' : 'Authorize' })).toBeNull();
    expect(modal.getByRole('button', { name: zh ? '测试连接' : 'Test connection' })).toBeDisabled();
    expect(modal.getByRole('button', { name: zh ? '移除' : 'Remove' })).toBeEnabled();
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
    expect(api.oriaCore.removeHubMcpServer).not.toHaveBeenCalled();
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();

    const restored = { ...installed, browserSignInUnavailable: false };
    api.oriaCore.getHubMcpCatalog.mockResolvedValue({
      entries: [{ ...graphEntry(name), installed: true }],
      servers: [restored],
      diagnostics: [],
    });
    act(notifyCapabilitiesChanged);
    await modal.findByRole('button', { name: zh ? '授权' : 'Authorize' });
    expect(modal.getByRole('button', { name: zh ? '测试连接' : 'Test connection' })).toBeEnabled();
    expect(modal.queryByText(/Graph (访问令牌|access token)/)).toBeNull();
  });

  it('does not submit a Graph token draft after switching back to browser login', async () => {
    const api = setup({ entries: [graphEntry()] });
    render(storefront('zh'));
    await act(async () => {});
    act(() => openConnectorInSettings('microsoft-365', null));
    const modal = within(await screen.findByRole('dialog'));
    fireEvent.click(await modal.findByText('使用 Graph 访问令牌'));
    expect(modal.getByText(/Mail\.ReadBasic/)).toBeTruthy();
    fireEvent.change(modal.getByLabelText(/Graph.*令牌/), { target: { value: 'never-sent' } });
    fireEvent.click(modal.getByText('使用网页登录'));
    fireEvent.click(modal.getByText('仅安装'));
    await waitFor(() =>
      expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
        name: 'microsoft-365',
        profile: null,
        env: {},
        browserSignIn: true,
      })
    );
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
  });

  it('keeps a previously saved Microsoft credential and supports the original manual route', async () => {
    const api = setup({ entries: [graphEntry()] });
    Object.assign(api.oriaCore, {
      listEnvVars: async () => ({ M365_GRAPH_ACCESS_TOKEN: { isSet: true } }),
    });
    render(storefront('zh'));
    await act(async () => {});
    act(() => openConnectorInSettings('microsoft-365', null));
    const modal = within(await screen.findByRole('dialog'));
    await modal.findByText(/连接时使用当前伙伴已保存的配置/);
    fireEvent.click(modal.getByRole('button', { name: '安装' }));
    expect(await modal.findByRole('button', { name: '测试连接' })).toBeEnabled();
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      name: 'microsoft-365',
      profile: null,
      env: {},
    });
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
  });

  it('imports Google installed client files with loopback redirects and discards endpoint overrides', async () => {
    const api = setup({ entries: [{ ...googleEntry(), browserSignIn: 'google' }] });
    render(storefront('zh'));
    await act(async () => {});
    act(() => openConnectorInSettings('gmail', null));
    const modal = within(await screen.findByRole('dialog'));
    fireEvent.click(await modal.findByText('高级选项 · 使用自己的 Google 应用'));
    const file = modal.getByLabelText('Google 应用配置文件');
    const select = (uri: string) =>
      act(async () => {
        const installed = { ...app, redirect_uris: [uri], token_uri: 'https://ignored.test' };
        fireEvent.change(file, {
          target: { files: [{ size: 150, text: async () => JSON.stringify({ installed }) }] },
        });
      });
    await select('http://localhost.example.org/');
    expect(modal.getByRole('alert')).toHaveTextContent('桌面应用');
    await select('http://localhost');
    fireEvent.click(modal.getByText('连接并授权'));
    await modal.findByText('已授权。');
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: 'gmail',
      env: {
        GOOGLE_WORKSPACE_MCP_CLIENT_ID: app.client_id,
        GOOGLE_WORKSPACE_MCP_CLIENT_SECRET: app.client_secret,
      },
    });
  });
  it('never substitutes a template while a deep link is waiting for the correct catalog and profile', async () => {
    const api = setup({ entries: [googleEntry()] });
    api.oriaCore.getHubMcpCatalog.mockRejectedValueOnce(new Error('network'));
    const view = (profile: string) => (
      <McpProfileContext.Provider value={profile}>{storefront('zh')}</McpProfileContext.Provider>
    );
    const { rerender } = render(view('writer'));
    await act(async () => {});
    act(() => openConnectorInSettings('gmail', 'work'));
    expect(screen.queryByRole('dialog')).toBeNull();
    api.oriaCore.getHubMcpCatalog.mockRejectedValueOnce(new Error('network'));
    rerender(view('work'));
    const drawer = within(screen.getByRole('dialog'));
    expect(drawer.getByText(/正在检查接入方式/)).toBeInTheDocument();
    expect(drawer.queryByRole('textbox')).toBeNull();
    fireEvent.click(await drawer.findByRole('button', { name: '重新加载' }));
    await drawer.findByText('导入 Google 应用配置文件');
    expect(api.oriaCore.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'work' });
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
  it('opens the authorization page once and survives a transient polling failure', async () => {
    const api = setup({ entries: [entry('tavily', { authType: 'oauth' })] });
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    const getMcpOAuthFlow = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ status: 'approved', flowId: 'web', serverName: 'tavily' });
    Object.assign(api, { openExternalUrl });
    Object.assign(api.oriaCore, { getMcpOAuthFlow });
    api.oriaCore.authMcpServer.mockResolvedValueOnce({
      status: 'authorization_required',
      flowId: 'web',
      serverName: 'tavily',
      authorizationUrl: 'https://auth.example.test/consent',
    } as never);
    render(storefront('zh'));
    act(() => openConnectorInSettings('tavily', null));
    fireEvent.click(await screen.findByRole('button', { name: '连接并授权' }));
    await screen.findByText('已授权。', {}, { timeout: 4000 });
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://auth.example.test/consent');
    expect(getMcpOAuthFlow).toHaveBeenCalledTimes(2);
    expect(getMcpOAuthFlow).toHaveBeenLastCalledWith({ profile: null, flowId: 'web' });
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledTimes(1);
  });
  it('filters by the active catalog path, keeps the local alternative explicit and imports only a draft', async () => {
    const api = setup({
      entries: [
        googleEntry(),
        entry('notion', { authType: 'oauth' }),
        entry('youtube', {
          authType: 'api_key',
          requiredEnv: [{ name: 'YOUTUBE_API_KEY', required: true }],
        }),
      ],
    });
    Object.assign(api.oriaCore, { listEnvVars: async () => ({}) });
    render(storefront('zh'));
    await screen.findByRole('button', { name: '安装 YouTube' });
    const filter = screen.getByRole('combobox', { name: '按接入方式筛选' });
    fireEvent.change(filter, { target: { value: 'browser' } });
    expect(screen.queryByText('Gmail')).toBeNull();
    expect(screen.getByText('Notion')).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'app' } });
    expect(screen.queryByText('Notion')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '安装 Gmail' }));
    const modal = within(screen.getByRole('dialog'));
    const file = await modal.findByLabelText('Google 应用配置文件');
    expect(modal.queryByRole('textbox')).toBeNull();
    expect(modal.queryByText('连接并授权')).toBeNull();
    const choose = async (web: unknown) =>
      act(async () => {
        fireEvent.change(file, {
          target: { files: [{ size: 200, text: async () => JSON.stringify({ web }) }] },
        });
      });
    await choose({ ...app, redirect_uris: ['https://unrelated.test'] });
    expect(modal.getByRole('alert')).toHaveTextContent('回调地址');
    expect(modal.queryByText('连接并授权')).toBeNull();
    await choose({ ...app, token_uri: 'https://ignored.test' });
    fireEvent.change(file, { target: { files: [] } });
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
    fireEvent.click(modal.getByText('连接并授权'));
    await modal.findByText('已授权。');
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: 'gmail',
      env: {
        GOOGLE_WORKSPACE_MCP_CLIENT_ID: app.client_id,
        GOOGLE_WORKSPACE_MCP_CLIENT_SECRET: app.client_secret,
      },
    });
    expect(api.oriaCore.authMcpServer).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: 'gmail',
    });
  });
  it('does not offer HTTP authorization for a local Workspace server with matching catalog entry', async () => {
    setup({
      entries: [googleEntry()],
      servers: [{ ...server('gmail'), transport: 'stdio', url: '' }],
    });
    render(storefront('zh'));
    fireEvent.click((await screen.findAllByRole('button', { name: '管理 Gmail' }))[0]);
    expect(screen.queryByRole('button', { name: '授权' })).toBeNull();
    expect(screen.getByText(/本机 Workspace 工具会/)).toBeInTheDocument();
  });
  it('reuses saved API keys in this profile without showing, requesting or resending the value', async () => {
    const api = setup({
      entries: [
        entry('youtube', {
          authType: 'api_key',
          transport: 'stdio',
          requiredEnv: [{ name: 'YOUTUBE_API_KEY', required: true }],
        }),
      ],
    });
    const listEnvVars = vi.fn(async () => ({
      YOUTUBE_API_KEY: { isSet: true, redactedValue: 'hidden-marker' },
    }));
    Object.assign(api.oriaCore, { listEnvVars });
    render(
      <McpProfileContext.Provider value="personal">{storefront('zh')}</McpProfileContext.Provider>
    );
    fireEvent.click(await screen.findByRole('button', { name: '安装 YouTube' }));
    await screen.findByText(/连接时使用当前伙伴已保存/);
    expect(listEnvVars).toHaveBeenCalledWith({ profile: 'personal' });
    expect(document.querySelector('[role=dialog] input')).toBeNull();
    expect(document.body.textContent).not.toContain('hidden-marker');
    fireEvent.click(screen.getByRole('button', { name: '安装' }));
    await screen.findByRole('button', { name: '管理 YouTube' });
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      profile: 'personal',
      name: 'youtube',
      env: {},
    });
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
  });
  it('never opens the browser for an installation completed after the panel closes', async () => {
    const api = setup({ entries: [entry('linear', { authType: 'oauth' })] });
    let finish!: () => void;
    api.oriaCore.installHubMcpEntry.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, background: false });
        })
    );
    render(storefront('zh'));
    await act(async () => {});
    fireEvent.click(screen.getAllByRole('button', { name: '安装 Linear' })[0]);
    const modal = within(screen.getByRole('dialog'));
    fireEvent.click(modal.getByRole('button', { name: '连接并授权' }));
    fireEvent.click(modal.getByRole('button', { name: '关闭' }));
    await act(async () => finish());
    expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
  });
  it('cancels a stalled browser handoff and permits a retry without a second install', async () => {
    const api = setup({ entries: [entry('tavily', { authType: 'oauth' })] });
    const cancelMcpOAuthFlow = vi.fn(async () => {});
    const openExternalUrl = vi.fn(async () => ({ ok: false }));
    Object.assign(api, { connectors: { cancelMcpOAuthFlow }, openExternalUrl });
    api.oriaCore.authMcpServer.mockResolvedValueOnce({
      status: 'authorization_required',
      flowId: 'flow',
      serverName: 'tavily',
      authorizationUrl: 'https://auth.example.test/consent',
    } as never);
    render(
      <McpProfileContext.Provider value="writer">{storefront('zh')}</McpProfileContext.Provider>
    );
    fireEvent.click(await screen.findByRole('button', { name: '安装 Tavily' }));
    fireEvent.click(screen.getByRole('button', { name: '连接并授权' }));
    await screen.findByText(/配置已保留，授权未完成/);
    expect(cancelMcpOAuthFlow).toHaveBeenCalledExactlyOnceWith({
      profile: 'writer',
      flowId: 'flow',
    });
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole('button', { name: '授权' }));
    await screen.findByText('已授权。');
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledTimes(1);
  });
  it('uses the actual redirect, leaves public IDs visible, and masks secrets', async () => {
    setup({
      entries: [
        entry('asana', {
          authType: 'oauth',
          requiredEnv: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'].map((name) => ({
            name,
            required: true,
          })),
        }),
      ],
    });
    render(storefront('zh'));
    fireEvent.click(await screen.findByRole('button', { name: '安装 Asana' }));
    expect(screen.queryByText('http://localhost:27890/callback')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开自建应用设置' }));
    expect(screen.getByText('http://localhost:27890/callback')).toBeInTheDocument();
    expect(screen.getByLabelText(/Asana 应用客户端 ID/)).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText(/Asana 应用客户端密钥/)).toHaveAttribute('type', 'password');
  });
});

describe('Sign-in priority and explicit access', () => {
  const appEntry = (name: string) =>
    entry(name, {
      authType: 'oauth',
      requiredEnv: (name === 'github'
        ? ['GITHUB_MCP_CLIENT_ID', 'GITHUB_MCP_CLIENT_SECRET']
        : ['X_MCP_CLIENT_ID']
      ).map((name) => ({ name, required: true })),
    });
  it.each(['github', 'x'] as const)(
    'uses publisher sign-in first for %s, and isolates token drafts',
    async (id) => {
      const api = setup({ entries: [{ ...appEntry(id), browserSignIn: id }] });
      render(storefront('zh'));
      await act(async () => openConnectorInSettings(id, null));
      const modal = within(await screen.findByRole('dialog'));
      const title = id === 'github' ? '使用 GitHub 登录' : '使用 X 登录';
      await modal.findByText(title);
      expect(modal.queryByLabelText(/Token）/)).toBeNull();
      expect(modal.queryByText(/使用自建 OAuth 应用/)).toBeNull();
      fireEvent.click(modal.getByText(id === 'github' ? '使用个人访问令牌' : '使用应用令牌'));
      fireEvent.change(modal.getByLabelText(/Token）/), { target: { value: 'discard-draft' } });
      fireEvent.click(modal.getByText('使用网页登录'));
      fireEvent.click(await modal.findByText(title));
      await modal.findByText('已授权。');
      expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
        name: id,
        profile: null,
        env: {},
        browserSignIn: true,
      });
      expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
    }
  );
  it('shows a GitHub code before opening a fixed link, cancels and clears the challenge', async () => {
    const api = setup({ entries: [{ ...appEntry('github'), browserSignIn: 'github' }] });
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    const cancelMcpOAuthFlow = vi.fn(async () => {});
    Object.assign(api, { openExternalUrl, connectors: { cancelMcpOAuthFlow } });
    const pending = {
      status: 'authorization_required',
      flowId: 'flow',
      serverName: 'github',
      authorizationUrl: 'https://github.com/login/device',
      userCode: 'ABCD-1234',
    };
    Object.assign(api.oriaCore, { getMcpOAuthFlow: async () => pending });
    api.oriaCore.authMcpServer.mockResolvedValueOnce(pending);
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('github', null));
    const modal = within(await screen.findByRole('dialog'));
    fireEvent.click(await modal.findByText('使用 GitHub 登录'));
    expect(await modal.findByText('ABCD-1234')).toHaveAttribute('data-sensitive');
    expect(openExternalUrl).not.toHaveBeenCalled();
    fireEvent.click(modal.getByText('复制短码并打开 GitHub'));
    await waitFor(() =>
      expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(pending.authorizationUrl)
    );
    fireEvent.click(modal.getByText('取消授权'));
    await waitFor(() => expect(cancelMcpOAuthFlow).toHaveBeenCalledExactlyOnceWith('flow'));
    await waitFor(() => expect(modal.queryByText('ABCD-1234')).toBeNull());
  });
  it('keeps Feishu personal document access separate from the tenant application', async () => {
    const api = setup({ entries: [entry('feishu', { authType: 'oauth' })] });
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('feishu', null));
    const modal = within(await screen.findByRole('dialog'));
    expect(await modal.findByText(/不会创建机器人/)).toBeVisible();
    expect(modal.queryByLabelText(/飞书应用 ID/)).toBeNull();
    fireEvent.click(modal.getByText(/使用飞书自建应用/));
    fireEvent.change(modal.getByLabelText(/飞书应用 ID/), { target: { value: 'discard-id' } });
    fireEvent.click(modal.getByText('返回飞书个人账号授权'));
    fireEvent.click(await modal.findByText('连接并授权'));
    await modal.findByText('已授权。');
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      name: 'feishu',
      profile: null,
      env: {},
    });
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
  it.each([
    ['github', 'GitHub', 'https://api.githubcopilot.com/mcp/readonly'],
    ['x', 'X (Twitter)', 'https://api.x.com/mcp?read_only=true'],
  ])(
    'offers one masked token before a developer app on %s, and never starts OAuth for a token',
    async (id, name, url) => {
      const api = setup({ entries: [appEntry(id)] });
      const listEnvVars = vi.fn(async () => ({}));
      Object.assign(api.oriaCore, { listEnvVars });
      render(
        <McpProfileContext.Provider value="writer">{storefront('zh')}</McpProfileContext.Provider>
      );
      await act(async () => {});
      fireEvent.click(screen.getAllByRole('button', { name: '安装 ' + name })[0]);
      const modal = within(screen.getByRole('dialog'));
      expect(modal.queryByText(/登记回调/)).toBeNull();
      expect(listEnvVars).not.toHaveBeenCalled();
      const token = modal.getByLabelText(/Token）/);
      expect(token).toHaveAttribute('type', 'password');
      fireEvent.change(token, { target: { value: '  synthetic-only  ' } });
      fireEvent.click(modal.getByText('保存连接'));
      expect(api.oriaCore.addHubMcpServer).toHaveBeenCalledExactlyOnceWith({
        profile: 'writer',
        name: id,
        url,
        auth: 'header',
        bearer_token: 'synthetic-only',
      });
      expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
      expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
      await modal.findByText('测试连接');
    }
  );
  it('prefills only read permissions when opening the GitHub token form', async () => {
    const api = setup({ entries: [appEntry('github')] });
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    Object.assign(api, { openExternalUrl });
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('github', null));
    fireEvent.click(await screen.findByText('在 GitHub 创建 Token'));
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/settings/personal-access-tokens/new?name=Oria&contents=read&issues=read&pull_requests=read'
    );
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
  it('keeps draft tokens, write access and saved developer credentials separate', async () => {
    const api = setup({ entries: [appEntry('github')] });
    Object.assign(api.oriaCore, {
      listEnvVars: async () => ({ GITHUB_MCP_CLIENT_SECRET: { isSet: true } }),
    });
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('github', null));
    const modal = within(screen.getByRole('dialog'));
    expect(modal.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    fireEvent.change(modal.getByLabelText(/Token）/), { target: { value: 'discard-this' } });
    fireEvent.click(modal.getByRole('switch'));
    fireEvent.click(modal.getByText(/使用自建 OAuth 应用/));
    const field = await modal.findByLabelText(/客户端 ID/);
    expect(modal.queryByLabelText(/客户端密钥/)).toBeNull();
    fireEvent.change(field, { target: { value: 'my-public-id' } });
    fireEvent.click(modal.getByText('使用个人访问令牌'));
    expect(modal.getByLabelText(/Token）/)).toHaveValue('');
    expect(modal.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(modal.getByText(/使用自建 OAuth 应用/));
    fireEvent.change(await modal.findByLabelText(/客户端 ID/), {
      target: { value: 'my-public-id' },
    });
    fireEvent.click(modal.getByText('连接并授权'));
    await modal.findByText('已授权。');
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: 'github',
      env: { GITHUB_MCP_CLIENT_ID: 'my-public-id' },
    });
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
  it('only uses the write-capable GitHub endpoint when explicitly requested', async () => {
    const api = setup({ entries: [appEntry('github')] });
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('github', null));
    const modal = within(screen.getByRole('dialog'));
    fireEvent.change(modal.getByLabelText(/Token）/), { target: { value: 'synthetic' } });
    fireEvent.click(modal.getByRole('switch'));
    fireEvent.click(modal.getByText('保存连接'));
    expect(api.oriaCore.addHubMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://api.githubcopilot.com/mcp/' })
    );
    await modal.findByText('测试连接');
  });
  it('ranks real browser sign-in first, then tokens, then developer setup inside a shelf', async () => {
    setup({
      entries: [
        appEntry('github'),
        entry('notion', { authType: 'oauth' }),
        entry('gmail', {
          authType: 'oauth',
          requiredEnv: [{ name: 'GOOGLE_WORKSPACE_MCP_CLIENT_ID', required: true }],
        }),
      ],
    });
    render(storefront('zh'));
    await act(async () => {});
    const ids = Array.from(
      document.querySelectorAll<HTMLElement>('[data-storefront-shelf="2"] [data-connector-card]')
    ).map((row) => row.dataset.connectorCard);
    expect(ids.indexOf('notion')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('notion')).toBeLessThan(ids.indexOf('github'));
    expect(ids.indexOf('github')).toBeLessThan(ids.indexOf('gmail'));
    fireEvent.change(screen.getByRole('combobox', { name: '按接入方式筛选' }), {
      target: { value: 'token' },
    });
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.queryByText('Gmail')).toBeNull();
  });
  it('prefers a ready-to-use browser route as soon as the catalog supplies one', async () => {
    const api = setup({ entries: [entry('github', { authType: 'oauth' })] });
    render(storefront('zh'));
    await act(async () => openConnectorInSettings('github', null));
    const modal = within(screen.getByRole('dialog'));
    expect(modal.queryByLabelText(/Token）/)).toBeNull();
    fireEvent.click(modal.getByText('连接并授权'));
    await modal.findByText('已授权。');
    expect(api.oriaCore.authMcpServer).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      name: 'github',
    });
    expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  });
});

it('shows the simpler Microsoft 365 route for summaries without changing accounts or installing either integration', async () => {
  const api = setup({
    entries: [
      entry('microsoft-365', {
        transport: 'stdio',
        authType: 'api_key',
        requiredEnv: [{ name: 'M365_GRAPH_ACCESS_TOKEN', required: true }],
      }),
    ],
  });
  render(
    <McpProfileContext.Provider value="office">{storefront('zh')}</McpProfileContext.Provider>
  );
  await act(async () => openConnectorInSettings('outlook', 'office'));
  expect(screen.queryByLabelText(/Entra/)).toBeNull();
  fireEvent.click(await screen.findByText('查看 Microsoft 365'));
  expect(await screen.findByLabelText(/Microsoft Graph 邮件与日历访问令牌/)).toBeInTheDocument();
  expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
  expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
  expect(api.oriaCore.authMcpServer).not.toHaveBeenCalled();
});
