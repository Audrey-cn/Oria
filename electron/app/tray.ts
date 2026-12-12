import fs from 'node:fs';
import path from 'node:path';
import type { MenuItemConstructorOptions, NativeImage, Tray as ElectronTray } from 'electron';
import type { MacOSPermissionStatus, OriaPrivacyPane } from './macos-permissions';

export { MACOS_PRIVACY_URLS, type OriaPrivacyPane } from './macos-permissions';

function quickPanelLabel(shortcut?: string | null): string {
  return shortcut ? `唤起桌面陪伴面板 (${shortcut})` : '唤起桌面陪伴面板';
}

const PRIVACY_PANE_LABELS: Record<OriaPrivacyPane, string> = {
  'screen-capture': '屏幕录制权限',
  accessibility: '辅助功能权限',
  microphone: '麦克风与语音权限',
  notifications: '系统通知设置',
};

const PERMISSION_STATUS_LABELS: Record<MacOSPermissionStatus, string> = {
  granted: '已授权',
  denied: '未授权',
  'not-determined': '尚未请求',
  unknown: '状态未知',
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
export function createOriaDockMenu(deps: {
  Menu: { buildFromTemplate: (template: MenuItemConstructorOptions[]) => Electron.Menu };
  onOpen: () => void;
  onQuickWindow?: () => void;
  quickShortcut?: string | null;
  onNavigateMode?: (mode: 'bots' | 'workbench') => void;
}): Electron.Menu {
  const items: MenuItemConstructorOptions[] = [
    { label: '打开 Oria 主窗口', click: () => deps.onOpen() },
  ];
  if (deps.onQuickWindow) {
    items.push({ label: quickPanelLabel(deps.quickShortcut), click: () => deps.onQuickWindow?.() });
  }
  if (deps.onNavigateMode) {
    items.push(
      { type: 'separator' },
      { label: '切到 Bot 伙伴', click: () => deps.onNavigateMode?.('bots') },
      { label: '切到工作台', click: () => deps.onNavigateMode?.('workbench') }
    );
  }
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

  let currentStatus = deps.statusLabel ?? 'Oria 光屿 · 运行中';

  const buildMenu = () => {
    const template: MenuItemConstructorOptions[] = [
      { label: currentStatus, enabled: false },
      { type: 'separator' },
      { label: '打开 Oria', click: () => deps.onOpen() },
    ];
    if (deps.onQuickWindow) {
      template.push({
        label: quickPanelLabel(deps.quickShortcut),
        click: () => deps.onQuickWindow?.(),
      });
    }
    if (deps.onToggleCompanion) {
      template.push({ label: '显示/隐藏桌面伴侣', click: () => deps.onToggleCompanion?.() });
    }
    if (deps.onNavigateMode) {
      template.push(
        { type: 'separator' },
        { label: '切到 Bot 伙伴', click: () => deps.onNavigateMode?.('bots') },
        { label: '切到工作台', click: () => deps.onNavigateMode?.('workbench') }
      );
    }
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
            ? '开机自动启动（状态未知）'
            : '开机自动启动',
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
        label: '系统权限与隐私',
        submenu: (Object.keys(PRIVACY_PANE_LABELS) as OriaPrivacyPane[]).map((pane) => {
          const status = deps.getMacOSPermissionStatus?.(pane) ?? 'unknown';
          return {
            label: `${PRIVACY_PANE_LABELS[pane]}（${PERMISSION_STATUS_LABELS[status]}）`,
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
        label: '偏好设置...',
        click: () => deps.onOpenSettings?.(),
      });
    }
    template.push({ type: 'separator' }, { label: '退出 Oria', click: () => deps.onQuit() });
    return deps.Menu.buildFromTemplate(template);
  };

  const refreshMenu = () => {
    try {
      if (!tray.isDestroyed?.()) {
        tray.setContextMenu(buildMenu());
      }
    } catch {
      // ignore menu rebuild errors on shutdown
    }
  };

  tray.setToolTip('Oria 光屿');
  refreshMenu();
  if (platform !== 'darwin') {
    tray.on('click', () => deps.onOpen());
  }

  return {
    refreshMenu,
    destroy() {
      try {
        if (!tray.isDestroyed?.()) tray.destroy();
      } catch {
        // ignore destroy errors on shutdown
      }
    },
    setTooltip(text: string) {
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
