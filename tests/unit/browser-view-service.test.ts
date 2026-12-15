import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  const createdViews: FakeView[] = [];
  const session = { on: vi.fn() };
  let nextWebContentsId = 10000;
  let nextLoadError: Error | null = null;
  const hostZoom = new Map<string, number>();
  const deferredLoads: Array<{
    promise: Promise<void>;
    resolve(): void;
    reject(error: Error): void;
  }> = [];

  class FakeContents {
    id = nextWebContentsId++;
    session = session;
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    private destroyed = false;
    private loading = false;
    private history: string[] = [];
    private historyIndex = -1;
    private zoomFactor = 1;
    private zoomMode = 'default';
    currentUrl = '';
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit('destroyed');
    });
    isDestroyed = vi.fn(() => this.destroyed);
    isLoading = vi.fn(() => this.loading);
    isLoadingMainFrame = vi.fn(() => this.loading);
    private audioMuted = false;
    setAudioMuted = vi.fn((muted: boolean) => {
      this.audioMuted = muted;
    });
    isAudioMuted = vi.fn(() => this.audioMuted);
    setZoomMode = vi.fn((mode: string) => {
      this.zoomMode = mode;
    });
    setZoomFactor = vi.fn((factor: number) => {
      this.zoomFactor = factor;
      if (this.zoomMode === 'default') hostZoom.set(this.currentUrl, factor);
    });
    getZoomFactor = vi.fn(() =>
      this.zoomMode === 'default'
        ? (hostZoom.get(this.currentUrl) ?? this.zoomFactor)
        : this.zoomFactor
    );
    capturePage = vi.fn(async (_clip?: object) => ({
      toDataURL: () => 'data:image/png;base64,scoped',
    }));
    navigationHistory = {
      canGoBack: () => this.historyIndex > 0,
      canGoForward: () => this.historyIndex < this.history.length - 1,
      clear: vi.fn(() => {
        this.history = [this.currentUrl];
        this.historyIndex = 0;
      }),
      goBack: vi.fn(() => this.moveHistory(-1)),
      goForward: vi.fn(() => this.moveHistory(1)),
    };
    private moveHistory(offset: number) {
      this.historyIndex += offset;
      this.currentUrl = this.history[this.historyIndex];
      this.emit('did-navigate-in-page', this.currentUrl, true);
    }
    reload = vi.fn(() => {
      this.loading = true;
      this.emit('did-start-loading');
    });
    finishReload() {
      this.loading = false;
      this.emit('did-stop-loading');
    }
    executeJavaScript = vi.fn(async () => ({ url: this.currentUrl, title: '', text: '' }));
    executeJavaScriptInIsolatedWorld = vi.fn(async () => ({ title: '', text: '' }));
    getURL = vi.fn(() => this.currentUrl);
    loadURL = vi.fn(async (url: string) => {
      const failure = nextLoadError;
      nextLoadError = null;
      hostZoom.clear();
      if (failure) throw failure;
      const deferred = deferredLoads.shift();
      this.loading = true;
      this.emit('did-start-loading');
      if (deferred) await deferred.promise;
      this.currentUrl = url;
      this.history.splice(this.historyIndex + 1);
      this.history.push(url);
      this.historyIndex = this.history.length - 1;
      this.zoomFactor = 1; // Chromium can restore host zoom on navigation.
      this.emit('did-navigate', url);
      this.loading = false;
      this.emit('did-stop-loading');
    });
    on(name: string, listener: (...args: unknown[]) => void) {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
      return this;
    }
    off(name: string, listener: (...args: unknown[]) => void) {
      this.listeners.set(
        name,
        (this.listeners.get(name) ?? []).filter((item) => item !== listener)
      );
      return this;
    }
    emitDetails(name: string, details: object) {
      for (const listener of this.listeners.get(name) ?? []) listener(details);
    }
    emit(name: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(name) ?? []) listener({}, ...args);
    }
  }

  class FakeView {
    webContents = new FakeContents();
    setBounds = vi.fn();
    private visible = false;
    setVisible = vi.fn((visible: boolean) => {
      this.visible = visible;
    });
    getVisible = vi.fn(() => this.visible);
    constructor() {
      createdViews.push(this);
    }
  }

  return {
    createdViews,
    attachGuards: vi.fn(),
    FakeView,
    failNextLoad(error: Error) {
      nextLoadError = error;
    },
    resetLoadFailure() {
      nextLoadError = null;
      deferredLoads.splice(0);
    },
    deferNextLoad() {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((next, fail) => {
        resolve = next;
        reject = fail;
      });
      const value = { promise, resolve, reject };
      deferredLoads.push(value);
      return value;
    },
  };
});

vi.mock('electron', () => {
  // service.ts 用 `import electron from 'electron'` 取 default（WebContentsView
  // 命名导入触发 ESM 链接期 SIGTRAP 的绕过），mock 需提供同名 default 出口。
  const electronMock = {
    app: { whenReady: () => Promise.resolve() },
    WebContentsView: harness.FakeView,
  };
  electronMock.default = electronMock;
  return electronMock;
});

vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: harness.attachGuards,
}));

function owner(id: number) {
  let destroyed = false;
  const onceListeners = new Map<string, () => void>();
  const onListeners = new Map<string, Array<() => void>>();
  return {
    id,
    getZoomFactor: vi.fn(() => 1),
    isDestroyed: () => destroyed,
    once: vi.fn((name: string, listener: () => void) => {
      onceListeners.set(name, listener);
    }),
    on: vi.fn((name: string, listener: () => void) => {
      const list = onListeners.get(name) ?? [];
      list.push(listener);
      onListeners.set(name, list);
    }),
    send: vi.fn(),
    /** 模拟宿主整页 reload 的主框架提交（View→Reload / 跨页） */
    simulateDidNavigate() {
      for (const listener of onListeners.get('did-navigate') ?? []) listener();
    },
    simulateProcessGone() {
      for (const listener of onListeners.get('render-process-gone') ?? []) listener();
    },
    destroy() {
      destroyed = true;
      onceListeners.get('destroyed')?.();
    },
  };
}

function parentWindow() {
  const children = new Set<unknown>();
  const resizeListeners: Array<() => void> = [];
  return {
    children,
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    isFocused: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    getContentBounds: vi.fn(() => ({ x: 0, y: 0, width: 1000, height: 700 })),
    on: vi.fn((name: string, listener: () => void) => {
      if (name === 'resize') resizeListeners.push(listener);
    }),
    off: vi.fn(),
    resize: () => resizeListeners.forEach((listener) => listener()),
    contentView: {
      get children() {
        return [...children];
      },
      addChildView: vi.fn((view: unknown) => children.add(view)),
      removeChildView: vi.fn((view: unknown) => children.delete(view)),
    },
  };
}

describe('Browser view service', () => {
  beforeEach(async () => {
    harness.resetLoadFailure();
    vi.clearAllMocks();
    const mod = await import('@electron/modules/browser-view/service');
    mod._setWarmPoolMax(0);
    mod._clearWarmPool();
    harness.createdViews.splice(0);
  });

  it('仅导入模块并等待 ready 微任务时不创建视图', async () => {
    // 重新求值模块，保留默认池容量，避免 beforeEach 的容量 0 掩盖启动预填。
    vi.resetModules();
    await import('@electron/modules/browser-view/service');
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.createdViews).toHaveLength(0);
  });

  it('首次 open 后异步补满池，第二次 open 复用池中视图', async () => {
    const { browserViewService, _setWarmPoolMax } =
      await import('@electron/modules/browser-view/service');
    _setWarmPoolMax(2);
    const renderer = owner(101);
    const parent = parentWindow();
    const first = browserViewService.open(
      renderer as never,
      parent as never,
      'first',
      'https://first.test'
    );
    expect(harness.createdViews).toHaveLength(1);
    await first;
    expect(harness.createdViews).toHaveLength(3);
    const pooled = harness.createdViews.slice(1);
    const second = browserViewService.open(
      renderer as never,
      parent as never,
      'second',
      'https://second.test'
    );
    expect(harness.createdViews).toHaveLength(3);
    expect(parent.contentView.addChildView).toHaveBeenLastCalledWith(pooled[1]);
    await second;
    expect(harness.createdViews).toHaveLength(4);
    _setWarmPoolMax(0);
    renderer.destroy();
  });

  it('mutes only the owner scoped view and restores audio on recycling', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const a = owner(901);
    const b = owner(902);
    await browserViewService.open(a as never, parentWindow() as never, 'tab', 'https://a.test');
    expect(browserViewService.setAudioMuted(b as never, 'tab', true)).toBe(false);
    expect(browserViewService.setAudioMuted(a as never, 'tab', true)).toBe(true);
    expect(browserViewService.getAudioMuted(a as never, 'tab')).toBe(true);
    browserViewService.close(a as never, 'tab');
    expect(browserViewService.getAudioMuted(a as never, 'tab')).toBeNull();
  });

  it('isolates identical scope ids across owners and multiple scopes for one owner', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const ownerA = owner(1);
    const ownerB = owner(2);
    const windowA = parentWindow();
    const windowB = parentWindow();

    await browserViewService.open(
      ownerA as never,
      windowA as never,
      'oria-core-preview:s1',
      'https://a.test'
    );
    browserViewService.open(
      ownerA as never,
      windowA as never,
      'oria-core-preview:s2',
      'https://b.test'
    );
    browserViewService.open(
      ownerB as never,
      windowB as never,
      'oria-core-preview:s1',
      'https://c.test'
    );

    expect(browserViewService.getUrl(ownerA as never, 'oria-core-preview:s1')).toBe(
      'https://a.test'
    );
    expect(browserViewService.getUrl(ownerA as never, 'oria-core-preview:s2')).toBe(
      'https://b.test'
    );
    expect(browserViewService.getUrl(ownerB as never, 'oria-core-preview:s1')).toBe(
      'https://c.test'
    );
    browserViewService.close(ownerA as never, 'oria-core-preview:s1');
    expect(browserViewService.getUrl(ownerA as never, 'oria-core-preview:s1')).toBeNull();
    expect(browserViewService.getUrl(ownerB as never, 'oria-core-preview:s1')).toBe(
      'https://c.test'
    );
  });

  it('attaches navigation guards, supports explicit hiding, and cleans up every owned view', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(11);
    const parent = parentWindow();

    browserViewService.open(renderer as never, parent as never, 'one', 'https://one.test');
    browserViewService.open(renderer as never, parent as never, 'two', 'https://two.test');
    const bounds = { x: 400, y: 80, width: 600, height: 500 };
    browserViewService.setBounds(renderer as never, 'one', bounds);
    browserViewService.setBounds(renderer as never, 'one', null);
    parent.resize();

    expect(harness.attachGuards).toHaveBeenCalledTimes(2);
    expect(harness.createdViews[0].setBounds).toHaveBeenLastCalledWith(bounds);
    expect(harness.createdViews[0].setVisible).toHaveBeenLastCalledWith(false);
    const hit = harness.createdViews[0].webContents.executeJavaScript;
    hit.mockResolvedValueOnce({ tagName: 'button', selector: '#snapshot-target', text: 'Target' });
    await expect(
      browserViewService.hitTest(renderer as never, 'one', { x: 10, y: 20 })
    ).resolves.toMatchObject({ selector: '#snapshot-target' });
    expect(harness.createdViews[0].setBounds).toHaveBeenLastCalledWith(bounds);
    browserViewService.setBounds(renderer as never, 'one', bounds);
    expect(harness.createdViews[0].setVisible).toHaveBeenLastCalledWith(true);

    renderer.destroy();
    expect(parent.children.size).toBe(0);
    expect(harness.createdViews[0].webContents.close).toHaveBeenCalledOnce();
    expect(harness.createdViews[1].webContents.close).toHaveBeenCalledOnce();
  });

  it.each([
    [0.9, { x: 271, y: 72, width: 648, height: 540 }],
    [1, { x: 301, y: 80, width: 699, height: 600 }],
    [1.1, { x: 331, y: 88, width: 669, height: 612 }],
    [1.25, { x: 376, y: 100, width: 624, height: 600 }],
  ])('applies %s owner zoom and clamps to window-local content bounds', async (zoom, expected) => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(3110 + Math.round(zoom * 100));
    const parent = parentWindow();
    renderer.getZoomFactor.mockReturnValue(zoom);
    parent.getContentBounds.mockReturnValue({ x: 114, y: 87, width: 1000, height: 700 });
    await browserViewService.open(renderer as never, parent as never, 'one', 'https://one.test');
    const view = harness.createdViews[0];
    browserViewService.setBounds(renderer as never, 'one', {
      x: 300.625,
      y: 80,
      width: 720,
      height: 600,
    });
    expect(view.setBounds).toHaveBeenLastCalledWith(expected);
    parent.getContentBounds.mockReturnValue({ x: 114, y: 87, width: 670, height: 600 });
    parent.resize();
    expect(view.setBounds).toHaveBeenLastCalledWith({
      x: expected.x,
      y: expected.y,
      width: 670 - expected.x,
      height: 600 - expected.y,
    });
    renderer.destroy();
  });

  it('hides a native viewport entirely outside the window and reveals it when it fits again', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(312);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'one', 'https://one.test');
    const view = harness.createdViews[0];
    browserViewService.setBounds(renderer as never, 'one', {
      x: 800,
      y: 0,
      width: 100,
      height: 100,
    });
    parent.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 600, height: 700 });
    parent.resize();
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    parent.getContentBounds.mockReturnValue({ x: 0, y: 0, width: 1000, height: 700 });
    parent.resize();
    expect(view.setVisible).toHaveBeenLastCalledWith(true);
    renderer.destroy();
  });

  it('sweeps every owned view when the host renderer commits a full navigation（reload 幽灵清扫，2026-08-27 真机勘误）', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(31);
    const parent = parentWindow();

    await browserViewService.open(renderer as never, parent as never, 'ghost-a', 'https://a.test');
    browserViewService.open(renderer as never, parent as never, 'ghost-b', 'https://b.test');
    expect(browserViewService.getUrl(renderer as never, 'ghost-a')).toBe('https://a.test');

    // View→Reload：宿主主框架提交，React 卸载的 close IPC 缺席 —— 主进程就地清扫
    renderer.simulateDidNavigate();

    expect(browserViewService.getUrl(renderer as never, 'ghost-a')).toBeNull();
    expect(browserViewService.getUrl(renderer as never, 'ghost-b')).toBeNull();
    expect(parent.children.size).toBe(0);
    expect(harness.createdViews[0].webContents.close).toHaveBeenCalledOnce();
    expect(harness.createdViews[1].webContents.close).toHaveBeenCalledOnce();

    // 清扫可重入：重载后重新 open 必须能重建同一 scopeId
    await browserViewService.open(renderer as never, parent as never, 'ghost-a', 'https://a2.test');
    expect(browserViewService.getUrl(renderer as never, 'ghost-a')).toBe('https://a2.test');
  });

  it('sweeps on render-process-gone（崩溃兜底同域）', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(41);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'crash-a', 'https://a.test');

    renderer.simulateProcessGone();

    expect(browserViewService.getUrl(renderer as never, 'crash-a')).toBeNull();
  });

  it('keeps ordinary browsing interactive and reports unavailable mouse passthrough', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(51);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'scope', 'https://a.test');
    expect(browserViewService.setInteractive(renderer as never, 'scope', false)).toBe(false);
    expect(browserViewService.setInteractive(renderer as never, 'scope', true)).toBe(true);
    // 未登记的 scope 拒绝
    expect(browserViewService.setInteractive(renderer as never, 'other', false)).toBe(false);
  });

  it('opens normally without unsupported native mouse passthrough and reports unsupported annotation', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(52);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'scope',
      'https://a.test'
    );
    const contents = harness.createdViews[0].webContents;
    expect(contents).not.toHaveProperty('setIgnoreMouseEvents');
    expect(browserViewService.setInteractive(renderer as never, 'scope', true)).toBe(true);
    expect(browserViewService.setInteractive(renderer as never, 'scope', false)).toBe(false);
    renderer.destroy();
  });

  it('hit-tests the real clicked element for annotation evidence（2026-08-27 勘误 #4）', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(61);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'scope', 'https://a.test');
    const view = harness.createdViews[0];

    view.webContents.executeJavaScript.mockResolvedValueOnce({
      tagName: 'button',
      selector: 'main > button:nth-of-type(2)',
      text: '开始运行',
    });
    await expect(
      browserViewService.hitTest(renderer as never, 'scope', { x: 120, y: 64 })
    ).resolves.toEqual({
      tagName: 'button',
      selector: 'main > button:nth-of-type(2)',
      text: '开始运行',
    });

    // 视图未登记 / 页面探测失败 → null
    await expect(
      browserViewService.hitTest(renderer as never, 'missing', { x: 1, y: 1 })
    ).resolves.toBeNull();
    view.webContents.executeJavaScript.mockRejectedValueOnce(new Error('gone'));
    await expect(
      browserViewService.hitTest(renderer as never, 'scope', { x: 1, y: 1 })
    ).resolves.toBeNull();
  });

  it('pages readable visible text at 24,000 characters and preserves page identity', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(21);
    const parent = parentWindow();
    const longText = 'x'.repeat(40_000);
    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://read.test'
    );
    browserViewService.setBounds(renderer as never, 'oria-core-preview:s1', {
      x: 0,
      y: 0,
      width: 500,
      height: 300,
    });
    const contents = harness.createdViews[0].webContents;
    contents.currentUrl = 'https://redirect.test/final';
    contents.executeJavaScriptInIsolatedWorld.mockResolvedValue({
      title: 'Readable page',
      text: longText,
    });

    const value = await browserViewService.read(renderer as never, 'oria-core-preview:s1', {
      start: 10,
      count: 99_999,
    });

    expect(value).toMatchObject({
      kind: 'url',
      requested_url: 'https://read.test',
      current_url: 'https://redirect.test/final',
      url: 'https://redirect.test/final',
      title: 'Readable page',
      start: 10,
      end: 24_010,
      total_chars: longText.length,
    });
    expect(value?.text).toHaveLength(24_000);
    expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(1002, [
      { code: expect.stringContaining('document.createTreeWalker') },
    ]);
    expect(contents.executeJavaScript).not.toHaveBeenCalled();
  });

  async function readFixture(url = 'https://dev.test/') {
    const { browserViewService: service } = await import('@electron/modules/browser-view/service');
    const renderer = owner(480) as never;
    const parent = parentWindow();
    await service.open(renderer, parent as never, 'fixture', url);
    const view = harness.createdViews.at(-1)!;
    const bounds = { x: 0, y: 0, width: 480, height: 320 };
    service.setBounds(renderer, 'fixture', bounds);
    return {
      parent,
      view,
      contents: view.webContents,
      hide: () => service.setBounds(renderer, 'fixture', null),
      show: () => service.setBounds(renderer, 'fixture', bounds),
      close: () => service.close(renderer, 'fixture'),
      read: () => service.read(renderer, 'fixture'),
      copy: () => service.read(renderer, 'fixture', { manualCopy: true }),
    };
  }

  const denied = 'Preview unavailable for automatic reading. Share selected text manually.';
  it.each([
    'https://mail.google.com/mail/u/0/',
    'https://github.com./inbox',
    'https://accounts.example.test/',
    'https://dev.test/#/sign-in',
    'https://dev.test/%6cogin',
    'https://dev.test/return?%63ode=private-marker',
    'https://dev.test/#access_token=private-marker',
    'https://dev.test/oauth2/callback',
    'https://dev.test/checkout',
    'https://www.paypal.com/order',
    'https://challenges.cloudflare.com/',
  ])(
    'guards requested URLs and redirected destinations at %s, but permits user copy',
    async (url) => {
      const f = await readFixture(url);
      try {
        f.contents.currentUrl = 'https://public.test/';
        await expect(f.read()).rejects.toThrow(denied);
        expect(f.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
        await expect(f.copy()).resolves.toMatchObject({ requested_url: url });
      } finally {
        f.close();
      }
      const other = await readFixture();
      try {
        other.contents.currentUrl = url;
        await expect(other.read()).rejects.toThrow(denied);
        expect(other.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
      } finally {
        other.close();
      }
    }
  );

  it.each(['redirect', 'same-document'])(
    'keeps protection when a %s erases a private URL',
    async (kind) => {
      const f = await readFixture();
      const url = 'https://dev.test/?code=private-marker';
      if (kind === 'redirect')
        f.contents.emitDetails('did-redirect-navigation', { isMainFrame: true, url });
      else f.contents.emit('did-navigate-in-page', url, true);
      f.contents.emit('did-navigate-in-page', f.contents.currentUrl, true);
      await expect(f.read()).rejects.toThrow(denied);
      f.close();
    }
  );

  it.each([
    'close',
    'hide and restore',
    'detach',
    'blur',
    'minimize',
    'navigate',
    'same URL reload',
    'in-page navigation',
    'script error',
  ])('drops an in-flight read on %s without page details', async (change) => {
    const f = await readFixture();
    f.contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      if (change === 'close') f.close();
      if (change === 'hide and restore') {
        f.hide();
        f.show();
      }
      if (change === 'detach') f.parent.children.delete(f.view);
      if (change === 'blur') f.parent.isFocused.mockReturnValue(false);
      if (change === 'minimize') f.parent.isMinimized.mockReturnValue(true);
      if (change === 'navigate') f.contents.currentUrl = 'https://other.test/';
      if (change === 'same URL reload')
        f.contents.emit('did-start-navigation', f.contents.currentUrl, false, true);
      if (change === 'in-page navigation')
        f.contents.emit('did-navigate-in-page', f.contents.currentUrl, true);
      if (change === 'script error') throw new Error('private-marker');
      return { title: 'private-marker', text: 'private-marker' };
    });
    await expect(f.read()).rejects.toEqual(new Error(denied));
    f.close();
  });

  it('keeps the same scoped URL instance and its page state across a preview reopen', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(31);
    const parent = parentWindow();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://same.test/'
    );
    const original = harness.createdViews[0];
    browserViewService.setBounds(renderer as never, 'oria-core-preview:s1', null);
    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://same.test/'
    );

    expect(harness.createdViews).toEqual([original]);
    expect(original.webContents.close).not.toHaveBeenCalled();
    expect(original.webContents.loadURL).toHaveBeenCalledOnce();
    expect(harness.attachGuards).toHaveBeenCalledOnce();
  });

  it('reuses the scoped view and navigates it when the selected URL changes', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(32);
    const parent = parentWindow();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://one.test/'
    );
    const original = harness.createdViews[0];
    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://two.test/'
    );

    expect(harness.createdViews).toEqual([original]);
    expect(original.webContents.close).not.toHaveBeenCalled();
    expect(original.webContents.loadURL.mock.calls).toEqual([
      ['https://one.test/'],
      ['https://two.test/'],
    ]);
  });

  it('shares one pending promise for duplicate StrictMode opens', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(321);
    const parent = parentWindow();
    const load = harness.deferNextLoad();

    const first = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://same.test/'
    );
    const duplicate = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://same.test/'
    );

    expect(duplicate).toBe(first);
    expect(harness.createdViews[0].webContents.loadURL).toHaveBeenCalledOnce();
    load.resolve();
    await expect(first).resolves.toBeUndefined();
  });

  it('loads different requested URLs strictly in invocation order', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(322);
    const parent = parentWindow();
    const firstLoad = harness.deferNextLoad();

    const first = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://a.test/'
    );
    const second = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://b.test/'
    );

    expect(harness.createdViews[0].webContents.loadURL.mock.calls).toEqual([['https://a.test/']]);
    firstLoad.resolve();
    await first;
    await second;
    expect(harness.createdViews[0].webContents.loadURL.mock.calls).toEqual([
      ['https://a.test/'],
      ['https://b.test/'],
    ]);
  });

  it('queues A then B then A instead of merging a non-consecutive URL', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(3221);
    const parent = parentWindow();
    const firstLoad = harness.deferNextLoad();

    const firstA = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://a.test/'
    );
    const middleB = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://b.test/'
    );
    const finalA = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://a.test/'
    );

    expect(finalA).not.toBe(firstA);
    firstLoad.resolve();
    await Promise.all([firstA, middleB, finalA]);
    expect(harness.createdViews[0].webContents.loadURL.mock.calls).toEqual([
      ['https://a.test/'],
      ['https://b.test/'],
      ['https://a.test/'],
    ]);
    browserViewService.setBounds(renderer as never, 'oria-core-preview:s1', {
      x: 0,
      y: 0,
      width: 500,
      height: 300,
    });
    await expect(
      browserViewService.read(renderer as never, 'oria-core-preview:s1')
    ).resolves.toMatchObject({
      requested_url: 'https://a.test/',
      current_url: 'https://a.test/',
    });
  });

  it('continues the record queue after a failed load', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(323);
    const parent = parentWindow();
    const firstLoad = harness.deferNextLoad();

    const first = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://a.test/'
    );
    const second = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://b.test/'
    );
    firstLoad.reject(new Error('A failed'));

    await expect(first).rejects.toThrow('A failed');
    await expect(second).resolves.toBeUndefined();
    expect(browserViewService.getUrl(renderer as never, 'oria-core-preview:s1')).toBe(
      'https://b.test/'
    );
  });

  it('never lets an old rejected record delete a reopened record', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(324);
    const parent = parentWindow();
    const oldLoad = harness.deferNextLoad();

    const oldOpen = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://old.test/'
    );
    browserViewService.close(renderer as never, 'oria-core-preview:s1');
    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://new.test/'
    );
    oldLoad.reject(new Error('old rejected'));

    await expect(oldOpen).rejects.toThrow('old rejected');
    expect(browserViewService.getUrl(renderer as never, 'oria-core-preview:s1')).toBe(
      'https://new.test/'
    );
    expect(harness.createdViews[1].webContents.close).not.toHaveBeenCalled();
  });

  it('creates every native view hidden until the renderer reports real bounds', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(33);
    const parent = parentWindow();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://hidden.test/'
    );

    expect(harness.createdViews[0].setBounds).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
    expect(harness.createdViews[0].setVisible).toHaveBeenLastCalledWith(false);
    expect(harness.createdViews[0].setBounds).not.toHaveBeenCalledWith({
      x: 600,
      y: 36,
      width: 400,
      height: 664,
    });
  });

  it('forwards console messages to the owner scoped to the view', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(41);
    const parent = parentWindow();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://console.test/'
    );

    harness.createdViews[0].webContents.emit('console-message', 2, 'boom happened', 42, 'app.js');

    expect(renderer.send).toHaveBeenCalledWith('browser-view:console-message', {
      scopeId: 'oria-core-preview:s1',
      level: 2,
      message: 'boom happened',
      line: 42,
      sourceId: 'app.js',
    });
  });

  it('uses the current console event shape and never captures a hidden owner', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(410);
    const parent = Object.assign(parentWindow(), { isVisible: () => false });
    await browserViewService.open(renderer as never, parent as never, 'hidden', 'https://one.test');
    const contents = harness.createdViews[0].webContents;
    contents.emitDetails('console-message', {
      level: 'warning',
      message: 'example',
      lineNumber: 7,
      sourceId: 'demo.js',
    });
    expect(renderer.send).toHaveBeenCalledWith('browser-view:console-message', {
      scopeId: 'hidden',
      level: 2,
      message: 'example',
      line: 7,
      sourceId: 'demo.js',
    });
    await expect(browserViewService.captureScreenshot(renderer as never, 'hidden')).rejects.toThrow(
      'Show the preview'
    );
    expect(contents.capturePage).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it('stops forwarding console messages after the owner is destroyed', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(42);
    const parent = parentWindow();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://console.test/'
    );
    renderer.send.mockClear();
    renderer.destroy();

    // The record is closed on destroy; a late emit on the torn-down contents
    // must not reach the destroyed owner.
    harness.createdViews[0].webContents.emit('console-message', 3, 'late', 1, 'late.js');
    expect(renderer.send).not.toHaveBeenCalled();
  });

  it('does not retain a failed initial load or suppress a retry after a reused load rejects', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(34);
    const parent = parentWindow();

    harness.failNextLoad(new Error('initial failed'));
    const initialOpen = browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://failed.test/'
    );
    await expect(initialOpen).rejects.toThrow('initial failed');
    expect(browserViewService.getUrl(renderer as never, 'oria-core-preview:s1')).toBeNull();

    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://one.test/'
    );
    const reused = harness.createdViews.at(-1)!;
    reused.webContents.loadURL.mockRejectedValueOnce(new Error('navigation failed'));
    await expect(
      browserViewService.open(
        renderer as never,
        parent as never,
        'oria-core-preview:s1',
        'https://two.test/'
      )
    ).rejects.toThrow('navigation failed');
    await browserViewService.open(
      renderer as never,
      parent as never,
      'oria-core-preview:s1',
      'https://two.test/'
    );

    expect(reused.webContents.loadURL.mock.calls.slice(-2)).toEqual([
      ['https://two.test/'],
      ['https://two.test/'],
    ]);
  });

  it('clamps finite scope zoom and reapplies it after navigation and reused opens', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(501);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'zoom', 'https://one.test');
    const contents = harness.createdViews[0].webContents;
    browserViewService.setZoom(renderer as never, 'zoom', 0.1);
    expect(contents.getZoomFactor()).toBe(0.5);
    browserViewService.setZoom(renderer as never, 'zoom', 5);
    expect(contents.getZoomFactor()).toBe(2);
    expect(browserViewService.setZoom(renderer as never, 'zoom', NaN)).toBe(false);
    expect(browserViewService.setZoom(renderer as never, 'zoom', Infinity)).toBe(false);
    browserViewService.setZoom(renderer as never, 'zoom', 0.85);
    await browserViewService.navigate(renderer as never, 'zoom', 'https://two.test');
    await browserViewService.open(renderer as never, parent as never, 'zoom', 'https://two.test');
    expect(contents.getZoomFactor()).toBe(0.85);
    expect(browserViewService.getZoom(owner(502) as never, 'zoom')).toBeNull();
    renderer.destroy();
  });

  it('resets pooled zoom and history and removes prior owner event listeners', async () => {
    const { browserViewService, _setWarmPoolMax, _clearWarmPool } =
      await import('@electron/modules/browser-view/service');
    const priorOwner = owner(503);
    const nextOwner = owner(504);
    await browserViewService.open(
      priorOwner as never,
      parentWindow() as never,
      'old',
      'https://old.test'
    );
    const contents = harness.createdViews[0].webContents;
    browserViewService.setZoom(priorOwner as never, 'old', 0.6);
    browserViewService.setInteractive(priorOwner as never, 'old', false);
    _setWarmPoolMax(1);
    browserViewService.close(priorOwner as never, 'old');
    await vi.waitFor(() => expect(contents.navigationHistory.clear).toHaveBeenCalled());
    priorOwner.send.mockClear();
    await browserViewService.open(
      nextOwner as never,
      parentWindow() as never,
      'new',
      'https://new.test'
    );
    expect(contents.getZoomFactor()).toBe(1);
    expect(browserViewService.getNavigationState(nextOwner as never, 'new')?.canGoBack).toBe(false);
    contents.emit('console-message', 3, 'new owner only', 1, 'new.js');
    expect(priorOwner.send).not.toHaveBeenCalled();
    expect(nextOwner.send).toHaveBeenCalledWith(
      'browser-view:console-message',
      expect.objectContaining({ scopeId: 'new' })
    );
    _setWarmPoolMax(0);
    nextOwner.destroy();
    _clearWarmPool();
  });

  it('keeps same-origin native views at independent zoom factors', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(510);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'first',
      'https://same.test'
    );
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'second',
      'https://same.test'
    );
    browserViewService.setZoom(renderer as never, 'first', 0.65);
    browserViewService.setZoom(renderer as never, 'second', 1.4);
    expect(harness.createdViews[0].webContents.getZoomFactor()).toBe(0.65);
    expect(harness.createdViews[1].webContents.getZoomFactor()).toBe(1.4);
    renderer.destroy();
  });

  it('captures only the requested native scope and rejects foreign or closed owners', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(511);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'capture',
      'https://one.test'
    );
    const contents = harness.createdViews[0].webContents;
    const clip = { x: 5, y: 10, width: 40, height: 50 };
    const image = await browserViewService.captureScreenshot(renderer as never, 'capture', clip);
    expect(image.toDataURL()).toBe('data:image/png;base64,scoped');
    expect(contents.capturePage).toHaveBeenCalledWith(clip);
    await expect(
      browserViewService.captureScreenshot(owner(512) as never, 'capture')
    ).rejects.toThrow('not found');
    let finish!: (image: any) => void;
    contents.capturePage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = browserViewService.captureScreenshot(renderer as never, 'capture');
    browserViewService.close(renderer as never, 'capture');
    finish({ toDataURL: () => 'late' });
    await expect(pending).rejects.toThrow('closed');
    renderer.destroy();
  });

  it('reads real scoped DOM and resource assets rather than representative placeholders', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(513);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'assets',
      'https://assets.test/page'
    );
    const contents = harness.createdViews[0].webContents;
    contents.executeJavaScript.mockImplementationOnce(async (source?: string) => {
      const pageDocument = document.implementation.createHTMLDocument('Asset page');
      pageDocument.body.innerHTML =
        '<script src="https://assets.test/app.js"></script><link rel="stylesheet" href="https://assets.test/app.css"><img src="https://assets.test/hero.png" alt="Hero">';
      const evaluate = new Function('document', 'location', 'performance', `return ${source}`);
      return evaluate(
        pageDocument,
        { href: 'https://assets.test/page' },
        {
          getEntriesByType: () => [
            { initiatorType: 'script', name: 'https://assets.test/app.js' },
            { initiatorType: 'css', name: 'https://assets.test/face.woff2' },
            { initiatorType: 'fetch', name: 'https://assets.test/api/data' },
          ],
        }
      );
    });
    await expect(browserViewService.listPageAssets(renderer as never, 'assets')).resolves.toEqual({
      url: 'https://assets.test/page',
      title: 'Asset page',
      assets: [
        { type: 'document', url: 'https://assets.test/page', label: 'Asset page' },
        { type: 'script', url: 'https://assets.test/app.js' },
        { type: 'style', url: 'https://assets.test/app.css' },
        { type: 'image', url: 'https://assets.test/hero.png', label: 'Hero' },
        { type: 'font', url: 'https://assets.test/face.woff2' },
        { type: 'other', url: 'https://assets.test/api/data' },
      ],
    });
    await expect(browserViewService.listPageAssets(owner(514) as never, 'assets')).rejects.toThrow(
      'not found'
    );
    renderer.destroy();
  });

  it('uses native history for back and forward and never grants another owner access', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(505);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'history',
      'https://one.test'
    );
    await browserViewService.navigate(renderer as never, 'history', 'https://two.test');
    expect(browserViewService.getNavigationState(renderer as never, 'history')).toEqual({
      url: 'https://two.test',
      canGoBack: true,
      canGoForward: false,
      isLoading: false,
    });
    await browserViewService.goBack(renderer as never, 'history');
    expect(browserViewService.getNavigationState(renderer as never, 'history')).toEqual({
      url: 'https://one.test',
      canGoBack: false,
      canGoForward: true,
      isLoading: false,
    });
    await browserViewService.goForward(renderer as never, 'history');
    expect(browserViewService.getUrl(renderer as never, 'history')).toBe('https://two.test');
    const contents = harness.createdViews[0].webContents;
    expect(contents.loadURL).toHaveBeenCalledTimes(2);
    expect(browserViewService.getNavigationState(owner(506) as never, 'history')).toBeNull();
    await expect(browserViewService.goBack(owner(506) as never, 'history')).rejects.toThrow(
      'not found'
    );
    renderer.destroy();
  });

  it('awaits native reload before queued navigation and publishes loading transitions', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(507);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'reload',
      'https://one.test'
    );
    renderer.send.mockClear();
    const reload = browserViewService.reload(renderer as never, 'reload');
    const navigate = browserViewService.navigate(renderer as never, 'reload', 'https://two.test');
    const contents = harness.createdViews[0].webContents;
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    expect(browserViewService.getNavigationState(renderer as never, 'reload')?.isLoading).toBe(
      true
    );
    expect(renderer.send).toHaveBeenCalledWith('browser-view:navigation-state-changed', {
      scopeId: 'reload',
      url: 'https://one.test',
      canGoBack: false,
      canGoForward: false,
      isLoading: true,
    });
    contents.finishReload();
    await Promise.all([reload, navigate]);
    expect(browserViewService.getUrl(renderer as never, 'reload')).toBe('https://two.test');
    expect(renderer.send).toHaveBeenCalledWith(
      'browser-view:navigation-state-changed',
      expect.objectContaining({ isLoading: false })
    );
    renderer.destroy();
  });

  it('surfaces native reload and navigate failures without uncaught rejections', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(508);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'errors',
      'https://one.test'
    );
    const reload = browserViewService.reload(renderer as never, 'errors');
    harness.createdViews[0].webContents.emit(
      'did-fail-load',
      -105,
      'NAME_NOT_RESOLVED',
      'https://one.test',
      true
    );
    await expect(reload).rejects.toThrow('NAME_NOT_RESOLVED');
    harness.failNextLoad(new Error('navigation failed'));
    await expect(
      browserViewService.navigate(renderer as never, 'errors', 'https://two.test')
    ).rejects.toThrow('navigation failed');
    renderer.destroy();
  });

  it('rejects late load and reload completion after close and never recycles busy contents', async () => {
    const { browserViewService, _setWarmPoolMax } =
      await import('@electron/modules/browser-view/service');
    const renderer = owner(509);
    const load = harness.deferNextLoad();
    const opening = browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'late',
      'https://old.test'
    );
    const oldContents = harness.createdViews[0].webContents;
    _setWarmPoolMax(1);
    browserViewService.close(renderer as never, 'late');
    expect(oldContents.close).toHaveBeenCalledOnce();
    load.resolve();
    await expect(opening).rejects.toThrow('closed');
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'late',
      'https://new.test'
    );
    const reloading = browserViewService.reload(renderer as never, 'late');
    browserViewService.close(renderer as never, 'late');
    await expect(reloading).rejects.toThrow('closed');
    expect(browserViewService.getUrl(renderer as never, 'late')).toBeNull();
    _setWarmPoolMax(0);
    renderer.destroy();
  });

  it('detaches a destroyed native view and rejects any pending navigation immediately', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(515);
    const parent = parentWindow();
    await browserViewService.open(renderer as never, parent as never, 'gone', 'https://one.test');
    const reload = browserViewService.reload(renderer as never, 'gone');
    harness.createdViews[0].webContents.close();
    await expect(reload).rejects.toThrow('closed');
    expect(parent.children.size).toBe(0);
    expect(browserViewService.getUrl(renderer as never, 'gone')).toBeNull();
    renderer.destroy();
  });

  it('never returns assets from a record closed while its DOM read is pending', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(516);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'late-assets',
      'https://one.test'
    );
    let finish!: (page: any) => void;
    harness.createdViews[0].webContents.executeJavaScript.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = browserViewService.listPageAssets(renderer as never, 'late-assets');
    browserViewService.close(renderer as never, 'late-assets');
    finish({ url: 'https://one.test', assets: [] });
    await expect(pending).rejects.toThrow('closed');
    renderer.destroy();
  });

  it('rejects a screenshot if the native page navigated while capture was pending', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(517);
    await browserViewService.open(
      renderer as never,
      parentWindow() as never,
      'moving',
      'https://one.test'
    );
    let finish!: (image: any) => void;
    harness.createdViews[0].webContents.capturePage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = browserViewService.captureScreenshot(renderer as never, 'moving');
    await browserViewService.navigate(renderer as never, 'moving', 'https://two.test');
    finish({ toDataURL: () => 'old screenshot' });
    await expect(pending).rejects.toThrow('changed');
    renderer.destroy();
  });

  it('reuses the live URL on remount after native link navigation without adding history', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner(518);
    const parent = parentWindow();
    await browserViewService.open(
      renderer as never,
      parent as never,
      'stable',
      'https://one.test/'
    );
    const contents = harness.createdViews[0].webContents;
    // Native link navigation is external to the service requested-URL queue.
    await contents.loadURL('https://two.test/');
    browserViewService.setZoom(renderer as never, 'stable', 0.85);
    const priorLoads = contents.loadURL.mock.calls.length;
    await browserViewService.open(
      renderer as never,
      parent as never,
      'stable',
      'https://two.test/'
    );
    expect(contents.loadURL).toHaveBeenCalledTimes(priorLoads);
    expect(browserViewService.getZoom(renderer as never, 'stable')).toBe(0.85);
    await browserViewService.goBack(renderer as never, 'stable');
    expect(browserViewService.getUrl(renderer as never, 'stable')).toBe('https://one.test/');
    renderer.destroy();
  });
});
