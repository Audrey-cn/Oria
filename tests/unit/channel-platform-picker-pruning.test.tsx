import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OriaCoreMessagingPlatform } from '@/features/oria-channels/model/types';
import { ChannelPlatformPicker } from '@/features/oria-channels/ui/ChannelPlatformPicker';
import { channelsCopy } from '@/features/oria-channels/ui/copy';

const catalog: OriaCoreMessagingPlatform[] = [
  ['mattermost', 'Mattermost'],
  ['telegram', 'Telegram'],
  ['irc', 'IRC'],
  ['discord', 'Discord'],
  ['slack', 'Slack'],
  ['whatsapp', 'WhatsApp'],
  ['feishu', 'Feishu'],
  ['weixin', 'Weixin / WeChat (Personal)'],
  ['teams_pipeline', 'Teams (Pipeline)'],
].map(([id, name]) => ({
  id,
  name,
  enabled: false,
  configured: false,
  state: null,
  gatewayRunning: false,
  errorMessage: null,
  restartGeneration: null,
  fields: [],
}));

function openPicker(language: 'en' | 'zh' = 'en', platforms = catalog, qrEnabled = false) {
  const copy = channelsCopy[language];
  const onSelect = vi.fn();
  render(
    <ChannelPlatformPicker
      platforms={platforms}
      qrEnabled={qrEnabled}
      selectedPlatformId={null}
      pendingCounts={{}}
      copy={copy}
      onSelect={onSelect}
    />
  );
  const trigger = screen.getByRole('button', { name: copy.stateLabel });
  fireEvent.click(trigger);
  return { onSelect, trigger };
}

function visiblePlatformIds() {
  return screen.queryAllByRole('option').map((option) => option.dataset.channelPlatform);
}

afterEach(cleanup);

describe('channel platform picker', () => {
  it('promotes eligible bot scans, keeps existing bots first and hides unsupported setup', () => {
    const bots = ['dingtalk', 'wecom', 'qqbot', 'wecom_callback'].map((id) => ({
      ...catalog[0],
      id,
      name: id,
      qrAvailable: id !== 'wecom_callback',
      configured: id === 'qqbot',
    }));
    openPicker('zh', [...catalog.filter((p) => p.id === 'discord'), ...bots], true);
    expect(visiblePlatformIds()).toEqual(['qqbot', 'dingtalk', 'wecom', 'discord']);
    expect(screen.getAllByText('扫码')).toHaveLength(2);
  });
  it.each([true, false])(
    'prioritizes real QR actions over tokens and app setup (bridge ready %s)',
    (ready) => {
      const keys = {
        weixin: ['account_id', 'token'],
        whatsapp: [],
        telegram: ['bot_token'],
        discord: ['bot_token'],
        feishu: ['app_id', 'app_secret'],
      };
      openPicker(
        'zh',
        catalog
          .filter(({ id }) => id in keys)
          .map((p) => ({
            ...p,
            qrAvailable: p.id === 'whatsapp' ? ready : undefined,
            fields: keys[p.id as keyof typeof keys].map((key) => ({
              key,
              label: key,
              description: key,
              required: true,
              isSet: false,
              advanced: false,
            })),
          })),
        true
      );
      expect(visiblePlatformIds()).toEqual(
        ready
          ? ['weixin', 'telegram', 'whatsapp', 'discord', 'feishu']
          : ['weixin', 'telegram', 'discord', 'whatsapp', 'feishu']
      );
      expect(screen.getAllByText('扫码')).toHaveLength(ready ? 3 : 2);
    }
  );
  it('lists project and service account setup after ordinary server fields', () => {
    const entries = [
      ['google_chat', 'service_account_json'],
      ['photon', 'project_secret'],
      ['simplex', 'ws_url'],
      ['other', 'access_token'],
    ];
    openPicker(
      'en',
      entries.map(([id, key]) => ({
        ...catalog[0],
        id,
        name: id,
        fields: [
          { key, label: key, description: key, required: true, advanced: false, isSet: false },
        ],
      }))
    );
    fireEvent.click(screen.getByRole('button', { name: 'More advanced channels' }));
    expect(visiblePlatformIds()).toEqual(['other', 'simplex', 'google_chat', 'photon']);
  });

  it('keeps configured channels ahead of tokens, multi-field setup and app registration', () => {
    const fields = {
      weixin: ['account_id', 'token'],
      feishu: ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'],
      telegram: ['bot_token'],
      discord: ['bot_token'],
    };
    openPicker(
      'zh',
      catalog
        .filter((p) => p.id in fields)
        .map((p) => ({
          ...p,
          configured: p.id === 'discord',
          fields: fields[p.id as keyof typeof fields].map((key) => ({
            key,
            label: key,
            description: key,
            required: true,
            advanced: false,
            isSet: p.id === 'discord',
          })),
        }))
    );
    expect(visiblePlatformIds()).toEqual(['discord', 'telegram', 'weixin', 'feishu']);
  });

  it.each(['weixin', 'wechat'])('spotlights six channels when the catalog uses %s', (wechatId) => {
    openPicker(
      'en',
      catalog.map((platform) =>
        platform.id === 'weixin' ? { ...platform, id: wechatId } : platform
      )
    );

    expect(visiblePlatformIds()).toEqual([
      wechatId,
      'feishu',
      'telegram',
      'slack',
      'discord',
      'whatsapp',
    ]);
    const disclosure = screen.getByRole('button', { name: 'More advanced channels' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes the advanced group and resets it when the picker reopens', () => {
    const { trigger } = openPicker('zh');
    const disclosure = screen.getByRole('button', { name: '更多高级渠道' });
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(visiblePlatformIds().slice(6)).toEqual(['mattermost', 'irc', 'teams_pipeline']);

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(visiblePlatformIds()).toHaveLength(6);

    fireEvent.click(disclosure);
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(visiblePlatformIds()).toHaveLength(6);
  });

  it('opens for advanced name and ID matches and selects a matching channel', () => {
    const { onSelect } = openPicker();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: ' TELE ' } });
    expect(visiblePlatformIds()).toEqual(['telegram']);
    expect(screen.queryByRole('button', { name: 'More advanced channels' })).toBeNull();

    fireEvent.change(search, { target: { value: 'matter' } });
    expect(visiblePlatformIds()).toEqual(['mattermost']);
    expect(
      screen.getByRole('button', { name: 'More advanced channels' }).getAttribute('aria-expanded')
    ).toBe('true');

    fireEvent.change(search, { target: { value: '' } });
    expect(visiblePlatformIds()).toHaveLength(6);

    fireEvent.change(search, { target: { value: 'teams_pipeline' } });
    expect(visiblePlatformIds()).toEqual(['teams_pipeline']);
    fireEvent.click(screen.getByRole('option', { name: 'Teams (Pipeline)' }));
    expect(onSelect).toHaveBeenCalledWith('teams_pipeline');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});
