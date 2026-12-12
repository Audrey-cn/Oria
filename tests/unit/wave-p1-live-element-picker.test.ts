import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBrowserViewIpc } from '@electron/modules/browser-view/ipc';
import {
  _clearWarmPool,
  _setWarmPoolMax,
  browserViewService,
} from '@electron/modules/browser-view/service';
import { INVOKE_CHANNELS, ON_CHANNELS } from '@electron/shared/ipc-channels';

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }));
const sentinel = '__ORIA_ELEMENT_PICKED__';
const hostSelector = '#__oria_element_picker_host__';
const scopeId = 'live-preview';
const createPreviewSession = () => ({ on: vi.fn(), webRequest: { onBeforeSendHeaders: vi.fn() } });
let previewSession: ReturnType<typeof createPreviewSession>;
const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });
const fromPartition = vi.fn(() => previewSession);
const createdViews: PickerView[] = [];
let initialLoadError: Error | undefined;

class PickerContents extends EventEmitter {
  id = 100;
  session = previewSession;
  isDestroyed = () => false;
  setZoomMode = vi.fn();
  setZoomFactor = vi.fn();
  focus = vi.fn();
  isLoading = () => false;
  getURL = () => 'https://example.com';
  loadURL = vi.fn(async (_url: string) => {
    if (initialLoadError) throw initialLoadError;
  });
  reload = vi.fn();
  navigationHistory = { canGoBack: () => false, canGoForward: () => false, clear: vi.fn() };
  close = vi.fn();
  capturePage = vi.fn(async (_clip: Electron.Rectangle) => ({
    isEmpty: () => false,
    toDataURL: () => 'data:image/png;base64,YQ==',
  }));
  executeJavaScriptInIsolatedWorld = vi.fn(async (_world: number, [script]: Electron.WebSource[]) =>
    window.eval(script!.code)
  );
}

class PickerView {
  webContents = new PickerContents();
  setVisible = vi.fn();
  setBackgroundColor = vi.fn();

  constructor() {
    createdViews.push(this);
  }
  setBounds = vi.fn();
  getBounds = () => ({ x: 0, y: 0, width: 160, height: 100 });
}

vi.mock('electron', () => ({
  default: {
    get nativeTheme() {
      return nativeTheme;
    },
    get session() {
      return { fromPartition };
    },
    get WebContentsView() {
      return PickerView;
    },
  },
  ipcMain: { handle },
  BrowserWindow: {},
}));
vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));

const owner = Object.assign(new EventEmitter(), {
  id: 1,
  isDestroyed: () => false,
  send: vi.fn(),
});
const sender = owner as unknown as WebContents;
let view: PickerView;
const parent = Object.assign(new EventEmitter(), {
  isDestroyed: () => false,
  contentView: {
    addChildView: (child: PickerView) => {
      view = child;
    },
    removeChildView: vi.fn(),
  },
}) as unknown as BrowserWindow;

let button: HTMLButtonElement;
let hit: Element;
let shadow: ShadowRoot;
const inputListeners = new Map<string, EventListener>();
function input(type: string, properties: object = {}) {
  const event = {
    isTrusted: true,
    clientX: 20,
    clientY: 40,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...properties,
  };
  inputListeners.get(type)?.(event as unknown as Event);
  return event;
}

beforeEach(async () => {
  previewSession = createPreviewSession();
  _setWarmPoolMax(0);
  createdViews.length = 0;
  nativeTheme.shouldUseDarkColors = true;
  const attachShadow = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (
    this: Element,
    options: ShadowRootInit
  ) {
    const root = attachShadow.call(this, options);
    if (this.id === hostSelector.slice(1)) shadow = root;
    return root;
  });
  await browserViewService.open(sender, parent, scopeId, 'https://example.com');
  document.body.innerHTML =
    '<main><button class="primary">Run<template><script>secret()</script></template></button></main>';
  button = document.querySelector('button')!;
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(-5, 40, 120, 36));
  hit = button;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit });
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    if (['mousemove', 'click', 'keydown', 'wheel'].includes(type) && options) {
      inputListeners.set(type, listener as EventListener);
    } else add(type, listener, options);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (inputListeners.get(type) === listener) inputListeners.delete(type);
    else remove(type, listener, options);
  });
  vi.spyOn(console, 'debug').mockImplementation((message: string) => {
    view.webContents.emit('console-message', { message });
  });
});

afterEach(async () => {
  _setWarmPoolMax(0);
  _clearWarmPool();
  initialLoadError = undefined;
  await browserViewService.stopElementPicker?.(sender, scopeId);
  browserViewService.close(sender, scopeId);
  Reflect.deleteProperty(document, 'elementFromPoint');
  document.body.replaceChildren();
  inputListeners.clear();
  vi.restoreAllMocks();
});

describe('native browser navigation and appearance', () => {
  it.each([{ errno: -3 }, { code: 'ERR_ABORTED' }])(
    'keeps the first load alive when Electron aborts a redirect (%o)',
    async (details) => {
      initialLoadError = Object.assign(new Error('Navigation was redirected'), details);
      await expect(
        browserViewService.open(sender, parent, 'redirect', 'https://google.com')
      ).resolves.toBeUndefined();
      expect(browserViewService.getHandoffWebContents(sender, 'redirect')).toBe(view.webContents);
      browserViewService.close(sender, 'redirect');
    }
  );

  it('ignores ERR_ABORTED from native reload and waits for loading to stop', async () => {
    const reload = browserViewService.reload(sender, scopeId);
    const completion = expect(reload).resolves.toBeUndefined();
    view.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com', true);
    expect(view.webContents.listenerCount('did-fail-load')).toBe(1);
    view.webContents.emit('did-stop-loading');
    await completion;
  });

  it('updates active and warm view backgrounds and sets the colour hint on the preview partition', async () => {
    expect(view.setBackgroundColor).toHaveBeenCalledWith('#111318');
    _setWarmPoolMax(1);
    await browserViewService.open(sender, parent, 'theme', 'https://example.org');
    expect(createdViews).toHaveLength(3);
    expect(nativeTheme.listenerCount('updated')).toBe(1);
    expect(fromPartition).toHaveBeenCalledWith('persist:browser-preview');
    const registrations = previewSession.webRequest.onBeforeSendHeaders.mock.calls;
    expect(registrations).toHaveLength(1);
    const [, setHeaders] = registrations[0]!;
    const callback = vi.fn();
    const requestHeaders = { Accept: 'text/html' };
    setHeaders({ requestHeaders }, callback);
    expect(callback).toHaveBeenLastCalledWith({
      requestHeaders: { Accept: 'text/html', 'Sec-CH-Prefers-Color-Scheme': 'dark' },
    });
    nativeTheme.shouldUseDarkColors = false;
    nativeTheme.emit('updated');
    setHeaders({ requestHeaders }, callback);
    expect(callback).toHaveBeenLastCalledWith({
      requestHeaders: { Accept: 'text/html', 'Sec-CH-Prefers-Color-Scheme': 'light' },
    });
    for (const created of createdViews)
      expect(created.setBackgroundColor).toHaveBeenLastCalledWith('#ffffff');
    browserViewService.close(sender, 'theme');
  });
});

describe('live browser element picker', () => {
  it('mounts one live overlay, highlights on hover, and removes capture listeners on stop', async () => {
    await expect(browserViewService.startElementPicker(sender, scopeId)).resolves.toEqual({
      ok: true,
    });
    await browserViewService.startElementPicker(sender, scopeId);
    expect(view.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce();
    const host = document.querySelector<HTMLElement>(hostSelector)!;
    expect(host.style.pointerEvents).toBe('none');
    expect(host.style.zIndex).toBe('2147483647');
    input('mousemove');
    expect(shadow.textContent).toContain('button.primary · 120×36');
    input('keydown', { key: 'ArrowUp' });
    expect(shadow.textContent).toContain('main · ');
    input('keydown', { key: 'ArrowDown' });
    expect(shadow.textContent).toContain('button.primary · 120×36');
    const wheel = input('wheel', { altKey: true, deltaY: -1 });
    expect(wheel.preventDefault).toHaveBeenCalledOnce();
    expect(shadow.textContent).toContain('main · ');
    await expect(browserViewService.stopElementPicker(sender, scopeId)).resolves.toEqual({
      ok: true,
    });
    expect(document.querySelector(hostSelector)).toBeNull();
    expect(inputListeners.size).toBe(0);
    expect(view.webContents.listenerCount('console-message')).toBe(1);
    expect(view.webContents.capturePage).not.toHaveBeenCalled();
    expect(view.setVisible.mock.calls).toEqual([[false]]); // Native view setup only
  });

  it('ignores unrelated console messages and forwards one scoped, cropped element result', async () => {
    await browserViewService.startElementPicker(sender, scopeId);
    view.webContents.emit('console-message', { message: sentinel + '{"cancelled":true}' });
    expect(view.webContents.listenerCount('console-message')).toBe(2);
    const click = input('click');
    expect(click.preventDefault).toHaveBeenCalledOnce();
    expect(click.stopPropagation).toHaveBeenCalledOnce();
    expect(click.stopImmediatePropagation).toHaveBeenCalledOnce();
    const textarea = shadow.querySelector('textarea')!;
    expect(textarea.placeholder).toBe('Add a note about this element...');
    expect(shadow.querySelector('footer')?.textContent).toContain('Enter to add · Esc to cancel');
    expect(shadow.activeElement).toBe(textarea);
    expect(shadow.textContent).toContain('button.primary');
    expect(shadow.textContent).toContain('120×36');
    hit = button.parentElement!;
    input('mousemove');
    expect(shadow.querySelector('div')?.style.width).toBe('120px');
    expect(owner.send).not.toHaveBeenCalledWith('browser-view:element-picked', expect.anything());
    expect(view.webContents.capturePage).not.toHaveBeenCalled();
    textarea.value = 'Check this button.';
    expect(
      input('keydown', { key: 'Enter', shiftKey: true }).preventDefault
    ).not.toHaveBeenCalled();
    input('keydown', { key: 'Enter' });
    expect(document.querySelector(hostSelector)).toBeNull();
    await vi.waitFor(() =>
      expect(owner.send).toHaveBeenCalledWith('browser-view:element-picked', {
        scopeId,
        element: {
          tagName: 'button',
          displayName: 'button.primary',
          comment: 'Check this button.',
          selector: expect.stringMatching(/button\.primary/),
          text: 'Run',
          outerHTML: '<button class="primary">Run<template></template></button>',
          bounds: { x: -5, y: 40, width: 120, height: 36 },
          imageDataUrl: 'data:image/png;base64,YQ==',
        },
      })
    );
    expect(view.webContents.capturePage.mock.calls).toEqual([
      [{ x: 0, y: 40, width: 115, height: 36 }],
    ]);
  });

  it('cancels on Escape and can start again', async () => {
    await browserViewService.startElementPicker(sender, scopeId);
    input('click');
    const escape = input('keydown', { key: 'Escape' });
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    expect(owner.send).toHaveBeenCalledWith('browser-view:element-picked', {
      scopeId,
      cancelled: true,
    });
    expect(document.querySelector(hostSelector)).toBeNull();
    await browserViewService.startElementPicker(sender, scopeId);
    expect(document.querySelector(hostSelector)).toBeTruthy();
  });

  it.each([true, false])('uses the resolved native theme (dark: %s)', async (dark) => {
    nativeTheme.shouldUseDarkColors = dark;
    await browserViewService.startElementPicker(sender, scopeId);
    input('click');
    expect(shadow.querySelector('form')?.dataset.theme).toBe(dark ? 'dark' : 'light');
  });

  it('cycles focus in both directions and cancels only on a click outside the popover', async () => {
    await browserViewService.startElementPicker(sender, scopeId);
    input('click');
    const host = document.querySelector(hostSelector);
    const textarea = shadow.querySelector('textarea');
    const cancel = shadow.querySelector('button[type=button]');
    const submit = shadow.querySelector('button[type=submit]');
    expect(shadow.activeElement).toBe(textarea);
    expect(input('keydown', { key: 'Tab', shiftKey: true }).preventDefault).toHaveBeenCalledOnce();
    expect(shadow.activeElement).toBe(submit);
    input('keydown', { key: 'Tab' });
    expect(shadow.activeElement).toBe(textarea);
    input('keydown', { key: 'Tab' });
    expect(shadow.activeElement).toBe(cancel);
    input('click', { target: host });
    expect(host?.isConnected).toBe(true);
    input('click', { target: button });
    expect(host?.isConnected).toBe(false);
    expect(owner.send).toHaveBeenLastCalledWith('browser-view:element-picked', {
      scopeId,
      cancelled: true,
    });
    expect(view.webContents.capturePage).not.toHaveBeenCalled();
  });

  it.each([
    { x: 100, y: 200, height: 36, left: '100px', top: '246px' },
    { x: 100, y: 700, height: 36, left: '100px', top: '558px' },
    { x: 100, y: 100, height: 600, left: '230px', top: '100px' },
    { x: 700, y: 100, height: 600, left: '390px', top: '100px' },
  ])('places the popover beside the highlight at ($x, $y)', async ({ x, y, height, left, top }) => {
    vi.mocked(button.getBoundingClientRect).mockReturnValue(new DOMRect(x, y, 120, height));
    await browserViewService.startElementPicker(sender, scopeId);
    const popover = shadow.querySelector('form')!;
    Object.defineProperties(popover, {
      offsetWidth: { value: 300 },
      offsetHeight: { value: 132 },
    });
    input('click');
    expect(popover.style.left).toBe(left);
    expect(popover.style.top).toBe(top);
  });

  it('delivers bounded text and HTML when cropped capture fails', async () => {
    button.textContent = '文'.repeat(4000);
    view.webContents.capturePage.mockRejectedValueOnce(new Error('No rendered frame'));
    await browserViewService.startElementPicker(sender, scopeId);
    input('click');
    shadow.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await vi.waitFor(() =>
      expect(owner.send).toHaveBeenCalledWith(
        'browser-view:element-picked',
        expect.objectContaining({ scopeId, element: expect.any(Object) })
      )
    );
    const [, { element }] = owner.send.mock.calls.find(
      ([channel]) => channel === 'browser-view:element-picked'
    )!;
    expect(element.text).toHaveLength(400);
    expect(Buffer.byteLength(element.outerHTML)).toBeLessThanOrEqual(8000);
    expect(element.outerHTML).toMatch(/^<button class="primary">文+/);
    expect(element.imageDataUrl).toBeUndefined();
  });

  it('cleans up on top-level navigation and view close', async () => {
    await browserViewService.startElementPicker(sender, scopeId);
    view.webContents.emit('did-start-navigation', { isMainFrame: false });
    expect(document.querySelector(hostSelector)).toBeTruthy();
    view.webContents.emit('did-start-navigation', { isMainFrame: true });
    expect(document.querySelector(hostSelector)).toBeNull();
    expect(owner.send).toHaveBeenCalledWith('browser-view:element-picked', {
      scopeId,
      cancelled: true,
    });
    expect(view.webContents.listenerCount('console-message')).toBe(1);
    await browserViewService.startElementPicker(sender, scopeId);
    browserViewService.close(sender, scopeId);
    expect(view.webContents.listenerCount('console-message')).toBe(0);
    expect(document.querySelector(hostSelector)).toBeNull();
  });

  it('registers and validates owner-scoped picker IPC', async () => {
    registerBrowserViewIpc();
    const startChannel = 'browser-view:start-element-picker';
    const stopChannel = 'browser-view:stop-element-picker';
    expect(INVOKE_CHANNELS).toMatchObject({
      [startChannel]: { type: 'invoke', preloadParamCount: 1 },
      [stopChannel]: { type: 'invoke', preloadParamCount: 1 },
    });
    expect(ON_CHANNELS).toHaveProperty('browser-view:element-picked', { type: 'event' });
    const start = handle.mock.calls.find(([channel]) => channel === startChannel)?.[1];
    const stop = handle.mock.calls.find(([channel]) => channel === stopChannel)?.[1];
    await expect(start({ sender }, { scopeId: '' })).resolves.toMatchObject({ ok: false });
    await expect(start({ sender: { ...owner, id: 2 } }, { scopeId })).resolves.toMatchObject({
      ok: false,
    });
    await expect(start({ sender }, { scopeId, language: 'zh' })).resolves.toEqual({ ok: true });
    input('click');
    expect(shadow.querySelector('textarea')?.placeholder).toBe('添加批注或修改说明...');
    await expect(stop({ sender }, { scopeId })).resolves.toEqual({ ok: true });
    expect(document.querySelector(hostSelector)).toBeNull();
  });
});
