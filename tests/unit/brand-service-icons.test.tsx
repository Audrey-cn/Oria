import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpSourcePanel, parseMcpSourceCommand } from '@/features/mcp-config';
import type { BuiltinPluginInfo } from '@/features/plugin-management';
import type { OriaCoreMessagingPlatform } from '@/features/oria-channels/model/types';
import { ChannelPlatformList } from '@/features/oria-channels/ui/ChannelPlatformList';
import { ChannelPlatformPicker } from '@/features/oria-channels/ui/ChannelPlatformPicker';
import { channelsCopy } from '@/features/oria-channels/ui/copy';
import { PluginLogo } from '@/widgets/codex-shell/ui/plugins/plugin-layout';
import {
  buildBuiltinPluginCard,
  buildPluginIcon,
} from '@/widgets/codex-shell/ui/plugins/presenters/plugin-card-presenters';
import { CONNECTOR_STOREFRONT } from '@/widgets/settings-shell/model/connectorStorefrontCatalog';
import * as storefrontIcons from '@/widgets/settings-shell/ui/ConnectorBrandIcons';

const { ConnectorBrandIcon } = storefrontIcons;

function expectBrandMark(container: ParentNode, brand: string) {
  const svg = container.querySelector('svg[data-brand-icon]');
  expect(svg?.getAttribute('data-brand-icon')).toBe(brand);
  expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
  expect(svg?.querySelector('path, circle, rect, polygon')).toBeTruthy();
  expect(svg?.querySelector('text')).toBeNull();
}

function markupRoot(html: string) {
  return new DOMParser().parseFromString(html, 'text/html').body;
}

const channelBrands = [
  ['weixin', 'WeChat', 'weixin'],
  ['wechat', '微信', 'weixin'],
  ['wecom', 'WeChat Work', 'wecom'],
  ['dingtalk', 'DingTalk', 'dingtalk'],
  ['discord', 'Discord', 'discord'],
  ['whatsapp', 'WhatsApp', 'whatsapp'],
  ['email', 'Email', 'email'],
  ['mail', 'Mail', 'email'],
  ['signal', 'Signal', 'signal'],
  ['qqbot', 'QQ Bot', 'qqbot'],
  ['matrix', 'Matrix', 'matrix'],
  ['teams', 'Microsoft Teams', 'teams'],
  ['feishu', '飞书 / Feishu', 'feishu'],
  ['lark', 'Lark', 'feishu'],
  ['telegram', 'Telegram', 'telegram'],
  ['slack', 'Slack', 'slack'],
] as const;

const providerBrands = [
  ['openai', 'OpenAI', 'ChatGPT', 'OpenAI Codex', 'openai-api'],
  ['anthropic', 'Anthropic', 'Claude', 'Anthropic (Claude)'],
  ['gemini', 'google', 'Google Gemini'],
  ['deepseek', 'DeepSeek', 'deep-seek'],
  ['mimo', 'xiaomi', 'Xiaomi MiMo', '小米 MiMo'],
  ['qwen', 'dashscope', 'alibaba', 'Alibaba (Qwen)', 'Alibaba Cloud DashScope (China)'],
  ['ollama', 'Ollama (OpenAI mode)'],
  ['openrouter', 'Open Router'],
  ['moonshot', 'kimi', 'Moonshot (Kimi)', 'moonshot-cn'],
  ['zhipu', 'glm', 'Zhipu (GLM)', 'Z.AI (GLM)'],
  ['groq', 'Groq'],
  ['xai', 'grok', 'xAI (Grok)'],
  ['mistral', 'Mistral AI'],
  ['volcengine', 'doubao', 'Volcengine (Doubao)'],
] as const;

afterEach(cleanup);

describe('shared service brand marks', () => {
  it('renders an SVG for each storefront icon key and resolves its display name', () => {
    expect(CONNECTOR_STOREFRONT).toHaveLength(28);
    for (const item of CONNECTOR_STOREFRONT) {
      const brand = item.id === 'chrome-devtools' ? 'chrome' : item.iconKey;
      expectBrandMark(
        markupRoot(renderToStaticMarkup(<ConnectorBrandIcon id={item.iconKey} />)),
        brand
      );
      expect(storefrontIcons.resolveBrandIconKey(item.name)).toBe(brand);
    }
  });

  it.each(providerBrands)('resolves %s and its alternate provider names', (brand, ...aliases) => {
    for (const alias of [brand, ...aliases]) {
      expect(storefrontIcons.resolveBrandIconKey(alias)).toBe(brand);
      expectBrandMark(markupRoot(renderToStaticMarkup(<ConnectorBrandIcon id={alias} />)), brand);
    }
  });

  it('leaves unknown names and compatible endpoints eligible for a contextual fallback', () => {
    for (const unknown of ['', 'OpenAI-compatible', 'private-github-mirror', 'constructor']) {
      expect(storefrontIcons.resolveBrandIconKey(unknown)).toBeUndefined();
      expect(
        renderToStaticMarkup(<ConnectorBrandIcon id={unknown} fallback={<span>Fallback</span>} />)
      ).toBe('<span>Fallback</span>');
    }
  });
});

describe('plugin brand marks', () => {
  it.each([
    ['cua-driver', 'CUA Driver'],
    ['playwright-browser', 'Playwright Browser'],
    ['superpowers', 'Superpowers'],
    ['visualize', 'Visualize'],
    ['chrome', 'Chrome'],
    ['browser', 'Browser'],
    ['excalidraw', 'Excalidraw'],
    ['github-code-review', 'GitHub Code Review'],
    ['skills-collection', 'Skills Collection'],
  ])('renders the %s built-in plugin mark', (id, name) => {
    const plugin: BuiltinPluginInfo = {
      id,
      name,
      description: '',
      kind: 'local-bundle',
      enabled: true,
      status: 'available',
      installed: true,
      installable: false,
      canUninstall: false,
      installationSource: 'bundled',
      canUpdate: false,
    };
    const { icon } = buildBuiltinPluginCard(plugin);
    const { container } = render(<PluginLogo icon={icon} />);
    expectBrandMark(container, id);
    expect(container.textContent).toBe('');
  });

  it.each([
    ['connector-slack', 'Slack', 'slack'],
    ['connector-notion', 'Notion', 'notion'],
    ['playwright-browser', 'Playwright Browser', 'playwright-browser'],
    ['github-code-review', 'GitHub Code Review', 'github-code-review'],
  ])('renders a marketplace mark for %s', (id, name, brand) => {
    const icon = buildPluginIcon({ id, name, sourceKind: 'marketplace' });
    const { container } = render(<PluginLogo icon={icon} />);
    expectBrandMark(container, brand);
  });
});

describe('channel brand marks', () => {
  const platforms: OriaCoreMessagingPlatform[] = [
    ...channelBrands.map(([id, name]) => ({ id, name })),
    { id: 'custom-channel', name: 'Custom Channel' },
    { id: 'integration-17', name: 'Google Chat' },
  ].map((identity) => ({
    ...identity,
    enabled: true,
    configured: true,
    state: 'connected',
    gatewayRunning: true,
    errorMessage: null,
    restartGeneration: null,
    fields: [],
  }));
  const props = {
    platforms,
    selectedPlatformId: 'weixin',
    pendingCounts: {},
    copy: channelsCopy.en,
    onSelect: vi.fn(),
  };

  function expectChannelOptions(container: HTMLElement) {
    for (const [id, , brand] of channelBrands) {
      const option = container.querySelector(`[role="option"][data-channel-platform="${id}"]`);
      expect(option).toBeTruthy();
      expectBrandMark(option!, brand);
      expect(option?.querySelector('svg')?.getAttribute('width')).toBe('18');
    }
    const fallback = within(container).getByRole('option', { name: 'Custom Channel' });
    expect(fallback.querySelector('svg')).toBeTruthy();
    expect(fallback.querySelector('svg[data-brand-icon]')).toBeNull();
    expectBrandMark(within(container).getByRole('option', { name: 'Google Chat' }), 'google-chat');
  }

  it('shows brands beside channel names in the list', () => {
    const { container } = render(<ChannelPlatformList {...props} />);
    expectChannelOptions(container);
  });

  it('shows brands on the picker trigger and its options', () => {
    const { container } = render(<ChannelPlatformPicker {...props} />);
    const trigger = screen.getByRole('button', { name: 'WeChat' });
    expectBrandMark(trigger, 'weixin');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: channelsCopy.en.advancedChannels }));
    expectChannelOptions(container);
  });
});

describe('MCP source brand marks', () => {
  const templateBrands = ['github', 'linear', 'notion', 'browser', 'filesystem'];

  function renderPanel(command: string) {
    return markupRoot(
      renderToStaticMarkup(
        <McpSourcePanel
          isOpen
          result={parseMcpSourceCommand(command)}
          language="en"
          onClose={vi.fn()}
        />
      )
    );
  }

  it.each(templateBrands)('shows the %s mark in template details', (id) => {
    expectBrandMark(renderPanel(`/source ${id}`), id);
  });

  it('shows marks for all branded template choices', () => {
    const picker = renderPanel('/source');
    expect(
      Array.from(picker.querySelectorAll('svg[data-brand-icon]'), (svg) =>
        svg.getAttribute('data-brand-icon')
      ).sort()
    ).toEqual([...templateBrands].sort());
  });
});
