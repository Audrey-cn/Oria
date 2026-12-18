import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as macOSPermissions from '../../electron/app/macos-permissions';
import type { CompanionSendQuickMessageInput } from '../../electron/shared/companion';
import { desktopPreferenceDefaults } from '../../electron/shared/desktop-preferences';
import {
  registerNotificationHandlers,
  showNotification,
} from '../../electron/ipc/notifications.ipc';
import {
  computeLeapArc,
  destroyMotionOverlay,
  prewarmMotionOverlay,
  quadraticBezierPoint,
} from '../../electron/modules/companion-window/flight';
import {
  cancelCompanionTransitions,
  computeCompanionLayout,
  deliverCompanionNotification,
  getCompanionBounds,
  getCompanionLayoutState,
  hideCompanionWindow,
  interceptMainWindowClose,
  isCompanionVisibleOnDesktop,
  moveCompanionWindowPosition,
  prewarmCompanionWindow,
  restoreMainWindowFromCompanion,
  setCompanionHalfHidden,
  setCompanionOrbHovered,
  setCompanionExpanded,
  showCompanionContextMenu,
  showCompanionFromMainWindowClose,
  snapCompanionBoundsToEdge,
  snapCompanionToEdge,
  toggleCompanionQuickPanel,
  unregisterCompanionShortcuts,
  updateCompanionShortcut,
} from '../../electron/modules/companion-window/window';
import { captureCompanionScreenLookup } from '../../electron/modules/companion-window/screen-lookup';
import { createCompanionMissionBridge } from '../../electron/modules/companion-window/mission-bridge';
import {
  registerCompanionWindowIpc,
  routeClassicQuickMessage,
} from '../../electron/modules/companion-window/ipc';
import type { CompanionMissionSnapshot } from '../../electron/modules/companion-window/types';
import {
  collectLocalAttachmentImageParts,
  getLocalAttachmentStore,
  resetLocalAttachmentStoreForTests,
} from '../../electron/modules/attachments';
import { windowRegistryService } from '../../electron/modules/window-registry';
import { OriaCoreJsonRpcError } from '../../electron/modules/oria-engine/json-rpc-client';
import type {
  GatedOriaCoreRuntimeService,
  OriaCoreHostEvent,
} from '../../electron/modules/oria-engine/service-types';

const mocks = vi.hoisted(() => ({
  appOn: vi.fn(),
  getSettings: vi.fn(),
  getSources: vi.fn(),
  screenPermission: vi.fn(),
  animationSettings: vi.fn(() => ({ prefersReducedMotion: true })),
  openWindows: vi.fn(),
  getMainWindow: vi.fn(),
  restorePrimaryWindow: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn(),
  setDesktopPreferences: vi.fn(),
  popup: vi.fn(),
  buildFromTemplate: vi.fn(),
  sendMessage: vi.fn(),
  getDisplayMatching: vi.fn(),
  getPath: vi.fn(),
  createWindow: vi.fn(),
  loadOverlay: vi.fn(async (_url: string) => {}),
  notificationCreated: vi.fn(),
  notificationShown: vi.fn(),
  registerShortcut: vi.fn((_accelerator: string, _callback: () => void) => true),
}));

const workArea = { x: -1200, y: 40, width: 1200, height: 800 };
const display = { id: 1, workArea };
const secondDisplay = { id: 2, workArea: { x: 0, y: -100, width: 1400, height: 900 } };

function windowSurface() {
  const frame = {};
  const webContents = Object.assign(new EventEmitter(), {
    id: 73,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getBackgroundThrottling: () => true,
    setBackgroundThrottling: vi.fn(),
    capturePage: vi.fn().mockResolvedValue({
      isEmpty: () => false,
      getSize: () => ({ width: 800, height: 600 }),
      toJPEG: () => Buffer.from('screenshot'),
      toDataURL: () => 'data:image/png;base64,abc',
    }),
    executeJavaScript: vi.fn().mockResolvedValue(undefined),
    getZoomFactor: () => 1,
    send: vi.fn(),
    mainFrame: frame,
  });
  const getBounds = () => ({ x: -500, y: 100, width: 400, height: 300 });
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    isFocused: () => true,
    getBounds,
    getContentBounds: getBounds,
    webContents,
    show: vi.fn(),
    showInactive: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn(),
    restore: vi.fn(),
    setBounds: vi.fn(),
    getOpacity: () => 0.9,
    setOpacity: vi.fn(),
  });
}

function companionSurface(id: number) {
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let destroyed = false;
  let visible = false;
  const surface = Object.assign(windowSurface(), {
    getBounds: () => bounds,
    setBounds: vi.fn((next: Electron.Rectangle) => {
      bounds = next;
    }),
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    show: vi.fn(() => {
      visible = true;
    }),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    destroy: vi.fn(() => {
      destroyed = true;
      visible = false;
      surface.emit('closed');
    }),
    initialize: (next: Electron.Rectangle) => {
      bounds = next;
      destroyed = false;
      visible = false;
    },
    setPosition: vi.fn((x: number, y: number) => {
      bounds = { ...bounds, x, y };
    }),
    setVisibleOnAllWorkspaces: vi.fn(),
    loadURL: vi.fn(async (_url: string) => {
      surface.emit('ready-to-show');
    }),
  });
  surface.webContents.id = id;
  return surface;
}

const companion = companionSurface(73);
const popover = companionSurface(74);
companion.webContents.capturePage.mockResolvedValue({ isEmpty: () => true });

function overlaySurface() {
  let destroyed = false;
  let visible = false;
  return Object.assign(windowSurface(), {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    destroy: vi.fn(function (this: EventEmitter) {
      destroyed = true;
      visible = false;
      this.emit('closed');
    }),
    loadURL: mocks.loadOverlay,
    showInactive: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    setIgnoreMouseEvents: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
  });
}

let overlay: ReturnType<typeof overlaySurface>;
vi.mock('electron', () => ({
  app: {
    getAppPath: () => '/test/app',
    getPath: mocks.getPath,
    on: mocks.appOn,
    whenReady: () => new Promise(() => {}),
    setAppUserModelId: vi.fn(),
  },
  autoUpdater: undefined,
  BrowserWindow: class {
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      mocks.createWindow(options);
      if (!options.webPreferences?.additionalArguments?.includes('--oria-desktop-companion')) {
        return (overlay = overlaySurface());
      }
      const window = options.width === 96 ? companion : popover;
      const { x = 0, y = 0, width = 0, height = 0 } = options;
      window.initialize({ x, y, width, height });
      return window;
    }

    static fromWebContents(contents: { id: number }) {
      return contents.id === 74 ? popover : companion;
    }
  },
  webContents: {
    fromId: (id: number) =>
      [companion, popover].find((win) => win.webContents.id === id)?.webContents,
  },
  desktopCapturer: { getSources: mocks.getSources },
  globalShortcut: { register: mocks.registerShortcut, unregister: vi.fn() },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler },
  Menu: { buildFromTemplate: mocks.buildFromTemplate },
  Notification: class extends EventEmitter {
    static isSupported = () => true;
    show = mocks.notificationShown;

    constructor(options: Electron.NotificationConstructorOptions) {
      super();
      mocks.notificationCreated(options);
    }
  },
  screen: {
    getDisplayMatching: (bounds: Electron.Rectangle) => mocks.getDisplayMatching(bounds) ?? display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: -400, y: 290 }),
    getAllDisplays: () => [display, secondDisplay],
  },
  shell: {},
  systemPreferences: {
    getMediaAccessStatus: mocks.screenPermission,
    getAnimationSettings: mocks.animationSettings,
  },
}));
vi.mock('../../electron/app/agent-runtime-composition', () => ({
  configureRunModeWorkspacePort: vi.fn(),
}));
vi.mock('../../electron/app/tool-builder-composition', () => ({
  configureToolBuilderPorts: vi.fn(),
}));
vi.mock('../../electron/services/sentry', () => ({ initSentryMain: vi.fn() }));
vi.mock('../../electron/app/main-window', () => ({
  getMainWindow: mocks.getMainWindow,
  restorePrimaryWindow: mocks.restorePrimaryWindow,
}));
vi.mock('../../electron/app/url-validator', () => ({
  attachAppWindowNavigationGuards: () => {},
}));
vi.mock('../../electron/modules/sandbox/webview', () => ({
  installWebviewGuard: () => {},
}));
vi.mock('../../electron/modules/session-store/service', () => ({
  sessionStore: { getSettings: mocks.getSettings },
}));
vi.mock('../../electron/modules/session-store/desktop-preferences', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../electron/modules/session-store/desktop-preferences')
  >()),
  setDesktopPreferences: mocks.setDesktopPreferences,
}));
vi.mock('../../electron/modules/agent-bridge/service', () => ({
  agentBridgeService: { sendMessage: mocks.sendMessage },
}));
vi.mock('get-windows', () => ({ openWindows: mocks.openWindows }));

afterEach(() => {
  cancelCompanionTransitions();
  destroyMotionOverlay();
  unregisterCompanionShortcuts();
  companion.destroy();
  companion.removeAllListeners();
  companion.webContents.removeAllListeners();
  popover.removeAllListeners();
  popover.webContents.removeAllListeners();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.screenPermission.mockReset();
  mocks.openWindows.mockReset();
  mocks.getSources.mockReset();
  mocks.getSettings.mockReset();
  mocks.getMainWindow.mockReset();
  mocks.restorePrimaryWindow.mockReset();
  mocks.restorePrimaryWindow.mockImplementation(() => mocks.getMainWindow());
  mocks.getDisplayMatching.mockReset();
});

describe('companion window docking', () => {
  it('opens a transient keyboard panel without hiding the active workspace and returns focus on close', async () => {
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    toggleCompanionQuickPanel();
    await vi.waitFor(() => expect(popover.focus).toHaveBeenCalledOnce());
    const first = getCompanionLayoutState().focusRequest;
    expect(first).toBeGreaterThan(0);
    expect(main.hide).not.toHaveBeenCalled();
    await setCompanionExpanded(false);
    expect(main.focus).toHaveBeenCalledOnce();
    expect(companion.isVisible()).toBe(false);
    expect(getCompanionLayoutState().focusRequest).toBeUndefined();
    toggleCompanionQuickPanel();
    await vi.waitFor(() => expect(popover.focus).toHaveBeenCalledTimes(2));
    expect(getCompanionLayoutState().focusRequest).toBeGreaterThan(first!);
    toggleCompanionQuickPanel();
    expect(main.focus).toHaveBeenCalledTimes(2);
  });
  it('leaves a persistent orb on the desktop after blur and does not steal focus from another app', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    await showCompanionFromMainWindowClose();
    toggleCompanionQuickPanel();
    await vi.advanceTimersByTimeAsync(220);
    expect(popover.isVisible()).toBe(true);
    popover.emit('blur');
    expect(popover.isVisible()).toBe(false);
    expect(companion.isVisible()).toBe(true);
    expect(main.focus).not.toHaveBeenCalled();
  });
  it('cancels a second shortcut press before a cold popover finishes opening', async () => {
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    toggleCompanionQuickPanel();
    toggleCompanionQuickPanel();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(main.hide).not.toHaveBeenCalled();
    expect(popover.show).not.toHaveBeenCalled();
    expect(companion.isVisible()).toBe(false);
    expect(getCompanionLayoutState().expanded).toBe(false);
  });

  it('sends the first desktop gaze on every show and updates only as the direction changes', async () => {
    vi.useFakeTimers();
    await showCompanionFromMainWindowClose();
    const gazes = () =>
      companion.webContents.send.mock.calls.filter(
        ([channel]) => channel === 'companion:cursor-gaze'
      );
    companion.emit('show');
    await vi.advanceTimersByTimeAsync(168);
    expect(gazes()).toHaveLength(1);
    companion.setPosition(-810, 290);
    await vi.advanceTimersByTimeAsync(42);
    expect(gazes()).toHaveLength(2);
    expect(gazes()[1][1]).not.toEqual(gazes()[0][1]);
    companion.emit('hide');
    await vi.advanceTimersByTimeAsync(84);
    expect(gazes()).toHaveLength(2);
    companion.emit('show');
    await vi.advanceTimersByTimeAsync(84);
    expect(gazes()).toHaveLength(3);
    expect(gazes()[2][1]).toEqual(gazes()[1][1]);
  });

  it('opens and dismisses the independent popover without changing orb bounds', async () => {
    vi.useFakeTimers();
    await showCompanionFromMainWindowClose();
    const orbBounds = { x: -96, y: 616, width: 96, height: 96 };
    expect(companion.getBounds()).toEqual(orbBounds);
    companion.setBounds.mockClear();

    await setCompanionExpanded(true);
    expect(popover.getBounds()).toEqual({ x: -452, y: 352, width: 356, height: 360 });
    expect(popover.show).toHaveBeenCalledOnce();
    expect(popover.focus).toHaveBeenCalledOnce();
    expect(companion.focus).not.toHaveBeenCalled();
    expect(companion.getBounds()).toEqual(orbBounds);
    expect(popover.webContents.send).toHaveBeenLastCalledWith(
      'companion:layout-state',
      expect.objectContaining({ expanded: true, verticalAlign: 'up' })
    );

    await vi.advanceTimersByTimeAsync(139);
    popover.emit('blur');
    expect(getCompanionLayoutState().expanded).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    companion.emit('blur');
    expect(getCompanionLayoutState().expanded).toBe(true);
    popover.emit('blur');
    expect(getCompanionLayoutState().expanded).toBe(false);
    expect(popover.hide).toHaveBeenCalledOnce();
    expect(companion.getBounds()).toEqual(orbBounds);
    expect(companion.setBounds).not.toHaveBeenCalled();
    expect(companion.setPosition).not.toHaveBeenCalled();
    expect(companion.webContents.send).toHaveBeenLastCalledWith(
      'companion:layout-state',
      expect.objectContaining({ expanded: false })
    );
  });

  it('ignores blur while screen lookup is pending and allows collapse after capture fails', async () => {
    vi.useFakeTimers();
    await showCompanionFromMainWindowClose();
    const dispose = registerCompanionWindowIpc();
    const captureFinished = Promise.withResolvers<void>();
    mocks.screenPermission.mockReturnValue('granted');
    mocks.openWindows.mockResolvedValueOnce([{ id: 42, owner: { processId: process.pid + 1 } }]);
    mocks.getSources.mockImplementationOnce(async () => {
      await captureFinished.promise;
      throw new Error('Capture interrupted');
    });
    try {
      await setCompanionExpanded(true);
      await vi.advanceTimersByTimeAsync(140);
      const handler = mocks.handle.mock.calls.find(
        ([channel]) => channel === 'companion:screen-lookup'
      )![1];
      const sender = popover.webContents;
      const result = handler({ sender, senderFrame: sender.mainFrame });
      await vi.waitFor(() => expect(mocks.getSources).toHaveBeenCalledOnce());
      popover.emit('blur');
      expect(getCompanionLayoutState().expanded).toBe(true);

      captureFinished.resolve();
      await expect(result).resolves.toEqual({ ok: false, error: 'capture-failed' });
      popover.emit('blur');
      expect(getCompanionLayoutState().expanded).toBe(false);
    } finally {
      captureFinished.resolve();
      dispose();
    }
  });

  it('docks on the right with its center 22% of the work area above the bottom', () => {
    expect(getCompanionBounds(desktopPreferenceDefaults.companionDock, workArea)).toEqual({
      x: -96,
      y: 616,
      width: 96,
      height: 96,
    });
  });

  it.each([
    [-1120, 'left', -1200],
    [-200, 'right', -96],
  ] as const)('snaps a window at x=%i to the %s edge', (x, edge, snappedX) => {
    const dock = snapCompanionBoundsToEdge({ x, y: 392, width: 96, height: 96 }, workArea);
    expect(dock).toEqual({ edge, yRatio: 0.5 });
    expect(getCompanionBounds(dock, workArea).x).toBe(snappedX);
  });

  it.each([
    ['left', 0.48, 'down', -1104, 376],
    ['right', 0.48, 'down', -452, 376],
    ['left', 0.53, 'up', -1104, 152],
    ['right', 0.53, 'up', -452, 152],
  ] as const)(
    'anchors the %s popover at ratio %f with %s alignment',
    (edge, yRatio, verticalAlign, x, y) => {
      const dock = { edge, yRatio, halfHidden: false };
      const collapsed = computeCompanionLayout(dock, workArea, false);
      const opened = computeCompanionLayout(dock, workArea, true);

      expect(opened.bounds).toEqual(collapsed.bounds);
      expect(opened.layout).toEqual({ dock, expanded: true, verticalAlign, orbOffsetY: 0 });
      expect(opened).toHaveProperty('popoverBounds', { x, y, width: 356, height: 360 });
    }
  );

  it('fits the popover beside the orb in a small work area', () => {
    const small = { x: 40, y: -250, width: 350, height: 300 };
    expect(computeCompanionLayout({ edge: 'right', yRatio: 0 }, small, true)).toHaveProperty(
      'popoverBounds',
      { x: 40, y: -250, width: 254, height: 300 }
    );
  });

  it('anchors opening to the current native orb position without moving it', async () => {
    await showCompanionFromMainWindowClose();
    companion.setPosition(-104, 250);

    await setCompanionExpanded(true);

    expect(popover.getBounds()).toEqual({ x: -460, y: 250, width: 356, height: 360 });
    expect(companion.getBounds()).toEqual({ x: -104, y: 250, width: 96, height: 96 });
    expect(companion.setPosition).toHaveBeenCalledOnce();
  });

  it('peeks the half-hidden orb out when expanded and tucks it back on collapse', async () => {
    const dock = { edge: 'left', yRatio: 0.9, halfHidden: true };
    mocks.setDesktopPreferences.mockReturnValue({ ok: true });
    await showCompanionFromMainWindowClose();
    mocks.getSettings.mockReturnValue({ companionDock: dock });
    setCompanionHalfHidden(true);

    await setCompanionExpanded(true);
    expect(companion.getBounds()).toEqual({ x: -1200, y: 712, width: 96, height: 96 });
    expect(popover.getBounds()).toEqual({ x: -1104, y: 448, width: 356, height: 360 });
    await setCompanionExpanded(false);
    expect(companion.getBounds()).toEqual({ x: -1243, y: 712, width: 96, height: 96 });
  });

  it('keeps the revealed orb stable across child controls and resets hover on native hide', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({
      companionDock: { edge: 'right', yRatio: 0.7, halfHidden: true },
    });
    await showCompanionFromMainWindowClose();
    expect(companion.getBounds().x).toBe(-53);
    setCompanionOrbHovered(true);
    expect(companion.getBounds().x).toBe(-96);
    setCompanionOrbHovered(false);
    await vi.advanceTimersByTimeAsync(150);
    setCompanionOrbHovered(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(companion.getBounds().x).toBe(-96);
    hideCompanionWindow();
    companion.emit('hide');
    setCompanionOrbHovered(true);
    await showCompanionFromMainWindowClose();
    expect(companion.getBounds().x).toBe(-53);
    setCompanionOrbHovered(true);
    expect(companion.getBounds().x).toBe(-96);
    setCompanionOrbHovered(false);
    await vi.advanceTimersByTimeAsync(220);
    expect(companion.getBounds().x).toBe(-53);
  });

  it('slides the tucked edge only when native motion is allowed', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({
      companionDock: { edge: 'left', yRatio: 0.7, halfHidden: true },
    });
    await showCompanionFromMainWindowClose();
    expect(companion.getBounds().x).toBe(-1243);
    mocks.animationSettings.mockReturnValueOnce({ prefersReducedMotion: false });
    setCompanionOrbHovered(true);
    await vi.advanceTimersByTimeAsync(80);
    expect(companion.getBounds().x).toBeGreaterThan(-1243);
    expect(companion.getBounds().x).toBeLessThan(-1200);
    await vi.advanceTimersByTimeAsync(120);
    expect(companion.getBounds().x).toBe(-1200);
    setCompanionOrbHovered(false);
    await vi.advanceTimersByTimeAsync(220);
    expect(companion.getBounds().x).toBe(-1243);
  });

  it('moves freely, persists only the snap, and expands on the release display', async () => {
    await showCompanionFromMainWindowClose();
    companion.setBounds.mockClear();
    const position = { x: 70.2, y: 301.6 };
    moveCompanionWindowPosition(position);
    expect(companion.setPosition).toHaveBeenCalledWith(70, 302, false);
    expect(companion.setBounds).not.toHaveBeenCalled();
    expect(mocks.setDesktopPreferences).not.toHaveBeenCalled();

    mocks.getDisplayMatching.mockReturnValue(secondDisplay);
    const dock = { edge: 'left', yRatio: 0.5, halfHidden: false };
    mocks.setDesktopPreferences.mockImplementation(({ companionDock }) => {
      mocks.getSettings.mockReturnValue({ companionDock });
      return { ok: true };
    });
    expect(snapCompanionToEdge()).toEqual(dock);
    expect(mocks.setDesktopPreferences).toHaveBeenCalledWith({ companionDock: dock });
    expect(companion.getBounds()).toEqual({ x: 0, y: 302, width: 96, height: 96 });
    expect(companion.webContents.send).toHaveBeenLastCalledWith('companion:layout-state', {
      dock,
      expanded: false,
      verticalAlign: 'down',
      orbOffsetY: 0,
    });

    await setCompanionExpanded(true);
    expect(companion.getBounds()).toEqual({ x: 0, y: 302, width: 96, height: 96 });
    expect(popover.getBounds()).toEqual({ x: 96, y: 302, width: 356, height: 360 });
    moveCompanionWindowPosition(position);
    expect(companion.setPosition).toHaveBeenCalledTimes(3);
    expect(popover.hide).toHaveBeenCalledOnce();
    expect(companion.getBounds()).toEqual({ x: 70, y: 302, width: 96, height: 96 });
  });

  it('opens the native menu in place with the saved half-hide selection', async () => {
    mocks.getSettings.mockReturnValue({
      companionDock: { edge: 'left', yRatio: 0.25, halfHidden: true },
    });
    mocks.buildFromTemplate.mockReturnValue({ popup: mocks.popup });
    await showCompanionFromMainWindowClose();
    companion.setBounds.mockClear();
    companion.webContents.send.mockClear();

    showCompanionContextMenu();

    expect(mocks.buildFromTemplate).toHaveBeenCalledWith([
      expect.objectContaining({ label: '打开 Oria 主窗口' }),
      expect.objectContaining({ label: '展开快捷面板' }),
      expect.objectContaining({ label: '截屏并向 Oria 提问 (⌥⇧Space)' }),
      { type: 'separator' },
      expect.objectContaining({ label: '贴边半隐藏', type: 'checkbox', checked: true }),
      expect.objectContaining({ label: '停靠到屏幕右侧' }),
      expect.objectContaining({ label: '重置到右下角默认位置' }),
      { type: 'separator' },
      expect.objectContaining({ label: '暂时隐藏（下次关闭主窗恢复）' }),
      expect.objectContaining({ label: '关闭主窗口时不再进入陪伴模式' }),
    ]);
    expect(mocks.popup).toHaveBeenCalledWith({ window: companion });
    expect(companion.setPosition).not.toHaveBeenCalled();
    expect(companion.setBounds).not.toHaveBeenCalled();
    expect(companion.webContents.send).not.toHaveBeenCalled();
  });
});

describe('main-window close to companion', () => {
  it('prewarms in isolated Electron runs without claiming a desktop shortcut', async () => {
    vi.stubEnv('ORIA_E2E', '1');
    try {
      updateCompanionShortcut(true);
      await prewarmCompanionWindow();
      expect(mocks.createWindow).toHaveBeenCalledOnce();
      expect(mocks.registerShortcut).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('prewarms only the companion and creates the popover when showing it', async () => {
    mocks.getSettings.mockReturnValue({ companionDock: { edge: 'left', yRatio: 0.5 } });
    const loaded = Promise.withResolvers<void>();
    companion.loadURL.mockImplementationOnce(() => loaded.promise);

    updateCompanionShortcut(true);
    expect(mocks.createWindow).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        x: -1200,
        y: 392,
        width: 96,
        height: 96,
        show: false,
        transparent: true,
        paintWhenInitiallyHidden: true,
      })
    );
    expect(companion.loadURL).toHaveBeenCalledWith(
      expect.stringMatching(/quick\.html\?mode=companion$/)
    );
    expect(mocks.createWindow).toHaveBeenCalledOnce();
    expect(companion.showInactive).not.toHaveBeenCalled();
    const warm = prewarmCompanionWindow();
    const show = showCompanionFromMainWindowClose();
    loaded.resolve();
    await Promise.resolve();
    expect(companion.showInactive).not.toHaveBeenCalled();
    companion.emit('ready-to-show');
    await Promise.all([warm, show]);
    expect(companion.showInactive).toHaveBeenCalledOnce();
    expect(mocks.createWindow).toHaveBeenCalledTimes(2);
    expect(mocks.createWindow).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        x: -1104,
        y: 392,
        width: 356,
        height: 360,
        show: false,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: false,
        resizable: false,
        paintWhenInitiallyHidden: true,
        webPreferences: expect.objectContaining({
          preload: expect.stringMatching(/quick-preload\.js$/),
          additionalArguments: ['--oria-desktop-companion'],
        }),
      })
    );
    expect(popover.loadURL).toHaveBeenCalledWith(
      expect.stringMatching(/quick\.html\?mode=companion-popover$/)
    );
    expect(popover.show).not.toHaveBeenCalled();
  });

  it('focuses the popover before broadcasting the screen lookup shortcut', async () => {
    updateCompanionShortcut(true);
    await prewarmCompanionWindow();
    const [, shortcut] = mocks.registerShortcut.mock.calls[0];
    shortcut();
    await vi.waitFor(() => {
      expect(popover.webContents.send).toHaveBeenCalledWith('companion:trigger-screen-lookup');
    });
    expect(companion.webContents.send).toHaveBeenCalledWith('companion:trigger-screen-lookup');
    expect(popover.focus.mock.invocationCallOrder[0]).toBeLessThan(
      popover.webContents.send.mock.invocationCallOrder.at(-1)!
    );
    expect(companion.getBounds()).toEqual({ x: -96, y: 616, width: 96, height: 96 });
  });

  it('keeps the popover hidden if the companion is hidden before its first paint', async () => {
    popover.loadURL.mockResolvedValueOnce(undefined);
    await showCompanionFromMainWindowClose();
    const open = setCompanionExpanded(true);

    hideCompanionWindow();
    popover.emit('ready-to-show');
    await open;

    expect(popover.show).not.toHaveBeenCalled();
    expect(getCompanionLayoutState().expanded).toBe(false);
    expect(companion.isVisible()).toBe(false);
  });

  it('destroys the popover and drops its session registration when the orb closes', async () => {
    await showCompanionFromMainWindowClose();
    await setCompanionExpanded(true);
    expect(windowRegistryService.getByWebContentsId(popover.webContents.id)?.sessionId).toBe(
      'quick'
    );

    companion.destroy();

    expect(popover.isDestroyed()).toBe(true);
    expect(windowRegistryService.getByWebContentsId(popover.webContents.id)).toBeUndefined();
  });

  it('reveals the companion at the Genie peak and reuses the resized frame for Home Dive', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({
      closeToCompanion: true,
      companionDock: { edge: 'left', yRatio: 0.5 },
    });
    const main = windowSurface();
    main.webContents.executeJavaScript.mockResolvedValue({
      left: 120,
      top: 80,
      width: 128,
      height: 128,
    });
    const toJPEG = vi.fn(() => Buffer.from('resized'));
    const resize = vi.fn(() => ({ toJPEG }));
    main.webContents.capturePage.mockResolvedValueOnce({
      isEmpty: () => false,
      getSize: () => ({ width: 2560, height: 1600 }),
      resize,
    });
    const event = { preventDefault: vi.fn() };
    await prewarmCompanionWindow();
    await prewarmMotionOverlay(workArea);
    const overlayOptions = mocks.createWindow.mock.calls[1][0];
    expect(overlayOptions).toMatchObject({
      ...workArea,
      transparent: true,
      hasShadow: false,
      alwaysOnTop: true,
      focusable: false,
      show: false,
      paintWhenInitiallyHidden: true,
    });
    expect(overlayOptions).not.toHaveProperty('backgroundColor');
    expect(overlay.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    expect(overlay.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    const [url] = overlay.loadURL.mock.calls[0];
    expect(url).toMatch(/^data:text\/html;charset=utf-8,/);
    expect(decodeURIComponent(url)).toContain(
      '<html style="background:transparent!important;background-color:transparent!important">'
    );
    expect(decodeURIComponent(url)).toContain(
      '<body style="margin:0;overflow:hidden;background:transparent!important;background-color:transparent!important">'
    );
    expect(overlay.showInactive).not.toHaveBeenCalled();
    const warmOverlay = overlay;
    const frameReady = Promise.withResolvers<void>();
    overlay.webContents.executeJavaScript.mockResolvedValueOnce(undefined);
    overlay.webContents.executeJavaScript.mockReturnValueOnce(frameReady.promise);

    interceptMainWindowClose(event, main as unknown as BrowserWindow, false);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(main.hide).not.toHaveBeenCalled();
    expect(overlay).toBe(warmOverlay);
    expect(overlay.showInactive).toHaveBeenCalledOnce();
    expect(resize).toHaveBeenCalledWith({ width: 1600, quality: 'good' });
    expect(toJPEG).toHaveBeenCalledWith(88);
    expect(overlay.webContents.executeJavaScript.mock.calls[0][0]).toContain(
      '"snapshot":"data:image/jpeg;base64,cmVzaXplZA=="'
    );
    expect(overlay.webContents.executeJavaScript.mock.calls[0][0]).toContain(
      '"anchor":{"x":48,"y":400}'
    );
    expect(overlay.webContents.executeJavaScript.mock.calls[0][0]).toContain('duration: 380');
    expect(overlay.webContents.executeJavaScript.mock.calls[0][0]).toContain('stripCount = 24');
    expect(overlay.webContents.executeJavaScript.mock.calls[1][0]).toContain(
      'requestAnimationFrame'
    );
    expect(overlay.showInactive.mock.invocationCallOrder[0]).toBeLessThan(
      overlay.webContents.executeJavaScript.mock.invocationCallOrder[1]
    );
    frameReady.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(main.hide).toHaveBeenCalledOnce();
    expect(main.setBounds).not.toHaveBeenCalled();
    vi.advanceTimersByTime(189);
    expect(companion.showInactive).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(main.webContents.send).toHaveBeenCalledWith('companion:genie-collapse', {
      edge: 'left',
    });
    expect(companion.showInactive).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(209);
    expect(overlay.isVisible()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(overlay.isVisible()).toBe(false);
    expect(overlay.destroy).not.toHaveBeenCalled();
    expect(overlay.webContents.executeJavaScript.mock.lastCall?.[0]).toContain('replaceChildren');

    main.isVisible = () => false;
    mocks.getMainWindow.mockReturnValue(main);
    companion.webContents.capturePage.mockResolvedValueOnce({
      isEmpty: () => false,
      toDataURL: () => 'data:image/png;base64,YWJj',
    });
    overlay.webContents.executeJavaScript.mockClear();
    restoreMainWindowFromCompanion();
    await vi.advanceTimersByTimeAsync(0);
    expect(overlay).toBe(warmOverlay);
    expect(overlay.loadURL).toHaveBeenCalledOnce();
    expect(main.webContents.capturePage).toHaveBeenCalledOnce();
    expect(overlay.webContents.executeJavaScript.mock.calls[0][0]).toContain(
      'data:image/jpeg;base64,cmVzaXplZA=='
    );
  });

  it('shows the companion and hides the main window when frame capture fails', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({ closeToCompanion: true });
    const main = windowSurface();
    main.webContents.capturePage.mockRejectedValueOnce(new Error('Capture unavailable'));
    await prewarmCompanionWindow();
    mocks.createWindow.mockClear();

    interceptMainWindowClose({ preventDefault: vi.fn() }, main as unknown as BrowserWindow, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(main.hide).toHaveBeenCalledOnce();
    expect(companion.showInactive).toHaveBeenCalledOnce();
    expect(mocks.createWindow).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ width: 356, height: 360 })
    );
  });

  it('falls back after 1200 ms when the blank overlay has not loaded', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({ closeToCompanion: true });
    const main = windowSurface();
    const loaded = Promise.withResolvers<void>();
    mocks.loadOverlay.mockReturnValueOnce(loaded.promise);
    const warm = prewarmCompanionWindow();

    interceptMainWindowClose({ preventDefault: vi.fn() }, main as unknown as BrowserWindow, false);
    await vi.advanceTimersByTimeAsync(1199);
    expect(main.hide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(main.hide).toHaveBeenCalledOnce();
    expect(companion.showInactive).toHaveBeenCalledOnce();
    expect(overlay.showInactive).not.toHaveBeenCalled();
    expect(overlay.destroy).not.toHaveBeenCalled();
    loaded.resolve();
    await warm;
  });

  it.each([false, true])('hides a canceled overlay after main hide=%s', async (mainHidden) => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({ closeToCompanion: true });
    const main = windowSurface();
    await prewarmCompanionWindow();
    await prewarmMotionOverlay(workArea);
    const frameReady = Promise.withResolvers<void>();
    overlay.webContents.executeJavaScript.mockResolvedValueOnce(undefined);
    overlay.webContents.executeJavaScript.mockReturnValueOnce(frameReady.promise);
    interceptMainWindowClose({ preventDefault: vi.fn() }, main as unknown as BrowserWindow, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(overlay.isVisible()).toBe(true);
    if (mainHidden) {
      frameReady.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }

    cancelCompanionTransitions();
    frameReady.resolve();
    await vi.runAllTimersAsync();
    expect(overlay.isVisible()).toBe(false);
    expect(overlay.destroy).not.toHaveBeenCalled();
    expect(main.hide).toHaveBeenCalledTimes(mainHidden ? 1 : 0);
    expect(companion.showInactive).not.toHaveBeenCalled();

    const warmOverlay = overlay;
    const nextMain = windowSurface();
    mocks.getDisplayMatching.mockReturnValue(secondDisplay);
    interceptMainWindowClose(
      { preventDefault: vi.fn() },
      nextMain as unknown as BrowserWindow,
      false
    );
    await vi.advanceTimersByTimeAsync(400);
    expect(overlay).toBe(warmOverlay);
    expect(overlay.loadURL).toHaveBeenCalledOnce();
    expect(overlay.setBounds).toHaveBeenLastCalledWith(secondDisplay.workArea);
    expect(overlay.isVisible()).toBe(false);
    expect(nextMain.hide).toHaveBeenCalledOnce();
    expect(companion.showInactive).toHaveBeenCalledOnce();
  });

  it('shows the companion and hides the main window without a transition delay for reduced motion', async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({ closeToCompanion: true, reduceMotion: true });
    const main = windowSurface();
    interceptMainWindowClose({ preventDefault: vi.fn() }, main as unknown as BrowserWindow, false);
    expect(main.webContents.send).toHaveBeenCalledWith('companion:genie-collapse', {
      edge: 'right',
    });
    expect(main.hide).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(companion.showInactive).toHaveBeenCalledOnce();
  });

  it.each([
    { enabled: false, quitting: false },
    { enabled: true, quitting: true },
  ])(
    'lets the native close proceed with enabled=$enabled and quitting=$quitting',
    ({ enabled, quitting }) => {
      mocks.getSettings.mockReturnValue({ closeToCompanion: enabled });
      const main = windowSurface();
      const event = { preventDefault: vi.fn() };
      interceptMainWindowClose(event, main as unknown as BrowserWindow, quitting);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(main.webContents.send).not.toHaveBeenCalled();
    }
  );

  it.runIf(process.platform === 'darwin')(
    'keeps a background workbench warm only until quit',
    () => {
      const main = windowSurface();
      const event = { preventDefault: vi.fn() };
      mocks.getSettings.mockReturnValue({
        closeToCompanion: false,
        windowCloseBehavior: 'keep_daemon',
      });
      interceptMainWindowClose(event, main as unknown as BrowserWindow, false);
      expect(main.hide).toHaveBeenCalledOnce();
      expect(companion.isVisible()).toBe(false);
      interceptMainWindowClose(event, main as unknown as BrowserWindow, true);
      mocks.getSettings.mockReturnValue({
        closeToCompanion: false,
        windowCloseBehavior: 'quit_with_window',
      });
      interceptMainWindowClose(event, main as unknown as BrowserWindow, false);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(main.hide).toHaveBeenCalledOnce();
    }
  );

  it.each([true, false])(
    'preserves native minimize and reveals the companion when enabled=%s',
    async (enabled) => {
      vi.useFakeTimers();
      const { bootstrapElectronApp } = await import('../../electron/app/lifecycle');
      const main = windowSurface();
      main.isMinimized = () => true;
      mocks.getMainWindow.mockReturnValue(main);
      mocks.getSettings.mockReturnValue({ closeToCompanion: enabled, reduceMotion: true });
      bootstrapElectronApp();
      const onCreated = mocks.appOn.mock.calls.find(
        ([name]) => name === 'browser-window-created'
      )![1];
      onCreated({}, main);
      const event = { preventDefault: vi.fn() };
      main.emit('minimize', event);
      await vi.advanceTimersByTimeAsync(0);

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(main.restore).not.toHaveBeenCalled();
      expect(main.hide).not.toHaveBeenCalled();
      expect(main.webContents.send).not.toHaveBeenCalled();
      expect(companion.isVisible()).toBe(enabled);
      // macOS may deliver a pending show from the previous transition after minimize.
      main.emit('show');
      expect(companion.isVisible()).toBe(enabled);
      main.isMinimized = () => false;
      main.emit('restore');
      expect(companion.isVisible()).toBe(false);
    }
  );

  it.runIf(process.platform === 'darwin')('leaves Command-M to native minimize', async () => {
    vi.useFakeTimers();
    const { bootstrapElectronApp } = await import('../../electron/app/lifecycle');
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    mocks.getSettings.mockReturnValue({ closeToCompanion: true, reduceMotion: true });
    bootstrapElectronApp();
    const onCreated = mocks.appOn.mock.calls.find(
      ([name]) => name === 'browser-window-created'
    )![1];
    onCreated({}, main);
    const event = { preventDefault: vi.fn() };

    main.webContents.emit('before-input-event', event, { type: 'keyDown', meta: true, key: 'm' });
    await vi.advanceTimersByTimeAsync(0);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(main.restore).not.toHaveBeenCalled();
    expect(main.hide).not.toHaveBeenCalled();
    expect(companion.isVisible()).toBe(false);
  });

  it.each([false, true])('restores Bot Studio with reduced motion %s', async (reduceMotion) => {
    vi.useFakeTimers();
    mocks.getSettings.mockReturnValue({ closeToCompanion: true, reduceMotion });
    const main = windowSurface();
    main.isVisible = () => false;
    main.webContents.executeJavaScript.mockResolvedValue({
      left: 120,
      top: 80,
      width: 40,
      height: 30,
    });
    mocks.getMainWindow.mockReturnValue(main);
    await showCompanionFromMainWindowClose();
    restoreMainWindowFromCompanion();
    if (reduceMotion) {
      expect(mocks.restorePrimaryWindow).toHaveBeenCalledExactlyOnceWith({
        kind: 'switch-mode',
        mode: 'bots',
      });
      expect(companion.setPosition).not.toHaveBeenCalled();
    } else {
      expect(mocks.restorePrimaryWindow).not.toHaveBeenCalled();
      expect(main.webContents.send).toHaveBeenCalledWith('notifications:navigate', {
        kind: 'switch-mode',
        mode: 'bots',
      });
      expect(main.webContents.executeJavaScript.mock.calls[0][0]).toContain(
        'requestAnimationFrame'
      );
      await vi.advanceTimersByTimeAsync(64);
      expect(companion.setPosition).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(96);
      expect(companion.setPosition).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(219);
      expect(companion.setPosition.mock.calls.length).toBeGreaterThan(15);
      expect(companion.hide).not.toHaveBeenCalled();
      expect(main.show).not.toHaveBeenCalled();
      expect(main.webContents.send).not.toHaveBeenCalledWith(
        'companion:home-dive',
        expect.anything()
      );
      await vi.advanceTimersByTimeAsync(1);
      expect(main.show).toHaveBeenCalledOnce();
      expect(main.showInactive).not.toHaveBeenCalled();
      expect(companion.setPosition).toHaveBeenLastCalledWith(-408, 147, false);
      expect(companion.setBounds).toHaveBeenLastCalledWith(
        { x: -96, y: 616, width: 96, height: 96 },
        false
      );
    }
    expect(main.setOpacity).toHaveBeenCalledExactlyOnceWith(1);
    expect(main.setBounds).not.toHaveBeenCalled();
    expect(main.webContents.send).toHaveBeenCalledWith('companion:home-dive', { edge: 'right' });
    expect(companion.hide).toHaveBeenCalledOnce();
  });

  it('creates the main window in Bot Studio when no primary window exists', async () => {
    const main = windowSurface();
    mocks.restorePrimaryWindow.mockReturnValue(main);
    await showCompanionFromMainWindowClose();

    restoreMainWindowFromCompanion();

    expect(mocks.restorePrimaryWindow).toHaveBeenCalledExactlyOnceWith({
      kind: 'switch-mode',
      mode: 'bots',
    });
    expect(main.setOpacity).toHaveBeenCalledExactlyOnceWith(1);
    expect(companion.hide).toHaveBeenCalledOnce();
  });

  it('restores the dock when an active fallback flight is canceled', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    main.isVisible = () => false;
    main.webContents.executeJavaScript.mockResolvedValue({
      left: 120,
      top: 80,
      width: 40,
      height: 30,
    });
    mocks.getMainWindow.mockReturnValue(main);
    await showCompanionFromMainWindowClose();
    restoreMainWindowFromCompanion();
    await vi.advanceTimersByTimeAsync(100);
    expect(companion.setPosition).toHaveBeenCalled();
    expect(companion.hide).not.toHaveBeenCalled();

    cancelCompanionTransitions();
    const positions = companion.setPosition.mock.calls.length;
    await vi.runAllTimersAsync();
    expect(companion.setPosition).toHaveBeenCalledTimes(positions);
    expect(main.show).not.toHaveBeenCalled();
    expect(main.webContents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
    expect(companion.hide).toHaveBeenCalledOnce();
    expect(companion.setBounds).toHaveBeenLastCalledWith(
      { x: -96, y: 616, width: 96, height: 96 },
      false
    );
    expect(main.webContents.send).not.toHaveBeenCalledWith(
      'companion:home-dive',
      expect.anything()
    );
  });

  it.each([
    { hasSnapshot: true, paint: 'frames' },
    { hasSnapshot: false, paint: 'timeout' },
    { hasSnapshot: true, paint: 'canceled' },
  ])(
    'hands off Home Dive with snapshot=$hasSnapshot and paint=$paint',
    async ({ hasSnapshot, paint }) => {
      vi.useFakeTimers();
      const main = windowSurface();
      main.isVisible = () => false;
      main.isMinimized = () => hasSnapshot;
      if (!hasSnapshot)
        main.webContents.capturePage.mockRejectedValueOnce(new Error('Capture unavailable'));
      const mainFrames: FrameRequestCallback[] = [];
      main.webContents.executeJavaScript.mockResolvedValueOnce({
        left: 120,
        top: 80,
        width: 128,
        height: 128,
      });
      main.webContents.executeJavaScript.mockImplementationOnce((script: string) =>
        new Function('requestAnimationFrame', `return ${script}`)((draw: FrameRequestCallback) =>
          mainFrames.push(draw)
        )
      );
      mocks.getMainWindow.mockReturnValue(main);
      const { bootstrapElectronApp } = await import('../../electron/app/lifecycle');
      bootstrapElectronApp();
      const onCreated = mocks.appOn.mock.calls.find(
        ([name]) => name === 'browser-window-created'
      )![1];
      onCreated({}, main);
      main.show.mockImplementation(() => {
        main.isVisible = () => true;
        main.isMinimized = () => false;
        main.emit('show');
      });
      // Mirror the real restore helper, which shows and focuses an existing window.
      mocks.restorePrimaryWindow.mockImplementation(() => {
        main.show();
        main.focus();
        return main;
      });
      await showCompanionFromMainWindowClose();
      await prewarmMotionOverlay(workArea);
      companion.webContents.capturePage.mockResolvedValueOnce({
        isEmpty: () => false,
        toDataURL: () => 'data:image/png;base64,YWJj',
      });
      const rendererDocument = document.implementation.createHTMLDocument();
      const renderer = {};
      const frames: FrameRequestCallback[] = [];
      const bloom = vi.fn(() => ({ startTime: null }));
      const dissolve = vi.fn((_keyframes: Keyframe[], timing: { duration: number }) => ({
        finished: new Promise((resolve) => setTimeout(resolve, timing.duration)),
      }));
      const overlayDocument = {
        body: rendererDocument.body,
        createElement: (tag: string) =>
          Object.assign(rendererDocument.createElement(tag), { animate: dissolve }),
      };
      function OverlayImage() {
        return Object.assign(rendererDocument.createElement('img'), {
          decode: () => Promise.resolve(),
          animate: bloom,
        });
      }
      const tickFrame = (time: number) => frames.splice(0).forEach((draw) => draw(time));
      overlay.webContents.executeJavaScript.mockImplementation((script: string) => {
        const run = new Function(
          'window',
          'document',
          'Image',
          'requestAnimationFrame',
          'script',
          'return eval(script)'
        );
        return Promise.resolve(
          run(
            renderer,
            overlayDocument,
            OverlayImage,
            (draw: FrameRequestCallback) => frames.push(draw),
            script
          )
        );
      });
      restoreMainWindowFromCompanion();
      expect(main.webContents.send).toHaveBeenCalledWith('notifications:navigate', {
        kind: 'switch-mode',
        mode: 'bots',
      });
      expect(main.show).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(companion.webContents.capturePage).toHaveBeenCalledOnce();
      expect(companion.hide).not.toHaveBeenCalled();
      expect(main.webContents.capturePage).toHaveBeenCalledWith(undefined, { stayHidden: true });
      const images = [...rendererDocument.images];
      const sprite = images.at(-1)!;
      expect(sprite.src).toBe('data:image/png;base64,YWJj');
      expect(images).toHaveLength(hasSnapshot ? 2 : 1);
      if (hasSnapshot) {
        expect(images[0].src).toBe('data:image/jpeg;base64,c2NyZWVuc2hvdA==');
        expect(images[0].style.transformOrigin).toBe('184px 144px');
        expect(images[0].style.opacity).toBe('0');
      }
      tickFrame(0);
      tickFrame(8);
      await vi.advanceTimersByTimeAsync(0);
      expect(overlay.showInactive.mock.invocationCallOrder[0]).toBeLessThan(
        companion.hide.mock.invocationCallOrder[0]
      );
      expect(companion.setPosition).not.toHaveBeenCalled();
      tickFrame(16);
      if (hasSnapshot) {
        expect(bloom).toHaveBeenCalledExactlyOnceWith(
          [
            { transform: 'scale(0.18)', opacity: 0 },
            { transform: 'scale(1)', opacity: 1 },
          ],
          { delay: 240, duration: 200, fill: 'both', easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      } else {
        expect(bloom).not.toHaveBeenCalled();
      }
      tickFrame(16 + 70);
      const [scaleX, scaleY] = sprite.style.transform
        .match(/scale\((.+?),(.+?)\)/)!
        .slice(1)
        .map(Number);
      expect(scaleX).toBeCloseTo(1.14);
      expect(scaleY).toBeCloseTo(0.84);
      tickFrame(16 + 240);
      expect(sprite.style.transform).not.toContain('translate3d(884px, 204px, 0px)');
      tickFrame(16 + 370);
      expect(sprite.style.transform).toContain('translate3d(884px, 204px, 0px)');
      tickFrame(16 + 410);
      expect(sprite.style.opacity).toBe(hasSnapshot ? '0' : '');
      tickFrame(16 + 439);
      await vi.advanceTimersByTimeAsync(0);
      expect(main.webContents.send).not.toHaveBeenCalledWith(
        'companion:home-dive',
        expect.anything()
      );
      expect(main.show).not.toHaveBeenCalled();
      tickFrame(16 + 440);
      await vi.advanceTimersByTimeAsync(0);
      expect(main.setOpacity).toHaveBeenCalledExactlyOnceWith(1);
      expect(main.restore).toHaveBeenCalledTimes(hasSnapshot ? 1 : 0);
      expect(main.show).toHaveBeenCalledOnce();
      if (hasSnapshot) {
        expect(main.restore).toHaveBeenCalledAfter(main.setOpacity);
        expect(main.show).toHaveBeenCalledAfter(main.restore);
      }
      expect(main.focus).not.toHaveBeenCalled();
      expect(main.webContents.send).toHaveBeenCalledWith('companion:home-dive', {
        edge: 'right',
      });
      expect(main.webContents.send.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        main.show.mock.invocationCallOrder[0]
      );
      expect(main.webContents.executeJavaScript.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        main.webContents.send.mock.invocationCallOrder.at(-1)!
      );
      expect(mainFrames).toHaveLength(1);
      expect(dissolve).not.toHaveBeenCalled();
      expect(overlay.isVisible()).toBe(true);

      if (paint === 'timeout') {
        await vi.advanceTimersByTimeAsync(179);
        expect(dissolve).not.toHaveBeenCalled();
        expect(main.focus).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        if (paint === 'canceled') cancelCompanionTransitions();
        mainFrames.shift()!(16);
        await vi.advanceTimersByTimeAsync(0);
        expect(dissolve).not.toHaveBeenCalled();
        expect(main.focus).not.toHaveBeenCalled();
        mainFrames.shift()!(32);
        await vi.advanceTimersByTimeAsync(0);
        if (paint === 'canceled') {
          expect(overlay.isVisible()).toBe(false);
          expect(dissolve).not.toHaveBeenCalled();
          expect(main.focus).not.toHaveBeenCalled();
          return;
        }
      }
      expect(dissolve).toHaveBeenCalledExactlyOnceWith([{ opacity: 1 }, { opacity: 0 }], {
        duration: 100,
        fill: 'forwards',
      });
      expect(main.webContents.send.mock.invocationCallOrder.at(-1)).toBeLessThan(
        dissolve.mock.invocationCallOrder[0]
      );
      await vi.advanceTimersByTimeAsync(99);
      expect(overlay.isVisible()).toBe(true);
      expect(main.focus).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(overlay.isVisible()).toBe(false);
      expect(main.focus).toHaveBeenCalledOnce();
      expect(main.focus).toHaveBeenCalledAfter(overlay.hide);
      expect(overlay.destroy).not.toHaveBeenCalled();
      expect(rendererDocument.body.childElementCount).toBe(0);
      expect(companion.hide).toHaveBeenCalledOnce();
      expect(main.show).toHaveBeenCalled();
    }
  );
});

describe('companion flight geometry', () => {
  it('interpolates the quadratic Bézier midpoint and both endpoints', () => {
    const start = { x: 0, y: 40 };
    const control = { x: 20, y: -80 };
    const target = { x: 80, y: 40 };

    expect(quadraticBezierPoint(start, control, target, 0)).toEqual(start);
    expect(quadraticBezierPoint(start, control, target, 0.5)).toEqual({ x: 30, y: -20 });
    expect(quadraticBezierPoint(start, control, target, 1)).toEqual(target);
  });

  it('lifts a level leap 110 px above both endpoints at the midpoint', () => {
    const start = { x: 20, y: 200 };
    const target = { x: -180, y: 200 };
    const { p0, p1, p2 } = computeLeapArc(start, target);

    expect(quadraticBezierPoint(p0, p1, p2, 0)).toEqual(start);
    expect(quadraticBezierPoint(p0, p1, p2, 0.5)).toEqual({ x: -80, y: 90 });
    expect(quadraticBezierPoint(p0, p1, p2, 1)).toEqual(target);
  });

  it('rises about half the lift at mid-flight and reaches the full lift at the apex of an uneven leap', () => {
    const start = { x: 20, y: 100 };
    const target = { x: 320, y: 628 };
    const { p0, p1, p2 } = computeLeapArc(start, target, 110);

    expect(quadraticBezierPoint(p0, p1, p2, 0.294).y).toBeCloseTo(-10, 2);
    expect(quadraticBezierPoint(p0, p1, p2, 0.5).y).toBeCloseTo(45, 0);
  });
});

describe('companion notification routing', () => {
  const notice = { title: 'Connector ready', body: 'Quotes " and <b>tags</b>', silent: true };

  it.each(['orb', 'popover'])(
    'routes authorized IPC to the visible %s without a banner',
    async (surface) => {
      await showCompanionFromMainWindowClose();
      if (surface === 'popover') await setCompanionExpanded(true);
      const target = surface === 'popover' ? popover : companion;
      const receiver = new EventTarget();
      const received = vi.fn((event: Event) => event.preventDefault());
      receiver.addEventListener('oria:companion-notice', received);
      target.webContents.executeJavaScript.mockImplementationOnce(async (script: string) =>
        new Function('document', `return ${script}`)(receiver)
      );

      registerNotificationHandlers();
      const handler = mocks.handle.mock.calls.find(
        ([channel]) => channel === 'notifications:show'
      )![1];
      const registration = windowRegistryService.register('notification-test-main', 99, 'main');
      try {
        expect(isCompanionVisibleOnDesktop()).toBe(true);
        await expect(handler({ sender: { id: 99 } }, notice)).resolves.toEqual({
          success: true,
          supported: true,
        });
        expect(received).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ detail: { title: notice.title, body: notice.body } })
        );
        if (surface === 'popover') {
          expect(mocks.notificationCreated).not.toHaveBeenCalled();
        } else {
          // When only the 96x96 orb is visible (popover collapsed), pulse the orb AND allow
          // the native OS banner so readable title/body text is never silently swallowed.
          expect(mocks.notificationCreated).toHaveBeenCalledOnce();
        }
      } finally {
        registration.dispose();
      }
    }
  );

  it('uses a native banner for a hidden companion', async () => {
    await prewarmCompanionWindow();
    expect(isCompanionVisibleOnDesktop()).toBe(false);
    await expect(showNotification(notice)).resolves.toBe(true);
    expect(companion.webContents.executeJavaScript).not.toHaveBeenCalled();
    expect(mocks.notificationCreated).toHaveBeenCalledExactlyOnceWith(notice);
    expect(mocks.notificationShown).toHaveBeenCalledOnce();
  });

  it('falls back if the visible companion stalls and expires late renderer delivery', async () => {
    vi.useFakeTimers();
    await showCompanionFromMainWindowClose();
    const execution = Promise.withResolvers<boolean>();
    companion.webContents.executeJavaScript.mockReturnValueOnce(execution.promise);
    const delivery = showNotification(notice);
    await vi.advanceTimersByTimeAsync(499);
    expect(mocks.notificationShown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(delivery).resolves.toBe(true);
    expect(mocks.notificationShown).toHaveBeenCalledOnce();

    const [script] = companion.webContents.executeJavaScript.mock.lastCall!;
    const dispatchEvent = vi.fn();
    execution.resolve(new Function('document', `return ${script}`)({ dispatchEvent }));
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});

describe('user-initiated screen lookup', () => {
  beforeEach(() => {
    // The explicit Darwin scenarios need the same permission adapter on every test host.
    const permissions = macOSPermissions.createMacOSPermissionHelpers({
      platform: 'darwin',
      getMediaAccessStatus: mocks.screenPermission,
      getSources: mocks.getSources,
      askForMediaAccess: vi.fn(),
      isTrustedAccessibilityClient: vi.fn(),
      isNotificationSupported: vi.fn(),
      openExternal: vi.fn(),
    });
    vi.spyOn(macOSPermissions, 'getMacOSPermissionStatus').mockImplementation(
      permissions.getMacOSPermissionStatus
    );
    vi.spyOn(macOSPermissions, 'requestMacOSPermission').mockImplementation(
      permissions.requestMacOSPermission
    );
  });

  it('limits drop transfers to the originating scope, orb and popover, one use and 15 seconds', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    const dispose = registerCompanionWindowIpc();
    const invoke = (channel: string, sender: typeof main.webContents, arg: unknown) =>
      mocks.handle.mock.calls.find(([name]) => name === channel)![1](
        { sender, senderFrame: sender.mainFrame },
        arg
      );
    const active = { ...mission, activeTargetId: 'chief', activeTargetSessionId: 'private' };
    const scope = JSON.stringify(['chief', 'private']);
    const drop = { scope, file: { title: 'file.txt', path: '/private/file.txt' } };
    const stage = () => invoke('companion:stage-drop', companion.webContents, drop);
    const take = () => invoke('companion:take-drop', popover.webContents, scope);
    try {
      await showCompanionFromMainWindowClose();
      await setCompanionExpanded(true);
      invoke('companion:update-mission-state', main.webContents, active);
      expect(invoke('companion:stage-drop', popover.webContents, drop)).toBe(false);
      expect(stage()).toBe(true);
      expect(invoke('companion:take-drop', companion.webContents, scope)).toBeNull();
      expect(invoke('companion:take-drop', popover.webContents, 'another scope')).toBeNull();
      expect(take()).toEqual(drop);
      expect(take()).toBeNull();
      expect(stage()).toBe(true);
      await vi.advanceTimersByTimeAsync(15_001);
      expect(take()).toBeNull();
      expect(stage()).toBe(true);
      invoke('companion:update-mission-state', main.webContents, {
        ...active,
        activeTargetId: 'group:g',
        activeTargetSessionId: 'g',
        targets: [{ id: 'group:g', name: 'Group', ref: { kind: 'group', roomId: 'g' } }],
      });
      expect(take()).toBeNull();
      expect(stage()).toBe(false);
      await expect(
        invoke('companion:send-quick-message', popover.webContents, {
          message: 'test',
          draftScope: scope,
          target: { kind: 'chief' },
        })
      ).rejects.toThrow(/conversation changed/);
      for (const message of [
        '[User attached file: /private/file.txt]',
        '<oria-attached-material title="file">',
      ]) {
        await expect(
          invoke('companion:send-quick-message', popover.webContents, {
            message,
            target: { kind: 'group', roomId: 'g' },
          })
        ).rejects.toThrow(/Attachments cannot/);
      }
      invoke('companion:update-mission-state', main.webContents, active);
      expect(take()).toBeNull();
    } finally {
      invoke('companion:update-mission-state', main.webContents, {
        ...mission,
        activeTargetId: 'chief',
      });
      dispose();
    }
  });

  it('returns the macOS privacy pane without asking Electron for thumbnails when denied', async () => {
    mocks.screenPermission.mockReturnValue('denied');

    await expect(captureCompanionScreenLookup('darwin')).resolves.toEqual({
      ok: false,
      needsPermission: true,
      privacyUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    });
    expect(mocks.screenPermission).toHaveBeenCalledExactlyOnceWith('screen');
    expect(macOSPermissions.requestMacOSPermission).not.toHaveBeenCalled();
    expect(mocks.openWindows).not.toHaveBeenCalled();
    expect(mocks.getSources).not.toHaveBeenCalled();
  });

  it('selects the external window by native ID and does not return a screen thumbnail', async () => {
    mocks.screenPermission.mockReturnValue('granted');
    mocks.openWindows.mockResolvedValue([
      { id: 12, owner: { processId: process.pid } },
      { id: 42, owner: { processId: process.pid + 1 } },
    ]);
    const thumbnail = { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,abc' };
    mocks.getSources.mockResolvedValue([
      { id: 'screen:0:0', name: 'Entire Screen', thumbnail },
      { id: 'window:99:0', name: 'Other Window', thumbnail },
      { id: 'window:42:0', name: 'Active Window', thumbnail },
    ]);
    await expect(captureCompanionScreenLookup('darwin')).resolves.toEqual({
      ok: true,
      sourceId: 'window:42:0',
      title: 'Active Window',
      dataUrl: 'data:image/png;base64,abc',
    });
  });

  it('keeps a large capture and its title within the quick-message limits', async () => {
    mocks.screenPermission.mockReturnValue('granted');
    mocks.openWindows.mockResolvedValue([{ id: 42, owner: { processId: process.pid + 1 } }]);
    const thumbnail = {
      isEmpty: () => false,
      toDataURL: () => `data:image/png;base64,${'a'.repeat(4_000_000)}`,
      toJPEG: () => Buffer.from('jpeg'),
    };
    mocks.getSources.mockResolvedValue([{ id: 'window:42:0', name: 'A'.repeat(241), thumbnail }]);

    await expect(captureCompanionScreenLookup('darwin')).resolves.toEqual({
      ok: true,
      sourceId: 'window:42:0',
      title: 'A'.repeat(240),
      dataUrl: 'data:image/jpeg;base64,anBlZw==',
    });
  });

  it.each(['throws', 'returns no windows'])(
    'offers the display for explicit selection when get-windows %s',
    async (outcome) => {
      mocks.screenPermission.mockReturnValue('granted');
      if (outcome === 'throws') mocks.openWindows.mockRejectedValueOnce(new Error('Unavailable'));
      else mocks.openWindows.mockResolvedValueOnce([]);
      const thumbnail = { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,abc' };
      mocks.getSources.mockResolvedValueOnce([
        { id: 'window:4:0', name: 'Oria Quick', thumbnail },
        { id: 'window:1:0', name: 'Oria', thumbnail },
        { id: 'window:2:0', name: '   ', thumbnail },
        { id: 'window:3:0', name: 'Preview', thumbnail: { isEmpty: () => true } },
        { id: 'screen:0:0', name: 'Entire Screen', thumbnail },
      ]);

      await expect(captureCompanionScreenLookup('darwin')).resolves.toEqual({
        ok: false,
        sources: [{ id: 'screen:0:0', displayId: '0', title: '整屏 · 显示器 1' }],
      });
      expect(mocks.getSources).toHaveBeenCalledWith({
        types: ['window', 'screen'],
        thumbnailSize: { width: 1280, height: 800 },
      });
    }
  );

  it('asks when the active window thumbnail is empty without attaching another window', async () => {
    mocks.openWindows.mockResolvedValueOnce([
      { id: 12, owner: { processId: process.pid } },
      { id: 42, owner: { processId: process.pid + 1 } },
    ]);
    const thumbnail = { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,abc' };
    mocks.getSources.mockResolvedValueOnce([
      { id: 'window:42:0', name: 'Active Window', thumbnail: { isEmpty: () => true } },
      { id: 'window:12:0', name: 'Companion', thumbnail },
      { id: 'screen:0:0', name: 'Entire Screen', thumbnail },
      { id: 'window:99:0', name: 'Other Window', thumbnail },
    ]);

    await expect(captureCompanionScreenLookup('win32')).resolves.toMatchObject({
      ok: false,
      sources: [
        { id: 'screen:0:0', title: '整屏 · 显示器 1' },
        { id: 'window:99:0', title: 'Other Window' },
      ],
    });
    expect(mocks.screenPermission).not.toHaveBeenCalled();
  });
});

describe('companion quick messages', () => {
  const image =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

  function registerOriaCoreQuickMessages() {
    const listeners = new Set<(event: OriaCoreHostEvent) => void>();
    const runtime = {
      listSessions: vi.fn().mockResolvedValue([]),
      activateSession: vi.fn().mockResolvedValue(undefined),
      createSession: vi
        .fn()
        .mockResolvedValueOnce({ sessionId: 'hermes-companion' })
        .mockResolvedValueOnce({ sessionId: 'replacement-session' }),
      submitPrompt: vi.fn().mockResolvedValue({ accepted: true }),
      interrupt: vi.fn().mockResolvedValue({ accepted: true, status: 'interrupted' }),
      onEvent: (listener: (event: OriaCoreHostEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      releaseOwner: vi.fn(async () => {}),
    };
    const dispose = registerCompanionWindowIpc({
      getOriaCoreRuntime: () => runtime as unknown as GatedOriaCoreRuntimeService,
    });
    const handler = mocks.handle.mock.calls.find(
      ([channel]) => channel === 'companion:send-quick-message'
    )![1];
    const sender = popover.webContents;
    return {
      runtime,
      dispose,
      listeners,
      cancel: () =>
        mocks.handle.mock.calls.find(
          ([channel]) => channel === 'companion:cancel-quick-message'
        )![1]({ sender, senderFrame: sender.mainFrame }),
      send: (input: CompanionSendQuickMessageInput) =>
        handler({ sender, senderFrame: sender.mainFrame }, input),
      emit: (
        type: string,
        payload: unknown,
        { sessionId = 'hermes-companion', ownerId = sender.id, generation = 1 } = {}
      ) => {
        for (const listener of [...listeners]) {
          listener({
            ownerId,
            session_id: sessionId,
            execution_generation: generation,
            receivedAt: Date.now(),
            type,
            payload,
          });
        }
      },
    };
  }

  it('claims a Companion prompt in Main and keeps the attachment with the relayed prompt', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-chief-relay-'));
    const { runtime, dispose, send } = registerOriaCoreQuickMessages();
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    const invoke = (channel: string, ...args: unknown[]) =>
      mocks.handle.mock.calls.find(([name]) => name === channel)![1](event, ...args);
    try {
      mocks.getPath.mockReturnValue(root);
      await showCompanionFromMainWindowClose();
      invoke('companion:set-chief-relay-ready', true);
      const sent = send({
        message: 'Remember this',
        imageDataUrl: `data:image/png;base64,${image}`,
      });
      await vi.waitFor(() =>
        expect(main.webContents.send).toHaveBeenCalledWith(
          'companion:chief-prompt',
          expect.anything()
        )
      );
      const [, prompt] = main.webContents.send.mock.calls.find(
        ([name]) => name === 'companion:chief-prompt'
      )!;
      expect(prompt.text).toBe('Remember this');
      expect(await getLocalAttachmentStore().get(prompt.attachmentIds[0])).toBeTruthy();
      expect(invoke('companion:ack-chief-prompt', prompt.id, 'claim')).toBe(true);
      await sent;
      expect(runtime.listSessions).not.toHaveBeenCalled();
      expect(runtime.submitPrompt).not.toHaveBeenCalled();
      invoke('companion:ack-chief-prompt', prompt.id, 'submitted');
      const synced = {
        ...mission,
        chiefSessionId: 'chief',
        chiefConversation: [
          { id: 'u', role: 'user', text: 'Remember this' },
          { id: 'a', role: 'assistant', text: 'Saved' },
        ],
        chiefTurnState: { status: 'idle' },
      };
      invoke('companion:update-mission-state', synced);
      expect(popover.webContents.send).toHaveBeenCalledWith('companion:mission-state', synced);
    } finally {
      invoke('companion:set-chief-relay-ready', false);
      dispose();
      resetLocalAttachmentStoreForTests();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('routes a selected group while a relayed Chief turn is active', async () => {
    const { runtime, dispose, send } = registerOriaCoreQuickMessages();
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    const group = { kind: 'group', roomId: 'research-room' } as const;
    const invoke = (channel: string, sender: typeof main.webContents, ...args: unknown[]) =>
      mocks.handle.mock.calls.find(([name]) => name === channel)![1](
        { sender, senderFrame: sender.mainFrame },
        ...args
      );
    try {
      await showCompanionFromMainWindowClose();
      const snapshot = {
        ...mission,
        theme: {
          brandTheme: 'atelier',
          accentPreset: 'teal',
          textContrast: 'high',
          surfaceMaterial: 'matte',
          reduceMotion: true,
        },
        targets: [
          {
            id: 'group:research-room',
            ref: group,
            name: 'Research',
            memberCount: 2,
            memberTargetIds: ['chief', 'bot:research'],
            memberSilhouettes: ['paper-boat', 'desk-cup'],
          },
        ],
        activeTargetId: 'group:research-room',
        activeTargetSessionId: 'research-room',
        activeTargetConversation: [
          { id: 'event', role: 'assistant', text: 'Ready', senderName: 'Alpha' },
        ],
        activeTargetTurnState: { status: 'idle' },
      };
      invoke('companion:update-mission-state', main.webContents, {
        ...snapshot,
        theme: { ...snapshot.theme, newerAppearancePreference: true },
      });
      expect(popover.webContents.send).toHaveBeenCalledWith('companion:mission-state', snapshot);
      expect(() =>
        invoke('companion:update-mission-state', main.webContents, {
          ...snapshot,
          theme: { ...snapshot.theme, reduceMotion: 'invalid' },
        })
      ).toThrow();
      expect(() =>
        invoke('companion:select-target', popover.webContents, { kind: 'group' })
      ).toThrow();
      invoke('companion:set-chief-relay-ready', main.webContents, true);
      const chiefSent = send({ message: 'Ask Chief' });
      const chiefPrompt = main.webContents.send.mock.calls.find(
        ([name]) => name === 'companion:chief-prompt'
      )?.[1];
      invoke('companion:ack-chief-prompt', main.webContents, chiefPrompt.id, 'claim');
      await chiefSent;
      invoke('companion:ack-chief-prompt', main.webContents, chiefPrompt.id, 'submitted');

      expect(invoke('companion:select-target', popover.webContents, group)).toBe(true);
      expect(main.webContents.send).toHaveBeenCalledWith('companion:target-selected', group);
      const sent = send({ message: 'Ask the room' });
      const prompt = main.webContents.send.mock.calls.findLast(
        ([name]) => name === 'companion:chief-prompt'
      )?.[1];
      expect(prompt).toMatchObject({ text: 'Ask the room', target: group });
      invoke('companion:ack-chief-prompt', main.webContents, prompt.id, 'claim');
      await sent;
      invoke('companion:ack-chief-prompt', main.webContents, prompt.id, 'submitted');
      expect(runtime.listSessions).not.toHaveBeenCalled();
    } finally {
      invoke('companion:select-target', popover.webContents, { kind: 'chief' });
      invoke('companion:set-chief-relay-ready', main.webContents, false);
      dispose();
    }
  });

  it('does not reuse the Chief fallback session for a bot or fall back for a group', async () => {
    const { runtime, dispose, send, emit } = registerOriaCoreQuickMessages();
    try {
      await showCompanionFromMainWindowClose();
      await send({ message: 'Chief' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledOnce());
      emit('message.complete', { text: 'Chief reply' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await send({ message: 'Bot', target: { kind: 'bot', profileId: 'research' } });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledTimes(2));
      expect(runtime.listSessions).toHaveBeenLastCalledWith(popover.webContents.id, {
        profile: 'research',
      });
      expect(runtime.createSession).toHaveBeenLastCalledWith(popover.webContents.id, {
        workspaceKind: 'projectless',
        profile: 'research',
        title: 'Bot Chat',
      });
      emit('message.complete', { text: 'Bot reply' }, { sessionId: 'replacement-session' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expect(
        send({ message: 'Group', target: { kind: 'group', roomId: 'room' } })
      ).rejects.toThrow(/group.*main window/i);
      expect(runtime.submitPrompt).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  it('interrupts the running fallback turn and ignores its late completion', async () => {
    const { runtime, dispose, send, cancel, emit, listeners } = registerOriaCoreQuickMessages();
    try {
      await showCompanionFromMainWindowClose();
      await send({ message: 'Start' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledOnce());
      emit('message.delta', { text: 'Partial' });
      await expect(cancel()).resolves.toBe(true);
      expect(runtime.interrupt).toHaveBeenCalledExactlyOnceWith(
        popover.webContents.id,
        'hermes-companion'
      );
      expect(listeners.size).toBe(0);
      expect(popover.webContents.send).toHaveBeenCalledWith('companion:turn-status', {
        status: 'idle',
      });
      await send({ message: 'Start again' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledTimes(2));
      emit('message.complete', { text: 'Cancelled reply' });
      expect(popover.webContents.send).not.toHaveBeenCalledWith('agent:finish', expect.anything());
      emit('message.complete', { text: 'Current reply' }, { generation: 2 });
      expect(popover.webContents.send).toHaveBeenCalledWith('agent:finish', {
        sessionId: 'hermes-companion',
        content: 'Current reply',
      });
    } finally {
      dispose();
    }
  });

  it('cancels fallback during session discovery before submitting a prompt', async () => {
    const { runtime, dispose, send, cancel } = registerOriaCoreQuickMessages();
    let finishDiscovery!: (rows: []) => void;
    runtime.listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDiscovery = resolve;
        })
    );
    try {
      await showCompanionFromMainWindowClose();
      await send({ message: 'Cancel during setup' });
      await vi.waitFor(() => expect(runtime.listSessions).toHaveBeenCalledOnce());
      await expect(cancel()).resolves.toBe(true);
      finishDiscovery([]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(runtime.submitPrompt).not.toHaveBeenCalled();
      expect(runtime.interrupt).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('reuses the most recent eligible default session and publishes fallback tool phases', async () => {
    const { runtime, dispose, send, emit } = registerOriaCoreQuickMessages();
    const row = { workspaceKind: 'projectless', profile: null, archived: false, source: 'desktop' };
    runtime.listSessions.mockResolvedValue([
      { ...row, sessionId: 'older', updatedAt: '2026-01-01' },
      { ...row, sessionId: 'group', updatedAt: '2026-03-01', source: 'group' },
      { ...row, sessionId: 'chief', updatedAt: '2026-02-01' },
    ]);
    try {
      await showCompanionFromMainWindowClose();
      await send({ message: 'Use earlier context' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledOnce());
      expect(runtime.activateSession).toHaveBeenCalledWith(popover.webContents.id, 'chief');
      expect(runtime.createSession).not.toHaveBeenCalled();
      emit('tool.call', { tool_id: 'search-1', name: 'Search' }, { sessionId: 'chief' });
      expect(popover.webContents.send).toHaveBeenCalledWith('companion:turn-status', {
        status: 'tool',
        activeTool: 'Search',
      });
      emit('tool.complete', { tool_id: 'search-1' }, { sessionId: 'chief' });
      emit('message.start', {}, { sessionId: 'chief' });
      expect(popover.webContents.send).toHaveBeenLastCalledWith('companion:turn-status', {
        status: 'streaming',
      });
      emit('message.complete', { text: 'Found it' }, { sessionId: 'chief' });
    } finally {
      dispose();
    }
  });

  it('streams the classic quick path back to its own renderer', async () => {
    const { runtime, dispose, emit } = registerOriaCoreQuickMessages();
    const sender = windowSurface().webContents;
    const registration = windowRegistryService.register(
      'classic-test',
      sender.id,
      'quick',
      'quick'
    );
    try {
      await expect(
        routeClassicQuickMessage(
          {
            sender,
            senderFrame: sender.mainFrame,
          } as unknown as Electron.IpcMainInvokeEvent,
          'Classic question'
        )
      ).resolves.toBe(true);
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledOnce());
      emit('message.complete', { text: 'Classic answer' }, { ownerId: sender.id });
      expect(sender.send).toHaveBeenCalledWith('agent:finish', {
        sessionId: 'hermes-companion',
        content: 'Classic answer',
      });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    } finally {
      registration.dispose();
      dispose();
    }
  });

  it('streams the real Hermes session, reuses it, and recreates it after a session-not-found response', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-companion-oria-core-test-'));
    const { runtime, dispose, listeners, send, emit } = registerOriaCoreQuickMessages();
    const sender = popover.webContents;
    try {
      mocks.getPath.mockReturnValue(root);
      await showCompanionFromMainWindowClose();
      runtime.submitPrompt.mockImplementationOnce(async () => {
        emit('message.delta', { text: 'Unrelated' }, { sessionId: 'another-session' });
        emit('message.delta', { text: 'Unrelated' }, { ownerId: sender.id + 1 });
        emit('message.delta', { text: 'A ' });
        emit('message.delta', { text: 'window' });
        emit('message.complete', { text: 'A window.' });
        return { accepted: true };
      });
      await send({
        message: 'What is this?',
        imageDataUrl: `data:image/png;base64,${image}`,
        imageTitle: 'Editor',
      });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledOnce());
      expect(runtime.createSession).toHaveBeenCalledExactlyOnceWith(sender.id, {
        workspaceKind: 'projectless',
        profile: 'default',
        title: 'Bot Chat',
      });
      const [ownerId, request] = runtime.submitPrompt.mock.calls[0];
      expect(ownerId).toBe(sender.id);
      expect(request).toMatchObject({ sessionId: 'hermes-companion', text: 'What is this?' });
      expect((await getLocalAttachmentStore().get(request.attachmentIds[0]))?.filename).toBe(
        'Editor.png'
      );
      expect(sender.send.mock.calls.filter(([channel]) => channel === 'agent:delta')).toEqual([
        [
          'agent:delta',
          expect.objectContaining({
            sessionId: 'hermes-companion',
            content: 'A ',
            accumulated: 'A ',
          }),
        ],
        [
          'agent:delta',
          expect.objectContaining({
            sessionId: 'hermes-companion',
            content: 'window',
            accumulated: 'A window',
          }),
        ],
      ]);
      expect(sender.send).toHaveBeenCalledWith('agent:finish', {
        sessionId: 'hermes-companion',
        content: 'A window.',
      });
      expect(companion.webContents.send).toHaveBeenCalledWith('agent:finish', {
        sessionId: 'hermes-companion',
        content: 'A window.',
      });
      expect(listeners.size).toBe(0);

      await send({ message: 'Again' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledTimes(2));
      expect(runtime.submitPrompt.mock.calls[1][1].sessionId).toBe('hermes-companion');
      expect(runtime.createSession).toHaveBeenCalledOnce();
      emit('message.complete', { text: 'Late prior completion' });
      expect(listeners.size).toBe(1);
      emit('message.complete', { text: 'Still here.' }, { generation: 2 });
      await new Promise<void>((resolve) => setImmediate(resolve));

      runtime.submitPrompt.mockRejectedValueOnce(
        new OriaCoreJsonRpcError(4001, 'not_found', { reason: 'not_found' })
      );
      await send({ message: 'After deletion' });
      await vi.waitFor(() => expect(runtime.submitPrompt).toHaveBeenCalledTimes(4));
      expect(runtime.submitPrompt.mock.calls[3][1]).toMatchObject({
        sessionId: 'replacement-session',
        text: 'After deletion',
      });
      emit('message.complete', { text: 'Back again.' }, { sessionId: 'replacement-session' });
      expect(sender.send).toHaveBeenCalledWith('agent:finish', {
        sessionId: 'replacement-session',
        content: 'Back again.',
      });
      expect(sender.send).not.toHaveBeenCalledWith('agent:error', expect.anything());
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
    } finally {
      dispose();
      resetLocalAttachmentStoreForTests();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('removes Hermes stream listeners after a turn error or timeout', async () => {
    vi.useFakeTimers();
    const { runtime, dispose, listeners, send, emit } = registerOriaCoreQuickMessages();
    const sender = popover.webContents;
    try {
      await showCompanionFromMainWindowClose();
      await send({ message: 'Fails' });
      await vi.advanceTimersByTimeAsync(0);
      emit('turn.error', { error: { message: 'Hermes turn failed' } });
      expect(sender.send).toHaveBeenCalledWith('agent:error', {
        sessionId: 'hermes-companion',
        error: 'Oria Engine turn failed',
      });
      expect(listeners.size).toBe(0);

      const stalledSubmission = Promise.withResolvers<{ accepted: true }>();
      await vi.advanceTimersByTimeAsync(0);
      runtime.submitPrompt.mockReturnValueOnce(stalledSubmission.promise);
      await send({ message: 'Times out' });
      await vi.advanceTimersByTimeAsync(0);
      expect(runtime.submitPrompt).toHaveBeenCalledTimes(2);
      expect(listeners.size).toBe(1);
      await vi.runOnlyPendingTimersAsync();
      expect(sender.send).toHaveBeenCalledWith('agent:error', {
        sessionId: 'hermes-companion',
        error: 'Oria Engine 响应超时，请重试。',
      });
      expect(listeners.size).toBe(0);

      await send({ message: 'Try after timeout' });
      await vi.advanceTimersByTimeAsync(0);
      expect(runtime.submitPrompt).toHaveBeenNthCalledWith(
        3,
        sender.id,
        expect.objectContaining({
          sessionId: 'replacement-session',
          text: 'Try after timeout',
        })
      );
      emit('message.complete', { text: 'Recovered.' }, { sessionId: 'replacement-session' });
      stalledSubmission.resolve({ accepted: true });
      expect(listeners.size).toBe(0);
    } finally {
      dispose();
    }
  });

  it('reports runtime unavailability without routing the companion message to the legacy bridge', async () => {
    const dispose = registerCompanionWindowIpc({ getOriaCoreRuntime: () => undefined });
    try {
      await prewarmCompanionWindow();
      const handler = mocks.handle.mock.calls.find(
        ([channel]) => channel === 'companion:send-quick-message'
      )![1];
      const sender = companion.webContents;
      await expect(
        handler({ sender, senderFrame: sender.mainFrame }, { message: 'Hello' })
      ).rejects.toThrow('Oria Engine is unavailable.');
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('passes a stored image to the default assistant and receives its quick-session events', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-companion-test-'));
    const dispose = registerCompanionWindowIpc();
    try {
      mocks.getPath.mockReturnValue(root);
      await showCompanionFromMainWindowClose();
      const handler = mocks.handle.mock.calls.find(
        ([channel]) => channel === 'companion:send-quick-message'
      )?.[1];
      expect(handler).toBeTypeOf('function');
      const sender = popover.webContents;
      const event = { sender, senderFrame: sender.mainFrame };
      const sessionId = 'quick';
      const delta = { sessionId, delta: 'A window', accumulated: 'A window' };
      const finish = { sessionId, content: 'A window' };
      mocks.sendMessage.mockImplementation(async (request) => {
        windowRegistryService.sendToSession(request.sessionId, 'agent:delta', delta);
        windowRegistryService.sendToSession(request.sessionId, 'agent:finish', finish);
      });

      await expect(
        handler(event, {
          message: 'What is this?',
          imageDataUrl: `data:image/png;base64,${image}`,
          imageTitle: 'Editor',
        })
      ).resolves.toBeUndefined();
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
      const [request] = mocks.sendMessage.mock.calls[0];
      expect(request).toMatchObject({ sessionId, message: 'What is this?' });
      const [attachmentId] = request.attachmentPaths;
      expect((await getLocalAttachmentStore().get(attachmentId))?.filename).toBe('Editor.png');
      await expect(collectLocalAttachmentImageParts(request.attachmentPaths)).resolves.toEqual([
        { image, mediaType: 'image/png' },
      ]);
      expect(sender.send).toHaveBeenCalledWith('agent:delta', delta);
      expect(sender.send).toHaveBeenCalledWith('agent:finish', finish);
      expect(companion.webContents.send).toHaveBeenCalledWith('agent:delta', delta);
      expect(companion.webContents.send).toHaveBeenCalledWith('agent:finish', finish);

      const runError = { sessionId, error: 'Agent run failed' };
      mocks.sendMessage.mockImplementationOnce(async (request) => {
        windowRegistryService.sendToSession(request.sessionId, 'agent:error', runError);
      });
      await expect(handler(event, { message: 'Again' })).resolves.toBeUndefined();
      await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith('agent:error', runError));

      const unrelatedDelta = { sessionId: 'another-session', delta: 'Unrelated' };
      windowRegistryService.sendToSession(unrelatedDelta.sessionId, 'agent:delta', unrelatedDelta);
      expect(sender.send).not.toHaveBeenCalledWith('agent:delta', unrelatedDelta);

      mocks.sendMessage.mockRejectedValueOnce(new Error('Agent setup failed'));
      await expect(handler(event, { message: 'Retry' })).resolves.toBeUndefined();
      await vi.waitFor(() =>
        expect(sender.send).toHaveBeenCalledWith('agent:error', {
          sessionId,
          error: 'Agent setup failed',
        })
      );
      await expect(
        handler(event, {
          message: 'Invalid image',
          imageDataUrl: 'data:image/png;base64,dGV4dA==',
        })
      ).rejects.toThrow();
      await expect(
        handler({ sender, senderFrame: {} }, { message: 'Wrong frame' })
      ).rejects.toThrow();
      expect(mocks.sendMessage).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
      resetLocalAttachmentStoreForTests();
      await rm(root, { recursive: true, force: true });
    }
  });
});

const mission: CompanionMissionSnapshot = {
  runningCount: 0,
  pendingApprovalCount: 1,
  deliveredCount: 0,
  items: [
    {
      id: 'task-1',
      title: 'Review draft',
      status: 'pending-approval',
      approvalId: 'approval-1',
      decisions: ['approve'],
    },
  ],
  chiefBotAppearance: { silhouette: 'luma', accentColor: '#2DD4BF', name: 'Oria' },
};

describe('companion mission bridge', () => {
  it('rejects a late claim after the fallback window expires', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    const sender = windowSurface().webContents;
    const bridge = createCompanionMissionBridge(() => main as unknown as BrowserWindow);
    const owner = main.webContents as unknown as Electron.WebContents;
    bridge.setChiefRelayReady(owner, true);
    const routed = bridge.relayChiefPrompt(
      { text: 'Once only' },
      sender as unknown as Electron.WebContents,
      false
    );
    const [, prompt] = main.webContents.send.mock.calls[0];
    await vi.advanceTimersByTimeAsync(350);
    await expect(routed).resolves.toBe(false);
    expect(bridge.acknowledgeChiefPrompt(owner, prompt.id, 'claim')).toBe(false);
    bridge.setChiefRelayReady(owner, false);
  });

  it('settles an idle relay from a normalized prompt or a new assistant, and expires stale claims', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    const quick = windowSurface();
    const bridge = createCompanionMissionBridge(() => main as unknown as BrowserWindow);
    const owner = main.webContents as unknown as Electron.WebContents;
    bridge.setChiefRelayReady(owner, true);
    const claim = async (text: string) => {
      const routed = bridge.relayChiefPrompt(
        { text },
        quick.webContents as unknown as Electron.WebContents,
        true
      );
      const prompt = main.webContents.send.mock.calls.findLast(
        ([channel]) => channel === 'companion:chief-prompt'
      )![1];
      expect(bridge.acknowledgeChiefPrompt(owner, prompt.id, 'claim')).toBe(true);
      await expect(routed).resolves.toBe(true);
      expect(bridge.acknowledgeChiefPrompt(owner, prompt.id, 'submitted')).toBe(true);
      return prompt.id;
    };
    const idle = {
      ...mission,
      chiefSessionId: 'chief',
      chiefTurnState: { status: 'idle' as const },
    };
    bridge.update(idle);
    await claim('Inspect the file');
    bridge.update({
      ...idle,
      chiefConversation: [
        {
          id: 'u1',
          role: 'user',
          text:
            '[Image attached at: /tmp/a.png]\nInspect the file\n\n[screenshot]\n' +
            '<oria-attached-material title="test.csv">private</oria-attached-material>\n' +
            '<oria-bot-delegation-context>internal</oria-bot-delegation-context>\n' +
            'User-provided attachment contents:\ntransport only',
        },
      ],
    });
    await claim('Reply to the next prompt');
    bridge.update({
      ...idle,
      chiefConversation: [{ id: 'a2', role: 'assistant', text: 'New answer' }],
    });
    expect(quick.webContents.send).toHaveBeenLastCalledWith('agent:finish', {
      sessionId: 'chief',
      content: 'New answer',
    });
    const expired = await claim('Missing turn');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(bridge.acknowledgeChiefPrompt(owner, expired, 'submitted')).toBe(false);
    const active = await claim('Cancel this turn');
    expect(bridge.relayCancelChiefPrompt()).toBe(true);
    expect(main.webContents.send).toHaveBeenLastCalledWith('companion:cancel-chief-prompt', {
      id: active,
      sessionId: 'chief',
    });
    expect(bridge.acknowledgeChiefPrompt(owner, active, 'submitted')).toBe(false);
    bridge.setChiefRelayReady(owner, false);
  });

  it('consumes a quiet notice without rendering a toast or triggering native fallback', async () => {
    const dispose = registerCompanionWindowIpc();
    await showCompanionFromMainWindowClose();
    const handler = mocks.handle.mock.calls.find(
      ([name]) => name === 'companion:set-quiet-mode'
    )![1];
    const sender = companion.webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    try {
      sender.executeJavaScript.mockClear();
      handler(event, true);
      await expect(deliverCompanionNotification({ title: 'Done', body: 'Result' })).resolves.toBe(
        true
      );
      expect(sender.executeJavaScript).not.toHaveBeenCalled();
    } finally {
      handler(event, false);
      dispose();
    }
  });
  it('broadcasts the latest snapshot to all three surfaces and verifies the main window receipt', async () => {
    const main = windowSurface();
    const orb = windowSurface();
    const panel = windowSurface();
    const windows = [main, orb, panel];
    const bridge = createCompanionMissionBridge(
      ...windows.map((win) => () => win as unknown as BrowserWindow)
    );

    bridge.update(mission);
    expect(bridge.getSnapshot()).toEqual(mission);
    expect(main.webContents.send).toHaveBeenCalledWith('companion:mission-state', mission);
    expect(orb.webContents.send).toHaveBeenCalledWith('companion:mission-state', mission);
    expect(panel.webContents.send).toHaveBeenCalledWith('companion:mission-state', mission);
    const action = { action: 'approve', itemId: 'task-1', approvalId: 'approval-1' } as const;
    const result = bridge.relayApprovalAction(action);
    const [channel, request] = main.webContents.send.mock.calls.at(-1)!;
    expect(channel).toBe('companion:approval-action');
    expect(request).toMatchObject(action);
    const owner = (main as unknown as BrowserWindow).webContents;
    expect(bridge.acknowledgeMissionAction(owner, request.requestId, 'claim')).toBe(true);
    await expect(bridge.relayApprovalAction(action)).resolves.toBe('busy');
    expect(bridge.acknowledgeMissionAction(owner, request.requestId, 'succeeded')).toBe(true);
    await expect(result).resolves.toBe('succeeded');
    await expect(bridge.relayApprovalAction(action)).resolves.toBe('stale');
  });

  it('rejects stale, cross-owner and unsupported decisions and expires late claims', async () => {
    vi.useFakeTimers();
    const main = windowSurface();
    const owner = (main as unknown as BrowserWindow).webContents;
    const bridge = createCompanionMissionBridge(() => main as unknown as BrowserWindow);
    const action = { action: 'approve', itemId: 'task-1', approvalId: 'approval-1' } as const;
    bridge.update(mission);
    await expect(bridge.relayApprovalAction({ ...action, action: 'reject' })).resolves.toBe(
      'stale'
    );
    await expect(bridge.relayApprovalAction({ ...action, sessionId: 'other' })).resolves.toBe(
      'stale'
    );
    expect(main.webContents.send).not.toHaveBeenCalledWith(
      'companion:approval-action',
      expect.anything()
    );
    const result = bridge.relayApprovalAction(action);
    const request = main.webContents.send.mock.calls.at(-1)![1];
    const other = (windowSurface() as unknown as BrowserWindow).webContents;
    expect(bridge.acknowledgeMissionAction(other, request.requestId, 'claim')).toBe(false);
    await vi.advanceTimersByTimeAsync(5_001);
    await expect(result).resolves.toBe('failed');
    expect(bridge.acknowledgeMissionAction(owner, request.requestId, 'claim')).toBe(false);
    const retry = bridge.relayApprovalAction(action);
    const id = main.webContents.send.mock.calls.at(-1)![1].requestId;
    expect(bridge.acknowledgeMissionAction(owner, id, 'claim')).toBe(true);
    expect(bridge.acknowledgeMissionAction(owner, id, 'claim')).toBe(false);
    main.webContents.emit('did-start-loading');
    await expect(retry).resolves.toBe('unknown');
    bridge.update({ ...mission, items: [], pendingApprovalCount: 0 });
    bridge.update(mission);
    await expect(bridge.relayApprovalAction(action)).resolves.toBe('unknown');
    expect(bridge.acknowledgeMissionAction(owner, id, 'succeeded')).toBe(false);
    expect(main.webContents.listenerCount('destroyed')).toBe(0);
  });

  it('restores only a verified delivery in Workbench and rejects acknowledgements from the popover', async () => {
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    mocks.getSettings.mockReturnValue({ reduceMotion: true });
    mocks.restorePrimaryWindow.mockReturnValue(main);
    const dispose = registerCompanionWindowIpc();
    const invoke = (channel: string, sender: typeof main.webContents, ...args: unknown[]) =>
      mocks.handle.mock.calls.find(([name]) => name === channel)![1](
        { sender, senderFrame: sender.mainFrame },
        ...args
      );
    try {
      await showCompanionFromMainWindowClose();
      const item = {
        id: 'agent:done',
        title: 'Done',
        status: 'delivered',
        restoreMode: 'workbench',
        sessionId: 'source',
      };
      invoke('companion:update-mission-state', main.webContents, {
        ...mission,
        deliveredCount: 1,
        pendingApprovalCount: 0,
        items: [item],
      });
      const inspect = { action: 'inspect', itemId: item.id, sessionId: 'source' };
      await expect(
        invoke('companion:submit-approval-action', popover.webContents, {
          ...inspect,
          sessionId: 'wrong',
        })
      ).resolves.toBe('stale');
      const result = invoke('companion:submit-approval-action', popover.webContents, inspect);
      const request = main.webContents.send.mock.calls.at(-1)![1];
      expect(request).toMatchObject(inspect);
      expect(() =>
        invoke('companion:ack-mission-action', popover.webContents, request.requestId, 'claim')
      ).toThrow();
      expect(
        invoke('companion:ack-mission-action', main.webContents, request.requestId, 'claim')
      ).toBe(true);
      expect(mocks.restorePrimaryWindow).not.toHaveBeenCalled();
      expect(
        invoke('companion:ack-mission-action', main.webContents, request.requestId, 'succeeded')
      ).toBe(true);
      await expect(result).resolves.toBe('succeeded');
      expect(mocks.restorePrimaryWindow).toHaveBeenCalledWith({
        kind: 'switch-mode',
        mode: 'workbench',
      });
      expect(main.webContents.send).toHaveBeenCalledWith('companion:restore-mode', 'workbench');
    } finally {
      dispose();
    }
  });

  it('routes implicit Companion requests to the target published by the main window', () => {
    const main = windowSurface();
    const bridge = createCompanionMissionBridge(() => main as unknown as BrowserWindow);
    const bot = { kind: 'bot', profileId: 'alpha' } as const;
    const group = { kind: 'group', roomId: 'research' } as const;
    const targets = [
      { id: 'bot:alpha', ref: bot, name: 'Alpha' },
      { id: 'group:research', ref: group, name: 'Research' },
    ];

    bridge.update({ ...mission, targets, activeTargetId: 'bot:alpha' });
    expect(bridge.getSelectedTarget()).toEqual(bot);
    expect(bridge.relaySelectTarget(group)).toBe(true);
    bridge.update({ ...mission, targets, activeTargetId: 'bot:alpha' });
    expect(bridge.getSelectedTarget()).toEqual(group);
    bridge.update({ ...mission, targets, activeTargetId: 'group:research' });
    expect(bridge.getSelectedTarget()).toEqual(group);
    bridge.update({ ...mission, targets, activeTargetId: 'chief' });
    expect(bridge.getSelectedTarget()).toEqual({ kind: 'chief' });
  });

  it('rejects snapshot writes from another window or frame and rejects extra fields', () => {
    const main = windowSurface();
    mocks.getMainWindow.mockReturnValue(main);
    const dispose = registerCompanionWindowIpc();
    try {
      const handler = mocks.handle.mock.calls.find(
        ([channel]) => channel === 'companion:update-mission-state'
      )![1];
      expect(() => handler({ sender: windowSurface().webContents }, mission)).toThrow();
      expect(() => handler({ sender: main.webContents, senderFrame: {} }, mission)).toThrow();
      const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
      expect(() => handler(event, { ...mission, extra: true })).toThrow();
      handler(event, mission);
      expect(main.webContents.send).toHaveBeenCalledWith('companion:mission-state', mission);
    } finally {
      dispose();
    }
  });
});
