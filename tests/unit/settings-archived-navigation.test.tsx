import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import type { AppSettings } from '../../src/types';
import type { SettingsPanelProps } from '../../src/widgets/settings-shell/model/types';

const settings = {
  language: 'en',
  theme: 'auto',
  userName: 'Avery',
  userAvatar: 'default',
  allowedOrigins: [],
  inAppNotifications: true,
  systemNotifications: false,
} as AppSettings;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.electronAPI;
});

function mount(options: Partial<SettingsPanelProps> = {}) {
  return render(
    <SettingsPanel
      isOpen
      inline
      settings={settings}
      initialSection="general"
      onClose={vi.fn()}
      onUpdate={vi.fn()}
      {...options}
    />
  );
}

describe('standalone archived chats settings', () => {
  it.each([
    ['en', 'Archived chats'],
    ['zh', '已归档对话'],
  ] as const)('opens the standalone archived page from the %s directory', (language, label) => {
    const { container } = mount({ settings: { ...settings, language } });
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(container.querySelector('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
      'aria-current',
      'page'
    );
    const detail = container.querySelector<HTMLElement>('[data-settings-detail]')!;
    expect(within(detail).getByRole('heading', { level: 1, name: label })).toBeTruthy();
    expect(detail.querySelector('[data-archived-conversation-manager]')).not.toBeNull();
    expect(detail.querySelector('[data-settings-view="data-privacy"]')).toBeNull();
    expect(detail.querySelector('[data-settings-view="memory-context"]')).toBeNull();
    expect(detail.querySelector('[data-settings-subsection="archived-chats"]')).toBeNull();
  });

  it('preserves archive deep links without selecting memory or showing its data controls', () => {
    const { container } = mount({ initialSection: 'archived-chats' });
    expect(container.querySelector('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      container.querySelector('[data-settings-nav-item="memory-context"][aria-current="page"]')
    ).toBeNull();
    expect(container.querySelector('[data-archived-conversation-manager]')).not.toBeNull();
    expect(container.querySelector('[data-settings-view="data-privacy"]')).toBeNull();
    expect(container.querySelector('[data-settings-view="memory-context"]')).toBeNull();
  });

  it('exposes data and host maintenance controls without the archive manager', async () => {
    const exportData = vi.fn().mockResolvedValue({ ok: true, filePath: '/tmp/export.json' });
    window.electronAPI = {
      oriaCore: {
        getMemoryConfig: vi.fn().mockResolvedValue({
          profile: null,
          values: {
            memoryEnabled: null,
            memoryCharLimit: null,
            contextEngine: null,
            compressionEnabled: null,
            compressionThreshold: null,
            compressionTargetRatio: null,
            compressionProtectLastN: null,
          },
        }),
        saveMemoryConfig: vi.fn(),
      },
      openDataDirectory: vi.fn(),
      settingsMaintenance: { exportData, clearCache: vi.fn() },
    } as unknown as typeof window.electronAPI;
    const { container } = mount({
      renderMaintenanceSection: () => <p>Maintenance controls</p>,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Memory & Data' }));
    });
    const data = container.querySelector<HTMLElement>('[data-settings-view="memory-context"]')!;
    expect(data).toBeInTheDocument();
    expect(within(data).getByRole('button', { name: 'Open' })).toBeEnabled();
    expect(within(data).getByRole('button', { name: 'Clear' })).toBeEnabled();
    await act(async () => {
      fireEvent.click(within(data).getByRole('button', { name: 'Export' }));
    });
    expect(exportData).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-archived-conversation-manager]')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'Data migration' },
    });
    const maintenance = container.querySelector(
      '[data-settings-search-result="subsection.maintenance"]'
    );
    expect(maintenance).toBeInTheDocument();
    fireEvent.click(maintenance!);
    expect(within(screen.getByRole('main')).getByText('Maintenance controls')).toBeInTheDocument();
    expect(container.querySelector('[data-archived-conversation-manager]')).toBeNull();
  });

  it('routes archive search results directly to the standalone archive page', () => {
    const { container } = mount();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'Archived chats' },
    });
    const result = container.querySelector('[data-settings-search-result="archived-chats"]')!;
    expect(result).not.toBeNull();
    fireEvent.click(result);
    expect(container.querySelector('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(container.querySelector('[data-archived-conversation-manager]')).not.toBeNull();
  });

  it('omits archives when the host disables archived sessions', () => {
    const { container } = mount({ showArchivedSessions: false, initialSection: 'archived-chats' });
    expect(container.querySelector('[data-settings-nav-item="archived-chats"]')).toBeNull();
    expect(container.querySelector('[data-archived-conversation-manager]')).toBeNull();
    expect(container.querySelector('[data-settings-view="data-privacy"]')).toBeNull();
  });
});

describe('Settings return actions', () => {
  it('closes the workbench settings through a transparent-border sidebar action with a focus ring', () => {
    const onClose = vi.fn();
    mount({ onClose });
    const button = screen.getByRole('button', { name: 'Back to workbench' });
    expect(button.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['border', 'border-transparent'])
    );
    expect(button.className).not.toMatch(/(?:^|\s)(?:bg-|shadow-|backdrop-blur)/);
    expect(button.className).toContain('hover:text-text-100');
    expect(button.className).toContain('focus-visible:ring-2');
    expect(button.className).toContain('focus-visible:ring-accent/40');
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('returns from narrow detail to the directory without adding a card frame', () => {
    const nativeGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = nativeGetComputedStyle(element);
      if (!element.hasAttribute('data-settings-directory')) return style;
      return new Proxy(style, {
        get(target, property) {
          if (property === 'getPropertyValue') {
            return (name: string) =>
              name === '--settings-compact' ? '1' : target.getPropertyValue(name);
          }
          // Receiver must stay the real style object: jsdom's CSSStyleProperties
          // getters brand-check `this`, and a Proxy as receiver fails that check.
          return Reflect.get(target, property, target);
        },
      });
    });
    const { container } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'General & Appearance' }));
    const button = screen.getByRole('button', { name: 'Back to settings' });
    expect(button.className.split(/\s+/)).not.toContain('border');
    expect(button.className).not.toMatch(/(?:^|\s)(?:bg-|shadow-|backdrop-blur)/);
    expect(button.className).toContain('focus-visible:ring-accent/40');
    fireEvent.click(button);
    expect(container.querySelector('[data-settings-shell]')).toHaveAttribute(
      'data-settings-pane',
      'directory'
    );
    expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveFocus();
  });
});
