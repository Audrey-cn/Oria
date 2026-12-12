import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBrowserViewIpc } from '@electron/modules/browser-view/ipc';
import { _setWarmPoolMax, browserViewService } from '@electron/modules/browser-view/service';
import { createBrowserViewApi } from '@electron/preload-api/browser-view';

type IpcHandler = (event: { sender: unknown }, input: unknown) => unknown;

const harness = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  const previewSession = { on: vi.fn(), clearStorageData: vi.fn(async () => {}) };
  const defaultSession = { on: vi.fn(), clearStorageData: vi.fn(async () => {}) };
  const handlers = new Map<string, IpcHandler>();
  let nextId = 100;

  class FakeContents extends EventEmitter {
    id = nextId++;
    url = '';
    destroyed = false;
    isDestroyed = () => this.destroyed;
    isLoading = () => false;
    getURL = () => this.url;
    loadURL = async (url: string) => {
      this.url = url;
    };
    setZoomMode = vi.fn();
    setZoomFactor = vi.fn();
    close = () => {
      this.destroyed = true;
      this.emit('destroyed');
    };
    executeJavaScript = async (source: string): Promise<unknown> => window.eval(source);

    constructor(readonly session: typeof previewSession) {
      super();
    }
  }

  class FakeView {
    webContents: FakeContents;
    setBounds = vi.fn();
    setVisible = vi.fn();

    constructor({ webPreferences }: { webPreferences: { partition?: string } }) {
      this.webContents = new FakeContents(
        webPreferences.partition === 'persist:browser-preview' ? previewSession : defaultSession
      );
    }
  }

  return { previewSession, defaultSession, handlers, FakeView };
});

vi.mock('electron', () => ({
  default: {
    WebContentsView: harness.FakeView,
    session: { defaultSession: harness.defaultSession },
  },
  BrowserWindow: {},
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      harness.handlers.set(channel, handler);
    },
  },
}));

vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));

let nextOwnerId = 1;
function makeOwner() {
  return Object.assign(new EventEmitter(), {
    id: nextOwnerId++,
    session: harness.defaultSession,
    isDestroyed: () => false,
    send: vi.fn(),
  });
}

function pointAt(element: Element) {
  const elementFromPoint = vi.fn(() => element);
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: elementFromPoint,
  });
  return elementFromPoint;
}

describe('Wave R6 browser backend', () => {
  let owner: ReturnType<typeof makeOwner>;
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    _setWarmPoolMax(0);
    owner = makeOwner();
    await browserViewService.open(
      owner as never,
      parent as never,
      'preview',
      'https://example.test/page'
    );
  });

  afterEach(() => {
    owner.emit('destroyed');
    Reflect.deleteProperty(document, 'elementFromPoint');
    document.body.replaceChildren();
    harness.handlers.clear();
  });

  it('clears the canonical requested origin or derives it from the owned preview', async () => {
    await expect(browserViewService.clearSiteData(owner as never, 'preview')).resolves.toEqual({
      ok: true,
      origin: 'https://example.test',
    });
    await expect(
      browserViewService.clearSiteData(owner as never, undefined, 'http://other.test:8080/path?q=1')
    ).resolves.toEqual({ ok: true, origin: 'http://other.test:8080' });

    expect(harness.previewSession.clearStorageData.mock.calls).toEqual([
      [{ origin: 'https://example.test' }],
      [{ origin: 'http://other.test:8080' }],
    ]);
    expect(harness.defaultSession.clearStorageData).not.toHaveBeenCalled();
  });

  it.each(['file:///private/file', 'blob:https://example.test/id', 'about:blank', 'invalid', ''])(
    'rejects %j without clearing either session',
    async (origin) => {
      await expect(
        browserViewService.clearSiteData(owner as never, 'preview', origin)
      ).resolves.toMatchObject({
        ok: false,
        error: expect.any(String),
      });
      expect(harness.previewSession.clearStorageData).not.toHaveBeenCalled();
      expect(harness.defaultSession.clearStorageData).not.toHaveBeenCalled();
    }
  );

  it('requires an explicit scope when the owner has multiple views', async () => {
    await browserViewService.open(owner as never, parent as never, 'second', 'https://second.test');
    await expect(browserViewService.clearSiteData(owner as never)).resolves.toMatchObject({
      ok: false,
    });
    expect(harness.previewSession.clearStorageData).not.toHaveBeenCalled();

    harness.previewSession.clearStorageData.mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(browserViewService.clearSiteData(owner as never, 'second')).resolves.toEqual({
      ok: false,
      error: 'Storage unavailable',
    });
    expect(harness.previewSession.clearStorageData).toHaveBeenCalledExactlyOnceWith({
      origin: 'https://second.test',
    });
    expect(harness.defaultSession.clearStorageData).not.toHaveBeenCalled();
  });

  it('routes preload IPC through request validation and sender ownership', async () => {
    registerBrowserViewIpc();
    const apiFor = (sender: ReturnType<typeof makeOwner>) =>
      createBrowserViewApi({
        invoke: async (channel: string, input: unknown) =>
          harness.handlers.get(channel)!({ sender }, input),
      } as never);

    await expect(apiFor(makeOwner()).clearSiteData({ scopeId: 'preview' })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      apiFor(owner).clearSiteData({ scopeId: 'preview', origin: 42 } as never)
    ).resolves.toMatchObject({ ok: false });
    expect(harness.previewSession.clearStorageData).not.toHaveBeenCalled();
    await expect(apiFor(owner).clearSiteData({ scopeId: 'preview' })).resolves.toEqual({
      ok: true,
      origin: 'https://example.test',
    });
    expect(harness.previewSession.clearStorageData).toHaveBeenCalledExactlyOnceWith({
      origin: 'https://example.test',
    });
    expect(harness.defaultSession.clearStorageData).not.toHaveBeenCalled();
  });

  it('keeps the existing hit fields and returns bounded HTML, image source, and bounds', async () => {
    document.body.innerHTML = `<div id="tile" style="background-image: url('https://assets.test/tile.png')">
      <template><script>nestedScript()</script></template><script>removeScript()</script><span>${'a'.repeat(9000)}</span>
    </div>`;
    const tile = document.querySelector('#tile')!;
    const lookup = pointAt(tile);
    vi.spyOn(tile, 'getBoundingClientRect').mockReturnValue(new DOMRect(-2.25, 10.5, 80, 60));

    const hit = await browserViewService.hitTest(owner as never, 'preview', { x: 12, y: 20 });
    expect(lookup).toHaveBeenCalledWith(12, 20);
    expect(hit).toMatchObject({
      tagName: 'div',
      selector: 'div#tile',
      text: expect.any(String),
      imageSrc: 'https://assets.test/tile.png',
      bounds: { x: -2.25, y: 10.5, width: 80, height: 60 },
    });
    expect(hit?.outerHTML).toHaveLength(8000);
    expect(hit?.outerHTML).toContain('<template></template>');
    expect(hit?.outerHTML).not.toMatch(/<\/?script\b|removeScript\(|nestedScript\(/i);
    expect(tile.querySelector('script')).not.toBeNull();
  });

  it('prefers the current image source and serializes an SVG when its child is hit', async () => {
    document.body.innerHTML =
      '<img src="https://assets.test/original.png"><svg><script>removeScript()</script><path d="M0 0"/></svg>';
    const image = document.querySelector('img')!;
    pointAt(image);
    vi.spyOn(image, 'currentSrc', 'get').mockReturnValue('https://assets.test/current.png');
    await expect(
      browserViewService.hitTest(owner as never, 'preview', { x: 1, y: 2 })
    ).resolves.toMatchObject({
      tagName: 'img',
      imageSrc: 'https://assets.test/current.png',
    });

    pointAt(document.querySelector('path')!);
    const hit = await browserViewService.hitTest(owner as never, 'preview', { x: 1, y: 2 });
    expect(hit?.imageSrc).toMatch(/^data:image\/svg\+xml,/);
    const svg = decodeURIComponent(hit!.imageSrc!.split(',')[1]);
    expect(svg).toContain('<path d="M0 0"');
    expect(svg).not.toContain('<script');
  });
});
