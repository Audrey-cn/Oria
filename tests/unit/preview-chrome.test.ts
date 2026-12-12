import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  onHandlers: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn((channel: string, handler: (...args: unknown[]) => void) => {
      harness.onHandlers.set(channel, handler);
    }),
  },
}));

const hookHarness = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock('react', () => ({
  useEffect: (effect: () => void | (() => void)) => {
    hookHarness.effects.push(effect);
  },
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
}));

import {
  createPreviewShortcutListener,
  isPreviewCloseShortcut,
  isPreviewShortcutActive,
  resetPreviewShortcutActiveStateForTesting,
  sendClosePreviewRequestedToWindow,
  setPreviewShortcutActiveState,
} from '../../electron/modules/preview-chrome/index';
import {
  installPreviewShortcut,
  registerPreviewChromeIpc,
} from '../../electron/modules/preview-chrome/ipc';
import { createPreviewChromeApi } from '../../electron/preload-api/preview-chrome';
import {
  registerPreviewCloseInterceptor,
  resolvePreviewCloseAction,
  usePreviewCloseChrome,
  type PreviewCloseChromeBridge,
} from '../../src/modules/oria-shell/hooks/usePreviewCloseChrome';

// ─── Fakes ────────────────────────────────────────────────────────────────

interface WebContentsDoubleOptions {
  destroyed?: boolean;
}

function webContentsDouble(options: WebContentsDoubleOptions = {}) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const double = {
    isDestroyed: vi.fn(() => options.destroyed ?? false),
    send: vi.fn(),
    on: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
    }),
    emit(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
  };
  return double;
}

function windowDouble(webContents = webContentsDouble()) {
  return {
    isDestroyed: vi.fn(() => false),
    webContents,
  };
}

function fakeIpcRenderer() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    send: vi.fn(),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(channel) ?? [];
      list.push(listener);
      listeners.set(channel, list);
    }),
    removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(channel) ?? [];
      listeners.set(
        channel,
        list.filter((entry) => entry !== listener)
      );
    }),
    emit(channel: string, ...args: unknown[]) {
      for (const listener of listeners.get(channel) ?? []) {
        listener(...args);
      }
    },
    listenerCount(channel: string) {
      return listeners.get(channel)?.length ?? 0;
    },
  };
}

/** Platform-correct plain close chord for the install-integration cases. */
function plainCloseChord() {
  return process.platform === 'darwin'
    ? { key: 'w', meta: true, control: false, alt: false, shift: false }
    : { key: 'w', meta: false, control: true, alt: false, shift: false };
}

// ─── Shortcut decision matrix (official installPreviewShortcut) ───────────

describe('isPreviewCloseShortcut routing matrix', () => {
  it('claims plain meta+W on macOS', () => {
    expect(isPreviewCloseShortcut({ key: 'w', meta: true }, { isMac: true })).toBe(true);
    expect(isPreviewCloseShortcut({ key: 'W', meta: true }, { isMac: true })).toBe(true);
  });

  it('claims plain ctrl+W on other platforms', () => {
    expect(isPreviewCloseShortcut({ key: 'w', control: true }, { isMac: false })).toBe(true);
    expect(isPreviewCloseShortcut({ key: 'W', control: true }, { isMac: false })).toBe(true);
  });

  it('does not cross the primary modifier (mac needs meta, others need ctrl)', () => {
    expect(isPreviewCloseShortcut({ key: 'w', control: true }, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut({ key: 'w', meta: true }, { isMac: false })).toBe(false);
  });

  it('ignores alt/shift variants (official: plain chord only)', () => {
    expect(isPreviewCloseShortcut({ key: 'w', meta: true, alt: true }, { isMac: true })).toBe(
      false
    );
    expect(isPreviewCloseShortcut({ key: 'w', meta: true, shift: true }, { isMac: true })).toBe(
      false
    );
    expect(isPreviewCloseShortcut({ key: 'w', control: true, alt: true }, { isMac: false })).toBe(
      false
    );
    expect(isPreviewCloseShortcut({ key: 'w', control: true, shift: true }, { isMac: false })).toBe(
      false
    );
  });

  it('ignores non-w keys and missing chords', () => {
    expect(isPreviewCloseShortcut({ key: 'q', meta: true }, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut({ key: 'w' }, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut({ key: '', meta: true }, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut({ meta: true }, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut(undefined, { isMac: true })).toBe(false);
    expect(isPreviewCloseShortcut(null, { isMac: false })).toBe(false);
  });
});

describe('createPreviewShortcutListener', () => {
  it('always preventDefaults a matching chord and sends the close request', () => {
    const sendCloseRequested = vi.fn();
    const listener = createPreviewShortcutListener({ isMac: true, sendCloseRequested });
    const event = { preventDefault: vi.fn() };

    listener(event, { key: 'w', meta: true });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(sendCloseRequested).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('sends one request for a complete close chord (isMac=%s)', (isMac) => {
    const sendCloseRequested = vi.fn();
    const listener = createPreviewShortcutListener({ isMac, sendCloseRequested });
    const event = { preventDefault: vi.fn() };
    const chord = { key: 'w', meta: isMac, control: !isMac };
    listener(event, { ...chord, type: 'keyDown' });
    listener(event, { ...chord, type: 'keyDown', isAutoRepeat: true });
    listener(event, { ...chord, type: 'keyUp' });
    expect(event.preventDefault).toHaveBeenCalledTimes(3);
    expect(sendCloseRequested).toHaveBeenCalledOnce();
  });

  it('passes non-matching input through untouched', () => {
    const sendCloseRequested = vi.fn();
    const listener = createPreviewShortcutListener({ isMac: true, sendCloseRequested });
    const event = { preventDefault: vi.fn() };

    listener(event, { key: 'w', meta: true, shift: true });
    listener(event, { key: 'q', meta: true });
    listener(event, { key: 'w' });

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(sendCloseRequested).not.toHaveBeenCalled();
  });
});

// ─── Close-requested send guards (official sendClosePreviewRequested) ─────

describe('sendClosePreviewRequestedToWindow', () => {
  it('sends the exact channel to the given window and reports delivery', () => {
    const window = windowDouble();

    const sent = sendClosePreviewRequestedToWindow(window);

    expect(sent).toBe(true);
    expect(window.webContents.send).toHaveBeenCalledTimes(1);
    expect(window.webContents.send).toHaveBeenCalledWith('preview:close-requested');
  });

  it('no-ops on a destroyed window', () => {
    const window = windowDouble();
    window.isDestroyed.mockReturnValue(true);

    expect(sendClosePreviewRequestedToWindow(window)).toBe(false);
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('no-ops on a destroyed webContents', () => {
    const window = windowDouble(webContentsDouble({ destroyed: true }));

    expect(sendClosePreviewRequestedToWindow(window)).toBe(false);
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('no-ops on a missing window', () => {
    expect(sendClosePreviewRequestedToWindow(null)).toBe(false);
    expect(sendClosePreviewRequestedToWindow(undefined)).toBe(false);
  });
});

// ─── Window wiring + IPC registration (fakes, no real BrowserWindow) ──────

describe('installPreviewShortcut', () => {
  it('routes the platform close chord to THAT window only', () => {
    const windowA = windowDouble();
    const windowB = windowDouble();
    installPreviewShortcut(windowA as unknown as Electron.BrowserWindow);
    installPreviewShortcut(windowB as unknown as Electron.BrowserWindow);

    expect(windowA.webContents.on).toHaveBeenCalledWith('before-input-event', expect.any(Function));

    const event = { preventDefault: vi.fn() };
    windowA.webContents.emit('before-input-event', event, plainCloseChord());

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(windowA.webContents.send).toHaveBeenCalledWith('preview:close-requested');
    expect(windowB.webContents.send).not.toHaveBeenCalled();
  });

  it('forwards Escape from a focused preview frame without consuming desktop input', () => {
    const window = windowDouble();
    const webContents = Object.assign(window.webContents, { mainFrame: {}, focusedFrame: {} });
    installPreviewShortcut(window as unknown as Electron.BrowserWindow);

    const event = { preventDefault: vi.fn() };
    const key = { key: 'Escape', type: 'keyDown' };
    webContents.emit('before-input-event', event, { ...key, isComposing: true });
    webContents.emit('before-input-event', event, { ...key, isAutoRepeat: true });
    expect(webContents.send).not.toHaveBeenCalled();
    webContents.emit('before-input-event', event, key);
    webContents.focusedFrame = webContents.mainFrame;
    webContents.emit('before-input-event', event, key);
    expect(webContents.send.mock.calls).toEqual([['preview:frame-escape']]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('ignores alt/shift variants end to end (no preventDefault, no send)', () => {
    const window = windowDouble();
    installPreviewShortcut(window as unknown as Electron.BrowserWindow);

    const chord = plainCloseChord();
    const event = { preventDefault: vi.fn() };
    window.webContents.emit('before-input-event', event, { ...chord, shift: true });
    window.webContents.emit('before-input-event', event, { ...chord, alt: true });

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('no-ops when the webContents is destroyed by the time the chord lands', () => {
    const webContents = webContentsDouble();
    const window = windowDouble(webContents);
    installPreviewShortcut(window as unknown as Electron.BrowserWindow);

    webContents.isDestroyed.mockReturnValue(true);
    const event = { preventDefault: vi.fn() };
    window.webContents.emit('before-input-event', event, plainCloseChord());

    // The chord is still claimed (official: ALWAYS preventDefault), but the
    // send is guarded away.
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(webContents.send).not.toHaveBeenCalled();
  });
});

describe('registerPreviewChromeIpc', () => {
  beforeEach(() => {
    harness.onHandlers.clear();
    resetPreviewShortcutActiveStateForTesting();
    vi.clearAllMocks();
  });

  it('registers the exact send channel and stores the official Boolean coercion', () => {
    registerPreviewChromeIpc();

    const handler = harness.onHandlers.get('preview:set-shortcut-active');
    expect(handler).toBeDefined();
    expect(isPreviewShortcutActive()).toBe(false);

    handler!({}, true);
    expect(isPreviewShortcutActive()).toBe(true);

    handler!({}, 0);
    expect(isPreviewShortcutActive()).toBe(false);

    handler!({}, 'yes');
    expect(isPreviewShortcutActive()).toBe(true);

    handler!({}, null);
    expect(isPreviewShortcutActive()).toBe(false);

    handler!({}, undefined);
    expect(isPreviewShortcutActive()).toBe(false);
  });
});

// ─── Shortcut-active flag store semantics ──────────────────────────────────

describe('preview shortcut-active flag store', () => {
  beforeEach(() => {
    resetPreviewShortcutActiveStateForTesting();
  });

  it('starts false and coerces exactly like the official Boolean(active)', () => {
    expect(isPreviewShortcutActive()).toBe(false);

    setPreviewShortcutActiveState(true);
    expect(isPreviewShortcutActive()).toBe(true);

    setPreviewShortcutActiveState(false);
    expect(isPreviewShortcutActive()).toBe(false);

    setPreviewShortcutActiveState(1);
    expect(isPreviewShortcutActive()).toBe(true);

    setPreviewShortcutActiveState('');
    expect(isPreviewShortcutActive()).toBe(false);

    setPreviewShortcutActiveState({});
    expect(isPreviewShortcutActive()).toBe(true);
  });
});

// ─── Preload surface (official flat shape) ────────────────────────────────

describe('createPreviewChromeApi preload surface', () => {
  it('setPreviewShortcutActive sends the exact channel with Boolean coercion', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createPreviewChromeApi(ipcRenderer as never);

    api.setPreviewShortcutActive(true);
    expect(ipcRenderer.send).toHaveBeenCalledWith('preview:set-shortcut-active', true);

    api.setPreviewShortcutActive(false);
    expect(ipcRenderer.send).toHaveBeenCalledWith('preview:set-shortcut-active', false);

    // Official preload coerces before sending: Boolean(active).
    api.setPreviewShortcutActive(undefined as unknown as boolean);
    expect(ipcRenderer.send).toHaveBeenCalledWith('preview:set-shortcut-active', false);

    api.setPreviewShortcutActive(1 as unknown as boolean);
    expect(ipcRenderer.send).toHaveBeenCalledWith('preview:set-shortcut-active', true);
  });

  it('onClosePreviewRequested subscribes the exact channel and unsubscribes', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createPreviewChromeApi(ipcRenderer as never);
    const callback = vi.fn();

    const unsubscribe = api.onClosePreviewRequested(callback);

    expect(ipcRenderer.on).toHaveBeenCalledWith('preview:close-requested', expect.any(Function));
    expect(ipcRenderer.listenerCount('preview:close-requested')).toBe(1);

    // The event carries no payload; the callback is invoked argument-less.
    ipcRenderer.emit('preview:close-requested', 'ignored-payload');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith();

    unsubscribe();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      'preview:close-requested',
      expect.any(Function)
    );
    expect(ipcRenderer.listenerCount('preview:close-requested')).toBe(0);

    ipcRenderer.emit('preview:close-requested');
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

// ─── Renderer decision helper ─────────────────────────────────────────────

describe('resolvePreviewCloseAction', () => {
  it('closes the preview when one is open', () => {
    expect(resolvePreviewCloseAction(true)).toBe('close-preview');
  });

  it('closes the window when no preview is open (preserves ⌘W)', () => {
    expect(resolvePreviewCloseAction(false)).toBe('close-window');
  });
});

// ─── Renderer hook (smoke-level, mocked React) ────────────────────────────

interface FakePreviewChromeBridge extends PreviewCloseChromeBridge {
  onClosePreviewRequested: ReturnType<typeof vi.fn>;
  setPreviewShortcutActive: ReturnType<typeof vi.fn>;
  closeCallbacks: Array<() => void>;
  unsubscribes: number;
}

function fakePreviewChromeBridge(options: { missingSubscribe?: boolean } = {}) {
  const bridge: FakePreviewChromeBridge = {
    onClosePreviewRequested: vi.fn(),
    setPreviewShortcutActive: vi.fn(),
    closeCallbacks: [],
    unsubscribes: 0,
  };
  if (!options.missingSubscribe) {
    bridge.onClosePreviewRequested.mockImplementation((callback: () => void) => {
      bridge.closeCallbacks.push(callback);
      return () => {
        bridge.unsubscribes += 1;
      };
    });
  } else {
    delete bridge.onClosePreviewRequested;
  }
  return bridge;
}

describe('usePreviewCloseChrome renderer hook', () => {
  beforeEach(() => {
    hookHarness.effects = [];
    vi.clearAllMocks();
  });

  function useMountedPreviewChrome(options: {
    previewOpen: boolean;
    onClosePreview?: () => void;
    closeWindow?: () => void;
    bridge: FakePreviewChromeBridge;
  }): () => void {
    usePreviewCloseChrome({
      previewOpen: options.previewOpen,
      onClosePreview: options.onClosePreview ?? (() => undefined),
      closeWindow: options.closeWindow,
      bridge: options.bridge,
    });
    const cleanups: Array<void | (() => void)> = [];
    for (const effect of hookHarness.effects) {
      cleanups.push(effect());
    }
    return () => {
      for (const cleanup of cleanups) {
        if (typeof cleanup === 'function') cleanup();
      }
    };
  }

  it('offers each request to the newest interceptor first and restores older layers on unsubscribe', () => {
    const bridge = fakePreviewChromeBridge();
    const closePreview = vi.fn();
    const closeWindow = vi.fn();
    const lower = vi.fn(() => true);
    const upper = vi.fn(() => false);
    const unmount = useMountedPreviewChrome({
      previewOpen: true,
      onClosePreview: closePreview,
      closeWindow,
      bridge,
    });
    const removeLower = registerPreviewCloseInterceptor(lower);
    const removeUpper = registerPreviewCloseInterceptor(upper);
    try {
      bridge.closeCallbacks[0]();
      expect(upper).toHaveBeenCalledOnce();
      expect(lower).toHaveBeenCalledOnce();
      expect(upper.mock.invocationCallOrder[0]).toBeLessThan(lower.mock.invocationCallOrder[0]);
      upper.mockReturnValue(true);
      bridge.closeCallbacks[0]();
      expect(lower).toHaveBeenCalledOnce();
      removeUpper();
      removeUpper();
      bridge.closeCallbacks[0]();
      expect(lower).toHaveBeenCalledTimes(2);
      expect(closePreview).not.toHaveBeenCalled();
      expect(closeWindow).not.toHaveBeenCalled();
      removeLower();
      bridge.closeCallbacks[0]();
      expect(closePreview).toHaveBeenCalledOnce();
    } finally {
      removeUpper();
      removeLower();
      unmount();
    }
  });

  it('routes a close request to the preview while it is open', () => {
    const bridge = fakePreviewChromeBridge();
    const onClosePreview = vi.fn();
    const closeWindow = vi.fn();

    const unmount = useMountedPreviewChrome({
      previewOpen: true,
      onClosePreview,
      closeWindow,
      bridge,
    });

    expect(bridge.closeCallbacks).toHaveLength(1);
    bridge.closeCallbacks[0]!();

    expect(onClosePreview).toHaveBeenCalledTimes(1);
    expect(closeWindow).not.toHaveBeenCalled();

    unmount();
    expect(bridge.unsubscribes).toBe(1);
  });

  it('falls back to closing the window when no preview is open', () => {
    const bridge = fakePreviewChromeBridge();
    const onClosePreview = vi.fn();
    const closeWindow = vi.fn();

    const unmount = useMountedPreviewChrome({
      previewOpen: false,
      onClosePreview,
      closeWindow,
      bridge,
    });
    bridge.closeCallbacks[0]!();

    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(onClosePreview).not.toHaveBeenCalled();
    unmount();
  });

  it('reports shortcut-active parity on mount (true when open, false when closed)', () => {
    const openBridge = fakePreviewChromeBridge();
    const unmountOpen = useMountedPreviewChrome({ previewOpen: true, bridge: openBridge });
    expect(openBridge.setPreviewShortcutActive).toHaveBeenCalledWith(true);
    unmountOpen();

    hookHarness.effects = [];
    const closedBridge = fakePreviewChromeBridge();
    const unmountClosed = useMountedPreviewChrome({ previewOpen: false, bridge: closedBridge });
    expect(closedBridge.setPreviewShortcutActive).toHaveBeenCalledWith(false);
    unmountClosed();
  });

  it('fails closed when the bridge surface is missing', () => {
    const bridge = fakePreviewChromeBridge({ missingSubscribe: true });
    const closeWindow = vi.fn();

    const unmount = useMountedPreviewChrome({ previewOpen: true, closeWindow, bridge });
    expect(bridge.closeCallbacks).toHaveLength(0);
    expect(closeWindow).not.toHaveBeenCalled();
    unmount();
  });
});
