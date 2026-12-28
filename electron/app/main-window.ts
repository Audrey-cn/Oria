import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hasOriaEnvFlag } from '../shared/oria-env';
import { app, BrowserWindow, nativeTheme, screen, shell } from 'electron';
import { buildRendererUrl } from './renderer-url';
import { agentBridgeService } from '../modules/agent-bridge';
import { installWebviewGuard } from '../modules/sandbox/webview';
import { applyWindowState, trackWindowState } from '../modules/window-state';
import { terminalService } from '../modules/terminal';
import { toolRegistryService } from '../modules/tool-registry';
import { windowRegistryService } from '../modules/window-registry';
import { isDevelopment } from './environment';
import { getSandboxMode, getWebPreferences } from '../shared/sandbox-mode';
import { attachAppWindowNavigationGuards } from './url-validator';
import { resolveDesktopAssetPaths } from './runtime-assets';
import { installZoomOnAppWindow } from '../modules/zoom/ipc';
import {
  installWindowStatePush,
  registerTitleBarOverlayWindow,
} from '../modules/window-chrome/ipc';
import { isWslEnvironment, titleBarOverlayOptions } from '../modules/window-chrome';
import { installPreviewShortcut } from '../modules/preview-chrome/ipc';
import { currentWindowOpacity } from '../modules/window-chrome/ipc';
import { BRAND } from '../shared/brand';
import { ch } from '../shared/ipc-channels';
import type { ShellModeNavigation } from '../preload-api/notifications';

export { buildRendererUrl };

let mainWindow: BrowserWindow | null = null;
let pendingMainSessionId: string | null = null;
let mainWindowLifecycleReady = false;
const threadWindows = new Map<string, BrowserWindow>();

function initialTitleBarOverlay() {
  return titleBarOverlayOptions(null, {
    platform: process.platform,
    isWsl: isWslEnvironment(),
    isDark: nativeTheme.shouldUseDarkColors,
  });
}

function linuxWindowIcon(mainPreload: string) {
  if (process.platform !== 'linux') return;
  // X11 task lists use the window icon even when a desktop entry is installed.
  // AppImage ships oria.png beside resources. Dev and preview share out/preload.
  const icon = app.isPackaged
    ? join(process.resourcesPath, '..', 'oria.png')
    : join(dirname(mainPreload), '..', '..', 'build', 'icon.png');
  return existsSync(icon) ? icon : undefined;
}

function createAppWindow() {
  const assets = resolveDesktopAssetPaths(app.getAppPath());
  const icon = linuxWindowIcon(assets.mainPreload);
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const initialWidth = Math.min(1360, Math.max(1080, Math.round(workArea.width * 0.88)));
  const initialHeight = Math.min(860, Math.max(720, Math.round(workArea.height * 0.88)));
  const overlay = process.platform !== 'darwin' && initialTitleBarOverlay();
  const window = new BrowserWindow({
    title: BRAND.brandName,
    ...(icon ? { icon } : {}),
    width: initialWidth,
    height: initialHeight,
    minWidth: 480,
    minHeight: 480,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(overlay ? { titleBarOverlay: overlay } : {}),
    autoHideMenuBar: true,
    // Native macOS material beneath the Obsidian hybrid glass surfaces.
    ...(process.platform === 'darwin'
      ? {
          vibrancy: 'under-window',
          visualEffectState: 'active',
          backgroundColor: '#00000000',
          // Codex w9(e) = {x:16, y:round((46e-14)/2)} → zoom 1: {16,16}
          //（契约 2026-08-24-window-row-boundary-corrected.md §2.1/§3.3）
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),
    // F14 window chrome: apply the persisted translucency at creation
    // (official `opacity: windowOpacity()` — before the renderer reports).
    opacity: currentWindowOpacity(),
    webPreferences: {
      preload: assets.mainPreload,
      ...getWebPreferences(getSandboxMode()),
    },
  });
  if (overlay) registerTitleBarOverlayWindow(window);
  const contents = window.webContents;
  let rendererReloaded = false;
  contents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || rendererReloaded || contents.isDestroyed()) return;
    rendererReloaded = true;
    contents.reload();
  });
  installWebviewGuard(window.webContents);
  // Chat windows keep global UI zoom (official ZOOM_WINDOW_CONFIG): restore
  // the persisted level on every load, re-assert on resize/move transitions,
  // and route Cmd/Ctrl +/-/0 + Ctrl+wheel through the persist+notify funnel.
  // The Quick Entry composer is intentionally never wired here (opt out).
  installZoomOnAppWindow(window);
  return window;
}

function bindMainWindowServices(window: BrowserWindow | null) {
  agentBridgeService.setStreamingWindow(window);
  toolRegistryService.setWindow(window);
  terminalService.setWindow(window);
}

export function getMainWindow() {
  return mainWindow;
}

export function markMainWindowLifecycleReady() {
  mainWindowLifecycleReady = true;
}

export function createMainWindow() {
  mainWindowLifecycleReady = true;
  mainWindow = createAppWindow();
  applyWindowState(mainWindow);
  trackWindowState(mainWindow);
  installWindowStatePush(mainWindow);
  mainWindow.setMenuBarVisibility(false);
  bindMainWindowServices(mainWindow);
  // F9 preview chrome: claim ⌘W/Ctrl+W on the main window and route the
  // close decision to the renderer (official `installPreviewShortcut`).
  installPreviewShortcut(mainWindow);
  const registration = windowRegistryService.register('main', mainWindow.webContents.id, 'main');

  const pendingSessionId = pendingMainSessionId;
  pendingMainSessionId = null;
  const rendererUrl = buildRendererUrl(
    pendingSessionId ? { sessionId: pendingSessionId } : undefined
  );
  attachAppWindowNavigationGuards(mainWindow.webContents, rendererUrl, (url) =>
    shell.openExternal(url)
  );

  mainWindow.loadURL(rendererUrl);
  if (isDevelopment && !hasOriaEnvFlag('E2E')) {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    registration.dispose();
    mainWindow = null;
    bindMainWindowServices(null);
  });

  return mainWindow;
}

export function restorePrimaryWindow(navigate?: ShellModeNavigation) {
  if (!mainWindowLifecycleReady || !app.isReady()) return;
  const existing = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const window = existing ?? createMainWindow();
  if (navigate) {
    const send = () => {
      if (!window.isDestroyed()) window.webContents.send(ch('notifications:navigate'), navigate);
    };
    if (!existing || window.webContents.isLoadingMainFrame()) {
      window.webContents.once('did-finish-load', send);
    } else {
      send();
    }
  }
  if (existing) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
  return window;
}

export async function navigateMainWindowToSession(sessionId: string) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingMainSessionId = sessionId;
    if (mainWindowLifecycleReady && app.isReady()) createMainWindow();
    return;
  }
  const window = mainWindow;
  await window.loadURL(buildRendererUrl({ sessionId }));
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

export function createThreadWindow(sessionId: string) {
  const existingWindow = threadWindows.get(sessionId);
  if (existingWindow && !existingWindow.isDestroyed()) {
    existingWindow.show();
    existingWindow.focus();
    return existingWindow;
  }
  threadWindows.delete(sessionId);

  const threadWindow = createAppWindow();
  threadWindows.set(sessionId, threadWindow);
  threadWindow.setMenuBarVisibility(false);
  installPreviewShortcut(threadWindow);
  installWindowStatePush(threadWindow);

  const rendererUrl = buildRendererUrl({ sessionId, windowType: 'thread' });
  attachAppWindowNavigationGuards(threadWindow.webContents, rendererUrl, (url) =>
    shell.openExternal(url)
  );

  const registration = windowRegistryService.register(
    'thread:' + sessionId,
    threadWindow.webContents.id,
    'thread',
    sessionId
  );
  void threadWindow.loadURL(rendererUrl);
  threadWindow.on('closed', () => {
    if (threadWindows.get(sessionId) === threadWindow) {
      threadWindows.delete(sessionId);
    }
    registration.dispose();
  });
  return threadWindow;
}
