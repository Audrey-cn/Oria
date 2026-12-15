import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  OriaCoreChannelsSettingsSection,
  type OriaCoreMessagingPlatform,
  type OriaCoreMessagingUpdateInput,
} from '@/features/oria-channels';

function platform(id: string, name: string, key: string): OriaCoreMessagingPlatform {
  return {
    id,
    name,
    enabled: false,
    configured: false,
    state: null,
    gatewayRunning: false,
    errorMessage: null,
    restartGeneration: null,
    fields: [
      {
        key,
        label: name + ' credential',
        description: '',
        required: true,
        advanced: false,
        isSet: false,
      },
    ],
  };
}

function renderChannels(platforms: OriaCoreMessagingPlatform[], language: 'en' | 'zh' = 'en') {
  const openExternalUrl = vi.fn(async (_url: string) => ({ ok: true }));
  const updateMessagingPlatform = vi.fn(async (input: OriaCoreMessagingUpdateInput) => ({
    ok: true,
    profile: input.profile,
    platformId: input.platformId,
    generation: '1',
  }));
  vi.stubGlobal('electronAPI', {
    openExternalUrl,
    oriaCore: {
      listMessagingPlatforms: async ({ profile }: { profile: string | null }) => ({
        profile,
        pendingPairingCount: 0,
        platforms,
      }),
      listMessagingPairings: async ({ profile }: { profile: string | null }) => ({
        profile,
        pending: [],
        approved: [],
      }),
      updateMessagingPlatform,
    },
  });
  const { rerender } = render(<OriaCoreChannelsSettingsSection language={language} />);
  return { openExternalUrl, updateMessagingPlatform, rerender };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('message channel credentials', () => {
  it('saves the new channel’s input after a switch and wipes the old draft', async () => {
    const { updateMessagingPlatform } = renderChannels([
      platform('feishu', 'Feishu', 'app_secret'),
      platform('telegram', 'Telegram', 'bot_token'),
    ]);
    const first = await screen.findByLabelText('Feishu credential');
    fireEvent.change(first, { target: { value: 'discarded-fixture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Feishu' }));
    fireEvent.click(screen.getByRole('option', { name: 'Telegram' }));
    expect(first).toHaveValue('');
    expect(updateMessagingPlatform).not.toHaveBeenCalled();
    const second = screen.getByLabelText('Telegram credential');
    fireEvent.change(second, { target: { value: 'telegram-fixture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));
    await screen.findByText('Channel updated.');
    expect(updateMessagingPlatform).toHaveBeenCalledWith({
      profile: null,
      platformId: 'telegram',
      enabled: null,
      fields: { bot_token: 'telegram-fixture' },
      clearFields: [],
    });
    expect(second).toHaveValue('');
  });

  it('keeps saved tokens untouched and never carries a same-key draft to another channel', async () => {
    const telegram = platform('telegram', 'Telegram', 'bot_token');
    const discord = platform('discord', 'Discord', 'bot_token');
    discord.fields[0].isSet = true;
    const { updateMessagingPlatform } = renderChannels([telegram, discord]);
    const first = await screen.findByLabelText('Telegram credential');
    fireEvent.change(first, { target: { value: 'old-draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Telegram' }));
    fireEvent.click(screen.getByRole('option', { name: 'Discord' }));
    expect(first).toHaveValue('');
    expect(screen.getByLabelText('Discord credential')).toHaveValue('');
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));
    await screen.findByText('Channel updated.');
    expect(updateMessagingPlatform).toHaveBeenCalledWith(
      expect.objectContaining({ platformId: 'discord', fields: {}, clearFields: [] })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discord' }));
    fireEvent.click(screen.getByRole('option', { name: 'Telegram' }));
    expect(screen.queryByText('Channel updated.')).toBeNull();
    expect(screen.getByLabelText('Telegram credential')).toHaveValue('');
  });

  it('clears the old profile’s draft and submits only to the restored profile', async () => {
    const { rerender, updateMessagingPlatform } = renderChannels([
      platform('telegram', 'Telegram', 'bot_token'),
    ]);
    await screen.findByLabelText('Telegram credential');
    rerender(<OriaCoreChannelsSettingsSection language="en" defaultProfile="work" />);
    const work = await screen.findByLabelText('Telegram credential');
    fireEvent.change(work, { target: { value: 'work-fixture' } });
    rerender(<OriaCoreChannelsSettingsSection language="en" defaultProfile={null} />);
    const restored = await screen.findByLabelText('Telegram credential');
    expect(work).toHaveValue('');
    expect(restored).toHaveValue('');
    fireEvent.change(restored, { target: { value: 'restored-fixture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));
    await screen.findByText('Channel updated.');
    expect(updateMessagingPlatform).toHaveBeenCalledTimes(1);
    expect(updateMessagingPlatform).toHaveBeenCalledWith(
      expect.objectContaining({ profile: null, fields: { bot_token: 'restored-fixture' } })
    );
  });

  it('keeps both WeCom bot credentials visible when the catalog only requires the ID', async () => {
    const wecom = platform('wecom', 'WeCom', 'bot_id');
    wecom.fields.push({ ...wecom.fields[0], key: 'secret', required: false, advanced: true });
    renderChannels([wecom], 'zh');
    const required = await screen.findByRole('region', { name: '必填' });
    expect(within(required).getByLabelText('机器人 ID')).toBeVisible();
    expect(within(required).getByLabelText('企业微信 Secret')).toBeVisible();
  });

  it.each([
    ['telegram', 'bot_token', 'https://t.me/BotFather', 'Get a bot token'],
    [
      'discord',
      'DISCORD_BOT_TOKEN',
      'https://discord.com/developers/applications',
      'Get a bot token',
    ],
    ['slack', 'app_token', 'https://api.slack.com/apps', 'Open Slack apps'],
  ])(
    'opens the bundled %s token page only on request and leaves the draft alone',
    async (id, key, url, label) => {
      const channel = platform(id, id, key);
      channel.fields[0].description = 'https://untrusted.invalid/';
      const { openExternalUrl, updateMessagingPlatform } = renderChannels([channel]);
      const link = await screen.findByRole('link', { name: label });
      const input = screen.getByLabelText(id + ' credential');
      fireEvent.change(input, { target: { value: 'dummy-draft' } });
      expect(openExternalUrl).not.toHaveBeenCalled();
      expect(link).toHaveAttribute('href', url);
      fireEvent.click(link);
      await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(url));
      expect(updateMessagingPlatform).not.toHaveBeenCalled();
      expect(input).toHaveValue('dummy-draft');
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveAttribute('data-sensitive');
    }
  );

  it('offers a safe retry if a token page fails to open', async () => {
    const { openExternalUrl, updateMessagingPlatform } = renderChannels(
      [platform('telegram', 'Telegram', 'bot_token')],
      'zh'
    );
    openExternalUrl.mockRejectedValueOnce(new Error('private error'));
    const link = await screen.findByRole('link', { name: '获取机器人令牌' });
    fireEvent.click(link);
    expect(await screen.findByRole('alert')).toHaveTextContent('https://t.me/BotFather');
    expect(screen.queryByText(/private error/)).toBeNull();
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(updateMessagingPlatform).not.toHaveBeenCalled();
  });

  it('places optional Feishu webhook fields after normal setup and preserves existing values', async () => {
    const feishu = platform('feishu', 'Feishu', 'app_id');
    const field = feishu.fields[0];
    feishu.fields.push(
      { ...field, key: 'app_secret', isSet: true, advanced: true },
      { ...field, key: 'encrypt_key', required: false },
      { ...field, key: 'verification_token', required: false, isSet: true },
      { ...field, key: 'domain', required: false }
    );
    const { updateMessagingPlatform } = renderChannels([feishu], 'zh');
    const required = await screen.findByRole('region', { name: '必填' });
    const recommended = screen.getByRole('region', { name: '推荐' });
    const webhook = screen.getByRole('region', { name: 'Webhook 验签与加密' });
    expect(within(required).getByLabelText('App Secret')).toHaveValue('');
    expect(within(recommended).queryByLabelText('Encrypt Key')).toBeNull();
    expect(within(webhook).getByText(/WebSocket/)).toBeVisible();
    expect(within(webhook).getByLabelText('Verification Token')).toHaveValue('');
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.change(within(required).getByLabelText('App ID'), {
      target: { value: 'app-fixture' },
    });
    fireEvent.change(within(webhook).getByLabelText('Encrypt Key'), {
      target: { value: 'encrypt-fixture' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存频道' }));
    await screen.findByText('频道已更新。');
    expect(updateMessagingPlatform).toHaveBeenCalledWith(
      expect.objectContaining({
        platformId: 'feishu',
        fields: { app_id: 'app-fixture', encrypt_key: 'encrypt-fixture' },
        clearFields: [],
      })
    );
  });
});
