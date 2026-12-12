import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

beforeEach(() => localStorage.clear());

describe('Round 5 browser preview bridge', () => {
  it('reports native readiness as unavailable in a renderer-only preview', async () => {
    const { browser } = createMockApi(readState());
    await expect(browser!.checkReadiness()).resolves.toMatchObject({
      playwrightAvailable: false,
      chromiumAvailable: false,
      cuaDriverHealthy: false,
      summary: expect.stringMatching(/mock|preview/i),
    });
  });

  it('publishes scoped metadata on navigation and stop, then unsubscribes', async () => {
    const { browserView } = createMockApi(readState());
    const callback = vi.fn();
    const off = browserView.onPageMeta(callback);
    await browserView.open({ scopeId: 'one', url: 'https://example.test/' });
    expect(callback).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scopeId: 'one',
        url: 'https://example.test/',
        isLoading: false,
        title: expect.any(String),
      })
    );
    await expect(browserView.stop({ scopeId: 'one' })).resolves.toMatchObject({ ok: true });
    await expect(browserView.stop({ scopeId: 'missing' })).resolves.toMatchObject({ ok: false });
    off();
    callback.mockClear();
    await browserView.navigate({ scopeId: 'one', url: 'https://second.test/' });
    expect(callback).not.toHaveBeenCalled();
  });

  it('keeps takeover scoped, exposes control events, and unsubscribes cleanly', async () => {
    const { browser, browserView } = createMockApi(readState());
    const callback = vi.fn();
    const off = browser!.onAgentActivity(callback);
    await expect(browser!.takeOver({ scopeId: 'missing' })).resolves.toMatchObject({ ok: false });
    await browserView.open({ scopeId: 'one', url: 'https://example.test/' });
    await browserView.open({ scopeId: 'two', url: 'https://second.test/' });
    await expect(browser!.takeOver({ scopeId: 'one' })).resolves.toMatchObject({
      ok: true,
      controlOwner: 'user',
    });
    expect(callback).toHaveBeenLastCalledWith(
      expect.objectContaining({
        phase: 'control',
        scopeId: 'one',
        controlOwner: 'user',
      })
    );
    await expect(browser!.handBack({ scopeId: 'two' })).resolves.toMatchObject({ ok: false });
    await expect(browser!.handBack({ scopeId: 'one' })).resolves.toMatchObject({
      ok: true,
      controlOwner: 'agent',
    });
    off();
    callback.mockClear();
    await browser!.takeOver({ scopeId: 'one' });
    expect(callback).not.toHaveBeenCalled();
  });

  it('never pretends native devtools, find or an untracked download is available', async () => {
    const { browserView } = createMockApi(readState());
    await browserView.open({ scopeId: 'one', url: 'https://example.test/' });
    await expect(browserView.openDevTools({ scopeId: 'one' })).resolves.toMatchObject({
      ok: false,
    });
    await expect(browserView.findInPage({ scopeId: 'one', text: 'hello' })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      browserView.downloadAction({ scopeId: 'one', downloadId: 'untracked', action: 'open' })
    ).resolves.toMatchObject({ ok: false });
    const off = browserView.onDownloadUpdated(vi.fn());
    expect(off).toBeTypeOf('function');
    off();
  });
});
