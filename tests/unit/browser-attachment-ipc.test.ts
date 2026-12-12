import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendBrowserEvidence } from '../../src/modules/oria-shell/hooks/useOriaCoreBrowserEvidence';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const tempDirs: string[] = [];

const nativeViewMock = vi.hoisted(() => ({
  captureScreenshot: vi.fn(),
  listPageAssets: vi.fn(),
  getUrl: vi.fn(() => 'http://localhost:3000/actual'),
}));
const runtimeMock = vi.hoisted(() => ({
  isReady: vi.fn(() => false),
  takeScreenshot: vi.fn(),
  getPageAssets: vi.fn(),
  getConsoleLogs: vi.fn(),
  clearConsoleLogs: vi.fn(),
  getPageInfo: vi.fn(),
  subscribeAgentActivity: vi.fn((_listener: (activity: unknown) => void) => () => {}),
}));
vi.mock('../../electron/modules/browser-view/service', () => ({
  browserViewService: nativeViewMock,
}));

const electronMock = vi.hoisted(() => ({
  userDataPath: '',
  capturePage: vi.fn(),
  getAllWindows: vi.fn(() => [] as unknown[]),
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => electronMock.userDataPath),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => ({
      webContents: {
        capturePage: electronMock.capturePage,
      },
    })),
    getFocusedWindow: vi.fn(() => null),
    getAllWindows: electronMock.getAllWindows,
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('../../electron/modules/browser/service', () => ({
  browserRuntimeService: runtimeMock,
}));

const windowRegistry = vi.hoisted(() => {
  const entries = new Map<number, { type: string }>();
  return {
    entries,
    getByWebContentsId: (id: number) => entries.get(id),
  };
});

vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: windowRegistry.getByWebContentsId },
}));

function buf(length: number, patches: Record<number, number[]>): Uint8Array {
  const b = new Uint8Array(length);
  for (const [offset, bytes] of Object.entries(patches)) {
    b.set(bytes, Number(offset));
  }
  return b;
}

const PNG = buf(24, {
  0: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  12: [0x49, 0x48, 0x44, 0x52],
  16: [0x00, 0x00, 0x03, 0x20],
  20: [0x00, 0x00, 0x02, 0x58],
});

const mainSender = () => ({ id: 1, isDestroyed: () => false });
const threadSender = () => ({ id: 2, isDestroyed: () => false });

beforeEach(async () => {
  handlers.clear();
  vi.clearAllMocks();
  windowRegistry.entries.clear();
  windowRegistry.entries.set(1, { type: 'main' });
  windowRegistry.entries.set(2, { type: 'thread' });
  electronMock.userDataPath = await mkdtemp(join(tmpdir(), 'newcc-browser-attachment-user-'));
  tempDirs.push(electronMock.userDataPath);
  electronMock.capturePage.mockResolvedValue({
    toPNG: () => Buffer.from(PNG),
    toDataURL: () => `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`,
  });
  runtimeMock.isReady.mockReturnValue(false);
  nativeViewMock.captureScreenshot.mockImplementation(() => electronMock.capturePage());
  const { resetLocalAttachmentStoreForTests } = await import('../../electron/modules/attachments');
  resetLocalAttachmentStoreForTests();
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('browser screenshot attachment IPC', () => {
  it('returns transient PiP frames only from the automation browser to its main renderer', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const capture = handlers.get('browser:capture-screenshot')!;
    const request = { purpose: 'thumbnail', url: '' };
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.takeScreenshot.mockResolvedValue({
      ok: true,
      url: 'https://example.test/',
      imageDataUrl: 'data:image/jpeg;base64,YQ==',
    });
    const frame = await capture({ sender: mainSender() }, request);
    expect(frame).toMatchObject({ ok: true, imageDataUrl: 'data:image/jpeg;base64,YQ==' });
    expect(frame).not.toHaveProperty('imagePath');
    expect(
      await capture({ sender: mainSender() }, { ...request, scopeId: 'different-view' })
    ).toMatchObject({ ok: false });
    expect(await capture({ sender: threadSender() }, request)).toMatchObject({ ok: false });
    runtimeMock.isReady.mockReturnValue(false);
    expect(await capture({ sender: mainSender() }, request)).toMatchObject({ ok: false });
    expect(runtimeMock.takeScreenshot).toHaveBeenCalledExactlyOnceWith({
      format: 'jpeg',
      quality: 55,
    });
    expect(electronMock.capturePage).not.toHaveBeenCalled();
  });

  it('exports a scoped screenshot without a stored attachment or desktop fallback', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const capture = handlers.get('browser:capture-screenshot')!;
    const before = await readdir(electronMock.userDataPath, { recursive: true });
    const request = { purpose: 'export', url: 'http://localhost:3000' };
    const frame = await capture({ sender: {} }, { ...request, scopeId: 'result' });
    expect(frame).toMatchObject({
      ok: true,
      imageDataUrl: expect.stringMatching(/^data:image\/png/),
      url: 'http://localhost:3000/actual',
    });
    expect(frame).not.toHaveProperty('attachmentRef');
    expect(frame).not.toHaveProperty('imagePath');
    expect(await readdir(electronMock.userDataPath, { recursive: true })).toEqual(before);
    expect(await capture({ sender: {} }, request)).toMatchObject({ ok: false });
    expect(nativeViewMock.captureScreenshot).toHaveBeenCalledOnce();
    expect(runtimeMock.takeScreenshot).not.toHaveBeenCalled();
  });

  it('captures the requested native view and preserves its stored attachment instead of the standalone browser', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.takeScreenshot.mockRejectedValue(new Error('wrong standalone page'));
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const sender = {};
    const clip = { x: 0, y: 0, width: 100, height: 80 };
    const { createBrowserApi } = await import('../../electron/preload-api/browser');
    const api = createBrowserApi({
      invoke: (channel: string, ...args: unknown[]) =>
        Promise.resolve(handlers.get(channel)?.({ sender }, ...args)),
    } as unknown as Parameters<typeof createBrowserApi>[0]);
    const result = await api.captureScreenshot({
      scopeId: 'workspace-a',
      url: 'http://localhost:3000/stale',
      title: 'Native page',
      clip,
    });
    expect(result).toMatchObject({
      ok: true,
      url: 'http://localhost:3000/actual',
      imagePath: expect.stringMatching(/^sha256:/),
    });
    expect(nativeViewMock.captureScreenshot).toHaveBeenCalledWith(sender, 'workspace-a', clip);
    expect(runtimeMock.takeScreenshot).not.toHaveBeenCalled();
  });

  it('preserves standalone automation screenshot and asset results for the main window when no native scope is supplied', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.takeScreenshot.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      title: 'Automation',
      capturedAt: '2026-11-29T00:00:00.000Z',
      source: 'desktop-window',
      imageDataUrl: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`,
    });
    runtimeMock.getPageAssets.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      source: 'desktop-shell',
      assets: [{ type: 'document', url: 'http://localhost:4000/automation' }],
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:capture-screenshot')?.(
      { sender: mainSender() },
      { url: 'http://localhost:4000/automation' }
    );
    expect(result).toMatchObject({
      ok: true,
      url: 'http://localhost:4000/automation',
      attachmentId: expect.stringMatching(/^sha256:/),
    });
    expect(electronMock.capturePage).not.toHaveBeenCalled();
    expect(nativeViewMock.captureScreenshot).not.toHaveBeenCalled();
    const assets = await handlers.get('browser:list-page-assets')?.(
      { sender: mainSender() },
      { url: 'http://localhost:4000/automation' }
    );
    expect(assets).toMatchObject({
      ok: true,
      assets: [{ type: 'document', url: 'http://localhost:4000/automation' }],
    });
    expect(nativeViewMock.listPageAssets).not.toHaveBeenCalled();
  });

  it('never reads the shared automation browser from a non-main window without a scope', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.takeScreenshot.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      title: 'Automation',
      capturedAt: '2026-11-29T00:00:00.000Z',
      source: 'desktop-window',
      imageDataUrl: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`,
    });
    runtimeMock.getPageAssets.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      source: 'desktop-shell',
      assets: [{ type: 'document', url: 'http://localhost:4000/automation' }],
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const shot = await handlers.get('browser:capture-screenshot')?.(
      { sender: threadSender() },
      { url: 'http://localhost:3000/thread-own' }
    );
    expect(runtimeMock.takeScreenshot).not.toHaveBeenCalled();
    expect(shot).toMatchObject({
      ok: true,
      source: 'desktop-window',
      url: 'http://localhost:3000/thread-own',
      attachmentId: expect.stringMatching(/^sha256:/),
    });
    const assets = await handlers.get('browser:list-page-assets')?.(
      { sender: threadSender() },
      { url: 'http://localhost:3000/thread-own' }
    );
    expect(runtimeMock.getPageAssets).not.toHaveBeenCalled();
    expect(assets).toMatchObject({
      ok: false,
      source: 'unavailable',
      assets: [],
      error: 'Main window access required.',
    });
  });

  it('lets a non-main window capture and list a view it owns', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.takeScreenshot.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      title: 'Automation',
      capturedAt: '2026-11-29T00:00:00.000Z',
      source: 'desktop-window',
      imageDataUrl: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`,
    });
    runtimeMock.getPageAssets.mockResolvedValue({
      ok: true,
      url: 'http://localhost:4000/automation',
      source: 'desktop-shell',
      assets: [{ type: 'document', url: 'http://localhost:4000/automation' }],
    });
    nativeViewMock.listPageAssets.mockResolvedValue({
      url: 'http://localhost:3000/thread-own',
      title: 'Thread page',
      assets: [{ type: 'script', url: 'http://localhost:3000/thread.js' }],
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const sender = threadSender();
    const shot = await handlers.get('browser:capture-screenshot')?.(
      { sender },
      { scopeId: 'thread-view', url: 'http://localhost:3000/thread-own' }
    );
    expect(nativeViewMock.captureScreenshot).toHaveBeenCalledWith(sender, 'thread-view', undefined);
    expect(runtimeMock.takeScreenshot).not.toHaveBeenCalled();
    expect(shot).toMatchObject({ ok: true, url: 'http://localhost:3000/actual' });
    const assets = await handlers.get('browser:list-page-assets')?.(
      { sender },
      { scopeId: 'thread-view', url: 'http://localhost:3000/thread-own' }
    );
    expect(nativeViewMock.listPageAssets).toHaveBeenCalledWith(sender, 'thread-view');
    expect(runtimeMock.getPageAssets).not.toHaveBeenCalled();
    expect(assets).toMatchObject({
      ok: true,
      source: 'desktop-shell',
      assets: [{ type: 'script', url: 'http://localhost:3000/thread.js' }],
    });
  });

  it('does not fall back to a desktop or standalone screenshot when the scoped native view is missing', async () => {
    nativeViewMock.captureScreenshot.mockRejectedValue(new Error('Browser view not found.'));
    runtimeMock.isReady.mockReturnValue(true);
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:capture-screenshot')?.(
      { sender: {} },
      {
        scopeId: 'missing',
        url: 'http://localhost:3000',
      }
    );
    expect(result).toMatchObject({
      ok: false,
      source: 'unavailable',
      error: 'Browser view not found.',
    });
    expect(electronMock.capturePage).not.toHaveBeenCalled();
    expect(runtimeMock.takeScreenshot).not.toHaveBeenCalled();
  });

  it('returns actual native-view assets even when an independent browser is ready', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    nativeViewMock.listPageAssets.mockResolvedValue({
      url: 'http://localhost:3000/actual',
      title: 'Native page',
      assets: [{ type: 'script', url: 'http://localhost:3000/main.js' }],
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const sender = {};
    const result = await handlers.get('browser:list-page-assets')?.(
      { sender },
      {
        scopeId: 'workspace-a',
        url: 'http://localhost:3000/stale',
      }
    );
    expect(result).toEqual({
      ok: true,
      source: 'desktop-shell',
      url: 'http://localhost:3000/actual',
      title: 'Native page',
      assets: [{ type: 'script', url: 'http://localhost:3000/main.js' }],
    });
    expect(nativeViewMock.listPageAssets).toHaveBeenCalledWith(sender, 'workspace-a');
    expect(runtimeMock.getPageAssets).not.toHaveBeenCalled();
  });

  it('reports missing scoped assets without fabricating a representative inventory', async () => {
    nativeViewMock.listPageAssets.mockRejectedValue(new Error('Browser view not found.'));
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:list-page-assets')?.(
      { sender: {} },
      { scopeId: 'missing', url: 'http://localhost:3000' }
    );
    expect(result).toMatchObject({
      ok: false,
      source: 'unavailable',
      assets: [],
      error: 'Browser view not found.',
    });
  });

  it('reports unavailable standalone assets without fabricating a representative inventory', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:list-page-assets')?.(
      { sender: {} },
      { url: 'http://localhost:3000' }
    );
    expect(result).toMatchObject({
      ok: false,
      source: 'unavailable',
      assets: [],
      error: expect.any(String),
    });
  });

  it('converts a desktop capture rejection into a structured failed screenshot', async () => {
    electronMock.capturePage.mockRejectedValue(new Error('capture denied'));
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    await expect(
      handlers.get('browser:capture-screenshot')?.({ sender: {} }, { url: 'http://localhost:3000' })
    ).resolves.toMatchObject({ ok: false, source: 'unavailable', error: 'capture denied' });
  });

  it('reports an empty native capture as failed instead of dropping the screenshot attachment', async () => {
    nativeViewMock.captureScreenshot.mockResolvedValue({
      toPNG: () => Buffer.alloc(0),
      toDataURL: () => 'data:image/png;base64,',
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:capture-screenshot')?.(
      { sender: {} },
      { scopeId: 'native-a', url: 'http://localhost:3000' }
    );
    expect(result).toMatchObject({ ok: false, source: 'unavailable', error: expect.any(String) });
    expect(result).not.toHaveProperty('attachmentId');
  });

  it('reports attachment-store failure rather than a successful screenshot with no attachment', async () => {
    await writeFile(join(electronMock.userDataPath, 'attachments'), 'blocked store root');
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    const result = await handlers.get('browser:capture-screenshot')?.(
      { sender: {} },
      { scopeId: 'native-a', url: 'http://localhost:3000' }
    );
    expect(result).toMatchObject({ ok: false, source: 'unavailable', error: expect.any(String) });
    expect(result).not.toHaveProperty('attachmentId');
  });

  it('reports unavailable console capture instead of successful empty logs', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    expect(
      await handlers.get('preview:cdp-console-logs')?.({ sender: mainSender() })
    ).toMatchObject({
      ok: false,
      logs: [],
      error: expect.any(String),
    });
  });

  it('returns a store-backed attachment id for captured browser evidence', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    const { getLocalAttachmentStore } = await import('../../electron/modules/attachments');

    registerBrowserIpcHandlers();
    const captureScreenshot = handlers.get('browser:capture-screenshot');

    expect(captureScreenshot).toBeDefined();
    const result = (await captureScreenshot?.(
      { sender: {} },
      { url: 'https://example.test', title: '../Preview Evidence' }
    )) as {
      ok: boolean;
      imageDataUrl?: string;
      imagePath?: string;
      attachmentId?: string;
      attachmentRef?: { id: string; filename?: string; meta: { mime: string; width?: number } };
    };

    expect(result).toMatchObject({
      ok: true,
      imageDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      imagePath: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      attachmentId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      attachmentRef: {
        filename: 'Preview-Evidence.png',
        meta: {
          mime: 'image/png',
          width: 800,
        },
      },
    });
    expect(result.imagePath).toBe(result.attachmentId);
    expect(
      Array.from((await getLocalAttachmentStore().getBytes(result.imagePath ?? '')) ?? [])
    ).toEqual(Array.from(PNG));
  });

  it('sends screenshot evidence by attachment id without embedding the image data URL', async () => {
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');

    registerBrowserIpcHandlers();
    const captureScreenshot = handlers.get('browser:capture-screenshot');
    const result = (await captureScreenshot?.(
      { sender: {} },
      { url: 'https://example.test/report', title: 'Preview Report' }
    )) as {
      ok: boolean;
      capturedAt: string;
      imageDataUrl?: string;
      imagePath?: string;
      attachmentId?: string;
      source: 'desktop-window';
    };
    const onBrowserEvidence = vi.fn();

    expect(result.attachmentId).toMatch(/^sha256:[a-f0-9]{64}$/);

    sendBrowserEvidence(
      {
        id: 'browser-shot-test',
        kind: 'screenshot',
        title: 'Preview Report',
        url: 'https://example.test/report',
        viewportLabel: 'Desktop 1280 x 800',
        createdAt: result.capturedAt,
        imageDataUrl: result.imageDataUrl,
        imagePath: result.attachmentId,
        source: result.source,
      },
      'en',
      onBrowserEvidence
    );

    expect(onBrowserEvidence).toHaveBeenCalledOnce();
    const [summary, attachmentPaths] = onBrowserEvidence.mock.calls[0] as [string, string[]];
    expect(summary).not.toContain('data:image');
    expect(summary).not.toContain(result.imageDataUrl);
    expect(attachmentPaths).toEqual([result.attachmentId]);
  });
});

describe('shared automation browser session IPC', () => {
  it('never hands the shared console buffer to a non-main window', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.getConsoleLogs.mockReturnValue([
      { type: 'log', text: 'SHARED-SECRET-7788', timestamp: 1 },
    ]);
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    // Not an async handler, so the guard rejects synchronously.
    expect(() => handlers.get('preview:cdp-console-logs')?.({ sender: threadSender() })).toThrow(
      'Main window access required.'
    );
    // Negative control: with the guard removed the buffer is read, drained and
    // returned, so both of these fail.
    expect(runtimeMock.getConsoleLogs).not.toHaveBeenCalled();
    expect(runtimeMock.clearConsoleLogs).not.toHaveBeenCalled();
  });

  it('never hands the shared page info to a non-main window', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.getPageInfo.mockResolvedValue({
      url: 'http://127.0.0.1:9222/shared/SHARED-SECRET-7788',
      title: 'SHARED-SECRET-7788',
      documentSize: { width: 800, height: 600 },
      resourceCount: 3,
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    await expect(
      handlers.get('preview:cdp-page-info')?.({ sender: threadSender() })
    ).rejects.toThrow('Main window access required.');
    // Negative control: without the guard the shared URL and title come back.
    expect(runtimeMock.getPageInfo).not.toHaveBeenCalled();
  });

  it('still hands the shared session to the main window', async () => {
    runtimeMock.isReady.mockReturnValue(true);
    runtimeMock.getConsoleLogs.mockReturnValue([
      { type: 'log', text: 'SHARED-SECRET-7788', timestamp: 1 },
    ]);
    runtimeMock.getPageInfo.mockResolvedValue({
      url: 'http://127.0.0.1:9222/shared/SHARED-SECRET-7788',
      title: 'SHARED-SECRET-7788',
      documentSize: { width: 800, height: 600 },
      resourceCount: 3,
    });
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();

    expect(
      await handlers.get('preview:cdp-console-logs')?.({ sender: mainSender() })
    ).toMatchObject({
      ok: true,
      logs: [{ type: 'log', text: 'SHARED-SECRET-7788', timestamp: 1 }],
    });
    expect(runtimeMock.clearConsoleLogs).toHaveBeenCalledOnce();

    await expect(
      handlers.get('preview:cdp-page-info')?.({ sender: mainSender() })
    ).resolves.toMatchObject({
      ok: true,
      url: 'http://127.0.0.1:9222/shared/SHARED-SECRET-7788',
      title: 'SHARED-SECRET-7788',
      documentSize: { width: 800, height: 600 },
      resourceCount: 3,
    });
  });
});

describe('shared automation browser pushes', () => {
  const sharedActivity = () => ({
    id: 'activity-1',
    tool: 'browser_navigate',
    phase: 'running' as const,
    timestamp: 1,
    url: 'http://127.0.0.1:9222/shared/SHARED-SECRET-7788',
    controlOwner: 'agent' as const,
    scopeId: 'workspace-a',
  });

  /** One registered window per type, recording every pushed payload. */
  function pushTargets(): Map<number, unknown[]> {
    const delivered = new Map<number, unknown[]>();
    electronMock.getAllWindows.mockReturnValue(
      [1, 2, 3].map((id) => ({
        webContents: {
          id,
          isDestroyed: () => false,
          send: (_channel: string, payload: unknown) =>
            delivered.set(id, [...(delivered.get(id) ?? []), payload]),
        },
      }))
    );
    return delivered;
  }

  it('keeps the shared active-tab URL out of non-main windows but keeps their activity signal', async () => {
    windowRegistry.entries.set(3, { type: 'quick' });
    const delivered = pushTargets();
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    runtimeMock.subscribeAgentActivity.mock.calls.at(-1)?.[0]?.(sharedActivity());

    // Negative control: with the per-recipient strip removed the thread and
    // quick payloads carry `SHARED-SECRET-7788`, so both of these fail.
    for (const id of [2, 3]) {
      expect(delivered.get(id)).toHaveLength(1);
      const payload = delivered.get(id)?.[0] as Record<string, unknown>;
      expect(payload.url).toBeFalsy();
      expect(JSON.stringify(payload)).not.toContain('SHARED-SECRET-7788');
      // The per-window indicator still gets everything except the location.
      expect(payload).toMatchObject({
        id: 'activity-1',
        tool: 'browser_navigate',
        phase: 'running',
        controlOwner: 'agent',
        scopeId: 'workspace-a',
      });
    }
  });

  it('still hands the shared active-tab URL to the main window', async () => {
    windowRegistry.entries.set(3, { type: 'quick' });
    const delivered = pushTargets();
    const { registerBrowserIpcHandlers } = await import('../../electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
    runtimeMock.subscribeAgentActivity.mock.calls.at(-1)?.[0]?.(sharedActivity());

    expect(delivered.get(1)).toHaveLength(1);
    expect(delivered.get(1)?.[0]).toMatchObject({
      url: 'http://127.0.0.1:9222/shared/SHARED-SECRET-7788',
      tool: 'browser_navigate',
    });
  });
});
