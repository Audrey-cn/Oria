import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { IpcRenderer } from 'electron';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearBrowsingHistory,
  clearCookies,
  clearDownloads,
  clearSiteData,
} from '../../electron/modules/settings-maintenance/service';
import { createNotificationsApi } from '../../electron/preload-api/notifications';
import QuickApp from '../../src/QuickApp';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import { useConfirmStore } from '../../src/shared/ui';
import { useAppStore } from '../../src/stores/useAppStore';
import { LocalDataSettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';

const browser = vi.hoisted(() => {
  const previewSession = {
    clearStorageData: vi.fn(),
    clearCache: vi.fn(),
    clearData: vi.fn(),
  };
  return {
    previewSession,
    fromPartition: vi.fn(() => previewSession),
    getAllWebContents: vi.fn(),
    defaultSession: vi.fn(() => {
      throw new Error('Browser cleanup must not access the main renderer session');
    }),
  };
});

vi.mock('electron', () => ({
  webContents: { getAllWebContents: browser.getAllWebContents },
  session: {
    fromPartition: browser.fromPartition,
    get defaultSession() {
      return browser.defaultSession();
    },
  },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('browser preview cleanup', () => {
  it.each([
    ['cookies', clearCookies, ['cookies']],
    ['site data', clearSiteData, ['localstorage', 'indexdb', 'cachestorage', 'serviceworkers']],
  ] as const)('clears %s in the isolated browser partition', async (_name, clear, storages) => {
    await expect(clear()).resolves.toEqual({ ok: true });
    expect(browser.fromPartition).toHaveBeenCalledWith('persist:browser-preview');
    expect(browser.previewSession.clearStorageData).toHaveBeenCalledWith({ storages });
    expect(browser.defaultSession).not.toHaveBeenCalled();
  });

  it('clears navigation history and HTTP cache for browser previews only', async () => {
    const previewHistory = { clear: vi.fn() };
    const mainHistory = { clear: vi.fn() };
    browser.getAllWebContents.mockReturnValue([
      {
        session: browser.previewSession,
        navigationHistory: previewHistory,
        isDestroyed: () => false,
      },
      { session: {}, navigationHistory: mainHistory, isDestroyed: () => false },
    ]);
    await expect(clearBrowsingHistory()).resolves.toEqual({ ok: true });
    expect(browser.fromPartition).toHaveBeenCalledWith('persist:browser-preview');
    expect(browser.previewSession.clearCache).toHaveBeenCalledOnce();
    expect(previewHistory.clear).toHaveBeenCalledOnce();
    expect(mainHistory.clear).not.toHaveBeenCalled();
    expect(browser.defaultSession).not.toHaveBeenCalled();
  });

  it('clears download history for the browser preview partition', async () => {
    await expect(clearDownloads()).resolves.toEqual({ ok: true });
    expect(browser.fromPartition).toHaveBeenCalledWith('persist:browser-preview');
    expect(browser.previewSession.clearData).toHaveBeenCalledWith({ dataTypes: ['downloads'] });
    expect(browser.defaultSession).not.toHaveBeenCalled();
  });
});

it('dispatches the settings event when the tray requests it', () => {
  const ipc = new EventEmitter();
  const openSettings = vi.fn();
  window.addEventListener('oria:open-settings', openSettings, { once: true });
  createNotificationsApi(ipc as unknown as IpcRenderer);
  window.dispatchEvent(new Event('oria:settings-navigation-ready'));

  try {
    ipc.emit('notifications:navigate', {}, { kind: 'open-settings' });
    expect(openSettings).toHaveBeenCalledOnce();
    expect(openSettings.mock.calls[0][0]).toBeInstanceOf(CustomEvent);
  } finally {
    window.removeEventListener('oria:open-settings', openSettings);
  }
});

it('replays an early settings request once the shell is ready', () => {
  const ipc = new EventEmitter();
  createNotificationsApi(ipc as unknown as IpcRenderer);
  ipc.emit('notifications:navigate', {}, { kind: 'open-settings' });

  const openSettings = vi.fn();
  window.addEventListener('oria:open-settings', openSettings, { once: true });
  try {
    window.dispatchEvent(new Event('oria:settings-navigation-ready'));
    expect(openSettings).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('oria:open-settings', openSettings);
  }
});

it('applies a buffered tray mode after the shell initializes its landing mode', async () => {
  const ipc = new EventEmitter();
  const notifications = createNotificationsApi(ipc as unknown as IpcRenderer);
  vi.stubGlobal('electronAPI', { notifications });
  ipc.emit('notifications:navigate', {}, { kind: 'switch-mode', mode: 'bots' });

  const { result } = renderHook(() => useBotShellMode('en'));
  await act(async () => window.dispatchEvent(new Event('oria:settings-navigation-ready')));

  expect(result.current.isBotsMode).toBe(true);
});

it('saves Companion Dream settings and Git branch prefix to the main store', () => {
  const previous = useAppStore.getState().settings;
  const saveSettings = vi.fn().mockResolvedValue({ saved: true });
  vi.stubGlobal('electronAPI', { store: { saveSettings } });
  const patch = {
    companionDreamEnabled: false,
    companionDreamDailyCap: 3,
    companionDoNotDisturb: false,
    gitBranchPrefix: '',
  } as const;

  try {
    useAppStore.getState().updateSettings({ ...patch, userName: 'Oria user' });
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith(patch);

    saveSettings.mockClear();
    useAppStore.getState().updateSettings({ companionDreamEnabled: true });
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith({ companionDreamEnabled: true });
  } finally {
    useAppStore.setState({ settings: previous });
  }
});

it('shows the local export path and clears the busy state', async () => {
  let finishExport!: (result: { ok: boolean; filePath: string }) => void;
  const exportData = vi.fn(
    () =>
      new Promise((resolve) => {
        finishExport = resolve;
      })
  );
  vi.stubGlobal('electronAPI', { settingsMaintenance: { exportData } });
  render(createElement(LocalDataSettingsSection, { language: 'en' }));

  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Exporting…' }).disabled).toBe(true);
  await act(async () => finishExport({ ok: true, filePath: '/tmp/oria-data.json' }));
  expect(screen.getByRole('status').textContent).toContain('/tmp/oria-data.json');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Export' }).disabled).toBe(false);
});

it('reports a failed local cache clear after confirmation', async () => {
  const clearCache = vi.fn().mockResolvedValue({ ok: false, error: 'Cache directory is locked.' });
  vi.stubGlobal('electronAPI', { settingsMaintenance: { clearCache } });
  render(createElement(LocalDataSettingsSection, { language: 'en' }));

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(clearCache).not.toHaveBeenCalled();
  await act(async () => useConfirmStore.getState().resolveConfirm(true));
  expect(screen.getByRole('alert').textContent).toBe('Cache directory is locked.');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(false);
});

describe('classic Quick window auto-close', () => {
  it.each(['Escape', 'blur', 'submit', 'hidden'])('cancels the close after %s', async (action) => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const toggleQuickWindow = vi.fn();
    let finish!: (data: { content: string }) => void;
    vi.stubGlobal('electronAPI', {
      toggleQuickWindow,
      sendQuickMessage: vi.fn().mockResolvedValue(undefined),
      agent: {
        onFinish: (listener: typeof finish) => {
          finish = listener;
        },
      },
    });
    render(createElement(QuickApp));
    act(() => finish({ content: 'Done' }));
    const input = screen.getByRole('textbox');

    switch (action) {
      case 'Escape':
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(toggleQuickWindow).toHaveBeenCalledOnce();
        break;
      case 'blur':
        fireEvent.blur(window);
        break;
      case 'submit':
        fireEvent.change(input, { target: { value: 'Next question' } });
        await act(async () => {
          fireEvent.keyDown(input, { key: 'Enter' });
        });
        break;
      case 'hidden':
        visibility.mockReturnValue('hidden');
        break;
    }

    toggleQuickWindow.mockClear();
    act(() => vi.advanceTimersByTime(3000));
    expect(toggleQuickWindow).not.toHaveBeenCalled();
  });
});
