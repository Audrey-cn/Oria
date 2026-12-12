import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const previewPartition = 'persist:browser-preview';
const url = 'https://preview.example.test/page';
const ownerId = 7;
const nativeCookie = { name: 'login', value: 'preview', domain: 'preview.example.test', path: '/' };
const agentCookie = { ...nativeCookie, value: 'agent' };
const addCookies = vi.fn(async () => undefined);
const previewSession = Object.assign(new EventEmitter(), {
  cookies: { set: vi.fn(async () => undefined) },
});
const defaultSession = { cookies: { set: vi.fn() } };
const getDefaultSession = vi.fn(() => defaultSession);
const fromPartition = vi.fn((partition: string) => {
  if (partition !== previewPartition) throw new Error('Unexpected preview partition');
  return previewSession;
});
const owner = Object.assign(new EventEmitter(), {
  id: ownerId,
  session: defaultSession,
  isDestroyed: () => false,
  send: vi.fn(),
});

class PreviewContents extends EventEmitter {
  readonly id = createdViews.length + 100;
  readonly session = previewSession;
  private currentUrl = '';
  private destroyed = false;
  private debuggerAttached = false;
  readonly debugger = {
    attach: vi.fn(() => {
      this.debuggerAttached = true;
    }),
    detach: vi.fn(() => {
      this.debuggerAttached = false;
    }),
    isAttached: () => this.debuggerAttached,
    sendCommand: vi.fn(async () => ({
      cookies: [nativeCookie, { ...nativeCookie, name: 'chips', partitionKeyOpaque: true }],
    })),
  };
  readonly setZoomMode = vi.fn();
  readonly setZoomFactor = vi.fn();
  readonly setAudioMuted = vi.fn();
  readonly navigationHistory = { clear: vi.fn() };
  readonly getURL = () => this.currentUrl;
  readonly isLoading = () => false;
  readonly isDestroyed = () => this.destroyed;
  readonly loadURL = vi.fn(async (next: string) => {
    this.currentUrl = next;
  });
  readonly close = vi.fn(() => {
    this.destroyed = true;
    this.emit('destroyed');
  });
}

class PreviewView {
  readonly webContents = new PreviewContents();
  readonly setBounds = vi.fn();
  readonly setVisible = vi.fn();

  constructor(readonly options: { webPreferences: { partition: string } }) {
    createdViews.push(this);
  }
}

const createdViews: PreviewView[] = [];
let downloadDirectory: string | undefined;

vi.mock('electron', () => {
  const electronMock = {
    app: { getPath: () => downloadDirectory },
    session: {
      get defaultSession() {
        return getDefaultSession();
      },
      fromPartition,
    },
    webContents: { fromId: (id: number) => (id === ownerId ? owner : undefined) },
    WebContentsView: PreviewView,
  };
  return { ...electronMock, default: electronMock };
});
vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));
vi.mock('@electron/modules/logger', () => ({
  loggerService: { createModuleLogger: () => ({ warn: vi.fn() }) },
}));
vi.mock('@electron/modules/browser/CDPClient', () => ({
  createCDPClient: () => ({
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    isConnected: () => true,
    currentUrl: async () => url,
    getContext: () => ({ addCookies }),
    getPage: () => null,
    sendCDPCommand: vi.fn(async () => ({ cookies: [agentCookie] })),
    navigate: vi.fn(async () => undefined),
  }),
}));

function parentWindow() {
  const children = new Set<PreviewView>();
  return Object.assign(new EventEmitter(), {
    children,
    isDestroyed: () => false,
    contentView: {
      addChildView: (view: PreviewView) => children.add(view),
      removeChildView: (view: PreviewView) => children.delete(view),
    },
  });
}

describe('browser preview lifecycle', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    createdViews.length = 0;
    previewSession.removeAllListeners();
    owner.removeAllListeners();
  });

  afterEach(async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    browserViewService.shutdown();
    if (downloadDirectory) await rm(downloadDirectory, { recursive: true, force: true });
    downloadDirectory = undefined;
  });

  it('transfers cookies both ways through the owned preview partition', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const { browserRuntimeService } = await import('@electron/modules/browser/service');
    await browserRuntimeService.initialize();
    await browserViewService.open(
      owner as unknown as WebContents,
      parentWindow() as unknown as BrowserWindow,
      'tab',
      url
    );
    const [preview] = createdViews;
    expect(preview.options.webPreferences.partition).toBe(previewPartition);

    await browserRuntimeService.takeOver(ownerId, 'tab', async () => undefined);
    expect(previewSession.cookies.set).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: 'http://preview.example.test/',
        name: 'login',
        value: 'agent',
      })
    );

    await browserRuntimeService.handBack(ownerId, 'tab', async () => url);
    expect(addCookies).toHaveBeenCalledExactlyOnceWith([expect.objectContaining(nativeCookie)]);
    expect(preview.webContents.debugger.sendCommand).toHaveBeenNthCalledWith(
      1,
      'Storage.getCookies'
    );
    expect(preview.webContents.debugger.sendCommand).toHaveBeenNthCalledWith(
      2,
      'Storage.getCookies'
    );
    expect(fromPartition.mock.calls).toEqual([[previewPartition], [previewPartition]]);
    expect(getDefaultSession).not.toHaveBeenCalled();
    expect(defaultSession.cookies.set).not.toHaveBeenCalled();
    await browserRuntimeService.shutdown();
  });

  it('cancels downloads and closes active and pre-warmed views on shutdown', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    downloadDirectory = await mkdtemp(path.join(tmpdir(), 'oria-c1-downloads-'));
    const parent = parentWindow();
    const renderer = owner as unknown as WebContents;
    await browserViewService.open(renderer, parent as unknown as BrowserWindow, 'active', url);
    expect(createdViews).toHaveLength(3);
    const download = Object.assign(new EventEmitter(), {
      getFilename: () => 'fixture.txt',
      getURL: () => url,
      setSavePath: vi.fn(),
      cancel: vi.fn(),
    });
    previewSession.emit(
      'will-download',
      { preventDefault: vi.fn() },
      download,
      createdViews[0].webContents
    );
    expect(download.setSavePath).toHaveBeenCalledOnce();

    browserViewService.shutdown();
    browserViewService.shutdown();

    expect(download.cancel).toHaveBeenCalledOnce();
    expect(download.eventNames()).toEqual([]);
    expect(browserViewService.getUrl(renderer, 'active')).toBeNull();
    expect(parent.children.size).toBe(0);
    for (const view of createdViews) expect(view.webContents.close).toHaveBeenCalledOnce();
  });

  it('closes a recycling view and discards a scheduled refill at shutdown', async () => {
    const { browserViewService } = await import('@electron/modules/browser-view/service');
    const renderer = owner as unknown as WebContents;
    const parent = parentWindow() as unknown as BrowserWindow;
    await browserViewService.open(renderer, parent, 'recycling', url);
    let finishRecycle!: () => void;
    createdViews[0].webContents.loadURL.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishRecycle = resolve;
      })
    );
    const { _setWarmPoolMax } = await import('@electron/modules/browser-view/service');
    _setWarmPoolMax(3);
    browserViewService.close(renderer, 'recycling');
    const opening = browserViewService.open(renderer, parent, 'opening', url);
    const rejected = expect(opening).rejects.toThrow('Browser view was closed');

    browserViewService.shutdown();
    expect(createdViews[0].webContents.close).toHaveBeenCalledOnce();
    finishRecycle();
    await rejected;
    expect(createdViews).toHaveLength(3);
    for (const view of createdViews) expect(view.webContents.close).toHaveBeenCalledOnce();
  });
});

async function runtimeFixture() {
  const { createOriaCoreRuntimeService } = await import('@electron/modules/oria-engine/service');
  const request = vi.fn(async (method: string) => {
    if (method === 'session.create') {
      return {
        session_id: 'session-1',
        stored_session_id: 'session-1',
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info: { cwd: process.cwd() },
      };
    }
    if (method === 'session.interrupt') return { status: 'interrupted' };
    return {};
  });
  const runtime = createOriaCoreRuntimeService({
    request,
    start: async () => ({ state: 'ready' }),
    getStatus: () => ({ state: 'ready' }),
    stop: async () => undefined,
    onGatewayEvent: () => () => undefined,
    onStatus: () => () => undefined,
  });
  return { runtime, request };
}

describe('Oria Core session lifecycle hooks', () => {
  it.each(['close', 'release', 'archive'])(
    'runs interrupt and %s cleanup with the public session ID',
    async (end) => {
      const { runtime, request } = await runtimeFixture();
      const { gateOriaCoreInitialization } =
        await import('@electron/modules/oria-engine/initialization-gate');
      const initialization = { status: vi.fn(async () => ({ initialized: true })) };
      const service = gateOriaCoreInitialization(runtime, initialization) as ReturnType<
        typeof gateOriaCoreInitialization
      > &
        Pick<typeof runtime, 'sessionLifecycleHooks'>;
      const interrupted = vi.fn();
      const closed = vi.fn();
      const dispose = service.sessionLifecycleHooks.onSessionInterrupt(interrupted);
      service.sessionLifecycleHooks.onSessionClosed(closed);
      expect(initialization.status).not.toHaveBeenCalled();

      const { sessionId } = await service.createSession(ownerId, { workspaceKind: 'projectless' });
      await expect(service.interrupt(ownerId + 1, sessionId)).rejects.toThrow('does not own');
      expect(interrupted).not.toHaveBeenCalled();

      const interrupt = service.interrupt(ownerId, sessionId);
      await expect(interrupt).resolves.toMatchObject({ accepted: true });
      expect(interrupted).toHaveBeenCalledExactlyOnceWith(sessionId);
      expect(request).toHaveBeenCalledWith('session.interrupt', { session_id: 'session-1' });
      dispose();

      if (end === 'close') await service.closeSession(ownerId, sessionId);
      else if (end === 'release') await service.releaseOwner(ownerId);
      else await service.setSessionArchived(ownerId, sessionId, true);

      expect(closed).toHaveBeenCalledExactlyOnceWith(sessionId);
      await runtime.shutdown();
    }
  );
});
