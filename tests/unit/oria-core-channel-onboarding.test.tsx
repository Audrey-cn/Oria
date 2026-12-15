import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreChannelsSettingsSection } from '@/features/oria-channels';

type Login = NonNullable<typeof window.electronAPI.oriaCore.messagingOnboarding>;

function mount(
  configured = false,
  first: 'ready' | 'waiting' | 'expired' | 'bridge_missing' = 'ready',
  whatsapp: boolean | 'legacy' | 'partial' = true,
  missingSdk = false,
  bot?: { id: string; name: string; identity: string; available?: boolean }
) {
  const login = vi.fn<Login>(async ({ attempt, action, platformId }) => ({
    attempt,
    status:
      action === 'start'
        ? first
        : action === 'apply'
          ? 'saved'
          : action === 'cancel'
            ? 'cancelled'
            : 'ready',
    qr: first === 'waiting' ? 'data:image/gif;base64,R0lG' : '',
    identity:
      platformId === bot?.id
        ? bot.identity
        : platformId === 'feishu'
          ? 'lark/cli_example123/ou_example123'
          : platformId === 'whatsapp'
            ? '15555550001'
            : '318',
    expiresAt: Date.now() + 60000,
  }));
  const update = vi.fn();
  const list = vi.fn(async ({ profile }: { profile: string | null }) => ({
    profile,
    pendingPairingCount: 0,
    platforms: ['telegram', 'weixin', 'whatsapp', 'feishu', ...(bot ? [bot.id] : [])].map((id) => ({
      id,
      ...(bot && bot.id === id ? { qrAvailable: bot.available ?? true } : {}),
      name:
        bot && bot.id === id
          ? bot.name
          : id === 'feishu'
            ? 'Feishu / Lark'
            : id === 'telegram'
              ? 'Telegram'
              : id === 'whatsapp'
                ? 'WhatsApp'
                : 'WeChat',
      enabled: false,
      configured,
      state: null,
      gatewayRunning: false,
      errorMessage: null,
      restartGeneration: null,
      ...(missingSdk
        ? { dependencies: { ready: false, missingPackages: ['sdk'], extraName: null } }
        : {}),
      ...(id === 'feishu' ? { qrAvailable: true } : {}),
      ...(id === 'whatsapp' && whatsapp !== 'legacy' ? { qrAvailable: whatsapp !== false } : {}),
      fields: [
        {
          key: id === 'feishu' ? 'app_id' : id === 'whatsapp' ? 'mode' : 'bot_token',
          label: id === 'feishu' ? 'App ID' : id === 'whatsapp' ? 'WhatsApp mode' : 'Bot token',
          description: '',
          required: true,
          advanced: false,
          isSet: configured || (id === 'whatsapp' && whatsapp === 'partial'),
        },
      ],
    })),
  }));
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      listMessagingPlatforms: list,
      listMessagingPairings: async ({ profile }: { profile: string | null }) => ({
        profile,
        pending: [],
        approved: [],
      }),
      messagingOnboarding: login,
      updateMessagingPlatform: update,
    },
  });
  const view = render(<OriaCoreChannelsSettingsSection language="en" defaultProfile="work" />);
  return { login, update, list, ...view };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('channel QR setup UI', () => {
  it.each([
    ['dingtalk', 'DingTalk', 'ding123456', 'OpenClaw', 'Approve pairing requests'],
    ['wecom', 'WeCom', 'bot_123456', 'Keep the QR code private', 'Approve pairing requests'],
    ['qqbot', 'QQ Bot', '123456/qqOwner', 'Scan in QQ', 'Only that user'],
    ['qqbot', 'QQ Bot', '123456', 'Scan in QQ', 'Approve pairing requests'],
  ])(
    'offers %s QR before manual setup and confirms access before writes',
    async (id, name, identity, prompt, rule) => {
      const { login, update } = mount(false, 'ready', true, false, { id, name, identity });
      fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
      fireEvent.click(screen.getByRole('option', { name }));
      expect(screen.getByText(new RegExp(prompt))).toBeVisible();
      const manual = screen.getByRole('button', {
        name: id === 'dingtalk' ? 'Use an existing app' : 'Enter bot credentials',
      });
      expect(manual).toHaveAttribute('aria-expanded', 'false');
      expect(login).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Scan to connect a bot' }));
      expect(await screen.findByText(new RegExp(rule))).toHaveTextContent(
        'Group chats are disabled'
      );
      expect(login.mock.calls.map(([params]) => params.action)).toEqual(['start']);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() =>
        expect(login).toHaveBeenCalledWith({ ...login.mock.calls[0]![0], action: 'cancel' })
      );
      fireEvent.click(manual);
      expect(screen.getByLabelText('Bot token')).toBeVisible();
      expect(update).not.toHaveBeenCalled();
    }
  );
  it('requires an explicit local confirmation and refreshes without reporting a connection', async () => {
    const { login, update, list } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Get QR code' }));
    const save = await screen.findByRole('button', { name: 'Save and enable' });
    expect(login).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/318/)).toBeInTheDocument();
    expect(screen.getByLabelText('Bot token')).toBeDisabled();
    fireEvent.click(save);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(login.mock.calls.map(([p]) => p.action)).toEqual(['start', 'apply']);
    expect(update).not.toHaveBeenCalled();
    expect(screen.queryByText('Connected')).toBeNull();
  });
  it('cancels the exact pending setup on platform and profile switch', async () => {
    const { login, rerender } = mount(false, 'waiting');
    fireEvent.click(await screen.findByRole('button', { name: 'Get QR code' }));
    expect(await screen.findByAltText('Temporary sign-in QR code')).toHaveAttribute(
      'data-sensitive'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Telegram' }));
    fireEvent.click(screen.getByRole('option', { name: 'WeChat' }));
    expect(screen.getByRole('button', { name: 'Manual setup' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByRole('button', { name: 'Save channel' })).toBeNull();
    await waitFor(() =>
      expect(login).toHaveBeenCalledWith({ ...login.mock.calls[0]![0], action: 'cancel' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Get QR code' }));
    await screen.findByAltText('Temporary sign-in QR code');
    expect(screen.queryByRole('button', { name: 'Open Telegram' })).toBeNull();
    rerender(<OriaCoreChannelsSettingsSection language="en" defaultProfile="other" />);
    await waitFor(() =>
      expect(login).toHaveBeenCalledWith({ ...login.mock.calls[2]![0], action: 'cancel' })
    );
    expect(screen.queryByAltText('Temporary sign-in QR code')).toBeNull();
  });
  it('defers SDK installation until setup and never submits a hidden or incomplete draft', async () => {
    const { login, update } = mount(false, 'ready', true, true);
    expect(await screen.findByText(/After you scan and save/)).toBeVisible();
    const install = () => screen.queryByRole('button', { name: 'Install SDK & Connect' });
    expect(install()).toBeNull();
    const toggle = screen.getByRole('button', { name: /Use a token/ });
    fireEvent.click(toggle);
    fireEvent.click(install()!);
    expect(screen.getByText(/Fill in the required credentials/)).toBeVisible();
    expect(update).not.toHaveBeenCalled();
    const field = screen.getByLabelText('Bot token');
    fireEvent.change(field, { target: { value: 'manual' } });
    fireEvent.click(toggle);
    expect(screen.queryByText(/Fill in the required credentials/)).toBeNull();
    expect(install()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Get QR code' }));
    expect(field).toBeVisible();
    expect(field).toHaveValue('manual');
    expect(screen.getByText(/Save or clear your manual entries/)).toBeVisible();
    expect(login).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('retains manual drafts and offers retries after expiry', async () => {
    const { login } = mount(false, 'expired');
    const toggle = await screen.findByRole('button', { name: /Use a token/ });
    expect(screen.getByLabelText('Bot token')).not.toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save channel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test channel' })).toBeNull();
    fireEvent.click(toggle);
    const field = await screen.findByLabelText('Bot token');
    expect(field).toBeVisible();
    fireEvent.change(field, { target: { value: 'manual' } });
    fireEvent.click(toggle);
    expect(field).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Get QR code' }));
    expect(field).toBeVisible();
    expect(field).toHaveValue('manual');
    expect(login).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/Setup expired/);
    expect(field).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });
  it.each([false, 'legacy'] as const)(
    'keeps manual setup visible without a confirmed WhatsApp bridge (%s)',
    async (availability) => {
      const { login } = mount(false, 'ready', availability);
      fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
      const channel = screen.getByRole('option', { name: 'WhatsApp' });
      expect(channel).not.toHaveAccessibleDescription('Scan QR');
      fireEvent.click(channel);
      expect(screen.getByText(/QR setup is unavailable/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Get QR code' })).toBeNull();
      expect(screen.getByLabelText('WhatsApp mode')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save channel' })).toBeEnabled();
      expect(login).not.toHaveBeenCalled();
    }
  );
  it('keeps a partial WhatsApp setup visible and never offers QR over it', async () => {
    mount(false, 'ready', 'partial');
    fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
    fireEvent.click(screen.getByRole('option', { name: 'WhatsApp' }));
    expect(screen.queryByRole('button', { name: 'Get QR code' })).toBeNull();
    expect(screen.queryByText(/QR setup is unavailable/)).toBeNull();
    expect(screen.getByLabelText('WhatsApp mode')).toBeVisible();
  });
  it('discloses WhatsApp device access before starting, and offers a missing component remedy', async () => {
    const { login } = mount(false, 'bridge_missing');
    fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
    fireEvent.click(screen.getByRole('option', { name: 'WhatsApp' }));
    expect(screen.getByText(/Linked devices/)).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Get QR code' }));
    expect(await screen.findByText(/managed Node.js/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Save and enable' })).toBeNull();
  });

  it('keeps WhatsApp in self-chat and waits for local confirmation after linking', async () => {
    const { login } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
    const channel = screen.getByRole('option', { name: 'WhatsApp' });
    expect(channel).toHaveAccessibleDescription('Scan QR');
    fireEvent.click(channel);
    expect(screen.getByLabelText('WhatsApp mode')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Manual setup' }));
    expect(screen.getByLabelText('WhatsApp mode')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Get QR code' }));
    expect(await screen.findByText(/WhatsApp \+15555550001/)).toHaveTextContent(/itself/);
    expect(login.mock.calls.map(([input]) => input.action)).toEqual(['start']);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(login.mock.calls.map(([input]) => input.action)).toEqual(['start', 'cancel']);
  });

  it('discloses Feishu app creation and keeps an existing app and local confirmation separate', async () => {
    const { login, list } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }));
    fireEvent.click(screen.getByRole('option', { name: 'Feishu / Lark' }));
    expect(screen.getByText(/new bot app in your organization/)).toHaveTextContent(
      /Admin approval.*won’t delete.*Document access/
    );
    expect(login).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use an existing app' }));
    expect(screen.getByLabelText('App ID')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Scan to create a bot' }));
    expect(await screen.findByText(/Lark app cli_example123/)).toHaveTextContent(
      /ou_example123.*Group chats are disabled/
    );
    expect(login.mock.calls.map(([p]) => p.action)).toEqual(['start']);
    fireEvent.click(screen.getByRole('button', { name: 'Save and enable' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(login.mock.calls.map(([p]) => p.action)).toEqual(['start', 'apply']);
  });

  it('leaves already configured connections alone', async () => {
    const { login } = mount(true);
    await screen.findByLabelText('Bot token');
    expect(screen.queryByRole('button', { name: 'Get QR code' })).toBeNull();
    expect(login).not.toHaveBeenCalled();
  });
});
