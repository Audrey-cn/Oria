import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { notificationService } from '../../src/entities/notification';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { AppSettings } from '../../src/types';

const settings = {
  language: 'en',
  theme: 'auto',
  userName: 'Avery',
  userAvatar: 'default',
  allowedOrigins: [],
  inAppNotifications: true,
  systemNotifications: true,
} as AppSettings;

function mount(show?: ReturnType<typeof vi.fn>, overrides: Partial<AppSettings> = {}) {
  window.electronAPI = {
    oriaCore: { getChatConfig: vi.fn().mockResolvedValue({ values: {} }) },
    notifications: show ? { show } : undefined,
  } as unknown as typeof window.electronAPI;
  render(
    <SettingsPanel
      isOpen
      inline
      settings={{ ...settings, ...overrides }}
      initialSection="general"
      onClose={vi.fn()}
      onUpdate={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: i18n.en.sendTestNotification }));
}

beforeEach(() => {
  notificationService.clearAll();
  notificationService.setInAppNotificationsEnabled(true);
  notificationService.setSystemNotificationsEnabled(true);
});
afterEach(() => {
  cleanup();
  notificationService.clearAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.electronAPI;
});

describe('Settings native notification test', () => {
  it('updates both delivery preferences in one patch from the global toggle', () => {
    const onUpdate = vi.fn();
    const { rerender } = render(
      <SettingsPanel
        isOpen
        inline
        settings={{ ...settings, inAppNotifications: false }}
        initialSection="general"
        onClose={vi.fn()}
        onUpdate={onUpdate}
      />
    );
    fireEvent.click(screen.getByRole('switch', { name: i18n.en.notifications }));
    expect(onUpdate).toHaveBeenNthCalledWith(1, {
      inAppNotifications: false,
      systemNotifications: false,
    });
    rerender(
      <SettingsPanel
        isOpen
        inline
        settings={{ ...settings, inAppNotifications: false, systemNotifications: false }}
        initialSection="general"
        onClose={vi.fn()}
        onUpdate={onUpdate}
      />
    );
    expect(screen.queryByRole('button', { name: i18n.en.sendTestNotification })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: i18n.en.notifications }));
    expect(onUpdate).toHaveBeenNthCalledWith(2, {
      inAppNotifications: true,
      systemNotifications: true,
    });
  });

  it('requests exactly one native notification and explains macOS permissions without claiming display', async () => {
    const show = vi.fn().mockResolvedValue({ success: true, supported: true });
    const browserNotification = vi.fn();
    vi.stubGlobal('Notification', browserNotification);
    mount(show);
    await waitFor(() => expect(show).toHaveBeenCalledOnce());
    expect(show).toHaveBeenCalledWith({
      title: i18n.en.notificationTestTitle,
      body: i18n.en.notificationTestMessage,
      type: 'success',
      silent: false,
    });
    expect(browserNotification).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('requested'));
    expect(screen.getByRole('status').textContent).toContain('System Settings → Notifications');
    expect(screen.getByRole('status').textContent).toContain('Electron');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(notificationService.getAll()).toHaveLength(1);
  });

  it.each([
    ['false result', () => Promise.resolve({ success: false, supported: true })],
    ['boolean false', () => Promise.resolve(false)],
    ['unsupported', () => Promise.resolve({ success: false, supported: false })],
    ['unknown result', () => Promise.resolve(undefined)],
    ['rejection', () => Promise.reject(new Error('IPC unavailable'))],
  ])('reports %s with in-app fallback and a macOS permission hint', async (_label, result) => {
    const show = vi.fn(result);
    const browserNotification = vi.fn();
    vi.stubGlobal('Notification', browserNotification);
    mount(show);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('System Settings → Notifications')
    );
    expect(screen.getByRole('alert').textContent).toContain('in the app');
    expect(show).toHaveBeenCalledOnce();
    expect(browserNotification).not.toHaveBeenCalled();
    expect(notificationService.getAll()).toHaveLength(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps an in-app fallback when the native API is missing', async () => {
    mount();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('unavailable'));
    expect(notificationService.getAll()).toHaveLength(1);
  });

  it('honors disabled system notifications without dispatching to the native API', async () => {
    const show = vi.fn();
    mount(show, { systemNotifications: false });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('off'));
    expect(show).not.toHaveBeenCalled();
  });
  it('clears an existing status on navigation and dismisses errors by button', async () => {
    mount(undefined, { systemNotifications: false });
    expect(screen.getByText(/^System notifications are off/).getAttribute('role')).toBe('status');
    fireEvent.click(screen.getByRole('tab', { name: i18n.en.appearance, exact: true }));
    expect(
      screen.queryByText(/^(Test notification requested|System notifications are off)/)
    ).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: i18n.en.generalAppearance, exact: true }));
    expect(
      screen.queryByText(/^(Test notification requested|System notifications are off)/)
    ).toBeNull();
    cleanup();
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain('unavailable');
    fireEvent.click(screen.getByRole('button', { name: i18n.en.dismissActionBanner }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a native result from a prior visit to the same destination', async () => {
    let finish!: (result: unknown) => void;
    mount(
      vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
    );
    fireEvent.click(screen.getByRole('tab', { name: i18n.en.appearance, exact: true }));
    fireEvent.click(screen.getByRole('tab', { name: i18n.en.generalAppearance, exact: true }));
    await act(async () => finish({ success: true, supported: true }));
    expect(
      screen.queryByText(/^(Test notification requested|System notifications are off)/)
    ).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('dismisses the notification status six seconds after the most recent test', async () => {
    vi.useFakeTimers();
    mount(undefined, { systemNotifications: false });
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    fireEvent.click(screen.getByRole('button', { name: i18n.en.sendTestNotification }));
    act(() => vi.advanceTimersByTime(5999));
    expect(screen.getByText(/^System notifications are off/).getAttribute('role')).toBe('status');
    act(() => vi.advanceTimersByTime(1));
    expect(
      screen.queryByText(/^(Test notification requested|System notifications are off)/)
    ).toBeNull();
  });
});
