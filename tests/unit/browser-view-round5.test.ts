import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const harness = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  const session = new EventEmitter();
  const created: FakeView[] = [];
  const containers: FakeContainer[] = [];
  let nextId = 2000;
  class FakeContents extends EventEmitter {
    id = nextId++;
    session = session;
    url = '';
    title = '';
    loading = false;
    destroyed = false;
    isDestroyed = () => this.destroyed;
    isLoading = () => this.loading;
    getURL = () => this.url;
    getTitle = () => this.title;
    navigationHistory = { clear: vi.fn(), canGoBack: () => false, canGoForward: () => false };
    setZoomMode = vi.fn();
    setZoomFactor = vi.fn();
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit('destroyed');
    });
    loadURL = vi.fn(async (url: string) => {
      this.loading = true;
      this.emit('did-start-loading');
      this.url = url;
      this.title = '';
      this.emit('did-navigate', {}, url);
      this.loading = false;
      this.emit('did-stop-loading');
    });
    stop = vi.fn(() => {
      this.loading = false;
      this.emit('did-stop-loading');
    });
    openDevTools = vi.fn();
    findInPage = vi.fn(() => 42);
    stopFindInPage = vi.fn();
  }
  class FakeContainer {
    setBounds = vi.fn();
    setVisible = vi.fn();
    addChildView = vi.fn();
    removeChildView = vi.fn();
    constructor() {
      containers.push(this);
    }
  }
  class FakeView {
    webContents = new FakeContents();
    setBounds = vi.fn();
    setVisible = vi.fn();
    constructor() {
      created.push(this);
    }
  }
  return {
    session,
    created,
    containers,
    FakeContainer,
    FakeView,
    downloadsDir: '',
    shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() },
  };
});
vi.mock('electron', () => ({
  default: {
    WebContentsView: harness.FakeView,
    View: harness.FakeContainer,
    app: { getPath: () => harness.downloadsDir },
    shell: harness.shell,
  },
}));
vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));

class FakeDownload extends EventEmitter {
  filename: string;
  receivedBytes = 0;
  totalBytes = 1000;
  paused = false;
  state = 'progressing';
  getFilename = () => this.filename;
  getURL = () => 'https://example.test/file';
  getReceivedBytes = () => this.receivedBytes;
  getTotalBytes = () => this.totalBytes;
  getState = () => this.state;
  isPaused = () => this.paused;
  canResume = () => true;
  setSavePath = vi.fn();
  pause = vi.fn(() => {
    this.paused = true;
  });
  resume = vi.fn(() => {
    this.paused = false;
  });
  cancel = vi.fn(() => {
    this.state = 'cancelled';
    this.emit('done', {}, 'cancelled');
  });
  constructor(filename = 'report.pdf') {
    super();
    this.filename = filename;
  }
  update(bytes: number, state = 'progressing') {
    this.receivedBytes = bytes;
    this.state = state;
    this.emit('updated', {}, state);
  }
  done(state = 'completed') {
    this.state = state;
    this.emit('done', {}, state);
  }
}
function makeOwner(id = 1000) {
  const emitter = new EventEmitter();
  let destroyed = false;
  return Object.assign(emitter, {
    id,
    getZoomFactor: vi.fn(() => 1),
    isDestroyed: () => destroyed,
    send: vi.fn(),
    focus: vi.fn(),
    destroy() {
      destroyed = true;
      emitter.emit('destroyed');
    },
  });
}
function makeWindow() {
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1500, height: 1000 }),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });
}
const owners: Array<ReturnType<typeof makeOwner>> = [];
async function open(scope = 'scope', id = 1000) {
  const { browserViewService } = await import('@electron/modules/browser-view/service');
  const owner = makeOwner(id);
  owners.push(owner);
  await browserViewService.open(
    owner as never,
    makeWindow() as never,
    scope,
    'https://example.test/'
  );
  const contents = harness.created.at(-1)!.webContents;
  owner.send.mockClear();
  return { service: browserViewService, owner, contents };
}
function startDownload(contents: unknown, item = new FakeDownload()) {
  const event = { preventDefault: vi.fn() };
  harness.session.emit('will-download', event, item, contents);
  return { item, event };
}
function downloadUpdates(owner: ReturnType<typeof makeOwner>) {
  return owner.send.mock.calls
    .filter(([channel]) => channel === 'browser-view:download-updated')
    .map(([, value]) => value);
}

describe('Browser view Round 5 native controls and downloads', () => {
  beforeEach(async () => {
    const mod = await import('@electron/modules/browser-view/service');
    mod._setWarmPoolMax(0);
    mod._clearWarmPool();
    harness.created.splice(0);
    harness.containers.splice(0);
    harness.downloadsDir = mkdtempSync(path.join(tmpdir(), 'newcc-download-test-'));
    harness.shell.openPath.mockReset().mockResolvedValue('');
    harness.shell.showItemInFolder.mockClear();
  });
  afterEach(() => {
    owners.splice(0).forEach((owner) => owner.destroy());
    vi.useRealTimers();
    rmSync(harness.downloadsDir, { recursive: true, force: true });
  });

  it('publishes title, favicon and loading metadata only to the live owner', async () => {
    const { service, owner, contents } = await open();
    contents.title = 'Example document';
    contents.emit('page-title-updated', {}, 'Example document');
    contents.emit('page-favicon-updated', {}, ['https://example.test/icon.png']);
    contents.loading = true;
    contents.emit('did-start-loading');
    contents.loading = false;
    contents.emit('did-stop-loading');
    expect(owner.send).toHaveBeenCalledWith('browser-view:page-meta', {
      scopeId: 'scope',
      url: 'https://example.test/',
      title: 'Example document',
      faviconUrl: 'https://example.test/icon.png',
      isLoading: true,
    });
    expect(owner.send).toHaveBeenLastCalledWith(
      'browser-view:page-meta',
      expect.objectContaining({ isLoading: false })
    );
    expect(service.getNavigationState(owner as never, 'scope')).toMatchObject({
      title: 'Example document',
      faviconUrl: 'https://example.test/icon.png',
    });
    service.close(owner as never, 'scope');
    owner.send.mockClear();
    contents.emit('page-title-updated', {}, 'Old title');
    contents.emit('page-favicon-updated', {}, ['https://other.test/icon.png']);
    expect(owner.send).not.toHaveBeenCalled();
  });

  it('clears stale favicon metadata on a new main-frame navigation', async () => {
    const { service, owner, contents } = await open();
    contents.emit('page-favicon-updated', {}, ['https://example.test/icon.png']);
    await service.navigate(owner as never, 'scope', 'https://next.test/');
    expect(owner.send).toHaveBeenLastCalledWith('browser-view:page-meta', {
      scopeId: 'scope',
      url: 'https://next.test/',
      title: '',
      isLoading: false,
    });
  });

  it('stops, opens detached devtools and finds or clears only the requesting scope', async () => {
    const { service, owner, contents } = await open();
    service.stop(owner as never, 'scope');
    service.openDevTools(owner as never, 'scope');
    service.findInPage(owner as never, 'scope', 'Needle', {
      forward: false,
      findNext: true,
      matchCase: true,
    });
    service.findInPage(owner as never, 'scope', '');
    expect(contents.stop).toHaveBeenCalledOnce();
    expect(contents.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(contents.findInPage).toHaveBeenCalledWith('Needle', {
      forward: false,
      findNext: true,
      matchCase: true,
    });
    expect(contents.stopFindInPage).toHaveBeenCalledWith('clearSelection');
    const outsider = makeOwner(1001);
    expect(() => service.stop(outsider as never, 'scope')).toThrow('not found');
    expect(() => service.openDevTools(owner as never, 'other')).toThrow('not found');
    expect(() => service.findInPage(outsider as never, 'scope', 'secret')).toThrow('not found');
    expect(contents.stop).toHaveBeenCalledOnce();
  });

  it('attaches one download listener per shared Session and leaves unrelated downloads untouched', async () => {
    const { contents, owner } = await open();
    await open('second', 1002);
    expect(harness.session.listenerCount('will-download')).toBe(1);
    const unrelated = startDownload({ id: 999999 });
    expect(unrelated.item.setSavePath).not.toHaveBeenCalled();
    expect(unrelated.event.preventDefault).not.toHaveBeenCalled();
    startDownload(contents);
    expect(downloadUpdates(owner)).toEqual([
      expect.objectContaining({ scopeId: 'scope', state: 'progressing', paused: false }),
    ]);
  });

  it('reserves sanitized non-colliding paths within Downloads without overwriting files', async () => {
    const { contents, owner } = await open();
    writeFileSync(path.join(harness.downloadsDir, 'report.pdf'), 'keep me');
    const first = startDownload(contents, new FakeDownload('report.pdf')).item;
    const second = startDownload(contents, new FakeDownload('report.pdf')).item;
    const unsafe = startDownload(contents, new FakeDownload('..\\outside/<bad>:name?.pdf')).item;
    expect(first.setSavePath).toHaveBeenCalledWith(
      path.join(harness.downloadsDir, 'report (1).pdf')
    );
    expect(second.setSavePath).toHaveBeenCalledWith(
      path.join(harness.downloadsDir, 'report (2).pdf')
    );
    const unsafePath = unsafe.setSavePath.mock.calls[0]?.[0];
    expect(path.dirname(unsafePath)).toBe(harness.downloadsDir);
    // eslint-disable-next-line no-control-regex -- Assert control characters cannot reach filesystem names.
    expect(path.basename(unsafePath)).not.toMatch(/[<>:"/\\|?*\x00-\x1f]/);
    expect(readFileSync(path.join(harness.downloadsDir, 'report.pdf'), 'utf8')).toBe('keep me');
    expect(new Set(downloadUpdates(owner).map((value) => value.downloadId)).size).toBe(3);
    expect(readdirSync(harness.downloadsDir)).toHaveLength(4);
  });

  it('throttles updated events with a trailing latest snapshot and sends done immediately', async () => {
    vi.useFakeTimers();
    const { contents, owner } = await open();
    const { item } = startDownload(contents);
    item.update(10);
    item.update(40);
    expect(downloadUpdates(owner)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(downloadUpdates(owner).at(-1)).toMatchObject({ receivedBytes: 40, totalBytes: 1000 });
    item.update(80);
    item.done();
    expect(downloadUpdates(owner).at(-1)).toMatchObject({ state: 'completed', receivedBytes: 80 });
    const length = downloadUpdates(owner).length;
    await vi.advanceTimersByTimeAsync(500);
    expect(downloadUpdates(owner)).toHaveLength(length);
    expect(item.listenerCount('updated')).toBe(0);
    expect(item.listenerCount('done')).toBe(0);
  });

  it('restricts download actions to the exact owner and scope and opens only tracked completed paths', async () => {
    const { service, contents, owner } = await open();
    const { item } = startDownload(contents);
    const initial = downloadUpdates(owner)[0];
    expect(initial).toBeDefined();
    const downloadId = initial?.downloadId ?? 'missing';
    const outsider = makeOwner(1003);
    await expect(
      service.downloadAction(outsider as never, 'scope', downloadId, 'cancel')
    ).rejects.toThrow('not found');
    await expect(
      service.downloadAction(owner as never, 'other', downloadId, 'cancel')
    ).rejects.toThrow('not found');
    await expect(
      service.downloadAction(owner as never, 'scope', downloadId, 'open')
    ).rejects.toThrow('completed');
    await service.downloadAction(owner as never, 'scope', downloadId, 'pause');
    expect(item.pause).toHaveBeenCalledOnce();
    expect(downloadUpdates(owner).at(-1)).toMatchObject({ paused: true });
    await service.downloadAction(owner as never, 'scope', downloadId, 'resume');
    expect(item.resume).toHaveBeenCalledOnce();
    item.done();
    await service.downloadAction(owner as never, 'scope', downloadId, 'open');
    await service.downloadAction(owner as never, 'scope', downloadId, 'show-in-folder');
    expect(harness.shell.openPath).toHaveBeenCalledWith(initial.savePath);
    expect(harness.shell.showItemInFolder).toHaveBeenCalledWith(initial.savePath);
    harness.shell.openPath.mockResolvedValueOnce('No application for file');
    await expect(
      service.downloadAction(owner as never, 'scope', downloadId, 'open')
    ).rejects.toThrow('No application');
    await expect(
      service.downloadAction(owner as never, 'scope', downloadId, 'pause')
    ).rejects.toThrow('finished');
  });

  it('distinguishes a resumable interrupted update from a terminal interrupted download', async () => {
    vi.useFakeTimers();
    const { service, contents, owner } = await open();
    const { item } = startDownload(contents);
    const downloadId = downloadUpdates(owner)[0].downloadId;
    item.update(120, 'interrupted');
    await vi.advanceTimersByTimeAsync(150);
    expect(downloadUpdates(owner).at(-1)).toMatchObject({
      state: 'interrupted',
      done: false,
      canResume: true,
    });
    await service.downloadAction(owner as never, 'scope', downloadId, 'resume');
    expect(item.resume).toHaveBeenCalledOnce();
    item.done('interrupted');
    expect(downloadUpdates(owner).at(-1)).toMatchObject({
      state: 'interrupted',
      done: true,
      canResume: false,
    });
    await expect(
      service.downloadAction(owner as never, 'scope', downloadId, 'resume')
    ).rejects.toThrow('finished');
  });

  it('cancels active downloads and suppresses queued updates when owners are destroyed', async () => {
    vi.useFakeTimers();
    const { service, owner, contents } = await open();
    const { item } = startDownload(contents);
    const initial = downloadUpdates(owner)[0];
    expect(initial).toBeDefined();
    item.update(20);
    owner.destroy();
    owner.send.mockClear();
    await vi.advanceTimersByTimeAsync(500);
    item.update(30);
    expect(item.cancel).toHaveBeenCalledOnce();
    expect(owner.send).not.toHaveBeenCalled();
    await expect(
      service.downloadAction(owner as never, 'scope', initial?.downloadId ?? '', 'open')
    ).rejects.toThrow('not found');
    const unrelated = startDownload(contents);
    expect(unrelated.item.setSavePath).not.toHaveBeenCalled();
  });

  it('cancels only the matching view downloads on close and leaves another scope active', async () => {
    const { service, contents, owner } = await open();
    const first = startDownload(contents).item;
    await service.open(owner as never, makeWindow() as never, 'other', 'https://other.test/');
    const second = startDownload(harness.created.at(-1)!.webContents).item;
    service.close(owner as never, 'scope');
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(second.cancel).not.toHaveBeenCalled();
  });

  it('notifies scoped view closure exactly once and disposes subscriptions', async () => {
    const { service, owner } = await open();
    const closed = vi.fn();
    const unsubscribe = service.subscribeClosed(closed);
    service.close(owner as never, 'scope');
    service.close(owner as never, 'scope');
    expect(closed).toHaveBeenCalledExactlyOnceWith({ ownerId: owner.id, scopeId: 'scope' });
    await service.open(owner as never, makeWindow() as never, 'other', 'https://example.test/');
    unsubscribe();
    service.close(owner as never, 'other');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('still publishes terminal state if a native DownloadItem getter disappears during done', async () => {
    const { owner, contents } = await open();
    const { item } = startDownload(contents);
    item.getReceivedBytes = () => {
      throw new Error('Native item was destroyed');
    };
    item.done('interrupted');
    expect(downloadUpdates(owner).at(-1)).toMatchObject({ state: 'interrupted', receivedBytes: 0 });
  });

  it('preserves image data favicons while rejecting active-content schemes', async () => {
    const { owner, contents } = await open();
    const icon = 'data:image/png;base64,aWNvbg==';
    contents.emit('page-favicon-updated', {}, ['javascript:alert(1)', icon]);
    expect(owner.send).toHaveBeenLastCalledWith(
      'browser-view:page-meta',
      expect.objectContaining({ faviconUrl: icon })
    );
    contents.emit('page-favicon-updated', {}, ['javascript:alert(1)']);
    expect(owner.send).toHaveBeenLastCalledWith('browser-view:page-meta', {
      scopeId: 'scope',
      url: 'https://example.test/',
      title: '',
      isLoading: false,
    });
  });

  it('does not emit an old trailing timer immediately after a newer progress update', async () => {
    vi.useFakeTimers();
    const { contents, owner } = await open();
    const { item } = startDownload(contents);
    item.update(10);
    await vi.advanceTimersByTimeAsync(149);
    vi.setSystemTime(Date.now() + 10);
    item.update(20);
    expect(downloadUpdates(owner)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(downloadUpdates(owner)).toHaveLength(2);
  });

  it('cancels interception when reserving or assigning a save path fails', async () => {
    const { contents, owner } = await open();
    const item = new FakeDownload();
    item.setSavePath.mockImplementationOnce(() => {
      throw new Error('Disk access failed');
    });
    const { event } = startDownload(contents, item);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(readdirSync(harness.downloadsDir)).toEqual([]);
    expect(downloadUpdates(owner)).toEqual([]);
  });

  it('clips a fixed full viewport inside its visible native slot and preserves clipping when hidden or resized', async () => {
    const { service, owner } = await open();
    const view = harness.created.at(-1)!;
    const parent = makeWindow();
    await service.open(owner as never, parent as never, 'clipped', 'https://example.test/');
    const clippedView = harness.created.at(-1)!;
    const bounds = { x: 400, y: 100, width: 350, height: 300 };
    const viewport = { width: 1280, height: 900, offsetX: -200, offsetY: -50 };
    service.setBounds(owner as never, 'clipped', bounds, viewport);
    expect(harness.containers).toHaveLength(1);
    const container = harness.containers[0];
    expect(parent.contentView.removeChildView).toHaveBeenCalledWith(clippedView);
    expect(parent.contentView.addChildView).toHaveBeenLastCalledWith(container);
    expect(container.addChildView).toHaveBeenCalledWith(clippedView);
    expect(container.setBounds).toHaveBeenLastCalledWith(bounds);
    expect(clippedView.setBounds).toHaveBeenLastCalledWith({
      x: -200,
      y: -50,
      width: 1280,
      height: 900,
    });
    service.setBounds(owner as never, 'clipped', null);
    expect(container.setVisible).toHaveBeenLastCalledWith(false);
    parent.emit('resize');
    expect(container.setVisible).toHaveBeenLastCalledWith(false);
    expect(container.setBounds).toHaveBeenLastCalledWith(bounds);
    expect(clippedView.setBounds).toHaveBeenLastCalledWith({
      x: -200,
      y: -50,
      width: 1280,
      height: 900,
    });
    service.setBounds(owner as never, 'clipped', bounds, viewport);
    expect(container.setVisible).toHaveBeenLastCalledWith(true);
    service.setBounds(owner as never, 'clipped', bounds);
    expect(container.removeChildView).toHaveBeenCalledWith(clippedView);
    expect(parent.contentView.removeChildView).toHaveBeenCalledWith(container);
    expect(parent.contentView.addChildView).toHaveBeenLastCalledWith(clippedView);
    expect(clippedView.setBounds).toHaveBeenLastCalledWith(bounds);
    expect(view.setBounds).not.toHaveBeenCalledWith(bounds);
  });

  it('scales the fixed viewport size and scroll offsets with the owner zoom', async () => {
    const { service, owner } = await open('clipped');
    owner.getZoomFactor.mockReturnValue(1.25);
    service.setBounds(
      owner as never,
      'clipped',
      { x: 400, y: 100, width: 350, height: 300 },
      { width: 1280, height: 900, offsetX: -200, offsetY: -50 }
    );
    expect(harness.containers.at(-1)?.setBounds).toHaveBeenLastCalledWith({
      x: 500,
      y: 125,
      width: 438,
      height: 375,
    });
    expect(harness.created.at(-1)?.setBounds).toHaveBeenLastCalledWith({
      x: -250,
      y: -62,
      width: 1600,
      height: 1125,
    });
  });

  it('detaches clipping containers on close before recycling native views', async () => {
    const { service, owner } = await open();
    const parent = makeWindow();
    await service.open(owner as never, parent as never, 'clipped', 'https://example.test/');
    const view = harness.created.at(-1)!;
    service.setBounds(
      owner as never,
      'clipped',
      { x: 0, y: 0, width: 300, height: 300 },
      { width: 900, height: 900, offsetX: 0, offsetY: 0 }
    );
    const container = harness.containers[0];
    expect(container).toBeDefined();
    service.close(owner as never, 'clipped');
    expect(parent.contentView.removeChildView).toHaveBeenLastCalledWith(container);
    expect(container.removeChildView).toHaveBeenCalledWith(view);
  });

  it('intercepts native-focused Cmd or Ctrl F and removes the shortcut on close', async () => {
    const { service, owner, contents } = await open();
    const event = { preventDefault: vi.fn() };
    contents.emit('before-input-event', event, {
      type: 'keyDown',
      key: 'f',
      meta: true,
      control: false,
      alt: false,
    });
    contents.emit('before-input-event', event, {
      type: 'keyDown',
      key: 'F',
      meta: false,
      control: true,
      alt: false,
    });
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(owner.focus).toHaveBeenCalledTimes(2);
    expect(owner.focus.mock.invocationCallOrder[0]).toBeLessThan(
      owner.send.mock.invocationCallOrder[0]
    );
    expect(owner.send).toHaveBeenCalledWith('browser-view:find-requested', { scopeId: 'scope' });
    const count = owner.send.mock.calls.length;
    for (const input of [
      { type: 'keyUp', key: 'f', meta: true },
      { type: 'keyDown', key: 'f', control: true, alt: true },
      { type: 'keyDown', key: 'f' },
    ])
      contents.emit('before-input-event', event, input);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(owner.send).toHaveBeenCalledTimes(count);
    service.close(owner as never, 'scope');
    expect(contents.listenerCount('before-input-event')).toBe(0);
  });

  it('lists immutable completed and paused download snapshots for only the exact owner and scope', async () => {
    const { service, owner, contents } = await open('alpha');
    const paused = startDownload(contents, new FakeDownload('paused.pdf')).item;
    const pausedId = downloadUpdates(owner).at(-1).downloadId;
    await service.downloadAction(owner as never, 'alpha', pausedId, 'pause');
    const completed = startDownload(contents, new FakeDownload('completed.pdf')).item;
    completed.receivedBytes = 1000;
    completed.done();
    await service.open(owner as never, makeWindow() as never, 'beta', 'https://other.test/');
    startDownload(harness.created.at(-1)!.webContents, new FakeDownload('other-scope.pdf'));
    const foreign = await open('alpha', 1001);
    startDownload(foreign.contents, new FakeDownload('other-owner.pdf'));

    const snapshots = service.listDownloads(owner as never, 'alpha');
    expect(snapshots).toEqual([
      expect.objectContaining({
        filename: 'paused.pdf',
        paused: true,
        done: false,
        canResume: true,
        state: 'progressing',
      }),
      expect.objectContaining({
        filename: 'completed.pdf',
        receivedBytes: 1000,
        paused: false,
        done: true,
        canResume: false,
        state: 'completed',
      }),
    ]);
    expect(paused.paused).toBe(true);
    const savedPath = snapshots[0].savePath;
    snapshots[0].savePath = '/untracked/path';
    snapshots[0].paused = false;
    snapshots.splice(1, 1);
    const fresh = service.listDownloads(owner as never, 'alpha');
    expect(fresh).toHaveLength(2);
    expect(fresh[0]).toMatchObject({ savePath: savedPath, paused: true });
    expect(service.listDownloads(foreign.owner as never, 'alpha')).toEqual([
      expect.objectContaining({ filename: 'other-owner.pdf' }),
    ]);
    expect(service.listDownloads(owner as never, 'beta')).toEqual([
      expect.objectContaining({ filename: 'other-scope.pdf' }),
    ]);
    expect(service.listDownloads(owner as never, 'opening-or-missing')).toEqual([]);
    owner.destroy();
    expect(() => service.listDownloads(owner as never, 'alpha')).toThrow('closed');
  });
});
