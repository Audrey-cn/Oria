import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tLang } from '../../src/shared/i18n';
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';
import { ja } from '../../src/shared/i18n/locales/ja';

/**
 * 2026-11-15 decision: only Chinese and English are product UI languages. The
 * seven partial locale packs stay in the repo but are not exposed, so a stored
 * minor locale or a first-run ja-JP browser must never drive tLang or the
 * language picker, while an explicit en/zh choice always wins (R8B-GUI-02).
 */

const storage = new Map<string, string>();

function seedSettings(settings: Record<string, unknown>) {
  storage.set('new-cc-settings', JSON.stringify(settings));
}

function stubEnvironment(browserLanguages: string[]) {
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    removeItem: vi.fn((key: string) => storage.delete(key)),
    clear: vi.fn(() => storage.clear()),
  });
  vi.stubGlobal('navigator', {
    languages: browserLanguages,
    language: browserLanguages[0],
  });
  // window/document stay real jsdom objects: the store tolerates an absent
  // electronAPI, and @testing-library needs document.body to render.
}

async function loadStore() {
  const { useAppStore } = await import('../../src/stores/useAppStore');
  return useAppStore;
}

afterEach(cleanup);
beforeEach(() => {
  vi.resetModules();
  storage.clear();
});

describe('product UI language is zh/en only', () => {
  it.each([
    ['en', 'Use English interface', /Simplified Chinese.*English.*restart/, 'zh'],
    ['zh', '使用英文界面 (English UI)', /简体中文.*英文.*重启后生效/, 'en'],
  ] as const)(
    'offers the English interface switch in %s',
    async (language, name, description, next) => {
      stubEnvironment(['en-US']);
      const { AppearanceSettingsSection } =
        await import('../../src/widgets/settings-shell/ui/PersonalSettingsSections');
      const useAppStore = await loadStore();
      const onUpdate = vi.fn();
      render(
        <AppearanceSettingsSection
          settings={{ ...useAppStore.getState().settings, language }}
          labels={{}}
          onUpdate={onUpdate}
          onActionError={vi.fn()}
        />
      );

      const toggle = screen.getByRole('switch', { name, description });
      expect(toggle.getAttribute('aria-checked')).toBe(String(language === 'en'));
      fireEvent.click(toggle);
      expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ language: next });
    }
  );

  it('a stored minor locale is folded to English and never drives tLang', async () => {
    stubEnvironment(['en-US']);
    seedSettings({ language: 'ja', runMode: 'standard' });

    const useAppStore = await loadStore();

    const language = useAppStore.getState().settings.language;
    expect(language).toBe('en');
    expect(tLang(language, 'settings.oriaCoreInit.error.BUSY')).toBe(
      en['settings.oriaCoreInit.error.BUSY']
    );
    expect(tLang(language, 'settings.oriaCoreInit.error.BUSY')).not.toBe(
      ja['settings.oriaCoreInit.error.BUSY']
    );
  });

  it('first-run navigator.language ja-JP does not yield Japanese', async () => {
    stubEnvironment(['ja-JP']);

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('en');
  });

  it('getBrowserLocale maps zh-* to zh and everything else to en', async () => {
    const { getBrowserLocale } = await import('../../src/shared/i18n');
    stubEnvironment(['zh-Hans-CN']);
    expect(getBrowserLocale()).toBe('zh');
    stubEnvironment(['ja-JP']);
    expect(getBrowserLocale()).toBe('en');
    stubEnvironment(['fr-FR']);
    expect(getBrowserLocale()).toBe('en');
    stubEnvironment(['en-GB']);
    expect(getBrowserLocale()).toBe('en');
  });

  it('a stored zh still wins over a ja-JP browser locale', async () => {
    stubEnvironment(['ja-JP']);
    seedSettings({ language: 'zh', runMode: 'standard' });

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('zh');
    expect(
      tLang(useAppStore.getState().settings.language, 'settings.oriaCoreInit.error.BUSY')
    ).toBe(zh['settings.oriaCoreInit.error.BUSY']);
  });

  it('renders English UI strings for a stored ja, never Japanese pack strings', async () => {
    stubEnvironment(['en-US']);
    seedSettings({ language: 'ja', runMode: 'standard' });
    const { useOriaRecoveryTranslation } = await import('../../src/features/oria-engine-recovery');
    function Probe() {
      const tk = useOriaRecoveryTranslation();
      return <p>{tk('settings.oriaCoreInit.error.BUSY')}</p>;
    }

    render(<Probe />);

    await screen.findByText(en['settings.oriaCoreInit.error.BUSY']);
    expect(document.body.textContent).not.toContain(ja['settings.oriaCoreInit.error.BUSY']);
    expect(document.body.textContent).not.toMatch(/[぀-ヿ]/);
  });

  it('updateSettings cannot smuggle a minor locale into the product UI', async () => {
    stubEnvironment(['en-US']);
    seedSettings({ language: 'en', runMode: 'standard' });

    const useAppStore = await loadStore();

    useAppStore.getState().updateSettings({ language: 'ja' });
    expect(useAppStore.getState().settings.language).toBe('en');
    useAppStore.getState().updateSettings({ language: 'zh' });
    expect(useAppStore.getState().settings.language).toBe('zh');
  });
});
