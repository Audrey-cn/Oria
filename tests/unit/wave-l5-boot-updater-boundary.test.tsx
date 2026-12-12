import { EventEmitter } from 'node:events';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { IpcRenderer } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import packageMetadata from '../../package.json';
import { AutoUpdaterService } from '../../electron/modules/auto-updater/service';
import { createAutoUpdaterApi } from '../../electron/preload-api/auto-updater';
import { AboutSettingsSection } from '../../src/features/settings-maintenance/ui/AboutSettingsSection';
import { AppBootSplash } from '../../src/modules/oria-shell/components/AppBootSplash';
import { OriaCoreInitializationGate } from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import { i18n } from '../../src/shared/i18n';
import { ErrorBoundary } from '../../src/shared/ui/ErrorBoundary';
import { useAppStore } from '../../src/stores/useAppStore';

const getAllWindows = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0' },
  BrowserWindow: { getAllWindows },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('startup recovery', () => {
  it('opens the repair shell from a failed initialization without waiting at the boot splash', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCoreInitialization: {
        status: async () => ({
          initialized: false,
          busy: false,
          sourceAvailable: false,
          error: 'Oria Core runtime is unavailable.',
        }),
      },
      oriaCoreRuntime: { getStatus: async () => ({ state: 'invalid' }) },
    });

    render(
      <OriaCoreInitializationGate language="en" renderFirstRun={() => <p>First-run wizard</p>}>
        <AppBootSplash language="en">
          <p>Repair shell</p>
        </AppBootSplash>
      </OriaCoreInitializationGate>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Enter Repair Mode' }));
    expect(screen.getByText('Repair shell')).toBeTruthy();
    expect(screen.queryByText('First-run wizard')).toBeNull();
  });
});

describe('ErrorBoundary', () => {
  it('renders its children again when Retry is clicked after a render error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;
    function Child() {
      if (shouldThrow) throw new Error('Test render failure');
      return <p>Recovered child</p>;
    }

    render(
      <ErrorBoundary>
        <Child />
      </ErrorBoundary>
    );

    expect(screen.getByText('Test render failure')).toBeTruthy();
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.oriaCoreInit.retry') }));
    expect(screen.getByText('Recovered child')).toBeTruthy();
    expect(screen.queryByText('Test render failure')).toBeNull();
  });
});

describe('auto-updater', () => {
  it('broadcasts events to live windows, even after the original window closes', async () => {
    const closed = { isDestroyed: () => true, webContents: { send: vi.fn() } };
    const detached = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => true, send: vi.fn() },
    };
    const live = () => ({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: vi.fn() },
    });
    const primary = live();
    const secondary = live();
    getAllWindows.mockReturnValue([closed, detached, primary, secondary]);
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      json: async () => [{ tag_name: 'v2.0.0', draft: false, body: 'Release notes' }],
    }));
    const service = new AutoUpdaterService();

    service.initialize();
    await service.checkForUpdates();

    expect(closed.webContents.send).not.toHaveBeenCalled();
    expect(detached.webContents.send).not.toHaveBeenCalled();
    for (const liveWindow of [primary, secondary]) {
      expect(liveWindow.webContents.send).toHaveBeenCalledWith('auto-updater:update-available', {
        version: '2.0.0',
        canInstall: false,
      });
    }
  });

  it.each([
    ['onUpdateAvailable', 'auto-updater:update-available', [{ version: '2.0.0' }]],
    ['onUpdateNotAvailable', 'auto-updater:update-not-available', []],
    [
      'onDownloadProgress',
      'auto-updater:download-progress',
      [{ percent: 50, bytesPerSecond: 10, transferred: 5, total: 10 }],
    ],
    ['onUpdateDownloaded', 'auto-updater:update-downloaded', []],
    ['onError', 'auto-updater:error', [{ message: 'Update failed' }]],
  ] as const)('%s keeps sibling subscribers when one unsubscribes', (subscribe, channel, args) => {
    const ipc = new EventEmitter();
    const removeAllListeners = vi.spyOn(ipc, 'removeAllListeners');
    const api = createAutoUpdaterApi(ipc as unknown as IpcRenderer);
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = api[subscribe](first);
    const unsubscribeSecond = api[subscribe](second);

    unsubscribeFirst();
    ipc.emit(channel, {}, ...args);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith(...args);
    expect(removeAllListeners).not.toHaveBeenCalled();
    unsubscribeSecond();
    expect(ipc.listenerCount(channel)).toBe(0);
  });

  it('uses the main process release decision and only opens the fixed releases page', async () => {
    const checkForUpdates = vi.fn().mockResolvedValue({
      status: 'available',
      available: true,
      version: '2.0.0-beta.2',
      canInstall: false,
      html_url: 'https://example.invalid/release',
    });
    const fetchRelease = vi.fn();
    const openExternalUrl = vi.fn();
    vi.stubGlobal('fetch', fetchRelease);
    vi.stubGlobal('electronAPI', { openExternalUrl, autoUpdater: { checkForUpdates } });
    render(
      <AboutSettingsSection
        settings={{ ...useAppStore.getState().settings, language: 'en' }}
        t={{}}
        onUpdate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.about.updateCheck') }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download manually' }));

    expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(fetchRelease).not.toHaveBeenCalled();
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(
      'https://github.com/Audrey-cn/Oria/releases'
    );
  });
});

describe('desktop packaging', () => {
  it('unpacks the native get-windows executable', () => {
    expect(packageMetadata.build.asarUnpack).toContain('node_modules/get-windows/**/*');
  });

  it('builds the macOS archive used by the updater', () => {
    expect(packageMetadata.build.mac.target).toEqual(['dmg', 'zip']);
  });
});
