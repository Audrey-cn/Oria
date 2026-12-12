import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { AppearanceSettingsSection } from '../../src/widgets/settings-shell/ui/PersonalSettingsSections';
import type { AppSettings } from '../../src/types';

const settings = {
  language: 'en',
  theme: 'auto',
} as AppSettings;

async function renderAppearance(overrides: Partial<AppSettings> = {}) {
  const onUpdate = vi.fn();
  const value = { ...settings, ...overrides };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <AppearanceSettingsSection
        settings={value}
        labels={i18n[value.language === 'zh' ? 'zh' : 'en']}
        onUpdate={onUpdate}
        onActionError={vi.fn()}
      />
    );
  });
  return { ...view, onUpdate };
}

beforeEach(() => {
  localStorage.clear();
  window.electronAPI = {
    setTranslucency: vi.fn(),
    zoom: {
      get: vi.fn(async () => ({ ok: true, percent: 100 })),
      onChanged: vi.fn(() => () => undefined),
      setPercent: vi.fn(),
    },
  } as unknown as typeof window.electronAPI;
});
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

describe('Appearance accent picker', () => {
  it('shows five mineral swatches with Lunar Silver selected by default', async () => {
    const { container } = await renderAppearance();
    const picker = container.querySelector('[data-accent-picker]')!;
    expect(picker).not.toBeNull();
    const radios = within(picker as HTMLElement).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Lunar Silver',
      'Quiet Sea Blue',
      'Mist Sage',
      'Stellar Rose',
      'Twilight Lavender',
    ]);
    for (const radio of radios) {
      expect(radio.classList.contains('bg-[var(--oria-accent)]')).toBe(true);
    }
    expect(screen.getByRole('radio', { name: 'Lunar Silver' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(
      container.querySelector('[data-settings-row-id="appearance.accent-color"]')
    ).not.toBeNull();
  });

  it('emits appearanceAccentPreset immediately when a swatch is clicked', async () => {
    const { onUpdate } = await renderAppearance();
    fireEvent.click(screen.getByRole('radio', { name: 'Quiet Sea Blue' }));
    expect(onUpdate).toHaveBeenCalledWith({ appearanceAccentPreset: 'ocean' });
    fireEvent.click(screen.getByRole('radio', { name: 'Stellar Rose' }));
    expect(onUpdate).toHaveBeenCalledWith({ appearanceAccentPreset: 'amber' });
  });

  it('reflects a persisted accent as the checked swatch', async () => {
    await renderAppearance({ accentColor: 'emerald' });
    expect(screen.getByRole('radio', { name: 'Mist Sage' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.getByRole('radio', { name: 'Lunar Silver' }).getAttribute('aria-checked')).toBe(
      'false'
    );
  });

  it('uses the Chinese labels with the Chinese language choice', async () => {
    const { container } = await renderAppearance({ language: 'zh' });
    const picker = container.querySelector('[data-accent-picker]')!;
    expect(
      within(picker as HTMLElement)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-label'))
    ).toEqual(['月岩银', '静海蓝', '烟岚青', '星曜玫瑰', '暮光紫']);
  });
});

it.each([
  ['en', 'Signature theme', 'Orbital Obsidian', 'Lunar Stone', 'Deep Atelier'],
  ['zh', '品牌主题', '星曜石板', '月岩温灰', '深海静蓝'],
] as const)(
  'shows live brand choices below the mode selector in %s',
  async (language, label, obsidian, lunar, atelier) => {
    const { container, onUpdate } = await renderAppearance({ language, brandTheme: 'atelier' });
    const picker = screen.getByRole('radiogroup', { name: label });
    const radios = within(picker);
    expect(radios.getByRole('radio', { name: obsidian })).toBeTruthy();
    expect(radios.getByRole<HTMLInputElement>('radio', { name: atelier }).checked).toBe(true);
    expect(
      container.querySelector('[data-settings-row-id="appearance.theme"]')?.nextElementSibling
    ).toBe(picker.closest('[data-settings-row-id="appearance.brand-theme"]'));
    fireEvent.click(radios.getByRole('radio', { name: lunar }));
    expect(onUpdate).toHaveBeenCalledWith({ brandTheme: 'lunar' });
  }
);

it.each([
  ['en', 'High-contrast text', undefined, 'soft'],
  ['zh', '高对比度文字', 'soft', 'high'],
] as const)('switches text contrast in %s from %s', async (language, name, saved, next) => {
  const { onUpdate } = await renderAppearance({ language, textContrast: saved });
  const contrast = screen.getByRole('switch', { name });
  expect(contrast.getAttribute('aria-checked')).toBe(String(saved !== 'soft'));
  fireEvent.click(contrast);
  expect(onUpdate).toHaveBeenCalledWith({ textContrast: next });
});
