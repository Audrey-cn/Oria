import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import {
  DEFAULT_ZOOM_PERCENT,
  matchUiScalePreset,
  UI_SCALE_OPTIONS,
  UI_SCALE_PRESETS,
} from '../../src/widgets/settings-shell/ui/useZoomPercent';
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

type ZoomChangedListener = (payload: { level: number; percent: number }) => void;

function createZoomBridge(initialPercent = DEFAULT_ZOOM_PERCENT) {
  const listeners: ZoomChangedListener[] = [];
  return {
    get: vi.fn(async () => ({ ok: true, level: 0, percent: initialPercent })),
    setPercent: vi.fn(),
    onChanged: vi.fn((callback: ZoomChangedListener) => {
      listeners.push(callback);
      return () => {
        const index = listeners.indexOf(callback);
        if (index >= 0) listeners.splice(index, 1);
      };
    }),
    emitChanged(percent: number) {
      for (const listener of [...listeners]) listener({ level: 0, percent });
    },
    listenerCount: () => listeners.length,
  };
}

type ZoomBridge = ReturnType<typeof createZoomBridge>;

function stubWindowWithZoom(bridge?: ZoomBridge): void {
  vi.stubGlobal('window', { electronAPI: bridge ? { zoom: bridge } : {} });
}

async function renderAppearancePanel(overrides?: Partial<AppSettings>): Promise<RenderedTree> {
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
  const appearance = renderer.root.findByProps({ 'data-settings-tab': 'appearance' });
  await act(async () => appearance.props.onClick());
  return renderer;
}

async function settle(): Promise<void> {
  await act(async () => undefined);
  await act(async () => undefined);
}

function markupText(renderer: RenderedTree): string {
  return JSON.stringify(renderer.toJSON());
}

function radioButtons(renderer: RenderedTree) {
  return renderer.root
    .findByProps({ 'data-settings-row-id': 'appearance.ui-scale' })
    .findAllByProps({ role: 'radio' });
}

function checkedRadioLabels(renderer: RenderedTree): string[] {
  return radioButtons(renderer)
    .filter((radio) => radio.props['aria-checked'] === true)
    .map((radio) => JSON.stringify(radio.children));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UI scale pure logic', () => {
  it('exposes the official preset list exactly', () => {
    expect(UI_SCALE_PRESETS).toEqual(['90', '100', '110', '125', '150', '175']);
  });

  it('derives selector options whose ids double as percent labels', () => {
    expect(UI_SCALE_OPTIONS).toEqual(
      UI_SCALE_PRESETS.map((preset) => ({ value: preset, label: `${preset}%` }))
    );
  });

  it('mirrors the 100% default', () => {
    expect(DEFAULT_ZOOM_PERCENT).toBe(100);
  });

  it('matches a preset only on an exact percent', () => {
    for (const preset of UI_SCALE_PRESETS) {
      expect(matchUiScalePreset(Number(preset))).toBe(preset);
    }
  });

  it('returns null between presets and for out-of-range percents', () => {
    for (const percent of [0, 89, 95, 105, 117.6, 130, 200, Number.NaN]) {
      expect(matchUiScalePreset(percent)).toBeNull();
    }
  });
});

describe('SettingsPanel UI Scale row', () => {
  it('reflects the percent reported by zoom.get() and highlights the exact preset', async () => {
    const bridge = createZoomBridge(110);
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();

    expect(bridge.get).toHaveBeenCalledTimes(1);
    expect(markupText(renderer)).toContain('UI Scale');
    expect(markupText(renderer)).toContain('Current: 110%.');
    expect(checkedRadioLabels(renderer)).toEqual([JSON.stringify(['110%'])]);

    act(() => renderer.unmount());
  });

  it('highlights no preset when the percent lands between presets', async () => {
    const bridge = createZoomBridge(95);
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();

    expect(markupText(renderer)).toContain('Current: 95%.');
    expect(checkedRadioLabels(renderer)).toEqual([]);

    act(() => renderer.unmount());
  });

  it('calls zoom.setPercent with the preset number without optimistic mirror updates', async () => {
    const bridge = createZoomBridge(100);
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();

    const preset125 = radioButtons(renderer).find(
      (radio) => JSON.stringify(radio.children) === JSON.stringify(['125%'])
    );
    expect(preset125).toBeTruthy();

    await act(async () => {
      preset125!.props.onClick();
    });

    expect(bridge.setPercent).toHaveBeenCalledTimes(1);
    expect(bridge.setPercent).toHaveBeenCalledWith(125);
    // The row only moves when zoom:changed comes back from main.
    expect(markupText(renderer)).toContain('Current: 100%.');
    expect(checkedRadioLabels(renderer)).toEqual([JSON.stringify(['100%'])]);

    act(() => renderer.unmount());
  });

  it('tracks zoom:changed events from menu/shortcut/wheel paths', async () => {
    const bridge = createZoomBridge(90);
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();
    expect(bridge.onChanged).toHaveBeenCalledTimes(1);

    act(() => {
      bridge.emitChanged(150);
    });

    expect(markupText(renderer)).toContain('Current: 150%.');
    expect(checkedRadioLabels(renderer)).toEqual([JSON.stringify(['150%'])]);

    await act(async () => {
      renderer.unmount();
    });
    expect(bridge.listenerCount()).toBe(0);
  });

  it('keeps the ship default when zoom.get() rejects', async () => {
    const bridge = createZoomBridge();
    bridge.get.mockRejectedValueOnce(new Error('bridge unavailable'));
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();

    expect(markupText(renderer)).toContain('Current: 100%.');
    expect(checkedRadioLabels(renderer)).toEqual([JSON.stringify(['100%'])]);

    act(() => renderer.unmount());
  });

  it('keeps the ship default on a not-ok zoom.get() envelope', async () => {
    const bridge = createZoomBridge();
    bridge.get.mockResolvedValueOnce({ ok: false, level: 0, percent: 175 });
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel();
    await settle();

    expect(markupText(renderer)).toContain('Current: 100%.');

    act(() => renderer.unmount());
  });

  it('omits the row fail-closed when the zoom bridge is missing', async () => {
    stubWindowWithZoom(undefined);

    const renderer = await renderAppearancePanel();
    await settle();

    expect(markupText(renderer)).not.toContain('UI Scale');
    // The rest of the appearance section still renders.
    expect(markupText(renderer)).toContain('Theme');
    expect(markupText(renderer)).toContain('Reduce motion');

    act(() => renderer.unmount());
  });

  it('renders localized zh copy with the live percent', async () => {
    const bridge = createZoomBridge(125);
    stubWindowWithZoom(bridge);

    const renderer = await renderAppearancePanel({ language: 'zh' });
    await settle();

    expect(markupText(renderer)).toContain('界面缩放');
    expect(markupText(renderer)).toContain('当前：125%');

    act(() => renderer.unmount());
  });
});
