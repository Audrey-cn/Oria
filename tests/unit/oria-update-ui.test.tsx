import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AboutSettingsSection } from '../../src/features/settings-maintenance/ui/AboutSettingsSection';
import { AppUpdateNotice } from '../../src/shared/ui/AppUpdateNotice';
import type { AppSettings } from '../../src/types';

const available = { available: true, status: 'available', version: '2.0.0', canInstall: true };

function updater() {
  const events = new EventEmitter();
  const subscribe = (event: string) => (listener: () => void) => {
    events.on(event, listener);
    return () => events.off(event, listener);
  };
  const api = {
    checkForUpdates: vi.fn().mockResolvedValue(available),
    downloadUpdate: vi.fn().mockResolvedValue(true),
    quitAndInstall: vi.fn().mockResolvedValue(true),
    isEnabled: vi.fn().mockResolvedValue(true),
    onUpdateAvailable: subscribe('available'),
    onUpdateNotAvailable: subscribe('current'),
    onDownloadProgress: subscribe('progress'),
    onUpdateDownloaded: subscribe('downloaded'),
    onError: subscribe('error'),
  };
  vi.stubGlobal('electronAPI', { autoUpdater: api });
  return { api, events };
}

function about(language = 'en') {
  return <AboutSettingsSection settings={{ language } as AppSettings} t={{}} onUpdate={vi.fn()} />;
}

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
});

describe('Oria update reminders', () => {
  it('waits for startup, checks once, and remembers dismissal for that release across navigation', async () => {
    vi.useFakeTimers();
    vi.stubEnv('PROD', true);
    const { api, events } = updater();
    const openAbout = vi.fn();
    const prompt = <AppUpdateNotice language="zh" settingsOpen={false} onOpenAbout={openAbout} />;
    const first = render(prompt);
    expect(api.checkForUpdates).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText('发现新版本 v2.0.0')).toBeTruthy();
    expect(api.downloadUpdate).not.toHaveBeenCalled();
    click('关闭更新提醒');
    first.unmount();
    render(prompt);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(api.checkForUpdates).toHaveBeenCalledOnce();
    expect(screen.queryByText('查看更新')).toBeNull();
    act(() => {
      events.emit('available', { ...available, version: '2.1.0' });
    });
    click('查看更新');
    expect(openAbout).toHaveBeenCalledOnce();
    expect(api.downloadUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [false, true],
    [true, false],
  ])(
    'skips development and unpackaged runs (production=%s, enabled=%s)',
    async (production, enabled) => {
      vi.useFakeTimers();
      vi.stubEnv('PROD', production);
      const { api } = updater();
      api.isEnabled.mockResolvedValue(enabled);
      render(<AppUpdateNotice language="en" settingsOpen={false} onOpenAbout={vi.fn()} />);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(api.checkForUpdates).not.toHaveBeenCalled();
    }
  );

  it('honors the installed version and separates failed checks from a current version', async () => {
    const { api } = updater();
    vi.stubGlobal('electronAPI', { autoUpdater: api, getAppVersion: async () => '1.8.7' });
    api.checkForUpdates
      .mockResolvedValueOnce({ available: false, status: 'error' })
      .mockResolvedValueOnce({ available: false, status: 'current', version: '1.8.6' });
    render(about());
    expect(await screen.findByText('v1.8.7')).toBeTruthy();
    click('Check for updates');
    expect((await screen.findByRole('alert')).textContent).toContain('Check failed');
    expect(screen.queryByText('Up to date')).toBeNull();
    click('Check for updates');
    expect(await screen.findByText('Up to date')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Download update')).toBeNull();
  });

  it('shares progress across Settings visits and waits for explicit restart confirmation', async () => {
    const { api, events } = updater();
    let resolveDownload!: (ok: boolean) => void;
    api.downloadUpdate.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveDownload = resolve;
      })
    );
    const shell = render(<AppUpdateNotice language="en" settingsOpen onOpenAbout={vi.fn()} />);
    const page = render(about());
    click('Check for updates');
    fireEvent.click(await screen.findByRole('button', { name: 'Download update' }));
    expect(api.downloadUpdate).toHaveBeenCalledOnce();
    expect(events.listenerCount('progress')).toBe(1);
    page.unmount();
    act(() => {
      events.emit('progress', { percent: 47.6 });
    });
    const next = render(about());
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('47');
    await act(async () => {
      events.emit('downloaded');
      events.emit('progress', { percent: 90 });
      resolveDownload(true);
    });
    expect(api.quitAndInstall).not.toHaveBeenCalled();
    click('Restart and install v2.0.0');
    expect(screen.getByRole('alertdialog').textContent).toContain('Save your work');
    click('Later');
    expect(api.quitAndInstall).not.toHaveBeenCalled();
    click('Restart and install v2.0.0');
    click('Restart and install now');
    expect(api.quitAndInstall).toHaveBeenCalledOnce();
    expect(screen.getByText('Restarting…')).toBeTruthy();
    next.unmount();
    shell.unmount();
    expect(events.listenerCount('progress')).toBe(0);
  });

  it('recovers a running transfer, ignores a stale completion after failure and offers recheck', async () => {
    const { api, events } = updater();
    api.checkForUpdates.mockResolvedValueOnce({ ...available, status: 'downloading', percent: 27 });
    render(about('zh'));
    click('检查更新');
    expect((await screen.findByRole('progressbar')).getAttribute('value')).toBe('27');
    act(() => {
      events.emit('error', { message: 'internal error' });
      events.emit('downloaded');
    });
    expect(screen.getByRole('alert').textContent).toContain('下载失败');
    expect(screen.queryByText('internal error')).toBeNull();
    expect(screen.queryByText(/重启并安装/)).toBeNull();
    click('检查更新');
    expect(await screen.findByText('下载更新')).toBeTruthy();
    expect(api.downloadUpdate).not.toHaveBeenCalled();
  });

  it('treats a rejected transfer as a failed download, without prompting to restart', async () => {
    const { api } = updater();
    api.downloadUpdate.mockRejectedValueOnce(new Error('offline'));
    render(about());
    click('Check for updates');
    fireEvent.click(await screen.findByRole('button', { name: 'Download update' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Download failed');
    expect(screen.queryByText(/Restart and install/)).toBeNull();
    expect(api.quitAndInstall).not.toHaveBeenCalled();
  });

  it.each(['windows', 'macos', 'linux', 'unknown'])(
    'offers a backup guide and a separate install decision on %s',
    async (os) => {
      const { api } = updater();
      vi.stubGlobal('electronAPI', {
        autoUpdater: api,
        getAppVersion: async () => '1.0.0-beta.15',
        platformDetect: { getInfo: async () => (os === 'unknown' ? null : { os }) },
      });
      api.checkForUpdates.mockResolvedValue({
        ...available,
        status: 'ready',
        version: '1.0.0-beta.16',
      });
      render(about());
      click('Check for updates');
      fireEvent.click(
        await screen.findByText(/Backup and rollback guide.*v1.0.0-beta.15 → v1.0.0-beta.16/)
      );
      expect(api.quitAndInstall).not.toHaveBeenCalled();
      click('Restart and install v1.0.0-beta.16');
      const message = screen.getByRole('alertdialog').textContent;
      expect(message).toContain('quit Oria and its gateway');
      expect(message).toContain('entire user data folder and workspace');
      if (os === 'windows' || os === 'unknown')
        expect(message).toContain('Windows rollback requires the pre-upgrade offline backup');
      else expect(message).not.toContain('Windows');
      click('Later');
      expect(api.quitAndInstall).not.toHaveBeenCalled();
    }
  );

  it('keeps recheck and manual download available when the installer refuses to start', async () => {
    const { api } = updater();
    api.checkForUpdates.mockResolvedValue({ ...available, status: 'ready' });
    api.quitAndInstall.mockResolvedValue(false);
    render(about());
    click('Check for updates');
    fireEvent.click(await screen.findByRole('button', { name: 'Restart and install v2.0.0' }));
    click('Restart and install now');
    expect((await screen.findByRole('alert')).textContent).toContain('Could not restart');
    expect(button('Check for updates')).toBeTruthy();
    expect(button('Download manually')).toBeTruthy();
    expect(api.downloadUpdate).not.toHaveBeenCalled();
  });

  it('shows the fixed release link if the system browser fails to open', async () => {
    const { api } = updater();
    api.checkForUpdates.mockResolvedValue({ ...available, canInstall: false });
    vi.stubGlobal('electronAPI', {
      autoUpdater: api,
      openExternalUrl: vi.fn().mockRejectedValue(new Error('offline')),
    });
    render(about());
    click('Check for updates');
    fireEvent.click(await screen.findByRole('button', { name: 'Download manually' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'https://github.com/Audrey-cn/Oria/releases'
    );
  });

  it('offers only manual download in a detached thread even with a native offer', async () => {
    window.history.replaceState({}, '', '/?windowType=thread');
    const { api } = updater();
    render(about());
    click('Check for updates');
    expect(await screen.findByText('Download manually')).toBeTruthy();
    expect(screen.queryByText('Download update')).toBeNull();
    expect(api.checkForUpdates).not.toHaveBeenCalled();
    expect(api.downloadUpdate).not.toHaveBeenCalled();
  });
});
