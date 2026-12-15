import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';
import { createBrowserEvidenceChip } from '../../src/modules/chat-shell/components/ChatShell.utils';
import { ContextChipList } from '../../src/widgets/composer/ui/ContextChipList';
import type { BrowserViewElementPicked } from '../../src/types/electron-api-features';

const scopeId = 'oria-core-preview:chat:browser';
const url = 'https://example.com/docs?view=full';
const html = '<img class="diagram" src="/diagram.png">';
const screenshot = 'data:image/png;base64,aGVsbG8=';

function download(overrides: Partial<BrowserViewDownloadEvent> = {}): BrowserViewDownloadEvent {
  return {
    scopeId,
    downloadId: 'report',
    filename: 'report.pdf',
    url,
    savePath: '/downloads/report.pdf',
    receivedBytes: 25,
    totalBytes: 100,
    state: 'progressing',
    paused: false,
    ...overrides,
  };
}

function setup(pageUrl = url) {
  let onPicked: ((event: BrowserViewElementPicked) => void) | undefined;
  let onPageMeta: ((event: BrowserViewPageMetaEvent) => void) | undefined;
  let onDownload: ((record: BrowserViewDownloadEvent) => void) | undefined;
  const view = {
    open: vi.fn(async () => ({ ok: true })),
    setBounds: vi.fn(async (_input: { scopeId: string; bounds: unknown }) => ({ ok: true })),
    setZoom: vi.fn(async () => ({ ok: true })),
    setInteractive: vi.fn(async () => ({ ok: true })),
    setAudioMuted: vi.fn(async () => ({ ok: true, audioMuted: true })),
    clearSiteData: vi.fn(async () => ({ ok: true })),
    toggleDevTools: vi.fn(async () => ({ ok: true, opened: true })),
    read: vi.fn(async ({ start = 0 }: { scopeId: string; start?: number }) => ({
      ok: true,
      value: {
        current_url: pageUrl,
        text: start === 0 ? 'Page ' : 'content',
        start,
        end: start === 0 ? 5 : 12,
        total_chars: 12,
      },
    })),
    startElementPicker: vi.fn(async () => ({ ok: true })),
    stopElementPicker: vi.fn(async () => ({ ok: true })),
    onPageMeta: (callback: (event: BrowserViewPageMetaEvent) => void) => {
      onPageMeta = callback;
      return () => {
        onPageMeta = undefined;
      };
    },
    onElementPicked: (callback: (event: BrowserViewElementPicked) => void) => {
      onPicked = callback;
      return () => {
        onPicked = undefined;
      };
    },
    listDownloads: vi.fn(async () => ({ ok: true, downloads: [] as BrowserViewDownloadEvent[] })),
    onDownloadUpdated: (callback: (record: BrowserViewDownloadEvent) => void) => {
      onDownload = callback;
      return () => {
        onDownload = undefined;
      };
    },
    downloadAction: vi.fn(async () => ({ ok: true })),
  };
  const browser = {
    captureScreenshot: vi.fn(async () => ({
      ok: true,
      source: 'desktop-window',
      title: 'Docs',
      url: pageUrl,
      imageDataUrl: screenshot,
      imagePath: '/downloads/browser-shot.png',
      capturedAt: '2026-12-07T12:00:00Z',
    })),
  };
  const openExternalUrl = vi.fn(async () => ({ ok: true }));
  const onBrowserEvidence = vi.fn();
  const writeText = vi.fn(async () => undefined);
  const write = vi.fn(async (_items: ClipboardItem[]) => undefined);
  vi.stubGlobal('electronAPI', { browserView: view, browser, openExternalUrl });
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(readonly data: Record<string, Blob>) {}
    }
  );
  vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText, write } as Clipboard);
  const tab = (
    <OriaCoreBrowserTab
      sessionId="chat"
      tabId="browser"
      language="en"
      target={{ kind: 'url', source: pageUrl, label: 'Docs', url: pageUrl }}
      onBrowserEvidence={onBrowserEvidence}
    />
  );
  return {
    view,
    browser,
    openExternalUrl,
    onBrowserEvidence,
    writeText,
    write,
    tab,
    emitPageTitle: (title: string) =>
      act(() => onPageMeta?.({ scopeId, url: pageUrl, title, isLoading: false })),
    emitPicked: (event: BrowserViewElementPicked) => act(() => onPicked?.(event)),
    emitDownload: (record: BrowserViewDownloadEvent) => act(() => onDownload?.(record)),
  };
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }));
const dialog = (name: string) => screen.getByRole('dialog', { name, exact: true });

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 800, 500)
  );
  if (!('clipboard' in navigator)) {
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { clipboard: { get: () => undefined, configurable: true } })
    );
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Wave R6 native browser toolbar', () => {
  it('opens site settings with the current origin, zoom, mute, tools, and scoped site clearing', async () => {
    const { view, tab } = setup();
    render(tab);
    await waitFor(() => expect(view.setZoom).toHaveBeenCalledWith({ scopeId, zoomFactor: 1 }));
    expect(screen.getByRole('button', { name: 'Site settings' })).toHaveAttribute(
      'data-browser-site-settings-button'
    );
    click('Site settings');
    const site = within(dialog('Site settings'));
    expect(site.getByText('https://example.com')).toBeInTheDocument();
    expect(site.getByText('Secure connection HTTPS')).toBeInTheDocument();
    expect(site.getByText('100%')).toBeInTheDocument();
    click('Zoom out');
    expect(site.getByText('85%')).toBeInTheDocument();
    click('Zoom in');
    click('Zoom in');
    expect(site.getByText('125%')).toBeInTheDocument();
    click('Reset zoom');
    expect(site.getByText('100%')).toBeInTheDocument();
    click('Mute tab');
    await waitFor(() => expect(view.setAudioMuted).toHaveBeenCalledWith({ scopeId, muted: true }));
    expect(site.getByRole('button', { name: 'Unmute tab' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    click('Show console');
    expect(screen.queryByRole('dialog', { name: 'Site settings' })).not.toBeInTheDocument();
    click('Site settings');
    expect(screen.getByRole('button', { name: 'Hide console' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    click('Developer tools');
    await waitFor(() => expect(view.toggleDevTools).toHaveBeenCalledWith({ scopeId }));
    click('Site settings');
    click('Clear site data');
    expect(view.clearSiteData).toHaveBeenCalledWith({ scopeId, origin: 'https://example.com' });
    expect(await screen.findByText('Site data cleared')).toBeInTheDocument();
  });

  it('marks local origins and handles an older preload without site clearing', async () => {
    const { view, tab } = setup('http://localhost:5173/preview');
    Reflect.deleteProperty(view, 'clearSiteData');
    await act(async () => render(tab));
    click('Site settings');
    expect(screen.getByText('http://localhost:5173')).toBeInTheDocument();
    expect(screen.getByText('Local connection')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear site data' })).toBeDisabled();
  });

  it('captures directly to chat and copies PNG on right-click', async () => {
    const { browser, onBrowserEvidence, write, tab } = setup();
    render(tab);
    const button = screen.getByRole('button', { name: 'Screenshot' });
    expect(button).toHaveAttribute('data-browser-screenshot-button');
    fireEvent.click(button);
    await waitFor(() =>
      expect(onBrowserEvidence).toHaveBeenCalledWith(
        expect.stringContaining('Screenshot'),
        ['/downloads/browser-shot.png'],
        screenshot
      )
    );
    expect(browser.captureScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId, url })
    );
    fireEvent.contextMenu(button);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    const png = write.mock.calls[0]![0][0] as unknown as { data: Record<string, Blob> };
    expect(png.data['image/png']?.type).toBe('image/png');
  });

  it('lays out four native controls and moves Find and viewport into Site settings', async () => {
    const { view, tab } = setup();
    const { container } = render(tab);
    await waitFor(() => expect(view.setZoom).toHaveBeenCalledWith({ scopeId, zoomFactor: 1 }));
    const toolbar = container.querySelector('[data-preview-toolbar]')!;
    expect(toolbar).toHaveClass('h-[38px]');
    const address = screen.getByRole('textbox', { name: 'URL' }).parentElement!;
    expect(within(address).getByRole('button', { name: 'Site settings' })).toBeInTheDocument();
    const names = ['Select Element', 'Screenshot', 'Downloads', 'Share'];
    const trailing = Array.from(toolbar.children).slice(4);
    expect(trailing).toEqual(names.map((name) => screen.getByRole('button', { name })));
    expect(trailing.map((button) => button.querySelector('svg')?.classList[1])).toEqual([
      'lucide-square-mouse-pointer',
      'lucide-camera',
      'lucide-download',
      'lucide-share-2',
    ]);
    trailing.forEach((button) => expect(button).toHaveClass('h-7', 'w-7'));
    expect(screen.queryByRole('button', { name: 'Browser tools' })).not.toBeInTheDocument();
    click('Site settings');
    expect(within(dialog('Site settings')).getByRole('combobox', { name: 'Viewport' })).toHaveValue(
      'responsive'
    );
    click('Find in page');
    expect(screen.queryByRole('dialog', { name: 'Site settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Find in page' })).toHaveFocus();
  });

  it('selects a live element without occluding or capturing the page and puts its HTML into chat', async () => {
    const { view, browser, onBrowserEvidence, emitPageTitle, emitPicked, tab } = setup();
    render(tab);
    const visibleBounds = expect.objectContaining({ scopeId, bounds: expect.any(Object) });
    await waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds));
    const button = screen.getByRole('button', { name: 'Select Element' });
    expect(button).toHaveAttribute('data-browser-elements-button');
    fireEvent.click(button);
    expect(view.startElementPicker).toHaveBeenCalledWith({ scopeId, language: 'en' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveClass('bg-accent/15', 'text-accent');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds);
    expect(browser.captureScreenshot).not.toHaveBeenCalled();

    const element = {
      tagName: 'img',
      displayName: 'img "Diagram"',
      comment: 'Check the diagram.',
      imageDataUrl: screenshot,
      selector: 'img.diagram',
      text: '',
      outerHTML: html,
      bounds: { x: 2, y: 3, width: 12, height: 24 },
    };
    emitPageTitle('Docs');
    emitPicked({ scopeId: 'unrelated', element });
    expect(onBrowserEvidence).not.toHaveBeenCalled();
    emitPicked({ scopeId, element });
    expect(onBrowserEvidence).toHaveBeenCalledWith(
      `[Browser: Element] img "Diagram"\nURL: ${url}\nComment: Check the diagram.\n\`\`\`html\n${html}\n\`\`\``,
      undefined,
      screenshot
    );
    expect(screen.getByText('Element sent to chat')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows removable thumbnail cards with a single element name', () => {
    const elementName = 'textarea[name="q"]';
    const element = createBrowserEvidenceChip(`[Browser: Element] ${elementName}`, [], screenshot);
    const capture = createBrowserEvidenceChip('[Browser: Screenshot] Docs', [], screenshot);
    expect(element).toMatchObject({
      kind: 'element',
      title: elementName,
      label: elementName,
      thumbnailUrl: screenshot,
    });
    const remove = vi.fn();
    render(
      <ContextChipList
        contextChips={[element, capture]}
        activeContextChipId={null}
        onToggleChip={vi.fn()}
        onRemoveChip={remove}
        onCloseDetail={vi.fn()}
        removeLabel="Remove context"
        detailLabel="Details"
        noteLabel="Note"
      />
    );
    const thumbnail = screen.getByRole('img', { name: elementName });
    expect(thumbnail).toHaveAttribute('src', screenshot);
    expect(screen.getByRole('img', { name: 'Screenshot' })).toHaveAttribute('src', screenshot);
    const card = within(thumbnail.closest('[data-composer-context-chip]')! as HTMLElement);
    expect(card.getAllByText(elementName)).toHaveLength(1);
    fireEvent.click(card.getByRole('button', { name: 'Remove context' }));
    expect(remove).toHaveBeenCalledWith(element.id);
  });

  it('toggles off and handles native cancellation without sending evidence', async () => {
    const { view, emitPicked, onBrowserEvidence, tab } = setup();
    await act(async () => render(tab));
    const button = screen.getByRole('button', { name: 'Select Element' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(view.stopElementPicker).toHaveBeenCalledWith({ scopeId });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    emitPicked({ scopeId, cancelled: true });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(onBrowserEvidence).not.toHaveBeenCalled();
  });

  it('handles a preload without live inspection APIs', async () => {
    const { view, browser, tab } = setup();
    Reflect.deleteProperty(view, 'startElementPicker');
    await act(async () => render(tab));
    click('Select Element');
    expect(screen.getByText('Live element inspection is unavailable.')).toBeInTheDocument();
    expect(browser.captureScreenshot).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Select Element' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('shows scoped download snapshots and progress updates and invokes file actions', async () => {
    const { view, tab, emitDownload } = setup();
    view.listDownloads.mockResolvedValueOnce({
      ok: true,
      downloads: [
        download(),
        download({
          downloadId: 'saved',
          filename: 'saved.pdf',
          state: 'completed',
          receivedBytes: 100,
          done: true,
        }),
      ],
    });
    render(tab);
    const button = screen.getByRole('button', { name: 'Downloads' });
    expect(button).toHaveAttribute('data-browser-downloads-button');
    await within(button).findByText('2');
    click('Downloads');
    expect(view.listDownloads).toHaveBeenCalledWith({ scopeId });
    expect(
      within(dialog('Downloads')).getByRole('progressbar', { name: 'report.pdf' })
    ).toHaveAttribute('aria-valuenow', '25');
    emitDownload(download({ receivedBytes: 75 }));
    expect(screen.getByRole('progressbar', { name: 'report.pdf' })).toHaveAttribute(
      'aria-valuenow',
      '75'
    );
    click('Cancel report.pdf');
    click('Open saved.pdf');
    click('Show in Finder saved.pdf');
    expect(view.downloadAction.mock.calls).toEqual([
      [{ scopeId, downloadId: 'report', action: 'cancel' }],
      [{ scopeId, downloadId: 'saved', action: 'open' }],
      [{ scopeId, downloadId: 'saved', action: 'show-in-folder' }],
    ]);
  });

  it('keeps a frozen frame behind Downloads while native bounds are occluded', async () => {
    const { view, tab } = setup();
    const captureFrame = vi.fn(async () => ({ ok: true, imageDataUrl: screenshot }));
    Object.assign(view, { captureFrame });
    const { container } = render(tab);
    const visibleBounds = expect.objectContaining({ scopeId, bounds: expect.any(Object) });
    await waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds));
    click('Downloads');
    expect(captureFrame).toHaveBeenCalledWith({ scopeId });
    await screen.findByRole('dialog', { name: 'Downloads' });
    expect(container.querySelector('[data-browser-popover-backdrop]')).toHaveAttribute(
      'src',
      screenshot
    );
    expect(view.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds));
  });

  it('shares the page URL, complete page text, and opens the system browser', async () => {
    const { view, tab, onBrowserEvidence, writeText, openExternalUrl } = setup();
    render(tab);
    expect(screen.getByRole('button', { name: 'Share' })).toHaveAttribute(
      'data-browser-share-button'
    );
    click('Share');
    expect(dialog('Share')).toBeInTheDocument();
    click('Send URL to chat');
    expect(onBrowserEvidence).toHaveBeenCalledWith(expect.stringContaining(url));
    click('Share');
    click('Copy URL');
    expect(writeText).toHaveBeenCalledWith(url);
    click('Share');
    click('Copy page text');
    expect(await screen.findByText('Page text copied')).toBeInTheDocument();
    expect(view.read.mock.calls).toEqual([
      [{ scopeId, manualCopy: true }],
      [{ scopeId, start: 5, manualCopy: true }],
    ]);
    expect(writeText).toHaveBeenLastCalledWith('Page content');
    click('Share');
    click('Open in system browser');
    expect(openExternalUrl).toHaveBeenCalledWith(url);
  });

  it.each(['Site settings', 'Downloads', 'Share'])(
    'hides native bounds for %s and restores them without reopening the page',
    async (name) => {
      const { view, tab } = setup();
      render(tab);
      const visibleBounds = expect.objectContaining({ scopeId, bounds: expect.any(Object) });
      await waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds));
      click(name);
      expect(view.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith(visibleBounds));
      expect(screen.getByRole('button', { name })).toHaveFocus();
      expect(view.open).toHaveBeenCalledOnce();
    }
  );

  it('switches toolbar popovers without reattaching the native view', async () => {
    const { view, tab } = setup();
    render(tab);
    await waitFor(() =>
      expect(view.setBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ scopeId, bounds: expect.any(Object) })
      )
    );
    click('Site settings');
    view.setBounds.mockClear();
    const share = screen.getByRole('button', { name: 'Share' });
    fireEvent.mouseDown(share);
    fireEvent.click(share);
    expect(dialog('Share')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Site settings' })).not.toBeInTheDocument();
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.setBounds.mock.calls.every(([entry]) => entry.bounds === null)).toBe(true);
  });
});
