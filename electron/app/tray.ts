import fs from 'node:fs';
import path from 'node:path';
import type { MenuItemConstructorOptions, NativeImage, Tray as ElectronTray } from 'electron';
import type { MacOSPermissionStatus, OriaPrivacyPane } from './macos-permissions';

export { MACOS_PRIVACY_URLS, type OriaPrivacyPane } from './macos-permissions';

type MenuLanguage = 'zh' | 'en';

function quickPanelLabel(zh: boolean, shortcut?: string | null): string {
  const label = zh ? '唤起桌面陪伴面板' : 'Open Companion Panel';
  return shortcut ? `${label} (${shortcut})` : label;
}

function modeItems(
  zh: boolean,
  navigate: OriaTrayDeps['onNavigateMode']
): MenuItemConstructorOptions[] {
  if (!navigate) return [];
  return [
    { type: 'separator' },
    { label: zh ? '切到 Bot 伙伴' : 'Switch to Bot Space', click: () => navigate('bots') },
    { label: zh ? '切到工作台' : 'Switch to Workbench', click: () => navigate('workbench') },
  ];
}

const PRIVACY_PANE_LABELS: Record<OriaPrivacyPane, Record<MenuLanguage, string>> = {
  'screen-capture': { zh: '屏幕录制权限', en: 'Screen Recording' },
  accessibility: { zh: '辅助功能权限', en: 'Accessibility' },
  microphone: { zh: '麦克风与语音权限', en: 'Microphone and Speech Recognition' },
  notifications: { zh: '系统通知设置', en: 'Notifications' },
};

const PERMISSION_STATUS_LABELS: Record<MacOSPermissionStatus, Record<MenuLanguage, string>> = {
  granted: { zh: '已授权', en: 'Granted' },
  denied: { zh: '未授权', en: 'Denied' },
  'not-determined': { zh: '尚未请求', en: 'Not Requested' },
  unknown: { zh: '状态未知', en: 'Unknown' },
};

export interface OriaTrayDeps {
  Tray: new (image: NativeImage) => ElectronTray;
  Menu: { buildFromTemplate: (template: MenuItemConstructorOptions[]) => Electron.Menu };
  nativeImage: {
    createFromPath: (imagePath: string) => NativeImage;
    createEmpty: () => NativeImage;
  };
  platform?: NodeJS.Platform;
  iconPaths?: readonly string[];
  statusLabel?: string;
  getLanguage?: () => MenuLanguage;
  onOpen: () => void;
  onQuickWindow?: () => void;
  quickShortcut?: string | null;
  onToggleCompanion?: () => void;
  onNavigateMode?: (mode: 'bots' | 'workbench') => void;
  onOpenSettings?: () => void;
  getOpenAtLogin?: () => boolean | undefined;
  onToggleOpenAtLogin?: (enabled: boolean) => void;
  getMacOSPermissionStatus?: (pane: OriaPrivacyPane) => MacOSPermissionStatus;
  onOpenPrivacyPane?: (pane: OriaPrivacyPane) => void | Promise<unknown>;
  onQuit: () => void;
  log?: Pick<Console, 'warn'>;
}

export interface OriaTrayHandle {
  destroy: () => void;
  setTooltip: (text: string) => void;
  setStatus: (label: string) => void;
  refreshMenu: () => void;
}

/**
 * Builds the native macOS Dock right-click menu for Oria.
 */
export function createOriaDockMenu(
  deps: Pick<
    OriaTrayDeps,
    'Menu' | 'onOpen' | 'onQuickWindow' | 'quickShortcut' | 'onNavigateMode' | 'getLanguage'
  >
): Electron.Menu {
  const zh = deps.getLanguage?.() !== 'en';
  const items: MenuItemConstructorOptions[] = [
    { label: zh ? '打开 Oria 主窗口' : 'Open Oria Main Window', click: () => deps.onOpen() },
  ];
  if (deps.onQuickWindow) {
    items.push({
      label: quickPanelLabel(zh, deps.quickShortcut),
      click: () => deps.onQuickWindow?.(),
    });
  }
  items.push(...modeItems(zh, deps.onNavigateMode));
  return deps.Menu.buildFromTemplate(items);
}

/**
 * Creates the Oria macOS/cross-platform system tray for resident long-running
 * Bots and Routines, using a crisp monochrome Template PNG on macOS (never a
 * solid square app icon) and a full flagship context menu.
 */
export function createOriaTray(deps: OriaTrayDeps): OriaTrayHandle | null {
  const platform = deps.platform ?? process.platform;
  const candidates = deps.iconPaths ?? [
    path.resolve(process.cwd(), 'build/icon-trayTemplate.png'),
    path.resolve(process.cwd(), 'build/icon-tray-template.svg'),
  ];

  let icon = deps.nativeImage.createEmpty();
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const loaded = deps.nativeImage.createFromPath(candidate);
      if (loaded && (!loaded.isEmpty || !loaded.isEmpty())) {
        // Electron auto-scales @2x Template PNGs when loaded at 22x22; only resize oversized fallbacks.
        const size = typeof loaded.getSize === 'function' ? loaded.getSize() : null;
        icon =
          size && size.width > 24 && typeof loaded.resize === 'function'
            ? loaded.resize({ width: 18, height: 18 })
            : loaded;
        break;
      }
    }
  }

  if (platform === 'darwin' && typeof icon.setTemplateImage === 'function') {
    icon.setTemplateImage(true);
  }

  let tray: ElectronTray;
  try {
    tray = new deps.Tray(icon);
  } catch (error) {
    deps.log?.warn?.('[OriaTray] Failed to initialize system tray:', error);
    return null;
  }

  let currentStatus = deps.statusLabel;
  let customTooltip: string | undefined;

  const buildMenu = (language: MenuLanguage) => {
    const zh = language === 'zh';
    const template: MenuItemConstructorOptions[] = [
      { label: currentStatus ?? (zh ? 'Oria 光屿 · 运行中' : 'Oria · Running'), enabled: false },
      { type: 'separator' },
      { label: zh ? '打开 Oria' : 'Open Oria', click: () => deps.onOpen() },
    ];
    if (deps.onQuickWindow) {
      template.push({
        label: quickPanelLabel(zh, deps.quickShortcut),
        click: () => deps.onQuickWindow?.(),
      });
    }
    if (deps.onToggleCompanion) {
      template.push({
        label: zh ? '显示/隐藏桌面伴侣' : 'Show/Hide Desktop Companion',
        click: () => deps.onToggleCompanion?.(),
      });
    }
    template.push(...modeItems(zh, deps.onNavigateMode));
    const hasPrefsSection =
      Boolean(deps.onToggleOpenAtLogin) ||
      Boolean(deps.onOpenPrivacyPane) ||
      Boolean(deps.onOpenSettings);
    if (hasPrefsSection) {
      template.push({ type: 'separator' });
    }
    if (deps.onToggleOpenAtLogin) {
      const openAtLogin = deps.getOpenAtLogin?.();
      template.push({
        label:
          deps.getOpenAtLogin && openAtLogin === undefined
            ? zh
              ? '开机自动启动（状态未知）'
              : 'Open at Login (Status Unknown)'
            : zh
              ? '开机自动启动'
              : 'Open at Login',
        type: 'checkbox',
        checked: openAtLogin ?? false,
        click: (item) => {
          try {
            deps.onToggleOpenAtLogin?.(Boolean(item.checked));
          } catch (error) {
            deps.log?.warn('[OriaTray] Could not update open at login:', error);
          } finally {
            refreshMenu();
          }
        },
      });
    }
    if (platform === 'darwin' && deps.onOpenPrivacyPane) {
      template.push({
        label: zh ? '系统权限与隐私' : 'Privacy & Permissions',
        submenu: (Object.keys(PRIVACY_PANE_LABELS) as OriaPrivacyPane[]).map((pane) => {
          const status = deps.getMacOSPermissionStatus?.(pane) ?? 'unknown';
          const title = PRIVACY_PANE_LABELS[pane][language];
          const state = PERMISSION_STATUS_LABELS[status][language];
          return {
            label: zh ? `${title}（${state}）` : `${title} (${state})`,
            click: async () => {
              try {
                await deps.onOpenPrivacyPane?.(pane);
              } catch (error) {
                deps.log?.warn('[OriaTray] Could not open the privacy pane:', error);
              } finally {
                refreshMenu();
              }
            },
          };
        }),
      });
    }
    if (deps.onOpenSettings) {
      template.push({
        label: zh ? '偏好设置...' : 'Settings…',
        click: () => deps.onOpenSettings?.(),
      });
    }
    template.push(
      { type: 'separator' },
      { label: zh ? '退出 Oria' : 'Quit Oria', click: () => deps.onQuit() }
    );
    return deps.Menu.buildFromTemplate(template);
  };

  let closing = false;
  const refreshMenu = () => {
    if (closing) return;
    try {
      if (!tray.isDestroyed?.()) {
        const language = deps.getLanguage?.() ?? 'zh';
        tray.setContextMenu(buildMenu(language));
        if (customTooltip === undefined) tray.setToolTip(language === 'zh' ? 'Oria 光屿' : 'Oria');
      }
    } catch {
      // ignore menu rebuild errors on shutdown
    }
  };

  const destroyNativeTray = () => {
    try {
      if (!tray.isDestroyed?.()) tray.destroy();
    } catch {
      // Native teardown can finish before the quit callback.
    }
  };

  refreshMenu();
  if (platform !== 'darwin') {
    tray.on('click', () => {
      if (!closing) deps.onOpen();
    });
  }

  return {
    refreshMenu,
    destroy() {
      if (closing) return;
      closing = true;
      // Let the Linux panel finish dispatching Quit before removing its D-Bus menu.
      if (platform === 'linux') setImmediate(destroyNativeTray);
      else destroyNativeTray();
    },
    setTooltip(text: string) {
      if (closing) return;
      customTooltip = text;
      try {
        if (!tray.isDestroyed?.()) tray.setToolTip(text);
      } catch {
        // ignore
      }
    },
    setStatus(label: string) {
      currentStatus = label;
      refreshMenu();
    },
  };
}
