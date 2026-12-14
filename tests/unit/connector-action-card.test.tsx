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
import {
  consumePendingConnectorInspect,
  INSPECT_CONNECTOR_EVENT,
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
    expect(parseConnectorActionJson('{"connectorId":""}')).toBeNull();
  });

  it('reconciles live MCP catalog status and deep-links to Gmail configuration on click', async () => {
    let installed = false;
    const getHubMcpCatalog = vi.fn(async () => ({
      servers: installed ? [{ name: 'gmail-mcp', enabled: true, transport: 'stdio' }] : [],
      entries: [{ name: 'gmail-mcp', installed }],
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

      fireEvent.click(screen.getByRole('button', { name: '前往配置' }));
      expect(openSettingsListener).toHaveBeenCalledTimes(1);
      expect(
        (
          openSettingsListener.mock.calls[0]?.[0] as CustomEvent<{
            view?: string;
            connectorId?: string;
          }>
        ).detail
      ).toEqual({ view: 'mcp', connectorId: 'gmail' });
      expect(inspectListener).toHaveBeenCalledTimes(1);

      // Simulate user connecting Gmail in Extension Center -> card live-reconciles to connected receipt
      installed = true;
      await act(async () => {
        window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
      });
      expect(await screen.findByText('已连接能力')).toBeTruthy();
      expect(screen.getByRole('button', { name: /管理设置/ })).toBeTruthy();
    } finally {
      window.removeEventListener('oria:open-settings', openSettingsListener);
      window.removeEventListener(INSPECT_CONNECTOR_EVENT, inspectListener);
    }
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
