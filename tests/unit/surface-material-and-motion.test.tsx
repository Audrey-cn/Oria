import { useContext, type ReactNode } from 'react';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionConfigContext } from 'motion/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import { AppSettingsSchema } from '../../src/shared/settings-schema';
import { MotionProvider } from '../../src/shared/motion/MotionProvider';
import { getReducedMotionPreference } from '../../src/shared/motion/useReducedMotion';
import { useAppStore } from '../../src/stores/useAppStore';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { AppearanceSettingsSection } from '../../src/widgets/settings-shell/ui/AppearanceSettingsSection';

vi.unmock('motion/react');
vi.mock('../../src/routes', () => ({
  prepareWorkspace: async () => {},
  routes: [{ path: '/', element: null }],
}));
vi.mock('../../src/shared/featureFlags', () => ({ syncFeatureFlags: async () => {} }));
vi.mock('../../src/shared/services/sentry', () => ({ initSentryRenderer: () => {} }));
vi.mock('../../src/shared/hooks/useWindowState', () => ({ useWindowState: () => {} }));
vi.mock('../../src/modules/oria-shell/components/OriaCoreInitialization', () => ({
  OriaCoreInitializationGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../src/modules/oria-shell/components/AppBootSplash', () => ({
  AppBootSplash: ({ children }: { children: ReactNode }) => children,
  AppBootSplashFallback: () => null,
}));

const root = document.documentElement;
const storageKey = 'new-cc-settings';

function Appearance() {
  const settings = useAppStore((state) => state.settings);
  const updateSettings = useAppStore((state) => state.updateSettings);
  return (
    <AppearanceSettingsSection
      settings={settings}
      labels={i18n[settings.language === 'zh' ? 'zh' : 'en']}
      onUpdate={updateSettings}
      onActionError={vi.fn()}
    />
  );
}

function MotionPreference() {
  const { reducedMotion } = useContext(MotionConfigContext);
  return <output aria-label="Motion configuration">{reducedMotion}</output>;
}

function renderApp() {
  return render(
    <MotionProvider>
      <MemoryRouter>
        <App />
        <Appearance />
      </MemoryRouter>
      <MotionPreference />
    </MotionProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState(useAppStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  delete root.dataset.surfaceMaterial;
  root.classList.remove('reduce-motion');
  localStorage.clear();
});

describe('surface material and motion settings', () => {
  it('defaults legacy settings to Matte and applies persisted Crystalline on boot', async () => {
    const legacy = { ...useAppStore.getState().settings };
    delete legacy.surfaceMaterial;
    expect(AppSettingsSchema.parse(legacy).surfaceMaterial).toBe('matte');

    localStorage.setItem(
      storageKey,
      JSON.stringify({ ...legacy, language: 'en', surfaceMaterial: 'crystalline' })
    );
    await useAppStore.persist.rehydrate();
    renderApp();

    expect(root.dataset.surfaceMaterial).toBe('crystalline');
    expect(screen.getByRole('switch', { name: 'Crystalline glass' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('normalizes a stale material without resetting other settings', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ surfaceMaterial: 'retired', userName: 'Keep me', runMode: 'standard' })
    );
    await useAppStore.persist.rehydrate();

    expect(useAppStore.getState().settings).toMatchObject({
      surfaceMaterial: 'matte',
      userName: 'Keep me',
      runMode: 'standard',
    });
  });

  it.each([
    ['zh', '跟随系统'],
    ['en', 'System'],
  ] as const)('fits and selects the system theme label in %s', (language, name) => {
    useAppStore.getState().updateSettings({ language, theme: 'light' });
    renderApp();
    const system = screen.getByRole('button', { name, pressed: false });
    expect(system).toHaveClass('flex-[1_0_auto]', 'px-1.5');
    fireEvent.click(system);
    expect(system).toHaveAttribute('aria-pressed', 'true');
    expect(useAppStore.getState().settings.theme).toBe('auto');
  });

  it.each([
    [
      'en',
      'Crystalline glass',
      /subtle highlights.*workbench input.*settings cards.*some overlays/i,
    ],
    ['zh', '光学晶石质感', /工作台输入框.*设置卡片.*部分浮层.*轻微高光/],
  ] as const)(
    'switches and persists the material from Appearance in %s',
    (language, title, description) => {
      useAppStore.getState().updateSettings({ language });
      const { container } = renderApp();
      const toggle = screen.getByRole('switch', { name: title, description });
      expect(
        container.querySelector('[data-settings-row-id="appearance.brand-theme"]')
          ?.nextElementSibling
      ).toBe(toggle.closest('[data-settings-row-id="appearance.surface-material"]'));
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(root.dataset.surfaceMaterial).toBe('matte');

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      expect(root.dataset.surfaceMaterial).toBe('crystalline');
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').surfaceMaterial).toBe(
        'crystalline'
      );

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(root.dataset.surfaceMaterial).toBe('matte');
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').surfaceMaterial).toBe('matte');
    }
  );

  it('applies persisted Reduce Motion on boot and updates MotionProvider when toggled', async () => {
    localStorage.setItem(storageKey, JSON.stringify({ reduceMotion: true, language: 'en' }));
    await useAppStore.persist.rehydrate();
    renderApp();
    const toggle = screen.getByRole('switch', { name: 'Reduce motion' });
    const config = screen.getByLabelText('Motion configuration');

    expect(root).toHaveClass('reduce-motion');
    expect(getReducedMotionPreference()).toBe('on');
    expect(config).toHaveTextContent('always');

    fireEvent.click(toggle);
    expect(root).not.toHaveClass('reduce-motion');
    expect(getReducedMotionPreference()).toBe('system');
    expect(config).toHaveTextContent('never');

    act(() => useAppStore.getState().updateSettings({ reduceMotion: true }));
    expect(root).toHaveClass('reduce-motion');
    expect(config).toHaveTextContent('always');
  });
});
