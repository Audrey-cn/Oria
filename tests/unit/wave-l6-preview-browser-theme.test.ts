import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BrowserWindow, IpcRenderer, WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { _setWarmPoolMax, browserViewService } from '@electron/modules/browser-view/service';
import { createPreviewWatchApi } from '@electron/preload-api/preview-watch';
import { OriaCoreDesktopWorkspace } from '@/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { reduceOriaCoreDesktopWorkspaceState } from '@/modules/oria-shell/model/desktop-workspace-state';

const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
const executeInWorld = vi.fn(async (_world: number, [script]: Electron.WebSource[]) =>
  window.eval(script!.code)
);

vi.mock('electron', () => ({
  default: {
    get nativeTheme() {
      return nativeTheme;
    },
    WebContentsView: class {
      webContents = Object.assign(new EventEmitter(), {
        id: 100,
        session: new EventEmitter(),
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => 'https://example.com',
        loadURL: vi.fn(async () => undefined),
        setZoomMode: vi.fn(),
        setZoomFactor: vi.fn(),
        focus: vi.fn(),
        close: vi.fn(),
        executeJavaScriptInIsolatedWorld: executeInWorld,
      });
      setVisible = vi.fn();
      setBackgroundColor = vi.fn();
      setBounds = vi.fn();
    },
  },
}));

vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('reloads HTML visibly on click and quietly on changes through the path-only preload watcher', async () => {
  const path = '/tmp/result.html';
  const sessionId = 'preview-session';
  const target = {
    kind: 'file',
    source: './result.html',
    path,
    label: 'result.html',
    previewKind: 'text',
    content: '<p>Preview</p>',
    byteSize: 14,
    truncated: false,
  } as const;
  const state = reduceOriaCoreDesktopWorkspaceState(
    {},
    { type: 'preview.open', sessionId, target }
  );
  const tabId = state[sessionId]!.previewTabs[0]!.id;
  const invoke = vi.fn(async (channel: string) =>
    channel === 'preview-watch:file' ? { ok: true, id: 'watch-1' } : { ok: true, stopped: true }
  );
  const ipc = Object.assign(new EventEmitter(), { invoke });
  vi.stubGlobal('electronAPI', createPreviewWatchApi(ipc as unknown as IpcRenderer));
  const manual = Promise.withResolvers<void>();
  const onOpenPreview = vi.fn(() => manual.promise);
  const onReloadPreview = vi.fn(async () => undefined);
  const noop = vi.fn();
  const { unmount } = render(
    createElement(OriaCoreDesktopWorkspace, {
      sessionId,
      cwd: '/tmp',
      language: 'en',
      state: state[sessionId]!,
      tabs: [
        {
          id: tabId,
          kind: 'preview',
          title: target.label,
          props: { path },
          source: 'manual',
          closable: true,
          pinned: false,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      activeTabId: tabId,
      stripPlacement: 'header',
      isFullWidth: true,
      width: 420,
      minWidth: 240,
      maxWidth: 720,
      closeThreshold: 216,
      onWidthChange: noop,
      onRequestClose: noop,
      onActivateTab: noop,
      onCloseTab: noop,
      onSelectTerminal: noop,
      onCloseTerminal: noop,
      onOpenPreview,
      onReloadPreview,
    })
  );

  await act(async () => {});
  expect(invoke).toHaveBeenCalledWith('preview-watch:file', path);
  const emitChange = () =>
    act(() => {
      ipc.emit('preview-watch:changed', {}, { id: 'watch-1', path, url: '' });
    });
  emitChange();
  expect(onReloadPreview).toHaveBeenCalledExactlyOnceWith(target.source);
  expect(onOpenPreview).not.toHaveBeenCalled();

  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Reload preview' });
  fireEvent.click(button);
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith(target.source);
  expect(onReloadPreview).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Reloading preview…');
  emitChange();
  expect(onReloadPreview).toHaveBeenCalledOnce();
  await act(async () => manual.reject(new Error('The file is unavailable.')));
  expect(screen.getByRole('alert').textContent).toBe('The file is unavailable.');
  expect(button.disabled).toBe(false);
  unmount();
  expect(invoke).toHaveBeenCalledWith('preview-watch:stop', 'watch-1');
});

it('updates an open picker popover in world 1001 without replacing it or losing its draft', async () => {
  _setWarmPoolMax(0);
  const scopeId = 'picker-preview';
  const owner = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    send: vi.fn(),
  });
  const sender = owner as unknown as WebContents;
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  }) as unknown as BrowserWindow;
  const button = document.createElement('button');
  document.body.append(button);
  const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => button });
  const shadows = vi.spyOn(Element.prototype, 'attachShadow');
  const listener = vi.spyOn(window, 'addEventListener');

  try {
    await browserViewService.open(sender, parent, scopeId, 'https://example.com');
    await expect(browserViewService.startElementPicker(sender, scopeId)).resolves.toEqual({
      ok: true,
    });
    const shadow = shadows.mock.results[0]!.value as ShadowRoot;
    const click = listener.mock.calls.find(
      ([type, , options]) => type === 'click' && typeof options === 'object' && options.capture
    )?.[1] as EventListener;
    click({
      isTrusted: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as Event);
    const popover = shadow.querySelector('form')!;
    const textarea = shadow.querySelector('textarea')!;
    expect(popover.hidden).toBe(false);
    expect(popover.dataset.theme).toBe('light');
    textarea.value = 'Draft comment';

    const themes = [
      [true, 'dark'],
      [false, 'light'],
    ] as const;
    for (const [dark, theme] of themes) {
      nativeTheme.shouldUseDarkColors = dark;
      nativeTheme.emit('updated');
      await vi.waitFor(() => expect(popover.dataset.theme).toBe(theme));
      expect(executeInWorld.mock.lastCall?.[0]).toBe(1001);
      expect(shadow.querySelector('form')).toBe(popover);
      expect(popover.hidden).toBe(false);
      expect(shadow.activeElement).toBe(textarea);
      expect(textarea.value).toBe('Draft comment');
    }
  } finally {
    await browserViewService.stopElementPicker(sender, scopeId);
    browserViewService.close(sender, scopeId);
    browserViewService.shutdown();
    button.remove();
    if (originalElementFromPoint) {
      Object.defineProperty(document, 'elementFromPoint', originalElementFromPoint);
    } else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});
