import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { MacOSPermissionStatus, OriaPrivacyPane } from './macos-permissions';
import { createOriaDockMenu, createOriaTray, type OriaTrayDeps } from './tray';

function trayFixture(overrides: Partial<OriaTrayDeps> = {}) {
  let template: MenuItemConstructorOptions[] = [];
  const setContextMenu = vi.fn();
  const destroy = vi.fn();
  const setToolTip = vi.fn();
  class TestTray {
    setToolTip = setToolTip;
    destroy = destroy;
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
    destroy,
    items: () => template,
    setToolTip,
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

describe('native menu language', () => {
  it('updates the Linux tray in place while keeping the shortcut, actions, preferences and custom status', () => {
    let language: 'en' | 'zh' = 'en';
    const onNavigateMode = vi.fn();
    const onQuickWindow = vi.fn();
    const onToggleCompanion = vi.fn();
    const onOpenSettings = vi.fn();
    const onToggleOpenAtLogin = vi.fn();
    const { tray, items, setToolTip } = trayFixture({
      platform: 'linux',
      getLanguage: () => language,
      quickShortcut: 'Alt+Space',
      onQuickWindow,
      onNavigateMode,
      onToggleCompanion,
      getOpenAtLogin: () => true,
      onToggleOpenAtLogin,
      onOpenSettings,
    });
    const labels = () =>
      items()
        .map((item) => item.label)
        .filter(Boolean);
    const item = (label: string) => items().find((entry) => entry.label === label);
    expect(labels()).toEqual([
      'Oria · Running',
      'Open Oria',
      'Open Companion Panel (Alt+Space)',
      'Show/Hide Desktop Companion',
      'Switch to Bot Space',
      'Switch to Workbench',
      'Open at Login',
      'Settings…',
      'Quit Oria',
    ]);
    expect(setToolTip).toHaveBeenLastCalledWith('Oria');
    expect(item('Open at Login')?.checked).toBe(true);
    click(item('Open Companion Panel (Alt+Space)'));
    click(item('Show/Hide Desktop Companion'));
    click(item('Settings…'));
    click(item('Switch to Bot Space'));
    expect(onQuickWindow).toHaveBeenCalledTimes(1);
    expect(onToggleCompanion).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    language = 'zh';
    tray?.refreshMenu();
    expect(labels()[0]).toBe('Oria 光屿 · 运行中');
    expect(labels()).toContain('唤起桌面陪伴面板 (Alt+Space)');
    expect(setToolTip).toHaveBeenLastCalledWith('Oria 光屿');
    expect(item('开机自动启动')?.checked).toBe(true);
    expect(onToggleOpenAtLogin).not.toHaveBeenCalled();
    click(item('切到工作台'));
    expect(onNavigateMode.mock.calls).toEqual([['bots'], ['workbench']]);

    tray?.setStatus('Oria · 2');
    tray?.setTooltip('Oria [2]');
    language = 'en';
    tray?.refreshMenu();
    expect(labels()[0]).toBe('Oria · 2');
    expect(labels()).toContain('Open Oria');
    expect(setToolTip).toHaveBeenLastCalledWith('Oria [2]');
  });

  it('translates unknown login state and all macOS permission statuses', async () => {
    const statuses: Record<OriaPrivacyPane, MacOSPermissionStatus> = {
      'screen-capture': 'denied',
      accessibility: 'granted',
      microphone: 'not-determined',
      notifications: 'unknown',
    };
    const onOpenPrivacyPane = vi.fn();
    const { items } = trayFixture({
      getLanguage: () => 'en',
      getOpenAtLogin: () => undefined,
      onToggleOpenAtLogin: vi.fn(),
      getMacOSPermissionStatus: (pane) => statuses[pane],
      onOpenPrivacyPane,
    });
    expect(items().find((item) => item.type === 'checkbox')?.label).toBe(
      'Open at Login (Status Unknown)'
    );
    const submenu = items().find((item) => item.label === 'Privacy & Permissions')
      ?.submenu as MenuItemConstructorOptions[];
    expect(submenu.map((item) => item.label)).toEqual([
      'Screen Recording (Denied)',
      'Accessibility (Granted)',
      'Microphone and Speech Recognition (Not Requested)',
      'Notifications (Unknown)',
    ]);
    await click(submenu[2]);
    expect(onOpenPrivacyPane).toHaveBeenCalledWith('microphone');
  });

  it('rebuilds the macOS Dock actions in the current language', () => {
    let language: 'zh' | 'en' = 'zh';
    let items: MenuItemConstructorOptions[] = [];
    const onNavigateMode = vi.fn();
    const rebuild = () =>
      createOriaDockMenu({
        Menu: {
          buildFromTemplate: (template) => {
            items = template;
            return {} as Electron.Menu;
          },
        },
        getLanguage: () => language,
        onOpen: vi.fn(),
        onQuickWindow: vi.fn(),
        quickShortcut: '⌥ Space',
        onNavigateMode,
      });
    rebuild();
    expect(items[0]?.label).toBe('打开 Oria 主窗口');
    language = 'en';
    rebuild();
    expect(items.map((item) => item.label).filter(Boolean)).toEqual([
      'Open Oria Main Window',
      'Open Companion Panel (⌥ Space)',
      'Switch to Bot Space',
      'Switch to Workbench',
    ]);
    click(items.find((item) => item.label === 'Switch to Bot Space'));
    expect(onNavigateMode).toHaveBeenCalledWith('bots');
  });
});

it.each(['linux', 'darwin', 'win32'] as const)(
  'detaches the tray once and only defers native destruction on Linux (%s)',
  async (platform) => {
    const { tray, destroy, setContextMenu, setToolTip } = trayFixture({ platform });
    expect(tray).not.toBeNull();
    tray!.destroy();
    tray!.destroy();
    tray!.refreshMenu();
    tray!.setStatus('late update');
    tray!.setTooltip('late tooltip');
    expect(setContextMenu).toHaveBeenCalledOnce();
    expect(setToolTip).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledTimes(platform === 'linux' ? 0 : 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(destroy).toHaveBeenCalledOnce();
  }
);
