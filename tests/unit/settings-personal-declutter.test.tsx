import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import packageMetadata from '../../package.json';
import { AboutSettingsSection } from '../../src/features/settings-maintenance/ui/AboutSettingsSection';
import { ShortcutsSettingsSection } from '../../src/features/settings-maintenance/ui/ShortcutsSettingsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import {
  AppearanceSettingsSection,
  GeneralSettingsSection,
} from '../../src/widgets/settings-shell/ui/PersonalSettingsSections';
import type { AppSettings } from '../../src/types';

const settings = {
  userName: 'Avery',
  userAvatar: 'default',
  language: 'en',
  theme: 'auto',
  reduceMotion: false,
  showLineNumbers: true,
  composerTabRewriteEnabled: false,
} as AppSettings;
const chatValues = {
  personality: '',
  timezone: null,
  showReasoning: true,
  imageInputMode: 'auto',
};

async function renderPersonal(
  Section: typeof GeneralSettingsSection,
  overrides: Partial<AppSettings> = {}
) {
  const onUpdate = vi.fn();
  const onActionError = vi.fn();
  const onChatDirtyChange = vi.fn();
  const value = { ...settings, ...overrides };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Section
        settings={value}
        labels={i18n[value.language === 'zh' ? 'zh' : 'en']}
        onUpdate={onUpdate}
        onActionError={onActionError}
        onChatDirtyChange={onChatDirtyChange}
        notificationsContent={<section data-notifications>Notifications</section>}
      />
    );
  });
  return { ...view, onUpdate, onActionError, onChatDirtyChange };
}

beforeEach(() => {
  localStorage.clear();
  window.electronAPI = {
    setTranslucency: vi.fn(),
    setKeepAwake: vi.fn(),
    zoom: {
      get: vi.fn(async () => ({ ok: true, percent: 90 })),
      onChanged: vi.fn(() => () => undefined),
      setPercent: vi.fn(),
    },
    oriaCore: {
      getChatConfig: vi.fn(async () => ({ values: chatValues })),
      saveChatConfig: vi.fn(async () => ({ values: chatValues })),
    },
  } as unknown as typeof window.electronAPI;
});
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

describe('personal settings', () => {
  it('keeps the name and a single clickable avatar together without account boilerplate', async () => {
    const { container, onUpdate } = await renderPersonal(AppearanceSettingsSection);
    const name = screen.getByRole('textbox', { name: i18n.en.displayName });
    const profileCard = name.closest('[data-settings-card]')!;
    const avatarButton = within(profileCard as HTMLElement).getByRole('button', {
      name: i18n.en.avatarEditorOpen,
    });
    expect(profileCard.querySelectorAll('img')).toHaveLength(1);
    expect(avatarButton.querySelector('img')).not.toBeNull();
    expect(container.querySelector('[data-settings-row-id="general.local-account"]')).toBeNull();
    expect(screen.queryByText(i18n.en.localMode)).toBeNull();
    expect(container.querySelector('[data-avatar-preset-grid]')).toBeNull();
    fireEvent.change(name, { target: { value: 'New name' } });
    expect(onUpdate).toHaveBeenCalledWith({ userName: 'New name' });
    fireEvent.click(avatarButton);
    expect(avatarButton.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() =>
      expect(container.querySelector('[data-avatar-preset-grid]')).not.toBeNull()
    );
    expect(window.electronAPI!.oriaCore.getChatConfig).not.toHaveBeenCalled();
  });

  it('shows primary controls on Appearance and notifications on General', async () => {
    const { container, onUpdate, unmount } = await renderPersonal(AppearanceSettingsSection);
    expect(container.querySelector('[data-notifications]')).toBeNull();
    for (const id of ['appearance.theme', 'appearance.translucency', 'appearance.ui-scale']) {
      const row = container.querySelector(`[data-settings-row-id="${id}"]`)!;
      expect(row).not.toBeNull();
      expect(row.closest('details')).toBeNull();
      expect(row.closest('[data-settings-view="appearance"]')).not.toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(onUpdate).toHaveBeenCalledWith({ theme: 'dark' });
    fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } });
    expect(window.electronAPI!.setTranslucency).toHaveBeenCalledWith({ intensity: 40 });
    fireEvent.click(screen.getByRole('radio', { name: '125%' }));
    expect(window.electronAPI!.zoom.setPercent).toHaveBeenCalledWith(125);
    await waitFor(() => expect(window.electronAPI!.zoom.get).toHaveBeenCalled());
    unmount();
    const general = await renderPersonal(GeneralSettingsSection);
    expect(
      general.container.querySelector('[data-settings-view="general"] [data-notifications]')
    ).not.toBeNull();
    expect(window.electronAPI!.oriaCore.getChatConfig).toHaveBeenCalled();
  });

  it('exposes preferences directly and preserves a chat draft when toggling keep-awake', async () => {
    const appearance = await renderPersonal(AppearanceSettingsSection);
    for (const id of ['appearance.reduce-motion', 'appearance.show-line-numbers']) {
      const row = appearance.container.querySelector(`[data-settings-row-id="${id}"]`);
      expect(row).not.toBeNull();
      expect(row!.closest('details')).toBeNull();
    }
    const motion = appearance.container.querySelector<HTMLElement>(
      '[data-settings-row-id="appearance.reduce-motion"]'
    )!;
    fireEvent.click(within(motion).getByRole('switch'));
    expect(appearance.onUpdate).toHaveBeenCalledWith({ reduceMotion: true });
    appearance.unmount();

    const { container, onChatDirtyChange } = await renderPersonal(GeneralSettingsSection);
    const more = container.querySelector<HTMLElement>('[data-settings-more-preferences]')!;
    expect(more.tagName).toBe('DIV');
    expect(more.closest('details')).toBeNull();
    expect(more.querySelector('[data-oria-core-chat-settings]')).not.toBeNull();
    const awake = more.querySelector<HTMLElement>(
      '[data-settings-row-id="appearance.keep-awake"]'
    )!;
    const personality = await waitFor(() => {
      const input = container.querySelector<HTMLInputElement>('[data-chat-field="personality"]');
      expect(input?.disabled).toBe(false);
      return input!;
    });
    fireEvent.change(personality, { target: { value: 'Keep this draft' } });
    await waitFor(() => expect(onChatDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.click(within(awake).getByRole('switch'));
    expect(window.electronAPI!.setKeepAwake).toHaveBeenCalledWith(true);
    expect(personality.value).toBe('Keep this draft');
    expect(onChatDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it.each([
    ['zh', '关闭主窗口时后台常驻', 'keep_daemon', 'quit_with_window'],
    ['en', 'Keep running in background on close', 'quit_with_window', 'keep_daemon'],
    ['en', 'Keep running in background on close', undefined, 'quit_with_window'],
  ] as const)(
    'switches the close behavior in %s from %s with saved behavior %s',
    async (language, name, saved, next) => {
      const { onUpdate } = await renderPersonal(GeneralSettingsSection, {
        language,
        windowCloseBehavior: saved,
      });
      const toggle = screen.getByRole('switch', { name });
      expect(toggle.getAttribute('aria-checked')).toBe(String(saved !== 'quit_with_window'));
      fireEvent.click(toggle);
      expect(onUpdate).toHaveBeenCalledWith({ windowCloseBehavior: next });
    }
  );

  it('enables the companion and background mode in a single settings update', async () => {
    const { onUpdate } = await renderPersonal(GeneralSettingsSection, {
      language: 'en',
      windowCloseBehavior: 'quit_with_window',
    });
    const toggle = screen.getByRole('switch', { name: 'Switch to Desktop Companion on close' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(onUpdate).toHaveBeenCalledWith({
      closeToCompanion: true,
      windowCloseBehavior: 'keep_daemon',
    });
  });

  it('restores default-off LLM Tab rewrite in the expanded General preferences with honest token usage copy', async () => {
    const { container, onUpdate } = await renderPersonal(GeneralSettingsSection);
    const row = container.querySelector<HTMLElement>(
      '[data-settings-row-id="composer.tab-rewrite"]'
    )!;
    expect(row.closest('[data-settings-more-preferences]')).not.toBeNull();
    expect(row.closest('details')).toBeNull();
    expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(row.textContent).toContain(
      'uses auxiliary model when configured, otherwise your main model'
    );
    expect(row.textContent).toContain('consumes a small amount of tokens');
    fireEvent.click(within(row).getByRole('switch'));
    expect(onUpdate).toHaveBeenCalledWith({ composerTabRewriteEnabled: true });
  });

  it('retains accessible upload validation and successful image updates inside the avatar picker', async () => {
    const { container, onActionError, onUpdate } = await renderPersonal(AppearanceSettingsSection);
    fireEvent.click(screen.getByRole('button', { name: i18n.en.avatarEditorOpen }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Upload' }));
    const upload = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(upload.getAttribute('aria-label')).toBe(i18n.en.avatarUploadButton);
    fireEvent.change(upload, {
      target: { files: [new File(['text'], 'avatar.txt', { type: 'text/plain' })] },
    });
    expect(onActionError).toHaveBeenCalledWith(i18n.en.avatarUploadDesc);
    fireEvent.change(upload, {
      target: { files: [new File(['image'], 'avatar.png', { type: 'image/png' })] },
    });
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith({
        userAvatar: { source: 'upload', uploadData: 'data:image/png;base64,aW1hZ2U=' },
      })
    );
  });

  it('shows Chinese general preferences and the English switch off in Appearance', async () => {
    const general = await renderPersonal(GeneralSettingsSection, { language: 'zh' });
    expect(
      screen.getByText('Tab 智能改写').closest('[data-settings-more-preferences]')
    ).not.toBeNull();
    expect(screen.getByText('Tab 智能改写').closest('details')).toBeNull();
    general.unmount();
    await renderPersonal(AppearanceSettingsSection, { language: 'zh' });
    expect(
      screen.getByRole('switch', { name: '使用英文界面 (English UI)' }).getAttribute('aria-checked')
    ).toBe('false');
    await waitFor(() => expect(window.electronAPI!.oriaCore.getChatConfig).toHaveBeenCalled());
  });
});

describe('shortcut cheat sheet', () => {
  it('searches shortcut descriptions and keys, then restores the full list when cleared', () => {
    render(<ShortcutsSettingsSection settings={settings} t={i18n.en} onUpdate={vi.fn()} />);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'default interface zoom' } });
    expect(screen.getByText('Reset zoom')).not.toBeNull();
    expect(screen.queryByText('New chat')).toBeNull();
    fireEvent.change(search, { target: { value: '⌘ N' } });
    expect(screen.getByText('New chat')).not.toBeNull();
    fireEvent.change(search, { target: { value: 'no-such-shortcut' } });
    expect(screen.getByText(i18n.en.shortcutsNoMatches)).not.toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('New chat')).not.toBeNull();
    expect(screen.getByText('Reset zoom')).not.toBeNull();
  });
});

describe('About version information', () => {
  it('shows the application version alongside the product identity', () => {
    render(<AboutSettingsSection settings={settings} t={i18n.en} onUpdate={vi.fn()} />);
    expect(screen.getByText(`v${packageMetadata.version}`)).not.toBeNull();
  });
});
