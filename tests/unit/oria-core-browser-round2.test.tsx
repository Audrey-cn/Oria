import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';
import Modal from '../../src/shared/ui/Modal';
import { WorkspaceAddMenu } from '../../src/widgets/codex-shell/ui/WorkspaceAddMenu';

const scopeId = 'oria-core-preview:s1:tab1';
const initialUrl = 'http://localhost:3000';
const target = { kind: 'url' as const, source: initialUrl, label: 'App', url: initialUrl };
type NavigationState = {
  scopeId: string;
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
};

describe('Hermes native browser round 2', () => {
  let width: number;
  let left: number;
  let resizeCallbacks: Set<() => void>;
  let urlListeners: Set<(event: { scopeId: string; url: string }) => void>;
  let navigationListeners: Set<(event: NavigationState) => void>;
  let metaListeners: Set<(event: BrowserViewPageMetaEvent) => void>;
  let api: ReturnType<typeof installApi>;

  function installApi() {
    return {
      open: vi.fn(async () => ({ ok: true })),
      navigate: vi.fn(async (_input: unknown) => ({ ok: true })),
      setBounds: vi.fn(async (_input: unknown) => ({ ok: true })),
      setZoom: vi.fn(async (_input: unknown) => ({ ok: true })),
      setInteractive: vi.fn(async (_input: unknown) => ({ ok: true })),
      goBack: vi.fn(async (_input: unknown) => ({ ok: true })),
      goForward: vi.fn(async (_input: unknown) => ({ ok: true })),
      reload: vi.fn(async (_input: unknown) => ({ ok: true })),
      hitTest: vi.fn(async (_input: unknown) => ({
        ok: true,
        hit: { tagName: 'h1', selector: '#heading', text: 'Heading' },
      })),
      getNavigationState: vi.fn(async () => ({
        ok: true,
        state: { url: initialUrl, canGoBack: false, canGoForward: false, isLoading: false },
      })),
      onUrlChanged: (listener: (event: { scopeId: string; url: string }) => void) => {
        urlListeners.add(listener);
        return () => urlListeners.delete(listener);
      },
      onNavigationStateChanged: (listener: (event: NavigationState) => void) => {
        navigationListeners.add(listener);
        return () => navigationListeners.delete(listener);
      },
      onPageMeta: (listener: (event: BrowserViewPageMetaEvent) => void) => {
        metaListeners.add(listener);
        return () => metaListeners.delete(listener);
      },
    };
  }

  beforeEach(() => {
    width = 480;
    sessionStorage.clear();
    left = 32;
    resizeCallbacks = new Set();
    urlListeners = new Set();
    navigationListeners = new Set();
    metaListeners = new Set();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      x: left,
      y: 88,
      left,
      top: 88,
      right: left + width,
      bottom: 388,
      width,
      height: 300,
      toJSON() {},
    }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: () => void) {
          resizeCallbacks.add(callback);
        }
        observe() {}
        disconnect() {
          resizeCallbacks.delete(this.callback);
        }
      }
    );
    api = installApi();
    Object.assign(window, {
      electronAPI: {
        browserView: api,
        browser: {
          captureScreenshot: vi.fn(async () => ({
            ok: true,
            imageDataUrl: 'data:image/png;base64,YQ==',
            source: 'desktop-window',
            capturedAt: '2026-11-29T00:00:00Z',
          })),
        },
        openExternalUrl: vi.fn(async () => ({ ok: true })),
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const browser = (props: Partial<React.ComponentProps<typeof OriaCoreBrowserTab>> = {}) => (
    <OriaCoreBrowserTab sessionId="s1" tabId="tab1" language="en" target={target} {...props} />
  );
  const menu = (isOpen: boolean) => (
    <WorkspaceAddMenu
      isOpen={isOpen}
      isBottomPlacement={false}
      labels={{
        addWorkspaceChanges: 'Changes',
        addWorkspaceFiles: 'Files',
        addWorkspaceSideChat: 'Side chat',
        newWorkspacePreview: 'Browser',
        newWorkspaceTerminal: 'Terminal',
        workspaceMenuCreate: 'Create',
        workspaceMenuOpen: 'Open',
      }}
      onOpenView={vi.fn()}
      onCreatePreview={vi.fn()}
      onCreatePreviewUrl={vi.fn()}
      onCreateTerminal={vi.fn()}
      onOpenSideChat={vi.fn()}
    />
  );
  const shown = () => ({ scopeId, bounds: { x: left, y: 88, width, height: 300 } });

  it('detaches for the launcher and nested modal, restores measured bounds only after both close', async () => {
    const { rerender } = render(
      <>
        {browser()}
        {menu(false)}
        <Modal isOpen={false} onClose={vi.fn()} />
      </>
    );
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    const opens = api.open.mock.calls.length;
    rerender(
      <>
        {browser()}
        {menu(true)}
        <Modal isOpen={false} onClose={vi.fn()} />
      </>
    );
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    rerender(
      <>
        {browser()}
        {menu(true)}
        <Modal isOpen onClose={vi.fn()} />
      </>
    );
    rerender(
      <>
        {browser()}
        {menu(false)}
        <Modal isOpen onClose={vi.fn()} />
      </>
    );
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    left = 60;
    width = 520;
    rerender(
      <>
        {browser()}
        {menu(false)}
        <Modal isOpen={false} onClose={vi.fn()} />
      </>
    );
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    expect(api.open).toHaveBeenCalledTimes(opens);
  });

  it('never shows a late open while a modal is present or after unmount', async () => {
    let resolveOpen!: (value: { ok: boolean }) => void;
    api.open.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const { rerender, unmount } = render(
      <>
        {browser()}
        <Modal isOpen onClose={vi.fn()} />
      </>
    );
    await act(async () => resolveOpen({ ok: true }));
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    rerender(
      <>
        {browser()}
        <Modal isOpen={false} onClose={vi.fn()} />
      </>
    );
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    unmount();
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
  });

  it('ignores navigation reads that complete after the tab unmounts', async () => {
    let resolveRead!: (value: { ok: boolean; state: NavigationState }) => void;
    api.getNavigationState.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        })
    );
    const onNavigateUrl = vi.fn();
    const { unmount } = render(browser({ onNavigateUrl }));
    await waitFor(() => expect(api.getNavigationState).toHaveBeenCalled());
    unmount();
    await act(async () =>
      resolveRead({
        ok: true,
        state: {
          scopeId,
          url: 'https://late.example',
          canGoBack: true,
          canGoForward: false,
          isLoading: false,
        },
      })
    );
    expect(onNavigateUrl).not.toHaveBeenCalled();
  });

  it('tracks scroll and layout movement and detaches the previous session on switch', async () => {
    const { rerender } = render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    left = 77;
    fireEvent.scroll(document);
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    width = 590;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    api.setBounds.mockClear();
    rerender(browser({ sessionId: 's2', previewVisible: false }));
    await act(async () => undefined);
    expect(api.setBounds).toHaveBeenCalledWith({ scopeId, bounds: null });
    expect(
      api.setBounds.mock.calls.some(
        ([input]) =>
          (input as { scopeId: string; bounds: unknown }).scopeId === scopeId &&
          (input as { bounds: unknown }).bounds !== null
      )
    ).toBe(false);
  });

  it('offers Google, Bing and local development shortcuts on a new tab', () => {
    render(browser({ target: undefined }));
    for (const name of ['Google', 'Bing', 'GitHub', 'MDN Web Docs', 'localhost']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('searches Google when a plain query is submitted', async () => {
    render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello world' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() =>
      expect(api.navigate).toHaveBeenLastCalledWith({
        scopeId,
        url: 'https://www.google.com/search?q=hello%20world',
      })
    );
  });

  it('applies responsive zoom, preserves an explicit choice through resize and navigation, and resets on click', async () => {
    render(browser());
    await waitFor(() =>
      expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 0.85 })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    expect(screen.getByText('85%', { exact: true })).toBeInTheDocument();
    width = 720;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    await waitFor(() => expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    await waitFor(() =>
      expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 0.85 })
    );
    width = 800;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(screen.getByText('85%', { exact: true })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'localhost:4000' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() =>
      expect(api.navigate).toHaveBeenLastCalledWith({ scopeId, url: 'http://localhost:4000' })
    );
    expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 0.85 });
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
    await waitFor(() => expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 1 }));
  });

  it('uses live native navigation history, opens the committed URL externally, and reloads without unmounting', async () => {
    const onNavigateUrl = vi.fn();
    render(browser({ onNavigateUrl }));
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    const next = 'https://www.python.org/docs/';
    act(() => {
      urlListeners.forEach((listener) => listener({ scopeId, url: next }));
      navigationListeners.forEach((listener) =>
        listener({ scopeId, url: next, canGoBack: true, canGoForward: false, isLoading: false })
      );
    });
    expect(screen.getByRole('textbox')).toHaveValue(next);
    expect(onNavigateUrl).toHaveBeenLastCalledWith(next);
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(api.goBack).toHaveBeenCalledWith({ scopeId });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open in system browser' }));
    expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith(next);
    const host = document.querySelector('[data-oria-core-browser-view]');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(api.reload).toHaveBeenCalledWith({ scopeId });
    expect(document.querySelector('[data-oria-core-browser-view]')).toBe(host);
  });

  it('disables external opening for file URLs and surfaces failed navigation', async () => {
    api.getNavigationState.mockResolvedValue({
      ok: true,
      state: {
        url: 'file:///tmp/index.html',
        canGoBack: true,
        canGoForward: false,
        isLoading: false,
      },
    });
    api.goBack.mockResolvedValue({ ok: false, error: 'History unavailable' } as { ok: boolean });
    render(browser({ target: { ...target, url: 'file:///tmp/index.html' } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(screen.getByRole('button', { name: 'Open in system browser' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(api.goBack).toHaveBeenCalledWith({ scopeId });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this page.');
    expect(screen.queryByText('History unavailable')).not.toBeInTheDocument();
  });

  it('uses a scoped snapshot for annotation so native layers cannot cover its editor', async () => {
    render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annotate' }));
    expect(await screen.findByAltText('Page for annotation')).toBeTruthy();
    expect(window.electronAPI.browser.captureScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId })
    );
    expect(api.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    expect(api.setInteractive).not.toHaveBeenCalledWith({ scopeId, interactive: false });
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annotating' }));
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    expect(screen.queryByAltText('Page for annotation')).toBeNull();
  });

  it('can retry an initial failed open with Reload or Enter on the same address', async () => {
    api.open.mockResolvedValueOnce({ ok: false, error: 'Connection refused' } as { ok: boolean });
    render(browser());
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this page.');
    expect(screen.queryByText('Connection refused')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Reload', { selector: 'button' }));
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
  });

  it.each(['navigation state', 'page metadata'])(
    'retries the submitted address if %s reports the previous page during a failed load',
    async (snapshot) => {
      const next = 'https://example.test/mail/#drafts';
      const onNavigateUrl = vi.fn();
      render(browser({ onNavigateUrl }));
      await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
      api.navigate.mockImplementationOnce(async () => {
        // did-start-loading can still see the previous document via getURL().
        const previous = { scopeId, url: initialUrl, isLoading: true };
        if (snapshot === 'navigation state') {
          navigationListeners.forEach((listener) =>
            listener({ ...previous, canGoBack: false, canGoForward: false })
          );
        } else {
          metaListeners.forEach((listener) => listener({ ...previous, title: 'Previous' }));
        }
        return { ok: false, error: 'Failed to load' };
      });
      fireEvent.change(screen.getByRole('textbox'), { target: { value: next } });
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      await screen.findByRole('alert');
      expect(screen.getByRole('textbox')).toHaveValue(next);
      expect(onNavigateUrl).toHaveBeenCalledExactlyOnceWith(next);
      api.getNavigationState.mockResolvedValueOnce({
        ok: true,
        state: { url: next, canGoBack: true, canGoForward: false, isLoading: false },
      });
      fireEvent.click(screen.getByText('Reload', { selector: 'button' }));
      await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
      expect(api.open).toHaveBeenLastCalledWith({ scopeId, url: next });
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it('maps a resized annotation snapshot back to its captured coordinates and exits on zoom', async () => {
    render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annotate' }));
    const image = await screen.findByAltText('Page for annotation');
    width = 960;
    act(() => resizeCallbacks.forEach((callback) => callback()));
    fireEvent.click(image.parentElement!, { clientX: 202, clientY: 173 });
    await waitFor(() => expect(api.hitTest).toHaveBeenCalledWith({ scopeId, x: 100, y: 100 }));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    await waitFor(() => expect(screen.queryByAltText('Page for annotation')).toBeNull());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
  });

  it('retains a chosen zoom when the same scoped tab is mounted again', async () => {
    const { unmount } = render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() =>
      expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 1.25 })
    );
    unmount();
    render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    expect(screen.getByText('125%', { exact: true })).toBeInTheDocument();
    expect(api.setZoom).toHaveBeenLastCalledWith({ scopeId, zoomFactor: 1.25 });
  });

  it('surfaces a rejected system-browser request', async () => {
    vi.mocked(window.electronAPI.openExternalUrl!).mockResolvedValue({ ok: false });
    render(browser());
    await waitFor(() => expect(api.setBounds).toHaveBeenLastCalledWith(shown()));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open in system browser' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Unable to open the system browser.'
    );
  });
});
