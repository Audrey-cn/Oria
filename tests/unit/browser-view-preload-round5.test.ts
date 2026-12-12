import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createBrowserViewApi } from '@electron/preload-api/browser-view';

describe('Browser view Round 5 preload', () => {
  it('forwards native controls and exposes metadata/download subscriptions with isolated disposal', async () => {
    const emitter = new EventEmitter();
    const invoke = vi.fn(async () => ({ ok: true }));
    const ipc = Object.assign(emitter, { invoke });
    const api = createBrowserViewApi(ipc as never);
    await api.stop({ scopeId: 'view' });
    await api.openDevTools({ scopeId: 'view' });
    await api.findInPage({ scopeId: 'view', text: 'hello', options: { matchCase: true } });
    await api.downloadAction({ scopeId: 'view', downloadId: 'download', action: 'pause' });
    expect(invoke.mock.calls).toEqual([
      ['browser-view:stop', { scopeId: 'view' }],
      ['browser-view:open-devtools', { scopeId: 'view' }],
      [
        'browser-view:find-in-page',
        { scopeId: 'view', text: 'hello', options: { matchCase: true } },
      ],
      [
        'browser-view:download-action',
        { scopeId: 'view', downloadId: 'download', action: 'pause' },
      ],
    ]);
    const meta = vi.fn();
    const download = vi.fn();
    const find = vi.fn();
    const offFind = api.onFindRequested(find);
    const offMeta = api.onPageMeta(meta);
    const offDownload = api.onDownloadUpdated(download);
    const page = { scopeId: 'view', url: 'https://example.test', title: 'Title', isLoading: false };
    const update = {
      downloadId: 'download',
      scopeId: 'view',
      filename: 'file.txt',
      url: 'https://example.test/file',
      savePath: '/Downloads/file.txt',
      receivedBytes: 0,
      totalBytes: 10,
      state: 'progressing' as const,
      paused: false,
    };
    emitter.emit('browser-view:find-requested', {}, { scopeId: 'view' });
    emitter.emit('browser-view:page-meta', {}, page);
    emitter.emit('browser-view:download-updated', {}, update);
    expect(meta).toHaveBeenCalledWith(page);
    expect(download).toHaveBeenCalledWith(update);
    expect(find).toHaveBeenCalledExactlyOnceWith({ scopeId: 'view' });
    offFind();
    offMeta();
    offDownload();
    emitter.emit('browser-view:page-meta', {}, page);
    emitter.emit('browser-view:download-updated', {}, update);
    expect(meta).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
    expect(emitter.eventNames()).toEqual([]);
  });

  it('requests sender-scoped download snapshots through the dedicated IPC channel', async () => {
    const downloads = [
      { downloadId: 'tracked', scopeId: 'scope', paused: true, done: false, canResume: true },
    ];
    const invoke = vi.fn(async () => ({ ok: true, downloads }));
    const api = createBrowserViewApi({ invoke } as never);
    await expect(api.listDownloads({ scopeId: 'scope' })).resolves.toEqual({ ok: true, downloads });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('browser-view:list-downloads', {
      scopeId: 'scope',
    });
  });
});
