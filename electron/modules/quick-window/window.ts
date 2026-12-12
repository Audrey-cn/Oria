import { app, BrowserWindow, globalShortcut, screen, shell } from 'electron';
import { pathToFileURL } from 'url';
import { hasOriaEnvFlag } from '../../shared/oria-env';
import { isDevelopment, rendererDevUrl } from '../../app/environment';
import { attachAppWindowNavigationGuards } from '../../app/url-validator';
import { resolveDesktopAssetPaths } from '../../app/runtime-assets';
import { installWebviewGuard } from '../sandbox/webview';
import { windowRegistryService } from '../window-registry';

let quickWindow: BrowserWindow | null = null;
let shortcutRegistered = false;

export function toggleQuickWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed()) {
    if (quickWindow.isVisible()) {
      quickWindow.hide();
    } else {
      const cursor = screen.getCursorScreenPoint();
      const display = screen.getDisplayNearestPoint(cursor);
      const { x, y, width, height } = display.bounds;

      quickWindow.setPosition(x + Math.round(width / 2) - 240, y + Math.round(height / 3));
      quickWindow.show();
      quickWindow.focus();
    }
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const { x, y, width, height } = display.bounds;

  const assets = resolveDesktopAssetPaths(app.getAppPath());
  quickWindow = new BrowserWindow({
    width: 480,
    height: 300,
    x: x + Math.round(width / 2) - 240,
    y: y + Math.round(height / 3),
    titleBarStyle: 'hiddenInset',
    frame: false,
    resizable: false,
    skipTaskbar: true,
    show: false,
    transparent: true,
    webPreferences: {
      preload: assets.quickPreload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  installWebviewGuard(quickWindow.webContents);
  const registration = windowRegistryService.register(
    'quick',
    quickWindow.webContents.id,
    'quick',
    'quick'
  );

  const quickRendererPath = assets.quickRenderer;
  const quickRendererUrl = isDevelopment
    ? new URL('/quick.html', rendererDevUrl).toString()
    : pathToFileURL(quickRendererPath).toString();
  attachAppWindowNavigationGuards(quickWindow.webContents, quickRendererUrl, (url) =>
    shell.openExternal(url)
  );

  if (isDevelopment) {
    quickWindow.loadURL(quickRendererUrl);
  } else {
    quickWindow.loadFile(quickRendererPath);
  }

  quickWindow.on('blur', () => {
    if (quickWindow && !quickWindow.isDestroyed()) {
      quickWindow.hide();
    }
  });

  quickWindow.on('closed', () => {
    registration.dispose();
    quickWindow = null;
  });

  quickWindow.show();
  quickWindow.focus();
}

export function closeQuickWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.close();
    quickWindow = null;
  }
}

export function quickWindowShortcutLabel(): string | null {
  if (!shortcutRegistered) return null;
  return process.platform === 'darwin' ? '⌥ Space' : 'Alt + Space';
}

export function registerQuickWindowShortcut(
  onTrigger: () => void = toggleQuickWindow
): string | null {
  if (shortcutRegistered || hasOriaEnvFlag('E2E')) return quickWindowShortcutLabel();
  try {
    shortcutRegistered = globalShortcut.register('Alt+Space', onTrigger);
  } catch {
    // A reserved or unsupported accelerator must not interrupt the rest of startup.
    shortcutRegistered = false;
  }
  return quickWindowShortcutLabel();
}

export function unregisterQuickWindowShortcut(): void {
  if (!shortcutRegistered) return;
  globalShortcut.unregister('Alt+Space');
  shortcutRegistered = false;
}
