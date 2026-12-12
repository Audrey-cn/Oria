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
    async ({ id, name, template }) => {
      const api = setup();
      render(storefront());
      const card = within(document.querySelector<HTMLElement>(`[data-connector-card="${id}"]`)!);
      fireEvent.click(card.getByRole('button', { name: `Install ${name}` }));
      const values = Object.fromEntries(
        template!.requiredEnv.map(({ name }) => [name, `test-${name}`])
      );
      if (template!.requiredEnv.length) {
        const drawer = within(screen.getByRole('dialog', { name }));
        fireEvent.click(drawer.getByRole('button', { name: 'Install' }));
        expect(api.oriaCore.addHubMcpServer).not.toHaveBeenCalled();
        expect(drawer.getByText('Fill in all required fields.')).toBeInTheDocument();
        for (const { name, label, secret } of template!.requiredEnv) {
          const field = drawer.getByLabelText(label.en, { exact: false });
          expect(field).toHaveAttribute('type', secret ? 'password' : 'text');
          fireEvent.change(field, { target: { value: values[name] } });
        }
        fireEvent.click(drawer.getByRole('button', { name: 'Install' }));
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
    fireEvent.click(drawer.getByRole('button', { name: 'Install' }));
    expect(api.oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    fireEvent.change(drawer.getByLabelText(/Drive token/), { target: { value: 'test-value' } });
    fireEvent.click(drawer.getByRole('button', { name: 'Install' }));
    const request = { profile: null, name: 'google-drive-mcp' };
    expect(api.oriaCore.installHubMcpEntry).toHaveBeenCalledWith({
      ...request,
      env: { DRIVE_TOKEN: 'test-value' },
    });
    fireEvent.click(await drawer.findByRole('button', { name: 'Disable' }));
    expect(api.oriaCore.setMcpServerEnabled).toHaveBeenCalledWith({ ...request, enabled: false });
    await drawer.findByRole('button', { name: 'Enable' });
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
