import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';
import { PreviewConsole } from '../../src/modules/oria-shell/components/PreviewConsole';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { BrowserSubagentSessionSummary } from '../../src/shared/types/browser-subagent';

const scopeId = 'oria-core-preview:s1:tab1';
const initialUrl = 'https://example.com';
const target = { kind: 'url' as const, source: initialUrl, label: 'App', url: initialUrl };
type PageMeta = {
  scopeId: string;
  url: string;
  title: string;
  faviconUrl?: string;
  isLoading: boolean;
};
type Download = {
  scopeId: string;
  downloadId: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'interrupted';
  paused: boolean;
  done?: boolean;
  canResume?: boolean;
};
type Activity = {
  id: string;
  tool: string;
  phase: 'running' | 'complete' | 'error' | 'control';
  timestamp: number;
  controlOwner: 'agent' | 'user';
  scopeId?: string;
  url?: string;
};
let metaListeners: Array<(event: PageMeta) => void>;
let downloadListeners: Array<(event: Download) => void>;
let activityListeners: Array<(event: Activity) => void>;
let subagentListeners: Array<(event: BrowserSubagentSessionSummary) => void>;
let findListeners: Array<(event: { scopeId: string }) => void>;
let api: ReturnType<typeof makeApi>;
let browserApi: ReturnType<typeof makeBrowserApi>;
const writeText = vi.fn(async () => undefined);
function makeApi() {
  return {
    open: vi.fn(async () => ({ ok: true })),
    navigate: vi.fn(async () => ({ ok: true })),
    setBounds: vi.fn(async (_input: unknown) => ({ ok: true })),
    setZoom: vi.fn(async () => ({ ok: true })),
    setInteractive: vi.fn(async () => ({ ok: true })),
    getNavigationState: vi.fn(async () => ({
      ok: true,
      state: { url: initialUrl, canGoBack: false, canGoForward: false, isLoading: false },
    })),
    stop: vi.fn(async (_input: unknown) => ({ ok: true })),
    reload: vi.fn(async () => ({ ok: true })),
    openDevTools: vi.fn(async (_input: unknown) => ({ ok: true })),
    findInPage: vi.fn(async (_input: unknown) => ({ ok: true })),
    downloadAction: vi.fn(async (_input: unknown) => ({ ok: true })),
    listDownloads: vi.fn(
      async (
        _input: unknown
      ): Promise<{ ok: boolean; downloads?: Download[]; error?: string }> => ({
        ok: true,
        downloads: [],
      })
    ),
    onFindRequested: (cb: (event: { scopeId: string }) => void) => {
      findListeners.push(cb);
      return vi.fn();
    },
    onPageMeta: (cb: (event: PageMeta) => void) => {
      metaListeners.push(cb);
      return vi.fn();
    },
    onDownloadUpdated: (cb: (event: Download) => void) => {
      downloadListeners.push(cb);
      return vi.fn();
    },
  };
}
function makeBrowserApi() {
  return {
    getState: vi.fn(
      async (): Promise<{
        ok: boolean;
        state: { controlOwner: 'agent' | 'user'; controlScopeId?: string };
      }> => ({
        ok: true,
        state: { controlOwner: 'agent' },
      })
    ),
    checkReadiness: vi.fn(async () => ({
      playwrightAvailable: true,
      chromiumAvailable: true,
      cuaDriverHealthy: false,
      summary: 'Playwright ready; CUA unavailable',
    })),
    listCapabilities: vi.fn(async () => ({
      ok: true,
      source: 'desktop-shell',
      browser: [],
      tab: [],
    })),
    setViewport: vi.fn(async (_input: unknown) => ({ ok: true })),
    takeOver: vi.fn(async (_input: unknown) => ({ ok: true, controlOwner: 'user' as const })),
    handBack: vi.fn(async (_input: unknown) => ({ ok: true, controlOwner: 'agent' as const })),
    onAgentActivity: (cb: (event: Activity) => void) => {
      activityListeners.push(cb);
      return vi.fn();
    },
    getSubagentSessions: vi.fn(async (): Promise<BrowserSubagentSessionSummary[]> => []),
    resumeSubagent: vi.fn(async (_request: unknown) => ({ ok: true, status: 'idle' })),
    onSubagentStateChanged: (cb: (event: BrowserSubagentSessionSummary) => void) => {
      subagentListeners.push(cb);
      return () => {
        subagentListeners = subagentListeners.filter((listener) => listener !== cb);
      };
    },
  };
}
function browser(props: Partial<React.ComponentProps<typeof OriaCoreBrowserTab>> = {}) {
  return (
    <OriaCoreBrowserTab sessionId="s1" tabId="tab1" language="en" target={target} {...props} />
  );
}
function browserWithTabStrip() {
  return (
    <>
      <OriaCoreWorkspaceTabStrip
        sessionId="s1"
        language="en"
        tabs={[
          {
            id: 'tab1',
            kind: 'preview',
            title: initialUrl,
            props: { url: initialUrl },
            closable: true,
            source: 'manual',
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
        activeTabId="tab1"
        onActivateTab={() => {}}
        onCloseTab={() => {}}
      />
      {browser()}
    </>
  );
}
function downloadsButton(count: number) {
  const button = screen.getByRole('button', { name: 'Downloads' });
  const badge = button.querySelector('[data-browser-download-count]');
  if (count === 0) {
    expect(button).not.toHaveAttribute('aria-description');
    expect(badge).toBeNull();
  } else {
    expect(button).toHaveAttribute('aria-description', `${count} active or completed`);
    expect(badge?.textContent).toBe(String(count));
  }
  return button;
}

function downloadRecord(values: Partial<Download> = {}): Download {
  return {
    scopeId,
    downloadId: 'd1',
    filename: 'report.pdf',
    url: initialUrl,
    savePath: '/downloads/report.pdf',
    receivedBytes: 25,
    totalBytes: 100,
    state: 'progressing',
    paused: false,
    ...values,
  };
}
function emitDownload(values: Partial<Download> = {}) {
  act(() => downloadListeners.at(-1)?.(downloadRecord(values)));
}
function emitActivity(values: Partial<Activity> = {}) {
  act(() =>
    activityListeners.at(-1)?.({
      id: 'a1',
      tool: 'browser_click',
      phase: 'running',
      timestamp: Date.now(),
      controlOwner: 'agent',
      scopeId,
      ...values,
    })
  );
}
beforeEach(() => {
  findListeners = [];
  metaListeners = [];
  downloadListeners = [];
  activityListeners = [];
  subagentListeners = [];
  api = makeApi();
  browserApi = makeBrowserApi();
  sessionStorage.clear();
  writeText.mockClear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 480,
    bottom: 300,
    width: 480,
    height: 300,
    toJSON() {},
  });
  Object.assign(window, { electronAPI: { browserView: api, browser: browserApi } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Hermes browser round 5', () => {
  it('honors caller-supplied suggestions in the empty pane', async () => {
    render(
      browser({
        target: undefined,
        suggestedUrls: [{ label: 'Project docs', url: 'https://docs.example.test' }],
      })
    );
    expect(screen.queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Project docs' }));
    await waitFor(() =>
      expect(api.open).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://docs.example.test',
        })
      )
    );
  });

  it('hydrates the scoped pause banner and resumes the same browser session', async () => {
    const session: BrowserSubagentSessionSummary = {
      browserSessionId: 'bs-1',
      parentSessionId: 's1',
      role: 'Checkout',
      status: 'paused_for_user',
      pauseReason: 'PAYMENT_REQUIRED',
      updatedAt: new Date().toISOString(),
    };
    browserApi.getSubagentSessions.mockResolvedValue([
      session,
      { ...session, browserSessionId: 'bs-other', parentSessionId: 'other' },
    ]);
    const { unmount } = render(browser({ language: 'zh' }));
    expect(await screen.findByText('请在浏览器中处理付款')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '已完成，继续执行' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '在浏览器接管' }));
    await waitFor(() =>
      expect(browserApi.takeOver).toHaveBeenCalledWith({ browserSessionId: 'bs-1' })
    );
    const resume = screen.getByRole('button', { name: '已完成，继续执行' });
    await waitFor(() => expect(resume).not.toBeDisabled());
    fireEvent.click(resume);
    await waitFor(() =>
      expect(browserApi.resumeSubagent).toHaveBeenCalledWith({ browserSessionId: 'bs-1', scopeId })
    );
    act(() => subagentListeners.at(-1)?.({ ...session, status: 'running', pauseReason: 'NONE' }));
    expect(screen.queryByText('请在浏览器中处理付款')).not.toBeInTheDocument();
    unmount();
    expect(subagentListeners).toHaveLength(0);
  });

  it.each([
    ['  open ai browser  ', 'https://www.google.com/search?q=open%20ai%20browser'],
    ['weather', 'https://www.google.com/search?q=weather'],
    [' 猫 图片 ', 'https://www.google.com/search?q=%E7%8C%AB%20%E5%9B%BE%E7%89%87'],
    ['localhost:3000/app', 'http://localhost:3000/app'],
    ['example.com/docs', 'http://example.com/docs'],
    ['http://127.0.0.1:8080/app', 'http://127.0.0.1:8080/app'],
    ['file:///tmp/page.html', 'file:///tmp/page.html'],
    ['/local/preview', '/local/preview'],
    ['about:blank', 'about:blank'],
  ])('submits address %s as %s', async (address, expected) => {
    const onNavigateUrl = vi.fn();
    render(browser({ onNavigateUrl }));
    await act(async () => undefined);
    const input = screen.getByRole('textbox', { name: 'URL' });
    fireEvent.change(input, { target: { value: address } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigateUrl).toHaveBeenLastCalledWith(expected);
    await waitFor(() => expect(api.navigate).toHaveBeenCalledWith({ scopeId, url: expected }));
  });

  it('keeps site settings reachable via the secure connection icon', async () => {
    render(browser());
    const settings = await screen.findByRole('button', { name: 'Site settings' });
    expect(settings).toContainElement(screen.getByLabelText('Secure connection'));
    fireEvent.click(settings);
    expect(screen.getByRole('dialog', { name: 'Site settings' })).toBeInTheDocument();
  });

  it('keeps failed readiness diagnostics out of the chrome and only shows real downloads', async () => {
    browserApi.checkReadiness.mockResolvedValue({
      playwrightAvailable: true,
      chromiumAvailable: false,
      cuaDriverHealthy: false,
      summary: 'Playwright: available · Chromium: missing · CUA Driver: not ready',
    });
    const { container } = render(browser());
    await act(async () => undefined);
    expect(container.querySelector('[data-browser-readiness-strip]')).not.toBeInTheDocument();
    expect(screen.queryByText(/Playwright:.*CUA Driver:/)).not.toBeInTheDocument();
    downloadsButton(0);
    const address = screen.getByRole('textbox', { name: 'URL' });
    fireEvent.change(address, { target: { value: 'https://next.example' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    expect(container.querySelector('[data-browser-readiness-strip]')).not.toBeInTheDocument();
    await act(async () => undefined);
    emitDownload();
    expect(downloadsButton(1)).toBeInTheDocument();
    expect(container.querySelector('[data-browser-readiness-strip]')).not.toBeInTheDocument();
  });

  it('starts with a flush responsive viewport and four actions after the address', async () => {
    const { container } = render(browser());
    await act(async () => undefined);
    const viewport = container.querySelector('[data-oria-core-browser-viewport]');
    expect(viewport).toHaveStyle({ width: '100%', height: '100%' });
    expect(viewport).not.toHaveClass('mx-auto', 'my-2');
    const toolbar = container.querySelector('[data-preview-toolbar]');
    expect(Array.from(toolbar?.children ?? []).slice(4)).toHaveLength(4);
    expect(screen.queryByText('example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zoom out' })).not.toBeInTheDocument();
  });

  describe('native bounds scheduling', () => {
    let left: number;
    let frames: Map<number, FrameRequestCallback>;
    let observers: Array<{ nodes: Element[]; callback: () => void }>;
    let nextFrame: number;
    const flushFrame = () => {
      act(() => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach((callback) => callback(0));
      });
    };
    const visibleCalls = () =>
      api.setBounds.mock.calls.filter(([input]) => (input as { bounds: unknown }).bounds !== null);
    beforeEach(() => {
      left = 0;
      nextFrame = 0;
      frames = new Map();
      observers = [];
      vi.stubGlobal(
        'requestAnimationFrame',
        vi.fn((callback: FrameRequestCallback) => {
          frames.set(++nextFrame, callback);
          return nextFrame;
        })
      );
      vi.stubGlobal(
        'cancelAnimationFrame',
        vi.fn((id: number) => frames.delete(id))
      );
      vi.stubGlobal(
        'ResizeObserver',
        class {
          record: { nodes: Element[]; callback: () => void };
          constructor(callback: () => void) {
            this.record = { nodes: [], callback };
            observers.push(this.record);
          }
          observe(node: Element) {
            this.record.nodes.push(node);
          }
          disconnect() {}
        }
      );
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(() => ({
        x: left,
        y: 0,
        left,
        top: 0,
        right: left + 480,
        bottom: 300,
        width: 480,
        height: 300,
        toJSON() {},
      }));
    });

    it('tracks scrollport-only resizing when the docked console expands and collapses', async () => {
      const mutations = vi.spyOn(MutationObserver.prototype, 'observe');
      let scrollportHeight = 300;
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
        this: HTMLElement
      ) {
        const height = this.hasAttribute('data-oria-core-browser-scrollport')
          ? scrollportHeight
          : 300;
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 480,
          bottom: height,
          width: 480,
          height,
          toJSON() {},
        };
      });
      const { container } = render(browser());
      await act(async () => undefined);
      flushFrame();
      const host = container.querySelector('[data-oria-core-browser-view]')!;
      const scrollport = container.querySelector('[data-oria-core-browser-scrollport]')!;
      const resizeScrollport = (height: number) => {
        scrollportHeight = height;
        act(() =>
          observers
            .filter(({ nodes }) => nodes.includes(scrollport))
            .forEach(({ callback }) => callback())
        );
        flushFrame();
      };
      expect(container.querySelector('[data-oria-core-preview-console-list]')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Show console' }));
      fireEvent.keyDown(document, { key: 'Escape' });
      resizeScrollport(180);
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 180 },
        viewport: { width: 480, height: 300, offsetX: 0, offsetY: 0 },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Collapse console' }));
      resizeScrollport(300);
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
      });
      expect(observers.find(({ nodes }) => nodes.includes(host))?.nodes).toContain(
        host.parentElement
      );
      expect(mutations).not.toHaveBeenCalled();
    });

    it('re-sends identical CSS bounds when the owner zoom changes', async () => {
      let onZoomChanged: (() => void) | undefined;
      const unsubscribe = vi.fn();
      Object.assign(window.electronAPI, {
        zoom: {
          onChanged: (listener: () => void) => {
            onZoomChanged = listener;
            return unsubscribe;
          },
        },
      });
      const { unmount } = render(browser());
      await act(async () => undefined);
      flushFrame();
      api.setBounds.mockClear();
      act(() => onZoomChanged?.());
      flushFrame();
      expect(api.setBounds).toHaveBeenCalledExactlyOnceWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
      });
      unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it('tracks the pane position as its grid slot resizes during a splitter transition', async () => {
      const { container } = render(<div data-shell-right-surface-slot>{browser()}</div>);
      await act(async () => undefined);
      flushFrame();
      const slot = container.querySelector('[data-shell-right-surface-slot]')!;
      left = 24;
      act(() =>
        observers.filter(({ nodes }) => nodes.includes(slot)).forEach(({ callback }) => callback())
      );
      flushFrame();
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 24, y: 0, width: 480, height: 300 },
      });
    });

    it('coalesces event bursts per frame and preserves fractional CSS edges', async () => {
      render(browser());
      await act(async () => undefined);
      expect(visibleCalls()).toHaveLength(0);
      flushFrame();
      expect(visibleCalls()).toHaveLength(1);
      api.setBounds.mockClear();
      left = 10.125;
      fireEvent.resize(window);
      fireEvent.scroll(document);
      act(() => observers.forEach((observer) => observer.callback()));
      expect(visibleCalls()).toHaveLength(0);
      flushFrame();
      expect(visibleCalls()).toHaveLength(1);
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 10.125, y: 0, width: 480, height: 300 },
      });
      fireEvent.resize(window);
      flushFrame();
      expect(visibleCalls()).toHaveLength(1);
    });

    it('keeps the existing native page hidden behind Site Settings and restores it when settings close', async () => {
      render(browser());
      await act(async () => undefined);
      flushFrame();
      fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
      expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
      expect(screen.getByRole('button', { name: 'Find in page' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Annotate' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show console' }));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.getByRole('button', { name: 'Collapse console' })).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Site settings' })).not.toBeInTheDocument();
      flushFrame();
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
      });
      expect(api.open).toHaveBeenCalledOnce();
    });

    it('tracks visual viewport offsets and removes viewport listeners on unmount', async () => {
      const viewport = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0 });
      vi.stubGlobal('visualViewport', viewport);
      const remove = vi.spyOn(viewport, 'removeEventListener');
      const { unmount } = render(browser());
      await act(async () => undefined);
      flushFrame();
      api.setBounds.mockClear();
      viewport.offsetLeft = 6;
      viewport.offsetTop = 4;
      act(() => {
        viewport.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('scroll'));
      });
      expect(visibleCalls()).toHaveLength(0);
      flushFrame();
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 6, y: 4, width: 480, height: 300 },
      });
      unmount();
      expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
      expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
      api.setBounds.mockClear();
      viewport.dispatchEvent(new Event('resize'));
      flushFrame();
      expect(api.setBounds).not.toHaveBeenCalled();
    });

    it('does not deduplicate changed full viewport sizes behind the same clipped bounds', async () => {
      let fullWidth = 1280;
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
        this: HTMLElement
      ) {
        const width = this.hasAttribute('data-oria-core-browser-view') ? fullWidth : 480;
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: width,
          bottom: 300,
          width,
          height: 300,
          toJSON() {},
        };
      });
      render(browser());
      await act(async () => undefined);
      flushFrame();
      api.setBounds.mockClear();
      fullWidth = 1300;
      fireEvent.resize(window);
      flushFrame();
      expect(api.setBounds).toHaveBeenCalledExactlyOnceWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
        viewport: { width: 1300, height: 300, offsetX: 0, offsetY: 0 },
      });
    });

    it('hides immediately, cancels queued bounds, and restores the same rect on reveal', async () => {
      const { rerender, unmount } = render(browser());
      await act(async () => undefined);
      flushFrame();
      left = 20;
      fireEvent.resize(window);
      api.setBounds.mockClear();
      rerender(browser({ previewVisible: false }));
      expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
      expect(cancelAnimationFrame).toHaveBeenCalled();
      flushFrame();
      expect(visibleCalls()).toHaveLength(0);
      left = 0;
      rerender(browser());
      await act(async () => undefined);
      flushFrame();
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
      });
      fireEvent.resize(window);
      unmount();
      api.setBounds.mockClear();
      flushFrame();
      expect(api.setBounds).not.toHaveBeenCalled();
    });

    it('cancels an old scope frame before positioning the replacement scope', async () => {
      const { rerender } = render(browser());
      await act(async () => undefined);
      flushFrame();
      left = 12;
      fireEvent.resize(window);
      rerender(browser({ sessionId: 's2' }));
      await act(async () => undefined);
      api.setBounds.mockClear();
      flushFrame();
      expect(visibleCalls()).toEqual([
        [
          {
            scopeId: 'oria-core-preview:s2:tab1',
            bounds: { x: 12, y: 0, width: 480, height: 300 },
          },
        ],
      ]);
    });
  });

  it('clips native bounds to the visible scrollport for oversized presets', async () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement
    ) {
      const width = this.hasAttribute('data-oria-core-browser-view') ? 1280 : 480;
      const height = this.hasAttribute('data-oria-core-browser-view') ? 800 : 300;
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        width,
        height,
        toJSON() {},
      };
    });
    render(browser());
    await waitFor(() =>
      expect(api.setBounds).toHaveBeenLastCalledWith({
        scopeId,
        bounds: { x: 0, y: 0, width: 480, height: 300 },
        viewport: { width: 1280, height: 800, offsetX: 0, offsetY: 0 },
      })
    );
  });

  it('restores control on remount and does not let a late state read override new activity', async () => {
    browserApi.getState.mockResolvedValue({
      ok: true,
      state: { controlOwner: 'user', controlScopeId: scopeId },
    });
    const first = render(browser());
    await waitFor(() => expect(screen.getByText('You have control')).toBeInTheDocument());
    first.unmount();
    let resolveState!: (value: {
      ok: boolean;
      state: { controlOwner: 'agent' | 'user'; controlScopeId?: string };
    }) => void;
    browserApi.getState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveState = resolve;
        })
    );
    render(browser());
    emitActivity({ controlOwner: 'user', phase: 'control' });
    await act(async () =>
      resolveState({ ok: true, state: { controlOwner: 'agent', controlScopeId: scopeId } })
    );
    expect(screen.getByText('You have control')).toBeInTheDocument();
  });

  it('ignores native positioning errors from a former host lifetime even after returning to that scope', async () => {
    let resolveBounds!: (value: { ok: boolean; error?: string }) => void;
    let captured = false;
    api.setBounds.mockImplementation(async (input) => {
      if (!captured && (input as { bounds: unknown }).bounds) {
        captured = true;
        return new Promise((resolve) => {
          resolveBounds = resolve;
        });
      }
      return { ok: true };
    });
    const { rerender } = render(browser());
    await waitFor(() => expect(captured).toBe(true));
    rerender(browser({ sessionId: 's2' }));
    rerender(browser());
    await act(async () => resolveBounds({ ok: false, error: 'old positioning failed' }));
    expect(screen.queryByText('old positioning failed')).not.toBeInTheDocument();
  });

  it('uses a fixed, scrollable mobile viewport and restores responsive fill', async () => {
    const { container } = render(browser());
    await waitFor(() => expect(api.open).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Viewport' }), {
      target: { value: 'mobile' },
    });
    const viewport = container.querySelector('[data-oria-core-browser-viewport]')!;
    expect(viewport).toHaveStyle({ width: '390px', height: '844px' });
    expect(viewport.parentElement).toHaveClass('overflow-auto');
    await waitFor(() =>
      expect(browserApi.setViewport).toHaveBeenCalledWith({
        id: 'mobile',
        width: 390,
        height: 844,
        url: initialUrl,
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Viewport' }), {
      target: { value: 'responsive' },
    });
    expect(viewport).toHaveStyle({ width: '100%', height: '100%' });
  });

  it('restores the kept-alive page title and favicon in the tab strip alone', async () => {
    api.getNavigationState.mockResolvedValue({
      ok: true,
      state: {
        url: initialUrl,
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
        title: 'Kept alive page',
        faviconUrl: 'https://example.com/saved.ico',
      },
    });
    const first = render(browserWithTabStrip());
    await screen.findByRole('tab', { name: 'Kept alive page' });
    first.unmount();
    render(browserWithTabStrip());
    const tab = await screen.findByRole('tab', { name: 'Kept alive page' });
    expect(screen.getAllByText('Kept alive page')).toHaveLength(1);
    expect(tab.querySelector('img')).toHaveAttribute('src', 'https://example.com/saved.ico');
  });

  it('does not let an old URL copy close a newly opened menu in another tab', async () => {
    let finishCopy!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCopy = resolve;
        })
    );
    const { rerender } = render(browser());
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    rerender(browser({ tabId: 'tab2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    await act(async () => finishCopy());
    expect(screen.getByRole('dialog', { name: 'Site settings' })).toBeInTheDocument();
    expect(screen.queryByText('URL copied')).not.toBeInTheDocument();
  });

  it('updates the tab strip metadata during loading and keeps stop, SSL status, and URL selection', async () => {
    const { container } = render(browserWithTabStrip());
    await waitFor(() => expect(metaListeners).toHaveLength(2));
    act(() =>
      metaListeners.forEach((listener) =>
        listener({
          scopeId,
          url: initialUrl,
          title: 'Actual page title',
          faviconUrl: 'https://example.com/favicon.ico',
          isLoading: true,
        })
      )
    );
    const tab = screen.getByRole('tab', { name: 'Actual page title' });
    expect(screen.getAllByText('Actual page title')).toHaveLength(1);
    expect(tab.querySelector('img')).toHaveAttribute('src', 'https://example.com/favicon.ico');
    expect(container.querySelector('[data-browser-loading-progress]')).toBeInTheDocument();
    expect(screen.getByLabelText('Secure connection')).toBeInTheDocument();
    const address = screen.getByRole('textbox', { name: 'URL' }) as HTMLInputElement;
    fireEvent.focus(address);
    expect(address.selectionStart).toBe(0);
    expect(address.selectionEnd).toBe(initialUrl.length);
    fireEvent.click(screen.getByRole('button', { name: 'Stop loading' }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith({ scopeId }));
    act(() =>
      metaListeners.forEach((listener) =>
        listener({
          scopeId,
          url: 'http://example.com',
          title: 'HTTP page',
          isLoading: false,
        })
      )
    );
    expect(screen.getByLabelText('HTTP connection')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(container.querySelector('[data-browser-loading-progress]')).not.toBeInTheDocument();
  });

  it('removes dead switches, opens devtools, closes after copying with feedback, and returns Escape focus', async () => {
    render(browser());
    const menuButton = screen.getByRole('button', { name: 'Site settings' });
    fireEvent.click(menuButton);
    expect(screen.queryByRole('menuitemcheckbox')).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menuButton).toHaveFocus();
    fireEvent.click(menuButton);
    fireEvent.click(screen.getByRole('button', { name: 'Developer tools' }));
    await waitFor(() => expect(api.openDevTools).toHaveBeenCalledWith({ scopeId }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/copied/i));
    expect(writeText).toHaveBeenCalledWith(initialUrl);
    expect(screen.queryByRole('dialog', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('docks find above the native viewport, finds next, and clears selection on close and scope change', async () => {
    const { rerender } = render(browser());
    act(() => findListeners.at(-1)?.({ scopeId }));
    const find = screen.getByRole('textbox', { name: 'Find in page' });
    expect(find).toHaveFocus();
    fireEvent.change(find, { target: { value: 'needle' } });
    await waitFor(() => expect(api.findInPage).toHaveBeenCalledWith({ scopeId, text: 'needle' }));
    act(() => screen.getByRole('textbox', { name: 'URL' }).focus());
    act(() => findListeners.at(-1)?.({ scopeId }));
    expect(find).toHaveFocus();
    fireEvent.keyDown(find, { key: 'Enter', shiftKey: true });
    expect(api.findInPage).toHaveBeenLastCalledWith({
      scopeId,
      text: 'needle',
      options: { forward: false, findNext: true },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close find' }));
    expect(api.findInPage).toHaveBeenLastCalledWith({ scopeId, text: '' });
    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in page' }), {
      target: { value: 'other' },
    });
    await act(async () => rerender(browser({ sessionId: 's2' })));
    expect(screen.queryByRole('textbox', { name: 'Find in page' })).not.toBeInTheDocument();
    expect(api.findInPage).toHaveBeenLastCalledWith({ scopeId, text: '' });
  });

  it('filters downloads by scope, occludes for the popover and supports tracked download actions', async () => {
    const { rerender } = render(browser());
    await waitFor(() =>
      expect(api.setBounds).toHaveBeenCalledWith(
        expect.objectContaining({ bounds: expect.any(Object) })
      )
    );
    emitDownload({ scopeId: 'other' });
    downloadsButton(0);
    emitDownload();
    fireEvent.click(downloadsButton(1));
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    expect(screen.getByText('report.pdf')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'report.pdf' })).toHaveAttribute(
      'aria-valuenow',
      '25'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pause report.pdf' }));
    await waitFor(() =>
      expect(api.downloadAction).toHaveBeenCalledWith({
        scopeId,
        downloadId: 'd1',
        action: 'pause',
      })
    );
    emitDownload({ paused: true });
    fireEvent.click(screen.getByRole('button', { name: 'Resume report.pdf' }));
    expect(api.downloadAction).toHaveBeenLastCalledWith({
      scopeId,
      downloadId: 'd1',
      action: 'resume',
    });
    emitDownload({ state: 'completed', receivedBytes: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Open report.pdf' }));
    expect(api.downloadAction).toHaveBeenLastCalledWith({
      scopeId,
      downloadId: 'd1',
      action: 'open',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show in Finder report.pdf' }));
    expect(api.downloadAction).toHaveBeenLastCalledWith({
      scopeId,
      downloadId: 'd1',
      action: 'show-in-folder',
    });
    const oldListener = downloadListeners[0]!;
    await act(async () => rerender(browser({ tabId: 'tab2' })));
    act(() =>
      oldListener({
        scopeId,
        downloadId: 'late',
        filename: 'old.pdf',
        url: initialUrl,
        savePath: '/old.pdf',
        receivedBytes: 0,
        totalBytes: 1,
        state: 'progressing',
        paused: false,
      })
    );
    downloadsButton(0);
  });

  it('restores completed and paused downloads when returning to a kept-alive scope', async () => {
    api.listDownloads.mockResolvedValue({
      ok: true,
      downloads: [
        downloadRecord({
          downloadId: 'complete',
          filename: 'saved.pdf',
          state: 'completed',
          done: true,
          receivedBytes: 100,
        }),
        downloadRecord({ paused: true, done: false }),
      ],
    });
    const first = render(browser());
    await waitFor(() => expect(downloadsButton(2)).toBeInTheDocument());
    first.unmount();
    render(browser());
    await waitFor(() => expect(downloadsButton(2)).toBeInTheDocument());
    fireEvent.click(downloadsButton(2));
    expect(screen.getByRole('button', { name: 'Open saved.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume report.pdf' })).toBeInTheDocument();
    expect(api.listDownloads).toHaveBeenLastCalledWith({ scopeId });
  });

  it('merges a download snapshot without overwriting newer events or losing other completed entries', async () => {
    let resolveList!: (value: { ok: boolean; downloads: Download[] }) => void;
    api.listDownloads.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        })
    );
    render(browser());
    emitDownload({ receivedBytes: 80, paused: true });
    await act(async () =>
      resolveList({
        ok: true,
        downloads: [
          downloadRecord(),
          downloadRecord({
            downloadId: 'complete',
            filename: 'saved.pdf',
            state: 'completed',
            done: true,
          }),
          downloadRecord({ downloadId: 'foreign', scopeId: 'other', filename: 'foreign.pdf' }),
        ],
      })
    );
    fireEvent.click(downloadsButton(2));
    expect(screen.getByRole('progressbar', { name: 'report.pdf' })).toHaveAttribute(
      'aria-valuenow',
      '80'
    );
    expect(screen.getByRole('button', { name: 'Resume report.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open saved.pdf' })).toBeInTheDocument();
    expect(screen.queryByText('foreign.pdf')).not.toBeInTheDocument();
  });

  it('ignores a kept-alive download snapshot completing after a scope switch', async () => {
    let resolveList!: (value: { ok: boolean; downloads: Download[] }) => void;
    api.listDownloads.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        })
    );
    const { rerender } = render(browser());
    rerender(browser({ tabId: 'tab2' }));
    await act(async () =>
      resolveList({ ok: true, downloads: [downloadRecord({ state: 'completed', done: true })] })
    );
    downloadsButton(0);
  });

  it('keeps resumable interrupted downloads active until the terminal done event', async () => {
    await act(async () => {
      render(browser());
    });
    emitDownload({ state: 'interrupted', done: false, canResume: true });
    fireEvent.click(downloadsButton(1));
    fireEvent.click(screen.getByRole('button', { name: 'Resume report.pdf' }));
    expect(api.downloadAction).toHaveBeenLastCalledWith({
      scopeId,
      downloadId: 'd1',
      action: 'resume',
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel report.pdf' }));
    });
    expect(api.downloadAction).toHaveBeenLastCalledWith({
      scopeId,
      downloadId: 'd1',
      action: 'cancel',
    });
    emitDownload({ state: 'interrupted', done: false, canResume: false });
    expect(screen.queryByRole('button', { name: 'Resume report.pdf' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel report.pdf' })).toBeInTheDocument();
    expect(downloadsButton(1)).toBeInTheDocument();
    emitDownload({ state: 'interrupted', done: true, canResume: false });
    expect(downloadsButton(0)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume report.pdf' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel report.pdf' })).not.toBeInTheDocument();
  });

  it('shows singleton runtime activity across URL changes so the destination can be taken over', async () => {
    render(browser());
    emitActivity({
      scopeId: undefined,
      url: 'https://different.example/destination',
      tool: 'browser_navigate',
    });
    expect(screen.getByText(/Agent is operating.*browser_navigate/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    await waitFor(() => expect(browserApi.takeOver).toHaveBeenCalledWith({ scopeId }));
  });

  it('lets newer activity win over a pending control response and releases the pending button', async () => {
    let resolveControl!: (value: { ok: boolean; controlOwner: 'user' }) => void;
    browserApi.takeOver.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveControl = resolve;
        })
    );
    render(browser());
    emitActivity();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    emitActivity({ id: 'a2', phase: 'control', controlOwner: 'agent' });
    await act(async () => resolveControl({ ok: true, controlOwner: 'user' }));
    expect(screen.queryByText('You have control')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take Over' })).toBeEnabled();
  });

  it('shows scoped agent activity with take-over and hand-back control', async () => {
    const { container } = render(browser());
    await act(async () => undefined);
    emitActivity({ scopeId: 'other', tool: 'foreign_tool' });
    expect(screen.queryByText(/foreign_tool/)).not.toBeInTheDocument();
    emitActivity();
    expect(container.querySelector('[data-browser-event-strip]')).toBeInTheDocument();
    expect(screen.getByText(/Agent is operating.*browser_click/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    await waitFor(() => expect(screen.getByText('You have control')).toBeInTheDocument());
    expect(browserApi.takeOver).toHaveBeenCalledWith({ scopeId });
    fireEvent.click(screen.getByRole('button', { name: 'Hand Back' }));
    await waitFor(() => expect(browserApi.handBack).toHaveBeenCalledWith({ scopeId }));
  });

  it('ignores old metadata and take-over completions after a scope switch', async () => {
    let resolveControl!: (value: { ok: boolean; controlOwner: 'user' }) => void;
    browserApi.takeOver.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveControl = resolve;
        })
    );
    const { rerender } = render(browser());
    emitActivity();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    const oldMeta = metaListeners[0]!;
    rerender(browser({ sessionId: 's2' }));
    await act(async () => {
      resolveControl({ ok: true, controlOwner: 'user' });
      oldMeta({ scopeId, url: initialUrl, title: 'Stale title', isLoading: true });
    });
    expect(screen.queryByText('You have control')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: /Loading/ })).not.toBeInTheDocument();
  });
});

it('filters console levels and text, preserves checkbox selection, and sends only selected messages', () => {
  const onSendSelected = vi.fn();
  render(
    <PreviewConsole
      language="en"
      onClear={vi.fn()}
      onSendSelected={onSendSelected}
      entries={[
        {
          id: 1,
          level: 3,
          message: 'request failed',
          line: 4,
          sourceId: 'app.js',
        },
        {
          id: 2,
          level: 2,
          message: 'slow response',
          line: 9,
          sourceId: 'app.js',
        },
        {
          id: 3,
          level: 0,
          message: 'ready',
          line: 1,
          sourceId: 'main.js',
        },
      ]}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Expand console' }));
  fireEvent.click(screen.getByRole('button', { name: 'Error' }));
  expect(screen.queryByText('slow response')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select request failed' }));
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search console' }), {
    target: { value: 'slow' },
  });
  expect(screen.queryByText('request failed')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select slow response' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send selected to chat (2)' }));
  expect(onSendSelected).toHaveBeenCalledWith(
    '[error] request failed (app.js:4)\n[warn] slow response (app.js:9)'
  );
});
