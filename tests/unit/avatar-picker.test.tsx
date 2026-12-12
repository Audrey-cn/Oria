import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppearanceSettingsSection } from '../../src/widgets/settings-shell/ui/PersonalSettingsSections';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { AppSettings } from '../../src/types';

beforeEach(() => {
  window.electronAPI = {
    setTranslucency: vi.fn(),
    setKeepAwake: vi.fn(),
    zoom: {
      get: vi.fn(async () => ({ ok: true, percent: 100 })),
      onChanged: vi.fn(() => () => undefined),
    },
    oriaCore: { getChatConfig: vi.fn(async () => ({ values: {} })) },
  } as unknown as typeof window.electronAPI;
});
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

async function setup(
  language: 'en' | 'zh' = 'en',
  userAvatar: AppSettings['userAvatar'] = 'default'
) {
  const onUpdate = vi.fn();
  const onActionError = vi.fn();
  function Harness() {
    const [settings, setSettings] = useState({
      language,
      userName: 'Avery Cole',
      userAvatar,
      theme: 'auto',
    } as AppSettings);
    return (
      <AppearanceSettingsSection
        settings={settings}
        labels={i18n[language]}
        onUpdate={(updates) => {
          onUpdate(updates);
          setSettings((value) => ({ ...value, ...updates }));
        }}
        onActionError={onActionError}
      />
    );
  }
  await act(async () => {
    render(<Harness />);
  });
  const trigger = screen.getByRole('button', { name: i18n[language].avatarEditorOpen });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, onUpdate, onActionError };
}

describe('profile avatar picker', () => {
  it('opens on the ten animals and persists a choice', async () => {
    const { onUpdate } = await setup();
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['Animals', 'Monogram', 'Upload']);
    expect(within(dialog).getByRole('tab', { name: 'Animals' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    const choices = within(within(dialog).getByRole('tabpanel')).getAllByRole('button');
    expect(choices.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Cat',
      'Fox',
      'Owl',
      'Shiba',
      'Red Panda',
      'Forest Bear',
      'Lunar Fawn',
      'Sea Otter',
      'Origami Crane',
      'Whale',
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fox' }));
    expect(onUpdate).toHaveBeenLastCalledWith({
      userAvatar: { source: 'system', systemId: 'fauna-fox' },
    });
    expect(within(dialog).getByRole('button', { name: 'Fox' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(
      within(dialog).getByRole('img', { name: 'Avatar preview' }).getAttribute('src')
    ).toContain('fauna-fox.webp');
  });

  it.each([
    ['portrait-classic', 'Warm Classic'],
    ['obsidian-rings', 'Rings'],
  ])('keeps saved avatar %s visible when opening and dismissing the picker', async (id, label) => {
    const { trigger, onUpdate } = await setup('en', { source: 'system', systemId: id });
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('img', { name: 'Avatar preview' }).getAttribute('src')
    ).toContain(`${id}.webp`);
    expect(within(dialog).getByText(label)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: label })).toBeNull();
    expect(within(dialog).queryByRole('button', { pressed: true })).toBeNull();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Monogram' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(within(trigger).getByRole('img').getAttribute('src')).toContain(`${id}.webp`);
  });

  it('previews name initials and saves palette and optional custom initials', async () => {
    const { onUpdate } = await setup();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Monogram' }));
    expect(within(dialog).getByRole('img', { name: 'Avatar preview' }).textContent).toBe('AC');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Warm amber' }));
    expect(onUpdate).toHaveBeenLastCalledWith({
      userAvatar: { source: 'monogram', paletteId: 'warm-amber' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Custom initials (optional)' }), {
      target: { value: 'xy' },
    });
    expect(within(dialog).getByRole('img', { name: 'Avatar preview' }).textContent).toBe('XY');
    expect(onUpdate).toHaveBeenLastCalledWith({
      userAvatar: { source: 'monogram', paletteId: 'warm-amber', initials: 'XY' },
    });
  });

  it('validates upload type and size, previews a photo and can reset to the default', async () => {
    const { onUpdate, onActionError } = await setup();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Upload' }));
    const input = within(dialog).getByLabelText(i18n.en.avatarUploadButton);
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'bad.gif', { type: 'image/gif' })] },
    });
    expect(onActionError).toHaveBeenLastCalledWith(i18n.en.avatarUploadDesc);
    const large = new File(['x'], 'large.png', { type: 'image/png' });
    Object.defineProperty(large, 'size', { value: 5 * 1024 * 1024 + 1 });
    fireEvent.change(input, { target: { files: [large] } });
    expect(onActionError).toHaveBeenLastCalledWith('Image must be smaller than 5MB.');
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.change(input, {
      target: { files: [new File(['image'], 'avatar.png', { type: 'image/png' })] },
    });
    await waitFor(() =>
      expect(within(dialog).getByRole('img', { name: 'Avatar preview' }).getAttribute('src')).toBe(
        'data:image/png;base64,aW1hZ2U='
      )
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to default' }));
    expect(onUpdate).toHaveBeenLastCalledWith({
      userAvatar: { source: 'system', systemId: 'fauna-cat' },
    });
  });

  it('supports arrow-key tabs and Escape dismissal with focus returned to the profile button', async () => {
    const { trigger } = await setup();
    const tab = screen.getByRole('tab', { name: 'Animals' });
    fireEvent.keyDown(tab, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Monogram' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Monogram' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps keyboard focus in the upload controls without entering the hidden file input', async () => {
    await setup();
    const uploadTab = screen.getByRole('tab', { name: 'Upload' });
    fireEvent.click(uploadTab);
    uploadTab.focus();
    fireEvent.keyDown(uploadTab, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Choose image...' }));
    const close = screen.getByRole('button', { name: 'Close avatar picker' });
    close.focus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reset to default' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
  });

  it('keeps the current avatar when FileReader fails and reports the read error', async () => {
    const { onUpdate, onActionError } = await setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }));
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function () {
      this.dispatchEvent(new ProgressEvent('error'));
    });
    try {
      fireEvent.change(screen.getByLabelText(i18n.en.avatarUploadButton), {
        target: { files: [new File(['image'], 'avatar.png', { type: 'image/png' })] },
      });
      expect(onActionError).toHaveBeenLastCalledWith('Unable to read this image.');
      expect(onUpdate).not.toHaveBeenCalled();
      expect(
        (screen.getByRole('button', { name: 'Choose image...' }) as HTMLButtonElement).disabled
      ).toBe(false);
    } finally {
      read.mockRestore();
    }
  });

  it('localizes tabs, presets, palettes and close control into Chinese', async () => {
    await setup('zh');
    const dialog = screen.getByRole('dialog', { name: '更换头像' });
    expect(
      within(dialog)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['灵动动物', '首字母', '上传']);
    expect(within(dialog).getByRole('button', { name: '灵狐' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('tab', { name: '首字母' }));
    expect(within(dialog).getByRole('button', { name: '暖琥珀' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭头像选择' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
