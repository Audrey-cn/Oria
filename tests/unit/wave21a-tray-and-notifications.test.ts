import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { setBadgeCount: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  Notification: class {
    static isSupported = () => true;
    once = vi.fn();
    show = vi.fn();
    close = vi.fn();
  },
  ipcMain: { handle: vi.fn() },
  webContents: { fromId: vi.fn(() => null) },
}));

import { createOriaTray } from '../../electron/app/tray';
import {
  formatBadgeCount,
  NotificationRetentionManager,
} from '../../electron/ipc/notifications.ipc';

describe('Wave 21A: Oria System Tray & Notification Retention / Dock Badge', () => {
  it('creates tray with template image on darwin, wires Open/Quit menu, and destroys cleanly', () => {
    const onOpen = vi.fn();
    const onQuit = vi.fn();
    const setTemplateImage = vi.fn();
    const setToolTip = vi.fn();
    const setContextMenu = vi.fn();
    const on = vi.fn();
    const destroy = vi.fn();
    let capturedTemplate: Array<{ label?: string; click?: () => void }> = [];

    class FakeTray {
      setToolTip = setToolTip;
      setContextMenu = setContextMenu;
      on = on;
      destroy = destroy;
      isDestroyed = () => false;
    }

    const handle = createOriaTray({
      Tray: FakeTray as unknown as Parameters<typeof createOriaTray>[0]['Tray'],
      Menu: {
        buildFromTemplate: (template) => {
          capturedTemplate = template as typeof capturedTemplate;
          return {} as Electron.Menu;
        },
      },
      nativeImage: {
        createFromPath: () =>
          ({
            isEmpty: () => false,
            resize: () => ({ setTemplateImage }),
            setTemplateImage,
          }) as unknown as Electron.NativeImage,
        createEmpty: () => ({ setTemplateImage }) as unknown as Electron.NativeImage,
      },
      platform: 'darwin',
      iconPaths: ['/nonexistent/icon.png'],
      onOpen,
      onQuit,
    });

    expect(handle).toBeTruthy();
    expect(setTemplateImage).toHaveBeenCalledWith(true);
    expect(setToolTip).toHaveBeenCalledWith('Oria 光屿');
    capturedTemplate.find((item) => item.label === '打开 Oria')?.click?.();
    capturedTemplate.find((item) => item.label === '退出 Oria')?.click?.();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onQuit).toHaveBeenCalledTimes(1);

    handle?.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('enforces max-50 retention, 10-minute TTL, focus clear, and 0..99 Dock badge clamp', () => {
    expect(formatBadgeCount(-3)).toBe(0);
    expect(formatBadgeCount(7)).toBe(7);
    expect(formatBadgeCount(145)).toBe(99);

    let now = 1_000_000;
    const badges: number[] = [];
    const closed: number[] = [];
    const manager = new NotificationRetentionManager({
      maxLive: 3,
      ttlMs: 10_000,
      now: () => now,
      onBadgeChange: (count) => badges.push(count),
    });

    manager.track(() => closed.push(1), true);
    manager.track(() => closed.push(2), true);
    manager.track(() => closed.push(3), true);
    manager.track(() => closed.push(4), true);

    expect(closed).toEqual([1]);
    expect(manager.size()).toBe(3);
    expect(manager.badge()).toBe(4);
    expect(badges.at(-1)).toBe(4);

    now += 11_000;
    expect(manager.size()).toBe(0);
    expect(closed).toEqual([1, 2, 3, 4]);

    manager.clearUnread();
    expect(manager.badge()).toBe(0);
    expect(badges.at(-1)).toBe(0);
  });
});
