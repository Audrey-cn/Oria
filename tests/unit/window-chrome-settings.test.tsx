import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import {
  clampTranslucency,
  KEEP_AWAKE_STORAGE_KEY,
  readStoredKeepAwake,
  readStoredTranslucency,
  TRANSLUCENCY_STORAGE_KEY,
} from '../../src/widgets/settings-shell/ui/useWindowChromePrefs';
import type { AppSettings } from '../../src/types';

const settings: AppSettings = {
  theme: 'auto',
  language: 'en',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

function createFakeStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => store.clear()),
  };
}

type FakeStorage = ReturnType<typeof createFakeStorage>;

function createChromeBridge() {
  return {
    setTranslucency: vi.fn(),
    setKeepAwake: vi.fn(),
  };
}

type ChromeBridge = ReturnType<typeof createChromeBridge>;

function stubWindow(bridge?: Partial<ChromeBridge>, storage?: FakeStorage): void {
  vi.stubGlobal('window', {
    ...(bridge ? { electronAPI: bridge } : {}),
    ...(storage ? { localStorage: storage } : {}),
  });
}

async function renderPanel(
  section: 'general' | 'appearance',
  overrides?: Partial<AppSettings>
): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(
      <SettingsPanel
        isOpen
        inline
        settings={{ ...settings, ...overrides }}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );
  });
  if (!renderer) throw new Error('renderer not created');
  const item = renderer.root.findByProps({
    [section === 'appearance' ? 'data-settings-tab' : 'data-settings-nav-item']: section,
  });
  await act(async () => item.props.onClick());
  return renderer;
}

async function settle(): Promise<void> {
  await act(async () => undefined);
  await act(async () => undefined);
}

function markupText(renderer: RenderedTree): string {
  return JSON.stringify(renderer.toJSON());
}

function rangeInputs(renderer: RenderedTree) {
  return renderer.root.findAll((node) => node.type === 'input' && node.props.type === 'range');
}

function findSwitchByTitle(renderer: RenderedTree, title: string) {
  const switches = renderer.root.findAllByProps({ role: 'switch' });
  return switches.find((sw) => {
    const labelId = sw.props['aria-labelledby'];
    if (!labelId) return false;
    return renderer.root
      .findAllByProps({ id: labelId })
      .some((label) => JSON.stringify(label.children).includes(title));
  });
}

function percentReadout(renderer: RenderedTree) {
  return renderer.root.find(
    (node) => typeof node.type === 'string' && (node.props.className ?? '').includes('tabular-nums')
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('window-chrome pref pure logic', () => {
  it('uses Oria storage key names', () => {
    expect(TRANSLUCENCY_STORAGE_KEY).toBe('oria:desktop-translucency:v1');
    expect(KEEP_AWAKE_STORAGE_KEY).toBe('oria:desktop-keep-awake:v1');
  });

  it('clamps translucency exactly like the official renderer', () => {
    expect(clampTranslucency(0)).toBe(0);
    expect(clampTranslucency(100)).toBe(100);
    expect(clampTranslucency(47.4)).toBe(47);
    expect(clampTranslucency(47.6)).toBe(48);
    expect(clampTranslucency(-5)).toBe(0);
    expect(clampTranslucency(250)).toBe(100);
  });

  it('reads stored translucency with the official Number() semantics', () => {
    const storage = createFakeStorage();
    stubWindow(undefined, storage);

    storage.store.set('hermes.desktop.translucency.v1', '35');
    expect(readStoredTranslucency()).toBe(35);
    expect(storage.store.get(TRANSLUCENCY_STORAGE_KEY)).toBe('35');
    storage.store.delete('hermes.desktop.translucency.v1');

    storage.store.set(TRANSLUCENCY_STORAGE_KEY, '150');
    expect(readStoredTranslucency()).toBe(100);

    storage.store.set(TRANSLUCENCY_STORAGE_KEY, 'abc');
    expect(readStoredTranslucency()).toBe(0);

    storage.store.set(TRANSLUCENCY_STORAGE_KEY, '');
    expect(readStoredTranslucency()).toBe(0);

    storage.store.delete(TRANSLUCENCY_STORAGE_KEY);
    expect(readStoredTranslucency()).toBe(0);
  });

  it('reads stored keep-awake with the official === "true" semantics', () => {
    const storage = createFakeStorage();
    stubWindow(undefined, storage);

    storage.store.set('hermes.desktop.keepAwake.v1', 'true');
    expect(readStoredKeepAwake()).toBe(true);
    expect(storage.store.get(KEEP_AWAKE_STORAGE_KEY)).toBe('true');
    storage.store.delete('hermes.desktop.keepAwake.v1');

    storage.store.set(KEEP_AWAKE_STORAGE_KEY, 'false');
    expect(readStoredKeepAwake()).toBe(false);

    storage.store.set(KEEP_AWAKE_STORAGE_KEY, 'yes');
    expect(readStoredKeepAwake()).toBe(false);

    storage.store.delete(KEEP_AWAKE_STORAGE_KEY);
    expect(readStoredKeepAwake()).toBe(false);
  });

  it('falls back to defaults when storage access throws', () => {
    stubWindow(undefined, {
      store: new Map(),
      getItem: vi.fn(() => {
        throw new Error('storage disabled');
      }),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });

    expect(readStoredTranslucency()).toBe(0);
    expect(readStoredKeepAwake()).toBe(false);
  });
});

describe('SettingsPanel translucency slider', () => {
  it('groups General and Appearance content into their semantic shared-card sections', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    stubWindow(bridge, storage);

    const general = await renderPanel('general');
    await settle();
    expect(markupText(general)).not.toContain('Application');
    expect(markupText(general)).toContain('Notifications');
    // 543f3d8b3 intentionally removed notification history from General settings.
    expect(
      general.root.findAllByProps({ 'data-settings-row-id': 'general.notification-history' })
    ).toHaveLength(0);
    expect(
      general.root.findByProps({ 'data-settings-row-id': 'general.notifications' })
    ).toBeTruthy();
    const delivery = general.root.findByProps({ 'data-settings-row-id': 'general.notifications' });
    expect(delivery.findAllByProps({ role: 'switch' })).toHaveLength(1);
    expect(markupText(general)).toContain('Chat behavior');
    expect(
      general.root.findAllByProps({ 'data-settings-row-id': 'appearance.theme' })
    ).toHaveLength(0);
    const more = general.root.findByProps({ 'data-settings-more-preferences': true });
    expect(more.type).toBe('div');
    expect(more.props.open).not.toBe(true);
    expect(more.findAllByProps({ 'data-settings-row-id': 'appearance.theme' })).toHaveLength(0);
    expect(more.findAllByProps({ 'data-settings-row-id': 'appearance.translucency' })).toHaveLength(
      0
    );
    expect(more.findByProps({ 'data-settings-row-id': 'appearance.keep-awake' })).toBeTruthy();
    expect(more.findByProps({ 'data-settings-row-id': 'composer.tab-rewrite' })).toBeTruthy();
    await act(async () => general.unmount());

    const appearance = await renderPanel('appearance');
    await settle();
    const primaryAppearance = appearance.root.findByProps({ 'data-settings-view': 'appearance' });
    expect(
      primaryAppearance.findByProps({ 'data-settings-row-id': 'appearance.theme' })
    ).toBeTruthy();
    expect(markupText(appearance)).toContain('Theme');
    expect(markupText(appearance)).toContain('Application');
    expect(
      primaryAppearance.findByProps({ 'data-settings-row-id': 'appearance.reduce-motion' })
    ).toBeTruthy();
    expect(
      primaryAppearance.findByProps({ 'data-settings-row-id': 'appearance.show-line-numbers' })
    ).toBeTruthy();
    expect(markupText(appearance)).not.toContain('Density and zoom');
    expect(markupText(appearance)).not.toContain('Window chrome');
    await act(async () => appearance.unmount());
  });

  it('renders the row, reflects the stored value, and mirrors changes to the bridge', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    storage.store.set(TRANSLUCENCY_STORAGE_KEY, '35');
    stubWindow(bridge, storage);

    const renderer = await renderPanel('appearance');
    await settle();

    expect(markupText(renderer)).toContain('Window Translucency');
    const sliders = rangeInputs(renderer);
    expect(sliders).toHaveLength(1);
    expect(sliders[0].props.min).toBe(0);
    expect(sliders[0].props.max).toBe(100);
    expect(sliders[0].props.step).toBe(5);
    expect(sliders[0].props.value).toBe(35);
    expect(sliders[0].props['aria-label']).toBe('Window Translucency');
    expect(percentReadout(renderer).children).toEqual(['35', '%']);

    await act(async () => {
      sliders[0].props.onChange({ target: { value: '60' } });
    });

    expect(bridge.setTranslucency).toHaveBeenCalledTimes(1);
    expect(bridge.setTranslucency).toHaveBeenCalledWith({ intensity: 60 });
    expect(storage.store.get(TRANSLUCENCY_STORAGE_KEY)).toBe('60');
    expect(rangeInputs(renderer)[0].props.value).toBe(60);
    expect(percentReadout(renderer).children).toEqual(['60', '%']);

    await act(async () => renderer.unmount());
  });

  it('clamps out-of-range input before persisting and sending', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    stubWindow(bridge, storage);

    const renderer = await renderPanel('appearance');
    await settle();

    await act(async () => {
      rangeInputs(renderer)[0].props.onChange({ target: { value: '250' } });
    });

    expect(bridge.setTranslucency).toHaveBeenCalledWith({ intensity: 100 });
    expect(storage.store.get(TRANSLUCENCY_STORAGE_KEY)).toBe('100');
    expect(rangeInputs(renderer)[0].props.value).toBe(100);

    await act(async () => renderer.unmount());
  });

  it('renders localized zh copy', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    stubWindow(bridge, storage);

    const renderer = await renderPanel('appearance', { language: 'zh' });
    await settle();

    expect(markupText(renderer)).toContain('窗口透明');

    await act(async () => renderer.unmount());
  });

  it('omits the row fail-closed when the translucency bridge is missing', async () => {
    const storage = createFakeStorage();
    // No electronAPI at all — web/no-bridge build.
    stubWindow(undefined, storage);

    const renderer = await renderPanel('appearance');
    await settle();

    expect(markupText(renderer)).not.toContain('Window Translucency');
    expect(rangeInputs(renderer)).toHaveLength(0);
    // The rest of the appearance section still renders.
    expect(markupText(renderer)).toContain('Theme');

    await act(async () => renderer.unmount());
  });
});

describe('SettingsPanel keep-awake toggle', () => {
  it('renders the row from storage and mirrors toggles to the bridge', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    storage.store.set(KEEP_AWAKE_STORAGE_KEY, 'true');
    stubWindow(bridge, storage);

    const renderer = await renderPanel('general');
    await settle();

    expect(markupText(renderer)).toContain('Keep computer awake');
    const toggle = findSwitchByTitle(renderer, 'Keep computer awake');
    expect(toggle).toBeTruthy();
    expect(toggle!.props['aria-checked']).toBe(true);

    await act(async () => {
      toggle!.props.onClick();
    });

    expect(bridge.setKeepAwake).toHaveBeenCalledTimes(1);
    expect(bridge.setKeepAwake).toHaveBeenCalledWith(false);
    expect(storage.store.get(KEEP_AWAKE_STORAGE_KEY)).toBe('false');
    expect(findSwitchByTitle(renderer, 'Keep computer awake')!.props['aria-checked']).toBe(false);

    await act(async () => renderer.unmount());
  });

  it('defaults to off and persists "true" when enabled', async () => {
    const bridge = createChromeBridge();
    const storage = createFakeStorage();
    stubWindow(bridge, storage);

    const renderer = await renderPanel('general');
    await settle();

    const toggle = findSwitchByTitle(renderer, 'Keep computer awake');
    expect(toggle).toBeTruthy();
    expect(toggle!.props['aria-checked']).toBe(false);

    await act(async () => {
      toggle!.props.onClick();
    });

    expect(bridge.setKeepAwake).toHaveBeenCalledWith(true);
    expect(storage.store.get(KEEP_AWAKE_STORAGE_KEY)).toBe('true');

    await act(async () => renderer.unmount());
  });

  it('omits the row fail-closed when the keep-awake bridge is missing', async () => {
    const storage = createFakeStorage();
    // Translucency present, keep-awake absent: the gates are independent.
    stubWindow({ setTranslucency: vi.fn() }, storage);

    const renderer = await renderPanel('general');
    await settle();

    expect(markupText(renderer)).not.toContain('Keep computer awake');
    // Other general preferences remain available.
    expect(markupText(renderer)).toContain('Tab smart rewrite');

    await act(async () => renderer.unmount());
  });
});
