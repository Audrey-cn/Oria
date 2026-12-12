import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  McpServerManager,
  type McpConnection,
  type UseMcpConnections,
} from '@/features/mcp-config';

function mockMcp(connections: McpConnection[], error = ''): UseMcpConnections {
  return {
    connections,
    error,
    available: error === '',
    refresh: vi.fn(),
    saveServer: vi.fn(),
    removeServer: vi.fn(),
    toggleConnection: vi.fn(),
    discoverTools: vi.fn(),
    authorizeOAuth: vi.fn(),
    cancelOAuth: vi.fn(),
    clearOAuth: vi.fn(),
  };
}

function connectedStdio(): McpConnection {
  return {
    status: 'connected',
    server: {
      name: 'filesystem',
      status: 'connected',
      config: { type: 'stdio', command: 'npx', args: ['server-filesystem', '~/项目'] },
      tools: [{ name: 'read_file' }, { name: 'write_file' }],
    },
  };
}

function render(mcp: UseMcpConnections, language = 'en') {
  return renderToStaticMarkup(<McpServerManager mcp={mcp} language={language} />);
}

describe('McpServerManager', () => {
  it('shows an empty state with the add-server affordance when nothing is configured', () => {
    const html = render(mockMcp([]));
    expect(html).toContain('No MCP servers configured');
    expect(html).toContain('Add server');
    expect(html).toContain('MCP servers');
  });

  it('localizes the header and empty state in Chinese', () => {
    const html = render(mockMcp([]), 'zh');
    expect(html).toContain('MCP 服务');
    expect(html).toContain('添加服务');
    expect(html).toContain('尚未配置 MCP 服务');
  });

  it('renders a configured server with its command, status, and tools', () => {
    const html = render(mockMcp([connectedStdio()]));
    expect(html).toContain('filesystem');
    // Command label joins command + args.
    expect(html).toContain('npx server-filesystem ~/项目');
    expect(html).toContain('Connected');
    expect(html).toContain('read_file');
    expect(html).toContain('write_file');
    // Empty-state copy must not appear once a server exists.
    expect(html).not.toContain('No MCP servers configured');
  });

  it('renders native marks from the configured package and the remote hostname', () => {
    const local = connectedStdio();
    local.server.name = 'Local browser automation';
    local.server.config = { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'] };
    const remote = connectedStdio();
    remote.server.name = 'Design tools';
    remote.server.config = { type: 'sse', url: 'https://mcp.figma.com/sse' };

    const html = render(mockMcp([local, remote]));
    expect(html).toContain('data-brand-icon="playwright"');
    expect(html).toContain('data-brand-icon="figma"');
    expect(html).not.toContain('lucide-plug');
  });

  it('localizes the connection status in Chinese', () => {
    const html = render(mockMcp([connectedStdio()]), 'zh');
    expect(html).toContain('已连接');
  });

  it('surfaces an error as a desktop-only notice', () => {
    const html = render(mockMcp([], 'MCP is only available in the desktop app.'));
    expect(html).toContain('MCP is only available in the desktop app.');
  });

  it('shows a server connection error while keeping its enabled switch on', () => {
    const connection: McpConnection = {
      status: 'error',
      server: {
        name: 'broken-server',
        status: 'error',
        disabled: false,
        error: 'Authentication token is missing.',
        config: { type: 'streamableHttp', url: 'https://example.test/mcp' },
      },
    };

    const html = render(mockMcp([connection]));

    expect(html).toContain('Authentication token is missing.');
    expect(html).toContain('aria-checked="true"');
  });

  it('renders semantic OAuth status and only safe authorize/cancel/clear actions', () => {
    const connection: McpConnection = {
      status: 'error',
      auth: {
        state: 'awaiting-callback',
        canAuthorize: false,
        canCancel: true,
        canClear: true,
        expiresAt: '2026-07-30T00:05:00.000Z',
      },
      server: {
        name: 'linear',
        status: 'error',
        config: { type: 'streamableHttp', url: 'https://mcp.linear.app/mcp' },
      },
    };
    const html = render(mockMcp([connection]));
    expect(html).toContain('role="status"');
    expect(html).toContain('Waiting for browser authorization');
    expect(html).toContain('Cancel authorization');
    expect(html).toContain('Clear authorization');
    expect(html).not.toContain('credentialRef');
    expect(html).not.toContain('expiresAt');
  });
});
