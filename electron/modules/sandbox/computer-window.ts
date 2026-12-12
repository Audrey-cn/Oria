import { app, BrowserWindow, webContents } from 'electron';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { buildRendererUrl } from '../../app/renderer-url';
import { resolveDesktopAssetPaths } from '../../app/runtime-assets';
import { attachAppWindowNavigationGuards } from '../../app/url-validator';
import {
  COMPUTER_WINDOW_ARGUMENT,
  type ComputerWindowOpenOptions,
  type ComputerWindowState,
  type ComputerWindowStatus,
} from '../../shared/computer-window';
import { getWebPreferences } from '../../shared/sandbox-mode';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import { loadOriaCoreInstanceSelection } from '../oria-engine/instance-selection';
import { resolveOriaCoreRuntimePaths } from '../oria-engine/paths';
import { createPreviewShortcutListener } from '../preview-chrome';
import { windowRegistryService } from '../window-registry';
import { companionScreenManager } from './companion-screen';
import { installWebviewGuard } from './webview';

let computerWindow: BrowserWindow | null = null;
let takeover = false;
let hadTakeover = false;
let screenConnected: boolean | undefined;
let rendererReady: Promise<void> | null = null;
let preparingLease = false;
let leaseTarget:
  { runtime: ReturnType<typeof resolveOriaCoreRuntimePaths>; home: string } | undefined;
let releaseLease: (() => void) | undefined;

const leaseScript = `
import sys
source_root, home, viewer, mode = sys.argv[1:]
sys.path.insert(0, source_root)
from tools.bot_desktop import lease
if mode == 'takeover':
    lease.acquire(viewer, profile_key=home or None)
else:
    lease.release(viewer, profile_key=home or None)
`;

export function transitionBotDesktopLease(
  runtime: { pythonExecutable: string; sourceRoot: string },
  viewerId: string,
  takeOver: boolean,
  home?: string
): void {
  // Use the same lock and atomic replacement as Python viewers and preserve the lease epoch.
  execFileSync(
    runtime.pythonExecutable,
    [
      '-I',
      '-B',
      '-c',
      leaseScript,
      runtime.sourceRoot,
      home ?? '',
      viewerId,
      takeOver ? 'takeover' : 'hand-back',
    ],
    { timeout: 5_000, windowsHide: true, stdio: 'pipe' }
  );
}

function handBack(): void {
  releaseLease?.();
  releaseLease = undefined;
}

function mainWindowContents() {
  const main = windowRegistryService.getById('main');
  if (!main) return;
  const contents = webContents.fromId(main.webContentsId);
  return contents && !contents.isDestroyed() ? contents : undefined;
}

function notifyMainWindow(state: ComputerWindowState) {
  mainWindowContents()?.send('sandbox:computer-window-state', state);
}

export function computerWindowStatus(): ComputerWindowStatus {
  const open = computerWindow !== null && !computerWindow.isDestroyed();
  return { open, takeover: open && takeover };
}

export function setComputerWindowMode(mode: boolean): ComputerWindowStatus {
  const window = computerWindow;
  if (!window || window.isDestroyed()) return computerWindowStatus();
  try {
    if (mode && !takeover && leaseTarget) {
      handBack();
      const { runtime, home } = leaseTarget;
      const viewerId = randomUUID();
      releaseLease = () => transitionBotDesktopLease(runtime, viewerId, false, home);
      transitionBotDesktopLease(runtime, viewerId, true, home);
    } else if (!mode) {
      handBack();
    }
  } catch {
    // Reconcile the viewer's optimistic mode when the lease operation fails.
    window.webContents.send('sandbox:computer-window-mode', { takeover });
    throw new Error('Could not update desktop control.');
  }
  takeover = mode;
  hadTakeover ||= mode;
  return computerWindowStatus();
}

export function setComputerWindowConnection(connected: boolean): void {
  screenConnected = connected;
}

export async function closeComputerWindow(): Promise<ComputerWindowStatus> {
  const window = computerWindow;
  if (window && !window.isDestroyed()) {
    const closed = new Promise<void>((resolve) => window.once('closed', resolve));
    window.close();
    await closed;
  }
  return computerWindowStatus();
}

export async function openComputerWindow(
  options: ComputerWindowOpenOptions
): Promise<ComputerWindowStatus> {
  if (computerWindow && !computerWindow.isDestroyed()) {
    const window = computerWindow;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    // When a lease target has already been resolved, apply the new mode even
    // if its renderer is still loading.
    const applyAfterReady = preparingLease;
    if (!applyAfterReady) setComputerWindowMode(options.takeover ?? false);
    await rendererReady;
    if (window === computerWindow && !window.isDestroyed()) {
      if (applyAfterReady) setComputerWindowMode(options.takeover ?? false);
      window.webContents.send('sandbox:computer-window-mode', { takeover });
    }
    return computerWindowStatus();
  }

  const title = options.title?.trim() || (options.language === 'zh' ? '电脑' : 'Computer');
  const url = new URL(buildRendererUrl());
  url.hash = '';
  url.search = new URLSearchParams({
    computer: '1',
    mode: options.takeover ? 'takeover' : 'view',
    lang: options.language ?? 'en',
    title,
  }).toString();

  const mainContents = mainWindowContents();
  const window = new BrowserWindow({
    parent: mainContents ? (BrowserWindow.fromWebContents(mainContents) ?? undefined) : undefined,
    title,
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#111214',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      ...getWebPreferences('strict'),
      preload: resolveDesktopAssetPaths(app.getAppPath()).mainPreload,
      additionalArguments: [COMPUTER_WINDOW_ARGUMENT],
    },
  });
  computerWindow = window;
  hadTakeover = false;
  screenConnected = undefined;
  const registration = windowRegistryService.register(
    'computer',
    window.webContents.id,
    'computer'
  );
  window.once('closed', () => {
    registration.dispose();
    if (computerWindow !== window) return;
    computerWindow = null;
    rendererReady = null;
    takeover = false;
    preparingLease = false;
    leaseTarget = undefined;
    try {
      handBack();
    } catch {
      console.warn('[ComputerWindow] Could not release desktop control.');
    }
    const state: ComputerWindowState = { open: false };
    if (hadTakeover) {
      state.hadTakeover = true;
      state.connected =
        screenConnected !== false && companionScreenManager.status().state === 'connected';
    }
    hadTakeover = false;
    screenConnected = undefined;
    notifyMainWindow(state);
  });

  installWebviewGuard(window.webContents);
  attachAppWindowNavigationGuards(
    window.webContents,
    url.href,
    undefined,
    (target, trusted) => target === trusted
  );
  window.webContents.on(
    'before-input-event',
    createPreviewShortcutListener({
      isMac: process.platform === 'darwin',
      sendCloseRequested: () => window.close(),
    })
  );

  notifyMainWindow({ open: true });
  rendererReady = (async () => {
    const runtime = resolveOriaCoreRuntimePaths({
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      platform: process.platform,
      arch: process.arch,
    });
    if (existsSync(runtime.pythonExecutable)) {
      preparingLease = true;
      // The desktop gateway uses the selected instance as ORIA_CORE_HOME.
      const { home } = await loadOriaCoreInstanceSelection(
        resolveNewCCOriaCoreInstance({ userDataPath: app.getPath('userData') })
      );
      if (window !== computerWindow) return;
      leaseTarget = { runtime, home };
      preparingLease = false;
    }
    setComputerWindowMode(options.takeover ?? false);
    if (!window.isDestroyed()) await window.loadURL(url.href);
  })().catch(() => {
    if (!window.isDestroyed()) window.destroy();
    throw new Error('Could not open the computer window.');
  });
  await rendererReady;
  return computerWindowStatus();
}
