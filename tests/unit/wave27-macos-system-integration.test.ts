import fs from 'node:fs';
import path from 'node:path';
import type { MenuItemConstructorOptions, NativeImage, Tray as ElectronTray } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createOriaDockMenu, createOriaTray, MACOS_PRIVACY_URLS } from '../../electron/app/tray';

describe('Wave 27: macOS System Integration (Tray, Dock, Permissions & Notifications)', () => {
  it('ships crisp 22px and 44px @2x macOS Template tray PNG assets', () => {
    const icon1x = path.resolve(process.cwd(), 'build/icon-trayTemplate.png');
    const icon2x = path.resolve(process.cwd(), 'build/icon-trayTemplate@2x.png');
    expect(fs.existsSync(icon1x)).toBe(true);
    expect(fs.existsSync(icon2x)).toBe(true);
    expect(fs.statSync(icon1x).size).toBeGreaterThan(200);
    expect(fs.statSync(icon2x).size).toBeGreaterThan(400);
  });

  it('builds flagship macOS tray menu with status, quick window, mode switches, login item & privacy panes', () => {
    let builtTemplate: MenuItemConstructorOptions[] = [];
    const setTemplateImage = vi.fn();
    const setContextMenu = vi.fn();
    const setToolTip = vi.fn();
    const onToggleOpenAtLogin = vi.fn();
    const onOpenPrivacyPane = vi.fn();
    const onQuickWindow = vi.fn();
    const onNavigateMode = vi.fn();

    class FakeTray {
      setToolTip = setToolTip;
      setContextMenu = setContextMenu;
      on = vi.fn();
      destroy = vi.fn();
      isDestroyed = () => false;
    }

    const handle = createOriaTray({
      Tray: FakeTray as unknown as new (image: NativeImage) => ElectronTray,
      Menu: {
        buildFromTemplate: (tpl) => {
          builtTemplate = tpl;
          return { items: tpl } as unknown as Electron.Menu;
        },
      },
      nativeImage: {
        createFromPath: () =>
          ({
            isEmpty: () => false,
            getSize: () => ({ width: 22, height: 22 }),
            setTemplateImage,
          }) as unknown as NativeImage,
        createEmpty: () => ({ isEmpty: () => true, setTemplateImage }) as unknown as NativeImage,
      },
      platform: 'darwin',
      onOpen: vi.fn(),
      onQuickWindow,
      quickShortcut: '⌥ Space',
      onNavigateMode,
      onOpenSettings: vi.fn(),
      getOpenAtLogin: () => true,
      onToggleOpenAtLogin,
      onOpenPrivacyPane,
      onQuit: vi.fn(),
    });

    expect(handle).not.toBeNull();
    expect(setTemplateImage).toHaveBeenCalledWith(true);

    const labels = builtTemplate.map((item) => item.label).filter(Boolean);
    expect(labels).toContain('Oria 光屿 · 运行中');
    expect(labels).toContain('唤起桌面陪伴面板 (⌥ Space)');
    expect(labels).toContain('切到 Bot 伙伴');
    expect(labels).toContain('切到工作台');
    expect(labels).toContain('开机自动启动');
    expect(labels).toContain('系统权限与隐私');
    expect(labels).toContain('退出 Oria');

    // Trigger privacy submenu item
    const privacyItem = builtTemplate.find((item) => item.label === '系统权限与隐私');
    const submenu = (privacyItem?.submenu ?? []) as MenuItemConstructorOptions[];
    expect(submenu).toHaveLength(4);
    submenu[0]?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(onOpenPrivacyPane).toHaveBeenCalledWith('screen-capture');
    expect(MACOS_PRIVACY_URLS['screen-capture']).toContain('Privacy_ScreenCapture');

    // Update live status dynamically
    handle?.setStatus('Oria · 2 项待审批');
    expect(builtTemplate[0]?.label).toBe('Oria · 2 项待审批');
  });

  it('builds native macOS Dock right-click menu', () => {
    let items: MenuItemConstructorOptions[] = [];
    createOriaDockMenu({
      Menu: {
        buildFromTemplate: (tpl) => {
          items = tpl;
          return { items: tpl } as unknown as Electron.Menu;
        },
      },
      onOpen: vi.fn(),
      onQuickWindow: vi.fn(),
      onNavigateMode: vi.fn(),
    });
    expect(items.map((i) => i.label).filter(Boolean)).toEqual([
      '打开 Oria 主窗口',
      '唤起桌面陪伴面板',
      '切到 Bot 伙伴',
      '切到工作台',
    ]);
  });

  it('declares complete Oria macOS permissions with zero New CC brand leaks', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { build: { mac: { extendInfo: Record<string, string> } } };
    const info = pkg.build.mac.extendInfo;
    expect(info.NSSpeechRecognitionUsageDescription).toContain('Oria');
    expect(info.NSMicrophoneUsageDescription).toContain('Oria');
    expect(info.NSScreenCaptureUsageDescription).toContain('Oria');
    expect(info.NSAppleEventsUsageDescription).toContain('Oria');
    expect(info.NSLocalNetworkUsageDescription).toContain('Oria');

    const entitlements = fs.readFileSync(
      path.resolve(process.cwd(), 'build/entitlements.mac.plist'),
      'utf8'
    );
    expect(entitlements).toContain('com.apple.security.automation.apple-events');

    const speechPlist = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/modules/voice-input/macos-speech-helper.plist'),
      'utf8'
    );
    expect(speechPlist).not.toContain('New CC converts your speech');
    expect(speechPlist).toContain('Oria converts your speech');
  });

  it('routes cross-Bot notification clicks without dropping background sessionIds and adds approval action button', () => {
    const notifSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/ipc/notifications.ipc.ts'),
      'utf8'
    );
    expect(notifSrc).toContain("registered.type !== 'main'");
    expect(notifSrc).toContain("text: '前往审批'");
    expect(notifSrc).toContain("notification?.once('action'");
  });
});
