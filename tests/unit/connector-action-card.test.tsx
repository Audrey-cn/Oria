import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectorActionCard,
  parseConnectorActionJson,
} from '../../src/shared/ui/ConnectorActionCard';
import { BotMarkdown } from '../../src/modules/bot-shell/components/BotMarkdown';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { CAPABILITIES_CHANGED_EVENT } from '../../src/shared/lib/capabilityLifecycle';
import { ConnectorBrowserContext } from '../../src/shared/lib/connectorBrowser';
import { ActivityProfileContext } from '../../src/shared/ui/OriaThinkingMascot';
import {
  consumePendingConnectorInspect,
  INSPECT_CONNECTOR_EVENT,
  openConnectorInSettings,
  subscribeConnectorInspect,
} from '../../src/shared/lib/connectorNavigation';

afterEach(() => {
  cleanup();
  consumePendingConnectorInspect();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ConnectorActionCard and Extension Center deep-link', () => {
  it('validates fenced connector action JSON strictly', () => {
    expect(parseConnectorActionJson('{"connectorId":"gmail","action":"connect"}')).toEqual({
      connectorId: 'gmail',
      action: 'connect',
    });
    expect(parseConnectorActionJson('{"connectorId":"gmail","extra":1}')).toBeNull();
    expect(parseConnectorActionJson('{"connectorId":"gmail","profile":"other"}')).toBeNull();
    expect(parseConnectorActionJson('{"connectorId":""}')).toBeNull();
    expect(
      parseConnectorActionJson('{"connectorId":"github","url":"https://example.test"}')
    ).toBeNull();
  });

  it.each([
    ['github-mcp', 'github', 'github.com'],
    ['dingtalk', 'dingtalk', 'im.dingtalk.com'],
    ['telegram-mcp', 'telegram', 'web.telegram.org'],
  ])('opens only the canonical website ID from a %s chat card', async (connectorId, id, host) => {
    const open = vi.fn().mockResolvedValue(undefined);
    const openExternalUrl = vi.fn();
    const oriaCore = {
      getHubMcpCatalog: async () => ({
        entries: [
          { name: 'github', transport: 'http', authType: 'oauth', requiredEnv: [] },
          {
            name: 'dingtalk',
            transport: 'stdio',
            authType: 'api_key',
            requiredEnv: [{ name: 'DINGTALK_USER_ACCESS_TOKEN' }],
          },
        ],
        servers: [],
      }),
      installHubMcpEntry: vi.fn(),
      addHubMcpServer: vi.fn(),
      authMcpServer: vi.fn(),
    };
    vi.stubGlobal('electronAPI', { oriaCore, openExternalUrl });
    const events = vi.spyOn(window, 'dispatchEvent');
    render(
      <ConnectorBrowserContext.Provider value={{ open }}>
        <MarkdownRenderer
          content={['```oria-connector-action', JSON.stringify({ connectorId }), '```'].join('\n')}
          language="en"
        />
      </ConnectorBrowserContext.Provider>
    );
    const website = await screen.findByRole('button', {
      name: `Open in built-in browser · ${host}`,
    });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(website);
    await waitFor(() => expect(website).toBeEnabled());
    expect(open).toHaveBeenCalledExactlyOnceWith(id);
    expect(events).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'oria:open-settings' })
    );
    expect(consumePendingConnectorInspect()).toBeNull();
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(oriaCore.installHubMcpEntry).not.toHaveBeenCalled();
    expect(oriaCore.addHubMcpServer).not.toHaveBeenCalled();
    expect(oriaCore.authMcpServer).not.toHaveBeenCalled();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
  });

  it('keeps failed page navigation separate from authorization and hides stale routes on catalog failure', async () => {
    const getHubMcpCatalog = vi
      .fn()
      .mockResolvedValueOnce({ entries: [{ name: 'notion' }], servers: [] })
      .mockRejectedValueOnce(new Error('catalog offline'));
    const openExternalUrl = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog }, openExternalUrl });
    const open = vi.fn().mockRejectedValue(new Error('private details'));
    render(
      <ConnectorBrowserContext.Provider value={{ open }}>
        <ConnectorActionCard action={{ connectorId: 'notion' }} />
      </ConnectorBrowserContext.Provider>
    );
    fireEvent.click(await screen.findByRole('button', { name: /在内置浏览器打开/ }));
    expect(await screen.findByText(/网页未打开/)).toBeInTheDocument();
    expect(screen.queryByText(/private details/)).toBeNull();
    expect(open).toHaveBeenCalledExactlyOnceWith('notion');
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(consumePendingConnectorInspect()).toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
    });
    expect(screen.getByText('状态待确认')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /在内置浏览器打开/ })).toBeNull();
  });

  it('offers no guessed website for Tavily or a custom server named after a template', async () => {
    const getHubMcpCatalog = async () => ({
      entries: [{ name: 'tavily', url: 'https://example.test/' }],
      servers: [
        { name: 'telegram', enabled: true, transport: 'http', url: 'https://example.test/' },
      ],
    });
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog } });
    render(
      <ConnectorBrowserContext.Provider value={{ open: vi.fn() }}>
        <ConnectorActionCard action={{ connectorId: 'tavily' }} />
        <ConnectorActionCard action={{ connectorId: 'telegram' }} />
      </ConnectorBrowserContext.Provider>
    );
    await screen.findByText('未连接');
    await screen.findByText('已安装 · 待验证');
    expect(screen.queryByRole('button', { name: /在内置浏览器打开/ })).toBeNull();
  });

  it('reconciles live MCP catalog status and deep-links to Gmail configuration on click', async () => {
    let installed = false;
    const getHubMcpCatalog = vi.fn(async () => ({
      servers: installed ? [{ name: 'gmail-mcp', enabled: true, transport: 'stdio' }] : [],
      entries: [
        {
          name: 'gmail',
          installed,
          transport: 'http',
          authType: 'oauth',
          requiredEnv: [{ name: 'GOOGLE_WORKSPACE_MCP_CLIENT_ID' }],
        },
      ],
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: { getHubMcpCatalog },
    });

    const openSettingsListener = vi.fn();
    const inspectListener = vi.fn();
    window.addEventListener('oria:open-settings', openSettingsListener);
    window.addEventListener(INSPECT_CONNECTOR_EVENT, inspectListener);

    try {
      render(
        <ConnectorActionCard
          language="zh"
          profile="default"
          action={{ connectorId: 'gmail', name: 'Gmail', action: 'connect' }}
        />
      );
      await waitFor(() => expect(getHubMcpCatalog).toHaveBeenCalledWith({ profile: 'default' }));
      expect(screen.getByText('Gmail')).toBeTruthy();
      expect(screen.getByText('未连接')).toBeTruthy();
      expect(screen.getByText(/自建应用/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /在内置浏览器打开/ })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '前往配置' }));
      expect(openSettingsListener).toHaveBeenCalledTimes(1);
      expect(
        (
          openSettingsListener.mock.calls[0]?.[0] as CustomEvent<{
            view?: string;
            connectorId?: string;
          }>
        ).detail
      ).toEqual({ view: 'mcp', connectorId: 'gmail', profile: null });
      expect(inspectListener).toHaveBeenCalledTimes(1);

      // The local installation takes precedence over the catalog's direct OAuth route.
      installed = true;
      await act(async () => {
        window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
      });
      expect(await screen.findByText('已安装 · 待验证')).toBeTruthy();
      expect(screen.getByText(/本机 Workspace/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '前往验证' })).toBeTruthy();
      expect(screen.queryByText(/已连接能力|网页授权/)).toBeNull();
    } finally {
      window.removeEventListener('oria:open-settings', openSettingsListener);
      window.removeEventListener(INSPECT_CONNECTOR_EVENT, inspectListener);
    }
  });

  it('leaves a pending inspection for the matching profile while the previous drawer is mounted', () => {
    const inspect = vi.fn();
    const unsubscribe = subscribeConnectorInspect(inspect, 'work');
    try {
      openConnectorInSettings('gmail', 'scout');
      expect(inspect).not.toHaveBeenCalled();
      expect(consumePendingConnectorInspect('work')).toBeNull();
      expect(consumePendingConnectorInspect('scout')).toBe('gmail');
      openConnectorInSettings('notion', null);
      expect(inspect).not.toHaveBeenCalled();
      expect(consumePendingConnectorInspect('default')).toBe('notion');
      openConnectorInSettings('github', 'work');
      expect(inspect).toHaveBeenCalledExactlyOnceWith('github');
      expect(consumePendingConnectorInspect('work')).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('does not infer OAuth approval or loaded tools from enabled servers or tool selections', async () => {
    const entry = {
      name: 'gmail',
      installed: true,
      enabled: true,
      transport: 'http',
      authType: 'oauth',
    };
    const server = {
      name: 'gmail',
      enabled: true,
      transport: 'http',
      auth: 'oauth',
      tools: ['get_message'],
    };
    const getHubMcpCatalog = vi
      .fn()
      .mockResolvedValueOnce({ entries: [entry], servers: [server] })
      .mockResolvedValueOnce({ entries: [entry], servers: [] })
      .mockResolvedValueOnce({ entries: [entry], servers: [{ ...server, enabled: false }] });
    const authMcpServer = vi.fn();
    const testMcpServer = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog, authMcpServer, testMcpServer } });
    const { container } = render(<ConnectorActionCard action={{ connectorId: 'gmail' }} />);
    expect(await screen.findByText('已安装 · 授权待确认')).toBeInTheDocument();
    expect(container.querySelector('[data-confirmed]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看授权' }));
    expect(consumePendingConnectorInspect()).toBe('gmail');
    await act(async () => {
      window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
    });
    expect(screen.getByText('已安装 · 授权待确认')).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
    });
    expect(screen.getByText('已停用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '前往启用' })).toBeInTheDocument();
    expect(authMcpServer).not.toHaveBeenCalled();
    expect(testMcpServer).not.toHaveBeenCalled();
  });

  it('shows the preferred first-time route on the card and follows an available browser client', async () => {
    let clientReady = false;
    const getHubMcpCatalog = vi.fn(async () => ({
      entries: [
        {
          name: 'github',
          installed: false,
          transport: 'http',
          authType: 'oauth',
          requiredEnv: clientReady ? [] : [{ name: 'GITHUB_MCP_CLIENT_ID' }],
        },
      ],
      servers: [],
    }));
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog } });
    render(<ConnectorActionCard action={{ connectorId: 'github' }} language="zh" />);
    expect(await screen.findByText(/访问令牌/)).toBeInTheDocument();
    clientReady = true;
    await act(async () => {
      window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
    });
    expect(await screen.findByText(/网页授权/)).toBeInTheDocument();
  });

  it('keeps GitHub token installs on their own route and recovers after a failed refresh', async () => {
    const getHubMcpCatalog = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [{ name: 'github', transport: 'http', authType: 'oauth', installed: true }],
        servers: [{ name: 'github', transport: 'http', auth: 'header', enabled: true }],
      })
      .mockRejectedValueOnce(new Error('private details'))
      .mockResolvedValueOnce({ entries: [], servers: [] });
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog } });
    render(<ConnectorActionCard action={{ connectorId: 'github' }} language="en" />);
    expect(await screen.findByText(/uses a token/)).toBeInTheDocument();
    expect(screen.queryByText(/authorize/i)).toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
    });
    expect(screen.getByText('Status unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/private details|uses a token/)).toBeNull();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('oria-core:invalidated', { detail: ['config'] }));
      window.dispatchEvent(new CustomEvent('oria-core:invalidated', { detail: ['mcp'] }));
    });
    expect(getHubMcpCatalog).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Not connected')).toBeInTheDocument();
  });

  it('uses the Workbench conversation profile and ignores late replies after refresh and profile changes', async () => {
    let resolveOld!: (value: unknown) => void;
    let resolvePrevious!: (value: unknown) => void;
    const getHubMcpCatalog = vi
      .fn()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve;
        })
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePrevious = resolve;
        })
      )
      .mockResolvedValueOnce({
        entries: [],
        servers: [{ name: 'asana', transport: 'http', auth: 'oauth', enabled: true }],
      });
    vi.stubGlobal('electronAPI', { oriaCore: { getHubMcpCatalog } });
    const scoped = (profile: string) => (
      <ActivityProfileContext.Provider value={profile}>
        <MarkdownRenderer
          content={'```oria-connector-action\n{"connectorId":"asana"}\n```'}
          language="zh"
        />
      </ActivityProfileContext.Provider>
    );
    const view = render(scoped('work'));
    expect(getHubMcpCatalog).toHaveBeenCalledWith({ profile: 'work' });
    view.rerender(scoped('scout'));
    expect(getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'scout' });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['mcp'] }));
    });
    expect(await screen.findByText('已安装 · 授权待确认')).toBeInTheDocument();
    await act(async () => {
      resolvePrevious({ entries: [], servers: [] });
      resolveOld({ entries: [], servers: [{ name: 'asana', enabled: false }] });
    });
    fireEvent.click(screen.getByRole('button', { name: '查看授权' }));
    expect(consumePendingConnectorInspect('work')).toBeNull();
    expect(consumePendingConnectorInspect('scout')).toBe('asana');
  });

  it('renders oria-connector-action cards in both Workbench MarkdownRenderer and BotMarkdown', () => {
    const markdown = [
      '你可以在扩展中心一键配置 Gmail：',
      '',
      '```oria-connector-action',
      '{"connectorId":"gmail","name":"Gmail","action":"connect"}',
      '```',
    ].join('\n');

    const botView = render(<BotMarkdown text={markdown} language="zh" profile={null} />);
    expect(
      botView.container.querySelector(
        '[data-interactive-card="connector-action"][data-connector-id="gmail"]'
      )
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: '前往配置' })).toBeTruthy();
    botView.unmount();

    const wbView = render(<MarkdownRenderer content={markdown} language="zh" />);
    expect(
      wbView.container.querySelector(
        '[data-interactive-card="connector-action"][data-connector-id="gmail"]'
      )
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: '前往配置' })).toBeTruthy();
  });
});
