import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

// ─── Mocked-Electron harness for the native menu template ─────────────────

const menuHarness = vi.hoisted(() => ({
  focusedWindow: null as null | { webContents: { send: ReturnType<typeof vi.fn> } },
}));

vi.mock('electron', () => ({
  Menu: {
    // The real Menu.buildFromTemplate cannot run in the node test env; the
    // fake returns the template itself so the wiring decisions (placement,
    // accelerators, click targets) stay assertable.
    buildFromTemplate: (template: unknown) => template,
  },
  app: { name: 'New CC' },
  shell: { openExternal: vi.fn(() => Promise.resolve()) },
  BrowserWindow: {
    getFocusedWindow: () => menuHarness.focusedWindow,
    fromWebContents: () => null,
  },
  webContents: { fromId: () => null },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
}));

import { buildApplicationMenu } from '../../electron/modules/native-menu/service';
import { createMenuEventsApi } from '../../electron/preload-api/menu-events';
import {
  useMenuRequestEvents,
  type MenuRequestEventsOptions,
} from '../../src/shared/hooks/useMenuRequestEvents';

interface MenuNode {
  label?: string;
  accelerator?: string;
  role?: string;
  type?: string;
  click?: () => void;
  submenu?: MenuNode[];
}

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function setPlatform(platform: 'darwin' | 'linux'): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

function buildTemplate(platform: 'darwin' | 'linux'): MenuNode[] {
  setPlatform(platform);
  return buildApplicationMenu() as unknown as MenuNode[];
}

function findMenu(template: MenuNode[], label: string): MenuNode {
  const menu = template.find((item) => item.label === label);
  if (!menu) throw new Error(`menu not found: ${label}`);
  return menu;
}

afterEach(() => {
  if (platformDescriptor) {
    Object.defineProperty(process, 'platform', platformDescriptor);
  }
  menuHarness.focusedWindow = null;
  vi.unstubAllGlobals();
});

// ─── Menu items (placement, accelerators, click channels) ─────────────────

describe('native menu wiring (F18 menu events pair)', () => {
  it('mac: Check for Updates… sits right after About in the app submenu', () => {
    const template = buildTemplate('darwin');
    const appMenu = template[0];
    expect(appMenu.label).toBe('New CC');
    expect(appMenu.submenu?.[0]?.role).toBe('about');
    expect(appMenu.submenu?.[1]?.label).toBe('Check for Updates…');
    expect(appMenu.submenu?.[2]?.type).toBe('separator');
  });

  it('mac: the Help menu does not duplicate Check for Updates…', () => {
    const template = buildTemplate('darwin');
    const help = findMenu(template, 'Help');
    expect(help.submenu?.some((item) => item.label === 'Check for Updates…')).toBe(false);
    expect(help.submenu?.[0]?.label).toBe('Documentation');
  });

  it('win/linux: no app submenu; Check for Updates… is the first Help item', () => {
    const template = buildTemplate('linux');
    expect(template[0].label).toBe('File');
    const help = findMenu(template, 'Help');
    expect(help.submenu?.[0]?.label).toBe('Check for Updates…');
  });

  it('Open Folder… follows New Chat before the separator and has NO accelerator', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const file = findMenu(buildTemplate(platform), 'File');
      const items = file.submenu ?? [];
      expect(items[0]?.label).toBe('New Chat');
      expect(items[1]?.label).toBe('Open Folder…');
      expect(items[1]?.accelerator).toBeUndefined();
      expect(items[2]?.type).toBe('separator');
      // The existing F9 Close Window item stays intact.
      expect(items.some((item) => item.label === 'Close Window')).toBe(true);
    }
  });

  it('Open Folder… click sends menu:open-folder-requested to the focused window', () => {
    const send = vi.fn();
    menuHarness.focusedWindow = { webContents: { send } };
    const file = findMenu(buildTemplate('darwin'), 'File');
    file.submenu?.[1]?.click?.();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('menu:open-folder-requested');
  });

  it('Check for Updates… click sends menu:open-updates-requested on both placements', () => {
    const send = vi.fn();
    menuHarness.focusedWindow = { webContents: { send } };

    const mac = buildTemplate('darwin');
    mac[0].submenu?.[1]?.click?.();

    const linux = buildTemplate('linux');
    findMenu(linux, 'Help').submenu?.[0]?.click?.();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1, 'menu:open-updates-requested');
    expect(send).toHaveBeenNthCalledWith(2, 'menu:open-updates-requested');
  });

  it('clicks fail closed when no window is focused (no throw, no send)', () => {
    menuHarness.focusedWindow = null;
    const template = buildTemplate('darwin');
    expect(() => findMenu(template, 'File').submenu?.[1]?.click?.()).not.toThrow();
    expect(() => template[0].submenu?.[1]?.click?.()).not.toThrow();
  });
});

// ─── Preload surface (createMenuEventsApi) ────────────────────────────────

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

describe('createMenuEventsApi preload surface', () => {
  it('onOpenFolderRequested subscribes the exact channel and returns an unsubscribe', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createMenuEventsApi(ipcRenderer as never);

    const unsubscribe = api.onOpenFolderRequested(vi.fn());

    expect(ipcRenderer.on).toHaveBeenCalledWith('menu:open-folder-requested', expect.any(Function));
    expect(ipcRenderer.listenerCount('menu:open-folder-requested')).toBe(1);
    expect(typeof unsubscribe).toBe('function');
  });

  it('the folder callback receives NO args even when the event carries a payload', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createMenuEventsApi(ipcRenderer as never);
    const callback = vi.fn();
    api.onOpenFolderRequested(callback);

    ipcRenderer.emit('menu:open-folder-requested', { ignored: 'payload' });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith();
  });

  it('the folder unsubscribe removes exactly the registered listener', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createMenuEventsApi(ipcRenderer as never);
    const callback = vi.fn();

    const unsubscribe = api.onOpenFolderRequested(callback);
    unsubscribe();

    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      'menu:open-folder-requested',
      expect.any(Function)
    );
    expect(ipcRenderer.listenerCount('menu:open-folder-requested')).toBe(0);
    ipcRenderer.emit('menu:open-folder-requested');
    expect(callback).not.toHaveBeenCalled();
  });

  it('onOpenUpdatesRequested subscribes the exact updates channel with the same shape', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createMenuEventsApi(ipcRenderer as never);
    const callback = vi.fn();

    const unsubscribe = api.onOpenUpdatesRequested(callback);

    expect(ipcRenderer.on).toHaveBeenCalledWith(
      'menu:open-updates-requested',
      expect.any(Function)
    );
    ipcRenderer.emit('menu:open-updates-requested', 'ignored');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith();

    unsubscribe();
    expect(ipcRenderer.listenerCount('menu:open-updates-requested')).toBe(0);
    ipcRenderer.emit('menu:open-updates-requested');
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('the two subscriptions are independent', () => {
    const ipcRenderer = fakeIpcRenderer();
    const api = createMenuEventsApi(ipcRenderer as never);
    const folderCallback = vi.fn();
    const updatesCallback = vi.fn();

    const unsubscribeFolder = api.onOpenFolderRequested(folderCallback);
    api.onOpenUpdatesRequested(updatesCallback);

    ipcRenderer.emit('menu:open-folder-requested');
    expect(folderCallback).toHaveBeenCalledTimes(1);
    expect(updatesCallback).not.toHaveBeenCalled();

    unsubscribeFolder();
    ipcRenderer.emit('menu:open-updates-requested');
    expect(updatesCallback).toHaveBeenCalledTimes(1);
    expect(folderCallback).toHaveBeenCalledTimes(1);
  });
});

// ─── Renderer hook (useMenuRequestEvents) ─────────────────────────────────

function createMenuBridge() {
  const folderListeners = new Set<() => void>();
  const updatesListeners = new Set<() => void>();
  return {
    onOpenFolderRequested: vi.fn((callback: () => void) => {
      folderListeners.add(callback);
      return () => {
        folderListeners.delete(callback);
      };
    }),
    onOpenUpdatesRequested: vi.fn((callback: () => void) => {
      updatesListeners.add(callback);
      return () => {
        updatesListeners.delete(callback);
      };
    }),
    emitFolder: () => {
      for (const listener of [...folderListeners]) listener();
    },
    emitUpdates: () => {
      for (const listener of [...updatesListeners]) listener();
    },
    folderListenerCount: () => folderListeners.size,
    updatesListenerCount: () => updatesListeners.size,
  };
}

function MenuEventsProbe(props: MenuRequestEventsOptions) {
  useMenuRequestEvents(props);
  return null;
}

async function renderProbe(props: MenuRequestEventsOptions): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(createElement(MenuEventsProbe, props));
  });
  if (!renderer) throw new Error('probe render failed');
  return renderer;
}

describe('useMenuRequestEvents hook', () => {
  it('subscribes both events on mount and dispatches to the callbacks', async () => {
    const bridge = createMenuBridge();
    vi.stubGlobal('window', { electronAPI: bridge });
    const onOpenFolder = vi.fn();
    const onOpenUpdates = vi.fn();

    const renderer = await renderProbe({ onOpenFolder, onOpenUpdates });

    expect(bridge.onOpenFolderRequested).toHaveBeenCalledTimes(1);
    expect(bridge.onOpenUpdatesRequested).toHaveBeenCalledTimes(1);
    expect(bridge.folderListenerCount()).toBe(1);
    expect(bridge.updatesListenerCount()).toBe(1);

    bridge.emitFolder();
    bridge.emitUpdates();
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
    expect(onOpenUpdates).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('unmount runs every collected unsubscribe', async () => {
    const bridge = createMenuBridge();
    vi.stubGlobal('window', { electronAPI: bridge });

    const renderer = await renderProbe({ onOpenFolder: vi.fn(), onOpenUpdates: vi.fn() });
    expect(bridge.folderListenerCount()).toBe(1);
    expect(bridge.updatesListenerCount()).toBe(1);

    await act(async () => {
      renderer.unmount();
    });

    expect(bridge.folderListenerCount()).toBe(0);
    expect(bridge.updatesListenerCount()).toBe(0);

    bridge.emitFolder();
    bridge.emitUpdates();
  });

  it('keeps ONE subscription across re-renders and dispatches the latest callback', async () => {
    const bridge = createMenuBridge();
    vi.stubGlobal('window', { electronAPI: bridge });
    const first = vi.fn();
    const second = vi.fn();

    const renderer = await renderProbe({ onOpenUpdates: first });
    await act(async () => {
      renderer.update(createElement(MenuEventsProbe, { onOpenUpdates: second }));
    });

    expect(bridge.onOpenUpdatesRequested).toHaveBeenCalledTimes(1);
    expect(bridge.updatesListenerCount()).toBe(1);

    bridge.emitUpdates();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('subscribes only the events that received a callback', async () => {
    const bridge = createMenuBridge();
    vi.stubGlobal('window', { electronAPI: bridge });

    const renderer = await renderProbe({ onOpenUpdates: vi.fn() });

    expect(bridge.onOpenFolderRequested).not.toHaveBeenCalled();
    expect(bridge.onOpenUpdatesRequested).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('fails closed when the bridge members are absent', async () => {
    const bridge = createMenuBridge();
    vi.stubGlobal('window', { electronAPI: {} });

    const renderer = await renderProbe({ onOpenFolder: vi.fn(), onOpenUpdates: vi.fn() });

    expect(bridge.onOpenFolderRequested).not.toHaveBeenCalled();
    expect(bridge.onOpenUpdatesRequested).not.toHaveBeenCalled();

    await act(async () => {
      renderer.unmount();
    });
  });

  it('fails closed when window.electronAPI is missing entirely', async () => {
    vi.stubGlobal('window', {});

    const renderer = await renderProbe({ onOpenFolder: vi.fn(), onOpenUpdates: vi.fn() });

    await act(async () => {
      renderer.unmount();
    });
  });
});
