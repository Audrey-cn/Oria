import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  screen,
  shell,
  systemPreferences,
} from 'electron';
import type { Display, Point, Rectangle } from 'electron';
import { pathToFileURL } from 'node:url';
import { hasOriaEnvFlag } from '../../shared/oria-env';
import { isDevelopment, rendererDevUrl } from '../../app/environment';
import { getMainWindow, restorePrimaryWindow } from '../../app/main-window';
import { resolveDesktopAssetPaths } from '../../app/runtime-assets';
import { attachAppWindowNavigationGuards } from '../../app/url-validator';
import type {
  CompanionCursorGaze,
  CompanionDockState,
  CompanionLayoutState,
  CompanionRestoreMode,
  CompanionRestoreRequest,
  CompanionTargetRef,
} from '../../shared/companion';
import {
  desktopPreferenceDefaults,
  desktopPreferenceFields,
} from '../../shared/desktop-preferences';
import { ch } from '../../shared/ipc-channels';
import { setDesktopPreferences } from '../session-store/desktop-preferences';
import { quickWindowShortcutLabel } from '../quick-window/window';
import { sessionStore } from '../session-store/service';
import { installWebviewGuard } from '../sandbox/webview';
import { windowRegistryService } from '../window-registry';
import { notifyHomeDive, playGenieSuctionOverlay, playHomeDiveFlight } from './flight';
import { createCompanionMissionBridge } from './mission-bridge';
import { captureCompanionScreenLookup } from './screen-lookup';
import type { CompanionScreenLookupResult } from './types';
import type { CompanionScreenRequest } from '../../shared/companion';

// The quick surface sends to the default assistant and subscribes to this session.
export const COMPANION_AGENT_SESSION_ID = 'quick';
const COMPACT_SIZE = 96;
const POPOVER_WIDTH = 356;
const POPOVER_HEIGHT = 360;
const SCREEN_LOOKUP_SHORTCUT = 'Alt+Shift+Space';
const EXPAND_BLUR_GRACE_MS = 140;

type CompanionSurface = { window: BrowserWindow; ready: Promise<void>; painted: boolean };

let companion: CompanionSurface | undefined;
let companionPopover: CompanionSurface | undefined;
let popoverRequest = 0;
let dockDisplayId: number | undefined;
let orbHovered = false;
let orbHoverLeaveTimer: ReturnType<typeof setTimeout> | undefined;
let orbSlideTimer: ReturnType<typeof setInterval> | undefined;
let popoverPinned = false;
let displayListenersRegistered = false;

function cancelOrbSlide(): void {
  if (orbSlideTimer) {
    clearInterval(orbSlideTimer);
    orbSlideTimer = undefined;
  }
}

function resetOrbHover(): void {
  // Hiding a native window under the pointer need not fire a DOM pointerleave.
  clearTimeout(orbHoverLeaveTimer);
  orbHoverLeaveTimer = undefined;
  orbHovered = false;
  cancelOrbSlide();
}

function slideOrbTo(orb: BrowserWindow, targetX: number, targetY: number, animate: boolean): void {
  cancelOrbSlide();
  const start = orb.getBounds();
  if (start.x === targetX && start.y === targetY) return;
  const shouldAnimate =
    animate &&
    sessionStore.getSettings()?.reduceMotion !== true &&
    !companionMissionBridge.isQuietMode() &&
    !systemPreferences.getAnimationSettings().prefersReducedMotion &&
    orb.isVisible();
  if (!shouldAnimate) {
    orb.setPosition(targetX, targetY, false);
    return;
  }
  const durationMs = 190;
  const startedAt = Date.now();
  const dx = targetX - start.x;
  const dy = targetY - start.y;
  orbSlideTimer = setInterval(() => {
    if (orb.isDestroyed()) {
      cancelOrbSlide();
      return;
    }
    const u = Math.min(1, (Date.now() - startedAt) / durationMs);
    const t = 1 - (1 - u) ** 3;
    orb.setPosition(Math.round(start.x + dx * t), Math.round(start.y + dy * t), false);
    if (u >= 1) cancelOrbSlide();
  }, 16);
}
let expanded = false;
let ignoreBlurUntil = 0;
let layoutState: CompanionLayoutState | undefined;
let visibilityRequest = 0;
let wantsCompanionVisible = false;
let transition: { kind: 'collapse' | 'home'; controller: AbortController } | undefined;
let shortcutRegistered = false;
let focusSequence = 0;
let focusRequest: number | undefined;
let ideaRequested = false;
let quickOpening: number | undefined;
let quickOrigin: { main?: BrowserWindow; temporaryOrb: boolean } | undefined;
const pendingScreenCaptures = new WeakMap<BrowserWindow, number>();

export const companionMissionBridge = createCompanionMissionBridge(
  getMainWindow,
  getCompanionWindow,
  getCompanionPopover
);

export function computeCompanionLayout(
  dock: CompanionDockState,
  workArea: Rectangle,
  isExpanded: boolean,
  peeking = false
): { bounds: Rectangle; popoverBounds: Rectangle; layout: CompanionLayoutState } {
  const workAreaRight = workArea.x + workArea.width;
  const workAreaBottom = workArea.y + workArea.height;
  const inset = workArea.height >= COMPACT_SIZE + 16 ? 8 : 0;
  const orbTop = Math.round(
    Math.max(
      workArea.y + inset,
      Math.min(
        workArea.y + workArea.height * dock.yRatio - COMPACT_SIZE / 2,
        workAreaBottom - COMPACT_SIZE - inset
      )
    )
  );
  // Peek cleanly out from the edge while expanded or hovered, and tuck back when collapsed.
  const recess = dock.halfHidden && !isExpanded && !peeking ? Math.round(COMPACT_SIZE * 0.45) : 0;
  const isLeft = dock.edge === 'left';
  const orbX = isLeft ? workArea.x - recess : workAreaRight - COMPACT_SIZE + recess;
  const bounds = { x: orbX, y: orbTop, width: COMPACT_SIZE, height: COMPACT_SIZE };

  return { bounds, ...computePopoverPlacement(bounds, dock, workArea, isExpanded) };
}

function computePopoverPlacement(
  orb: Rectangle,
  dock: CompanionDockState,
  workArea: Rectangle,
  isExpanded: boolean
): { popoverBounds: Rectangle; layout: CompanionLayoutState } {
  const workAreaRight = workArea.x + workArea.width;
  const workAreaBottom = workArea.y + workArea.height;
  const orbCenterY = orb.y + orb.height / 2;
  const verticalAlign = orbCenterY > workArea.y + workArea.height / 2 ? 'up' : 'down';
  const isLeft = dock.edge === 'left';
  const adjacentX = isLeft ? orb.x + orb.width : orb.x;
  const availableWidth = isLeft ? workAreaRight - adjacentX : adjacentX - workArea.x;
  const width = Math.min(POPOVER_WIDTH, Math.max(1, availableWidth), workArea.width);
  const height = Math.min(POPOVER_HEIGHT, workArea.height);
  const rawX = isLeft ? adjacentX : adjacentX - width;
  const rawY = verticalAlign === 'up' ? orb.y + orb.height - height : orb.y;
  const x = Math.max(workArea.x, Math.min(rawX, workAreaRight - width));
  const y = Math.max(workArea.y, Math.min(rawY, workAreaBottom - height));
  return {
    popoverBounds: { x, y, width, height },
    layout: { dock, expanded: isExpanded, verticalAlign, orbOffsetY: 0 },
  };
}

export function getCompanionBounds(dock: CompanionDockState, workArea: Rectangle): Rectangle {
  return computeCompanionLayout(dock, workArea, false).bounds;
}

export function snapCompanionBoundsToEdge(
  bounds: Rectangle,
  workArea: Rectangle
): CompanionDockState {
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  return {
    edge: centerX < workArea.x + workArea.width / 2 ? 'left' : 'right',
    yRatio: Math.max(0, Math.min(1, (centerY - workArea.y) / workArea.height)),
  };
}

export function getCompanionWindow(): BrowserWindow | null {
  const window = companion?.window;
  return window && !window.isDestroyed() ? window : null;
}

export function isCompanionVisibleOnDesktop(): boolean {
  return getCompanionWindow()?.isVisible() === true;
}

export function getCompanionPopover(): BrowserWindow | null {
  const window = companionPopover?.window;
  return window && !window.isDestroyed() ? window : null;
}

export async function deliverCompanionNotification(
  {
    title,
    body,
  }: {
    title: string;
    body: string;
  },
  // A popover notice cannot route a click, so a clickable notice still gets a system banner.
  { requireClickable = false }: { requireClickable?: boolean } = {}
): Promise<boolean> {
  if (!isCompanionVisibleOnDesktop()) return false;
  // A quiet Companion consumes the notice so routing does not fall back to a system banner.
  if (companionMissionBridge.isQuietMode()) return true;
  const popover = getCompanionPopover();
  const popoverVisible = popover?.isVisible() === true;
  const window = popoverVisible ? popover : getCompanionWindow();
  if (!window || window.webContents.isDestroyed()) return false;

  // The quick renderer acknowledges the notice through a DOM event on its own page.
  const timeoutMs = 500;
  const deadline = Date.now() + timeoutMs;
  const detail = JSON.stringify({ title, body });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const accepted = await Promise.race([
      window.webContents.executeJavaScript(
        `Date.now() < ${deadline} && !document.dispatchEvent(new CustomEvent('oria:companion-notice', {
          cancelable: true, detail: ${detail}
        }))`
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    // Only suppress the native OS notification when the popover is open and displays
    // readable title/body text. When only the 96x96 orb is visible, pulse the orb ring
    // visually but return false so the OS still delivers a readable notification.
    return popoverVisible && accepted === true && !requireClickable;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function sendToCompanionWindows(channel: string, ...args: unknown[]): void {
  for (const window of [getCompanionWindow(), getCompanionPopover()]) {
    if (window && !window.webContents.isDestroyed()) window.webContents.send(channel, ...args);
  }
}

export function getCompanionDock(): CompanionDockState {
  return (
    desktopPreferenceFields.companionDock.safeParse(sessionStore.getSettings()?.companionDock)
      .data ?? desktopPreferenceDefaults.companionDock
  );
}

function cursorDisplay(): Display {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function dockDisplay(): Display {
  return screen.getAllDisplays().find((display) => display.id === dockDisplayId) ?? cursorDisplay();
}

export function getCompanionLayoutState(): CompanionLayoutState {
  const layout =
    layoutState ??
    computeCompanionLayout(getCompanionDock(), dockDisplay().workArea, expanded).layout;
  if (!layout.expanded) return layout;
  return {
    ...layout,
    ...(ideaRequested ? { ideaRequested } : {}),
    quickShortcut: quickWindowShortcutLabel(),
    ...(focusRequest ? { focusRequest } : {}),
  };
}

function sendCompanionLayoutState(): void {
  sendToCompanionWindows(ch('companion:layout-state'), getCompanionLayoutState());
}

function applyCompanionBounds(
  { bounds, popoverBounds, layout }: ReturnType<typeof computeCompanionLayout>,
  animateOrb = false
): void {
  layoutState = layout;
  const orb = getCompanionWindow();
  if (!orb) return;
  slideOrbTo(orb, bounds.x, bounds.y, animateOrb);
  getCompanionPopover()?.setBounds(popoverBounds);
  sendCompanionLayoutState();
}

function createCompanionSurface(
  mode: 'companion' | 'companion-popover',
  bounds: Rectangle,
  onClosed: () => void
): CompanionSurface {
  const assets = resolveDesktopAssetPaths(app.getAppPath());
  const url = isDevelopment
    ? new URL('/quick.html', rendererDevUrl)
    : pathToFileURL(assets.quickRenderer);
  url.searchParams.set('mode', mode);
  const window = new BrowserWindow({
    ...bounds,
    // An orb click must reach its renderer without stealing focus from the popover.
    focusable: mode === 'companion-popover',
    acceptFirstMouse: true,
    frame: false,
    transparent: true,
    paintWhenInitiallyHidden: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    show: false,
    webPreferences: {
      preload: assets.quickPreload,
      additionalArguments: ['--oria-desktop-companion'],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  window.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  installWebviewGuard(window.webContents);
  attachAppWindowNavigationGuards(
    window.webContents,
    url.href,
    (url) => shell.openExternal(url),
    (target, expected) => target === expected
  );
  const registration = windowRegistryService.register(
    mode,
    window.webContents.id,
    'quick',
    COMPANION_AGENT_SESSION_ID
  );
  const painted = new Promise<void>((resolve) => {
    window.once('ready-to-show', resolve);
    window.once('closed', resolve);
  });
  let gazeTimer: NodeJS.Timeout | null = null;
  const stopGazeTracking = () => {
    if (gazeTimer !== null) {
      clearInterval(gazeTimer);
      gazeTimer = null;
    }
  };
  const startGazeTracking = () => {
    if (mode !== 'companion' || gazeTimer !== null || window.isDestroyed()) return;
    let lastGaze: CompanionCursorGaze | undefined;
    gazeTimer = setInterval(() => {
      if (window.isDestroyed() || !window.isVisible()) {
        stopGazeTracking();
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      const rect = window.getBounds();
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      // Full-screen soft-saturated gaze vector: brisk near the orb, smooth across the entire display.
      const tx = Math.tanh((cursor.x - cx) / 340);
      const ty = Math.tanh((cursor.y - cy) / 340);
      if (!lastGaze || Math.abs(tx - lastGaze.tx) > 0.004 || Math.abs(ty - lastGaze.ty) > 0.004) {
        lastGaze = { tx, ty };
        window.webContents.send('companion:cursor-gaze', lastGaze);
      }
    }, 42);
  };
  if (mode === 'companion') {
    window.on('show', startGazeTracking);
    window.on('hide', stopGazeTracking);
    window.on('hide', resetOrbHover);
    window.once('closed', resetOrbHover);
  }
  window.once('closed', () => {
    stopGazeTracking();
    registration.dispose();
    onClosed();
  });
  const surface = {
    window,
    painted: false,
    ready: Promise.all([window.loadURL(url.href), painted]).then(
      () => {
        surface.painted = true;
      },
      (error: unknown) => {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      }
    ),
  };
  return surface;
}

function ensureDisplayListeners(): void {
  if (displayListenersRegistered) return;
  displayListenersRegistered = true;
  const clampToVisibleDisplay = () => {
    const orb = getCompanionWindow();
    if (!orb) return;
    const display = dockDisplay();
    dockDisplayId = display.id;
    applyCompanionBounds(
      computeCompanionLayout(getCompanionDock(), display.workArea, expanded, orbHovered)
    );
  };
  screen.on?.('display-metrics-changed', clampToVisibleDisplay);
  screen.on?.('display-removed', clampToVisibleDisplay);
}

function ensureCompanionWindow(bounds: Rectangle): CompanionSurface {
  ensureDisplayListeners();
  if (companion) return companion;
  companion = createCompanionSurface('companion', bounds, () => {
    companion = undefined;
    layoutState = undefined;
    wantsCompanionVisible = false;
    companionPopover?.window.destroy();
  });
  const { window } = companion;
  window.webContents.on('render-process-gone', () => {
    // Destruction runs the existing close handler and clears the cached surface.
    if (!window.isDestroyed()) window.destroy();
  });
  return companion;
}

function ensureCompanionPopover(bounds: Rectangle): CompanionSurface {
  if (companionPopover) return companionPopover;
  const popover = createCompanionSurface('companion-popover', bounds, () => {
    companionPopover = undefined;
    void setCompanionExpanded(false);
  });
  companionPopover = popover;
  popover.window.on('blur', () => {
    if (
      !expanded ||
      popoverPinned ||
      Date.now() < ignoreBlurUntil ||
      pendingScreenCaptures.has(popover.window)
    )
      return;
    void setCompanionExpanded(false, undefined, false);
  });
  return popover;
}

export async function prewarmCompanionWindow(): Promise<void> {
  const display = dockDisplay();
  dockDisplayId = display.id;
  const { bounds, layout } = computeCompanionLayout(getCompanionDock(), display.workArea, expanded);
  layoutState ??= layout;
  await ensureCompanionWindow(bounds).ready;
}

async function showCompanion(display: Display, screenLookup = false): Promise<void> {
  const request = ++visibilityRequest;
  wantsCompanionVisible = true;
  if (!screenLookup) void setCompanionExpanded(false);
  dockDisplayId = display.id;
  const geometry = computeCompanionLayout(
    getCompanionDock(),
    display.workArea,
    expanded,
    orbHovered
  );
  const surface = ensureCompanionWindow(geometry.bounds);
  const { window } = surface;
  const popover = ensureCompanionPopover(geometry.popoverBounds);
  void popover.ready.catch((error: unknown) => {
    console.warn('[DesktopCompanion] Could not prewarm the popover:', error);
  });
  applyCompanionBounds(geometry);
  if (!surface.painted) await surface.ready;
  if (request !== visibilityRequest || window.isDestroyed()) return;
  sendCompanionLayoutState();
  const alreadyVisible = window.isVisible();
  if (!alreadyVisible) window.showInactive();
  if (screenLookup) {
    await setCompanionExpanded(true, 'screen');
  } else if (!alreadyVisible && sessionStore.getSettings()?.reduceMotion !== true) {
    // Prewarming disables background throttling, so showing need not change page visibility.
    // Replay the orb's visibility handler to start its entrance spring on reveal.
    void window.webContents
      .executeJavaScript("document.dispatchEvent(new Event('visibilitychange'))")
      .catch(() => {});
  }
}

export function showCompanionFromMainWindowClose(main = getMainWindow()): Promise<void> {
  if (transition?.kind === 'home') cancelCompanionTransitions();
  return showCompanion(main ? screen.getDisplayMatching(main.getBounds()) : cursorDisplay());
}

export async function setCompanionExpanded(
  value: boolean,
  intent?: 'idea' | 'screen',
  returnFocus = true
): Promise<void> {
  const screenLookup = intent === 'screen';
  ideaRequested = value && intent === 'idea';
  const request = ++popoverRequest;
  const orb = getCompanionWindow();
  const dock = getCompanionDock();
  if (!value || !orb?.isVisible()) {
    const origin = quickOrigin;
    quickOrigin = undefined;
    focusRequest = undefined;
    if (!expanded && !origin) return;
    const shouldFocus = returnFocus && getCompanionPopover()?.isFocused();
    expanded = false;
    ignoreBlurUntil = 0;
    getCompanionPopover()?.hide();
    if (orb) {
      if (dock.halfHidden) {
        applyCompanionBounds(
          computeCompanionLayout(dock, dockDisplay().workArea, false, orbHovered),
          true
        );
      } else {
        if (layoutState) layoutState = { ...layoutState, expanded: false };
        sendCompanionLayoutState();
      }
    } else if (layoutState) {
      layoutState = { ...layoutState, expanded: false };
    }
    if (origin?.temporaryOrb) {
      wantsCompanionVisible = false;
      if (orb?.isVisible()) orb.hide();
    }
    const main = origin?.main;
    if (shouldFocus && main && !main.isDestroyed() && main.isVisible() && !main.isMinimized())
      main.focus();
    return;
  }

  const workArea = dockDisplay().workArea;
  const docked = dock.halfHidden
    ? computeCompanionLayout(dock, workArea, true, orbHovered)
    : undefined;
  const geometry = docked ?? computePopoverPlacement(orb.getBounds(), dock, workArea, true);
  const { window, ready } = ensureCompanionPopover(geometry.popoverBounds);
  expanded = true;
  if (docked) applyCompanionBounds(docked, true);
  else {
    layoutState = geometry.layout;
    window.setBounds(geometry.popoverBounds);
    sendCompanionLayoutState();
  }
  try {
    await ready;
    if (request !== popoverRequest || window.isDestroyed()) return;
    ignoreBlurUntil = Date.now() + EXPAND_BLUR_GRACE_MS;
    if (!window.isVisible()) window.show();
    window.focus();
    if (quickOrigin || screenLookup) {
      focusRequest = ++focusSequence;
      sendCompanionLayoutState();
    }
    if (screenLookup) sendToCompanionWindows(ch('companion:trigger-screen-lookup'));
  } catch (error) {
    if (request === popoverRequest) await setCompanionExpanded(false);
    console.warn('[DesktopCompanion] Could not open the popover:', error);
  }
}

export function setCompanionOrbHovered(hovered: boolean): void {
  if (!getCompanionWindow()?.isVisible()) return;
  if (orbHoverLeaveTimer) {
    clearTimeout(orbHoverLeaveTimer);
    orbHoverLeaveTimer = undefined;
  }
  const applyHover = (next: boolean) => {
    if (orbHovered === next) return;
    orbHovered = next;
    const dock = getCompanionDock();
    if (!dock.halfHidden || expanded || !getCompanionWindow()?.isVisible()) return;
    applyCompanionBounds(
      computeCompanionLayout(dock, dockDisplay().workArea, expanded, orbHovered),
      true
    );
  };
  if (hovered) {
    applyHover(true);
  } else {
    orbHoverLeaveTimer = setTimeout(() => {
      orbHoverLeaveTimer = undefined;
      applyHover(false);
    }, 220);
  }
}

export function setCompanionPinned(pinned: boolean): void {
  popoverPinned = pinned;
}

export async function captureCompanionScreen(
  request?: CompanionScreenRequest
): Promise<CompanionScreenLookupResult> {
  const window = getCompanionPopover();
  const isForeground = () =>
    !!window && !window.isDestroyed() && window.isVisible() && window.isFocused();
  if (!window || !isForeground()) {
    throw new Error('Screen lookup requires the visible, focused Desktop Companion.');
  }

  pendingScreenCaptures.set(window, (pendingScreenCaptures.get(window) ?? 0) + 1);
  try {
    return await captureCompanionScreenLookup(
      process.platform,
      isForeground,
      request,
      screen.getAllDisplays()
    );
  } finally {
    const remaining = (pendingScreenCaptures.get(window) ?? 1) - 1;
    if (remaining) pendingScreenCaptures.set(window, remaining);
    else pendingScreenCaptures.delete(window);
  }
}

export function moveCompanionWindowPosition(position: Point): void {
  cancelOrbSlide();
  const window = getCompanionWindow();
  if (!window) return;
  void setCompanionExpanded(false);
  window.setPosition(Math.round(position.x), Math.round(position.y), false);
}

function persistDock(dock: CompanionDockState, display = dockDisplay()): CompanionDockState {
  const result = setDesktopPreferences({ companionDock: dock });
  if (!result.ok) throw new Error(result.error);
  dockDisplayId = display.id;
  applyCompanionBounds(computeCompanionLayout(dock, display.workArea, expanded, orbHovered));
  return dock;
}

export function snapCompanionToEdge(position?: Point): CompanionDockState {
  const window = getCompanionWindow();
  if (!window) return getCompanionDock();
  const bounds = { ...window.getBounds(), ...position };
  const display = screen.getDisplayMatching(bounds);
  const current = getCompanionDock();
  return persistDock(
    {
      ...snapCompanionBoundsToEdge(bounds, display.workArea),
      halfHidden: current.halfHidden === true,
    },
    display
  );
}

export function setCompanionHalfHidden(halfHidden: boolean): CompanionDockState {
  const dock = { ...getCompanionDock(), halfHidden };
  const result = setDesktopPreferences({ companionDock: dock });
  if (!result.ok) throw new Error(result.error);
  const display = dockDisplay();
  dockDisplayId = display.id;
  applyCompanionBounds(computeCompanionLayout(dock, display.workArea, expanded, orbHovered), true);
  return dock;
}

function triggerScreenLookup(display: Display): void {
  cancelCompanionTransitions();
  void showCompanion(display, true).catch((error) => {
    console.warn('[DesktopCompanion] Could not open screen lookup:', error);
  });
}

export function showCompanionContextMenu(): void {
  const window = getCompanionWindow();
  if (!window) return;
  const dock = getCompanionDock();
  const zh = sessionStore.getSettings()?.language !== 'en';
  Menu.buildFromTemplate([
    {
      label: zh ? '打开 Oria 主窗口' : 'Open Oria Window',
      click: () => restoreMainWindowFromCompanion(),
    },
    {
      label: expanded
        ? zh
          ? '收起快捷面板'
          : 'Collapse Quick Panel'
        : zh
          ? '展开快捷面板'
          : 'Expand Quick Panel',
      click: () => void setCompanionExpanded(!expanded),
    },
    {
      label: zh ? '截屏并向 Oria 提问 (⌥⇧Space)' : 'Screen Q&A (⌥⇧Space)',
      click: () => triggerScreenLookup(dockDisplay()),
    },
    { type: 'separator' },
    {
      label: zh ? '贴边半隐藏' : 'Half-Hide at Edge',
      type: 'checkbox',
      checked: dock.halfHidden === true,
      click: (item) => setCompanionHalfHidden(item.checked),
    },
    {
      label:
        dock.edge === 'right'
          ? zh
            ? '停靠到屏幕左侧'
            : 'Dock to Left Edge'
          : zh
            ? '停靠到屏幕右侧'
            : 'Dock to Right Edge',
      click: () =>
        persistDock({
          ...dock,
          edge: dock.edge === 'right' ? 'left' : 'right',
        }),
    },
    {
      label: zh ? '重置到右下角默认位置' : 'Reset Position to Bottom-Right',
      click: () => persistDock({ edge: 'right', yRatio: 0.78, halfHidden: false }),
    },
    { type: 'separator' },
    {
      label: zh ? '暂时隐藏（下次关闭主窗恢复）' : 'Hide Temporarily',
      click: hideCompanionWindow,
    },
    {
      label: zh ? '关闭主窗口时不再进入陪伴模式' : 'Disable Companion on Main Window Close',
      click: () => {
        setDesktopPreferences({ closeToCompanion: false });
        hideCompanionWindow();
      },
    },
  ]).popup({ window });
}

export function cancelCompanionTransitions(): void {
  const current = transition;
  transition = undefined;
  visibilityRequest += 1;
  quickOpening = undefined;
  current?.controller.abort();
}

export function onMainWindowVisible(): void {
  // Home Dive reveals the live window before its final paint and dissolve.
  // Its own show/restore events must not abort that handoff.
  if (transition?.kind !== 'home') hideCompanionWindow();
}

export function hideCompanionWindow(): void {
  cancelCompanionTransitions();
  wantsCompanionVisible = false;
  void setCompanionExpanded(false);
  const window = getCompanionWindow();
  if (window?.isVisible()) window.hide();
}

export function interceptMainWindowClose(
  event: { preventDefault(): void },
  main: BrowserWindow,
  quitRequested: boolean
): void {
  const settings = sessionStore.getSettings();
  if (quitRequested) return;
  if (settings?.closeToCompanion !== true) {
    // Keep the workbench alive for Dock activation even without the floating orb.
    if (process.platform === 'darwin' && settings?.windowCloseBehavior === 'keep_daemon') {
      event.preventDefault();
      hideCompanionWindow();
      main.hide();
    }
    return;
  }
  event.preventDefault();
  if (transition?.kind === 'collapse') return;
  cancelCompanionTransitions();

  const dock = getCompanionDock();
  const display = screen.getDisplayMatching(main.getBounds());
  const reveal = () => {
    if (main.isDestroyed() || sessionStore.getSettings()?.closeToCompanion !== true) return;
    main.webContents.send('companion:genie-collapse', { edge: dock.edge });
    const show = showCompanion(display);
    const request = visibilityRequest;
    void show.catch((error) => {
      console.warn('[DesktopCompanion] Could not show the companion:', error);
      if (request === visibilityRequest && !main.isDestroyed()) {
        hideCompanionWindow();
        main.show();
      }
    });
  };

  if (settings.reduceMotion === true) {
    reveal();
    main.hide();
    return;
  }

  const controller = new AbortController();
  transition = { kind: 'collapse', controller };
  playGenieSuctionOverlay({
    main,
    targetOrbBounds: getCompanionBounds(dock, display.workArea),
    accentColor: companionMissionBridge.getSnapshot()?.chiefBotAppearance.accentColor ?? '#c4b7fb',
    onPeak: reveal,
    onDone: () => {
      if (transition?.controller === controller) transition = undefined;
    },
    signal: controller.signal,
  });
}

export function restoreMainWindowFromCompanion(
  mode: CompanionRestoreMode = 'bots',
  origin?: CompanionTargetRef
): boolean {
  if (transition?.kind === 'home') return false;
  // Main Window focus resets the Companion override. Capture its current target now.
  const target = origin ?? companionMissionBridge.getSelectedTarget();
  const restore: CompanionRestoreMode | CompanionRestoreRequest =
    mode === 'bots' && target.kind !== 'chief' ? { mode, target } : mode;
  cancelCompanionTransitions();
  const dock = getCompanionDock();
  const window = getCompanionWindow();
  const main = getMainWindow();
  const navigate = { kind: 'switch-mode', mode } as const;
  const sendRestoreMode = (restoredWindow: BrowserWindow) => {
    const send = () => {
      if (!restoredWindow.isDestroyed() && !restoredWindow.webContents.isDestroyed())
        restoredWindow.webContents.send('companion:restore-mode', restore);
    };
    if (restoredWindow.webContents.isLoadingMainFrame())
      restoredWindow.webContents.once('did-finish-load', send);
    else send();
  };
  void setCompanionExpanded(false);
  if (
    sessionStore.getSettings()?.reduceMotion === true ||
    !window?.isVisible() ||
    !main ||
    main.isDestroyed() ||
    main.isVisible() ||
    main.webContents.isLoadingMainFrame()
  ) {
    if (main && !main.isDestroyed()) main.setOpacity(1);
    const restored = restorePrimaryWindow(navigate);
    if (!restored) return false;
    if (restored !== main) restored.setOpacity(1);
    hideCompanionWindow();
    sendRestoreMode(restored);
    notifyHomeDive(restored, dock.edge);
    return true;
  }

  const controller = new AbortController();
  transition = { kind: 'home', controller };
  main.webContents.send(ch('notifications:navigate'), navigate);
  sendRestoreMode(main);
  playHomeDiveFlight({
    main,
    companion: window,
    dockEdge: dock.edge,
    dockedBounds: getCompanionBounds(dock, dockDisplay().workArea),
    onLanded: () => {
      if (transition?.controller !== controller) return;
      transition = undefined;
      wantsCompanionVisible = false;
    },
    signal: controller.signal,
  });
  return true;
}

function hideMainWindowForCompanion(): void {
  const main = getMainWindow();
  if (main && !main.isDestroyed() && main.isVisible()) {
    main.hide();
  }
}

export function toggleCompanionWindow(): void {
  if (wantsCompanionVisible) {
    hideCompanionWindow();
  } else {
    cancelCompanionTransitions();
    const opening = showCompanion(cursorDisplay());
    const request = visibilityRequest;
    void opening
      .then(() => {
        if (request === visibilityRequest && getCompanionWindow()?.isVisible())
          hideMainWindowForCompanion();
      })
      .catch((error) => {
        if (request === visibilityRequest) hideCompanionWindow();
        console.warn('[DesktopCompanion] Could not show the companion:', error);
      });
  }
}

export function toggleCompanionQuickPanel(): void {
  if (quickOpening !== undefined) {
    hideCompanionWindow();
    return;
  }
  if (wantsCompanionVisible && expanded) {
    void setCompanionExpanded(false);
    return;
  }
  cancelCompanionTransitions();
  const main = getMainWindow();
  // Keep the user's current workspace visible behind a transient keyboard panel.
  const origin = {
    main: main && !main.isDestroyed() && main.isFocused() ? main : undefined,
    temporaryOrb:
      !getCompanionWindow()?.isVisible() && !!main && !main.isDestroyed() && main.isVisible(),
  };
  const opening = showCompanion(cursorDisplay());
  const request = visibilityRequest;
  quickOpening = request;
  void opening
    .then(() => {
      if (request !== visibilityRequest) return;
      quickOpening = undefined;
      quickOrigin = origin;
      return setCompanionExpanded(true);
    })
    .catch((error) => {
      if (request === visibilityRequest) hideCompanionWindow();
      console.warn('[DesktopCompanion] Could not open companion quick panel:', error);
    });
}

export function updateCompanionShortcut(enabled: boolean): void {
  if (!enabled) {
    unregisterCompanionShortcuts();
    hideCompanionWindow();
    return;
  }
  void prewarmCompanionWindow().catch((error) => {
    console.warn('[DesktopCompanion] Could not prewarm the companion:', error);
  });
  // Isolated runs still exercise the companion, without claiming a user's system shortcut.
  if (!shortcutRegistered && !hasOriaEnvFlag('E2E')) {
    try {
      shortcutRegistered = globalShortcut.register(SCREEN_LOOKUP_SHORTCUT, () => {
        triggerScreenLookup(cursorDisplay());
      });
    } catch {
      shortcutRegistered = false;
    }
    if (!shortcutRegistered)
      console.warn('[DesktopCompanion] Screen lookup shortcut is unavailable.');
  }
}

export function unregisterCompanionShortcuts(): void {
  if (!shortcutRegistered) return;
  globalShortcut.unregister(SCREEN_LOOKUP_SHORTCUT);
  shortcutRegistered = false;
}
