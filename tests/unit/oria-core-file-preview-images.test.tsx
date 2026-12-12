// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';

type Target = Parameters<typeof FilePreview>[0]['target'];
const dataUrl = 'data:image/png;base64,iVBORw==';
function imageTarget(path = '/repo/image.png'): Target {
  return {
    kind: 'file',
    source: path,
    path,
    label: path.split('/').at(-1)!,
    previewKind: 'binary',
    language: 'text',
    content: '',
    byteSize: 4,
    truncated: false,
  };
}

let readFileDataUrl: ReturnType<typeof vi.fn>;
let writeClipboard: ReturnType<typeof vi.fn>;
let drawImage: ReturnType<typeof vi.fn>;
let png: Blob;

beforeEach(() => {
  readFileDataUrl = vi.fn(async () => ({ ok: true, dataUrl, mimeType: 'image/png', byteSize: 4 }));
  writeClipboard = vi.fn(async (items: ClipboardItem[]) => {
    for (const item of items) await item.getType('image/png');
  });
  drawImage = vi.fn();
  png = new Blob(['decoded image pixels'], { type: 'image/png' });
  vi.stubGlobal('electronAPI', { filesystem: { readFileDataUrl } });
  vi.stubGlobal(
    'ClipboardItem',
    class {
      types: string[];
      constructor(readonly data: Record<string, Blob>) {
        this.types = Object.keys(data);
      }
      async getType(type: string) {
        return this.data[type];
      }
    }
  );
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { write: writeClipboard },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(png));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openImage(path?: string) {
  const result = render(
    <FilePreview
      target={imageTarget(path)}
      language="en"
      sessionId="image-session"
      workspaceRoot="/repo"
    />
  );
  const image = await screen.findByRole('img', { name: imageTarget(path).label });
  const pane = result.container.querySelector(
    '[data-oria-core-file-preview-image-pane]'
  ) as HTMLElement;
  Object.defineProperties(pane, {
    clientWidth: { configurable: true, value: 524 },
    clientHeight: { configurable: true, value: 324 },
  });
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 1000 },
    naturalHeight: { configurable: true, value: 600 },
  });
  fireEvent.load(image);
  return { ...result, image, pane };
}

describe('Hermes image viewer', () => {
  it.each(['icon.ico', 'photo.AVIF'])(
    'renders %s through the session-scoped binary reader',
    async (name) => {
      await openImage(`/repo/${name}`);
      expect(readFileDataUrl).toHaveBeenCalledWith(`/repo/${name}`, 'image-session');
      expect(screen.getByRole('img', { name }).getAttribute('src')).toBe(dataUrl);
    }
  );

  it('fits the natural image, switches to real 1:1, and zooms relative to the current size', async () => {
    const { image } = await openImage();
    expect(image.style.width).toBe('500px');
    expect(image.style.height).toBe('300px');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(image.style.width).toBe('625px');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(image.style.width).toBe('500px');
    fireEvent.click(screen.getByRole('button', { name: 'Actual size (100%)' }));
    expect(image.style.width).toBe('1000px');
    expect(image.style.height).toBe('600px');
    expect(image.style.maxWidth).toBe('none');
    fireEvent.click(screen.getByRole('button', { name: 'Fit image' }));
    expect(image.style.width).toBe('500px');
    expect(screen.getByRole('button', { name: 'Fit image' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('pans an enlarged image by dragging and stops when the pointer is released', async () => {
    const { pane } = await openImage();
    fireEvent.click(screen.getByRole('button', { name: 'Actual size (100%)' }));
    pane.scrollLeft = 140;
    pane.scrollTop = 90;
    fireEvent.pointerDown(pane, { button: 0, pointerId: 4, clientX: 100, clientY: 80 });
    fireEvent.pointerMove(pane, { pointerId: 4, clientX: 60, clientY: 55 });
    expect(pane.scrollLeft).toBe(180);
    expect(pane.scrollTop).toBe(115);
    fireEvent.pointerUp(pane, { pointerId: 4 });
    fireEvent.pointerMove(pane, { pointerId: 4, clientX: 0, clientY: 0 });
    expect(pane.scrollLeft).toBe(180);
  });

  it('refits after the panel resizes while preserving a chosen 1:1 scale', async () => {
    let onResize!: () => void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          onResize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const { pane, image } = await openImage();
    Object.defineProperties(pane, {
      clientWidth: { configurable: true, value: 324 },
      clientHeight: { configurable: true, value: 204 },
    });
    act(() => onResize());
    expect(image.style.width).toBe('300px');
    expect(image.style.height).toBe('180px');
    fireEvent.click(screen.getByRole('button', { name: 'Actual size (100%)' }));
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 224 });
    act(() => onResize());
    expect(image.style.width).toBe('1000px');
  });

  it('toggles transparency checks without changing image scale', async () => {
    const { pane, image } = await openImage();
    const toggle = screen.getByRole('button', { name: 'Transparency grid' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(pane.style.backgroundImage).toContain('gradient');
    expect(image.style.width).toBe('500px');
    fireEvent.click(toggle);
    expect(pane.style.backgroundImage).toBe('none');
  });

  it('copies decoded pixels as PNG and reports success only after clipboard completion', async () => {
    const { image } = await openImage('/repo/photo.avif');
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }));
    await screen.findByText('Image copied');
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0);
    const [items] = writeClipboard.mock.calls[0];
    expect(items[0].types).toEqual(['image/png']);
    expect(await items[0].getType('image/png')).toBe(png);
  });

  it('shows a useful error when image clipboard access fails', async () => {
    writeClipboard.mockRejectedValueOnce(new Error('Permission denied'));
    await openImage();
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Unable to copy image');
    expect(screen.queryByText('Image copied')).toBeNull();
  });

  it('reports missing clipboard support and PNG encoding failure without claiming success', async () => {
    await openImage();
    const button = screen.getByRole('button', { name: 'Copy image' });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} });
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('Unable to copy image');
    expect(writeClipboard).not.toHaveBeenCalled();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: writeClipboard },
    });
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((done) => done(null));
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('Unable to copy image');
    expect(screen.queryByText('Image copied')).toBeNull();
  });

  it('resets zoom, pan, transparency and copy feedback when the image changes', async () => {
    const { pane, rerender, container } = await openImage();
    fireEvent.click(screen.getByRole('button', { name: 'Actual size (100%)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Transparency grid' }));
    pane.scrollLeft = 100;
    pane.scrollTop = 70;
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }));
    await screen.findByText('Image copied');
    rerender(
      <FilePreview
        target={imageTarget('/repo/second.png')}
        language="en"
        sessionId="image-session"
        workspaceRoot="/repo"
      />
    );
    await screen.findByRole('img', { name: 'second.png' });
    const nextPane = container.querySelector(
      '[data-oria-core-file-preview-image-pane]'
    ) as HTMLElement;
    expect(nextPane.scrollLeft).toBe(0);
    expect(nextPane.scrollTop).toBe(0);
    expect(screen.getByRole('button', { name: 'Fit image' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(
      screen.getByRole('button', { name: 'Transparency grid' }).getAttribute('aria-pressed')
    ).toBe('false');
    expect(screen.queryByText('Image copied')).toBeNull();
  });

  it('keeps a refused binary read closed without exposing image copy controls', async () => {
    readFileDataUrl.mockResolvedValueOnce({
      ok: false,
      code: 'outside-workspace',
      error: 'Denied',
    });
    await act(async () => {
      render(<FilePreview target={imageTarget()} language="en" sessionId="image-session" />);
    });
    expect(screen.queryByRole('img', { name: 'image.png' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy image' })).toBeNull();
  });

  it('ignores clipboard completion from a previous image lifetime', async () => {
    let finish!: () => void;
    writeClipboard.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const { rerender } = await openImage();
    fireEvent.click(screen.getByRole('button', { name: 'Copy image' }));
    rerender(
      <FilePreview
        target={imageTarget('/repo/next.png')}
        language="en"
        sessionId="image-session"
        workspaceRoot="/repo"
      />
    );
    await screen.findByRole('img', { name: 'next.png' });
    await act(async () => finish());
    expect(screen.queryByText('Image copied')).toBeNull();
  });
});
