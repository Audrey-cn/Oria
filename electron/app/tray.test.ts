import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { MacOSPermissionStatus, OriaPrivacyPane } from './macos-permissions';
import { createOriaTray, type OriaTrayDeps } from './tray';

function trayFixture(overrides: Partial<OriaTrayDeps> = {}) {
  let template: MenuItemConstructorOptions[] = [];
  const setContextMenu = vi.fn();
  class TestTray {
    setToolTip = vi.fn();
    setContextMenu = setContextMenu;
    on = vi.fn();
    isDestroyed = () => false;
  }
  const tray = createOriaTray({
    Tray: TestTray as unknown as OriaTrayDeps['Tray'],
    Menu: {
      buildFromTemplate: (items) => {
        template = items;
        return {} as Electron.Menu;
      },
    },
    nativeImage: {
      createEmpty: () => ({}) as NativeImage,
      createFromPath: () => ({}) as NativeImage,
    },
    iconPaths: [],
    platform: 'darwin',
    onOpen: vi.fn(),
    onQuit: vi.fn(),
    ...overrides,
  });
  return {
    tray,
    privacyItems: () =>
      template.find((item) => item.label === '系统权限与隐私')?.submenu as
        MenuItemConstructorOptions[] | undefined,
    loginItem: () => template.find((item) => item.label?.startsWith('开机自动启动')),
    setContextMenu,
  };
}

function click(item: MenuItemConstructorOptions | undefined, checked = false) {
  return item?.click?.({ checked } as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
}

describe('macOS tray', () => {
  it('reads the latest permission state after each async menu action', async () => {
    const status: Record<OriaPrivacyPane, MacOSPermissionStatus> = {
      'screen-capture': 'denied',
      accessibility: 'granted',
      microphone: 'not-determined',
      notifications: 'unknown',
    };
    const onOpenPrivacyPane = vi.fn(async (pane: OriaPrivacyPane) => {
      status[pane] = 'granted';
    });
    const { privacyItems, setContextMenu } = trayFixture({
      getMacOSPermissionStatus: (pane) => status[pane],
      onOpenPrivacyPane,
    });
    expect(privacyItems()?.map((item) => item.label)).toEqual([
      '屏幕录制权限（未授权）',
      '辅助功能权限（已授权）',
      '麦克风与语音权限（尚未请求）',
      '系统通知设置（状态未知）',
    ]);
    for (let i = 0; i < 4; i++) await click(privacyItems()?.[i]);
    expect(onOpenPrivacyPane.mock.calls).toEqual([
      ['screen-capture'],
      ['accessibility'],
      ['microphone'],
      ['notifications'],
    ]);
    expect(privacyItems()?.map((item) => item.label)).toEqual([
      '屏幕录制权限（已授权）',
      '辅助功能权限（已授权）',
      '麦克风与语音权限（已授权）',
      '系统通知设置（已授权）',
    ]);
    expect(setContextMenu).toHaveBeenCalledTimes(5);
  });

  it('refreshes after permission and login actions reject', async () => {
    const log = { warn: vi.fn() };
    const failure = new Error('API rejected');
    const { privacyItems, loginItem, setContextMenu } = trayFixture({
      getOpenAtLogin: () => false,
      onToggleOpenAtLogin: () => {
        throw failure;
      },
      onOpenPrivacyPane: async () => {
        throw failure;
      },
      log,
    });
    await click(privacyItems()?.[0]);
    click(loginItem(), true);
    expect(loginItem()?.checked).toBe(false);
    expect(setContextMenu).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it('shows unknown login state without disabling a recovery toggle', () => {
    const { loginItem } = trayFixture({
      getOpenAtLogin: () => undefined,
      onToggleOpenAtLogin: vi.fn(),
    });
    expect(loginItem()?.label).toBe('开机自动启动（状态未知）');
  });

  it('does not read macOS permissions or render their menu on Windows', () => {
    const getMacOSPermissionStatus = vi.fn();
    const { privacyItems } = trayFixture({
      platform: 'win32',
      getMacOSPermissionStatus,
      onOpenPrivacyPane: vi.fn(),
    });
    expect(privacyItems()).toBeUndefined();
    expect(getMacOSPermissionStatus).not.toHaveBeenCalled();
  });
});
