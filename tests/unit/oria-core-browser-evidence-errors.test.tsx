// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreBrowserEvidence } from '../../src/modules/oria-shell/hooks/useOriaCoreBrowserEvidence';
import {
  copyScreenshotImage,
  copyScreenshotImageErrorsEn,
} from '../../src/shared/utils/copyScreenshotImage';

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn().mockResolvedValue(true) }));
vi.mock('../../src/shared/utils', () => ({ copyText }));

const screenshot = {
  ok: true,
  url: 'http://localhost:3000',
  title: 'Preview',
  capturedAt: '2026-11-29T00:00:00.000Z',
  imageDataUrl: 'data:image/png;base64,aGVsbG8=',
  imagePath: 'sha256:abc123',
  source: 'desktop-window',
};

function setup(browser?: Record<string, unknown>, scopeId?: string) {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { browser } });
  const callbacks = {
    setStatus: vi.fn(),
    recordPlaywrightEvent: vi.fn(() => 'event-1'),
    completePlaywrightEvent: vi.fn(),
    showBrowserEffect: vi.fn(),
    onBrowserEvidence: vi.fn(),
    onEvidenceItem: vi.fn(),
    onScreenshotCopied: vi.fn(),
  };
  const hook = renderHook(
    ({ activeUrl, scopeId }) =>
      useOriaCoreBrowserEvidence({
        scopeId,
        language: 'en',
        activeUrl,
        activeTitle: 'Preview',
        viewport: { id: 'desktop', label: 'Desktop', size: '1280 × 800', width: 1280, height: 800 },
        ...callbacks,
      }),
    { initialProps: { activeUrl: 'http://localhost:3000', scopeId } }
  );
  return { ...hook, actions: hook.result.current, ...callbacks };
}

let writeClipboard: ReturnType<typeof vi.fn>;
let clipboardItems: ClipboardItem[];

beforeEach(() => {
  clipboardItems = [];
  writeClipboard = vi.fn(async (items: ClipboardItem[]) => {
    clipboardItems.push(...items);
  });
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
    value: { write: writeClipboard, writeText: copyText },
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  copyText.mockResolvedValue(true);
});

describe('Hermes browser evidence failures', () => {
  it.each([
    ['missing capability', undefined],
    ['failed result', { ok: false, error: 'capture denied' }],
    ['missing response', undefined],
    ['missing image', { ...screenshot, imageDataUrl: undefined, imagePath: undefined }],
    ['malformed image', { ...screenshot, imageDataUrl: 'not an image', imagePath: undefined }],
    ['unavailable source', { ...screenshot, source: 'unavailable' }],
    ['malformed source', { ...screenshot, source: { toString: () => 'desktop-window' } }],
    ['missing URL', { ...screenshot, url: undefined }],
    ['invalid capture time', { ...screenshot, capturedAt: 'invalid' }],
    ['invalid title', { ...screenshot, title: 42 }],
  ])('does not publish evidence for %s', async (name, response) => {
    const hook = setup(
      name === 'missing capability'
        ? {}
        : { captureScreenshot: vi.fn().mockResolvedValue(response) }
    );
    await hook.actions.handleCapture();
    expect(hook.onEvidenceItem).not.toHaveBeenCalled();
    expect(hook.onBrowserEvidence).not.toHaveBeenCalled();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
    expect(hook.setStatus).toHaveBeenCalledWith(expect.any(String));
  });

  it('keeps the screenshot attachment reference and forwards its thumbnail separately', async () => {
    const hook = setup({ captureScreenshot: vi.fn().mockResolvedValue(screenshot) });
    await hook.actions.handleCapture();
    expect(hook.onBrowserEvidence).toHaveBeenCalledWith(
      expect.stringContaining('Preview'),
      ['sha256:abc123'],
      screenshot.imageDataUrl
    );
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'complete',
      expect.any(String),
      { source: 'desktop-window' }
    );
  });

  it('preserves the captured native page URL and title and sends the view scope', async () => {
    const captureScreenshot = vi.fn().mockResolvedValue({
      ...screenshot,
      url: 'http://localhost:3000/current',
      title: 'Current page',
    });
    const hook = setup({ captureScreenshot }, 'native-a');
    await hook.actions.handleCapture();
    expect(captureScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId: 'native-a' })
    );
    expect(hook.onEvidenceItem).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'http://localhost:3000/current', title: 'Current page' })
    );
  });

  it('preserves actual asset metadata and routes the request to its native scope', async () => {
    const listPageAssets = vi.fn().mockResolvedValue({
      ok: true,
      source: 'desktop-shell',
      url: 'http://localhost:3000/current',
      title: 'Current page',
      assets: [],
    });
    const hook = setup({ listPageAssets }, 'native-a');
    await hook.actions.handleAssets();
    expect(listPageAssets).toHaveBeenCalledWith(expect.objectContaining({ scopeId: 'native-a' }));
    expect(hook.onEvidenceItem).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://localhost:3000/current',
        title: 'Current page',
        assetCount: 0,
      })
    );
  });

  it.each([
    { ok: false, error: 'assets denied', assets: [] },
    undefined,
    { ok: true, source: 'desktop-shell' },
    { ok: true, source: 'desktop-shell', assets: [{ type: 'script' }] },
    {
      ok: true,
      source: 'desktop-shell',
      url: 'http://localhost:3000',
      assets: [{ type: { toString: () => 'script' }, url: 'http://localhost:3000/main.js' }],
    },
    { ok: true, source: 'unavailable', assets: [] },
    { ok: true, source: 'desktop-shell', assets: [] },
    { ok: true, source: 'desktop-shell', url: 'http://localhost:3000', title: 42, assets: [] },
  ])('rejects failed or malformed asset inventory %#', async (response) => {
    const hook = setup({ listPageAssets: vi.fn().mockResolvedValue(response) });
    await hook.actions.handleAssets();
    expect(hook.onEvidenceItem).not.toHaveBeenCalled();
    expect(hook.onBrowserEvidence).not.toHaveBeenCalled();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
  });

  it.each([
    undefined,
    { ok: false, error: 'cannot expand' },
    { ok: true, visible: false, source: 'desktop-shell' },
    { ok: true, visible: true, source: 'unavailable' },
  ])('rejects failed or malformed visibility response %#', async (response) => {
    const hook = setup({ setVisibility: vi.fn().mockResolvedValue(response) });
    await hook.actions.handleVisibility();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
    expect(hook.setStatus).not.toHaveBeenCalledWith('Expand panel');
  });

  it.each(['handleCopyUrl', 'handleCopyContext'] as const)(
    'surfaces clipboard rejection from %s without an unhandled promise',
    async (action) => {
      copyText.mockRejectedValue(new Error('clipboard denied'));
      const hook = setup();
      await expect(hook.actions[action]()).resolves.toBeUndefined();
      expect(hook.setStatus).toHaveBeenCalledWith('clipboard denied');
    }
  );

  it.each(['handleCopyUrl', 'handleCopyContext', 'handleCopyScreenshot'] as const)(
    'does not report copied when clipboard returns false from %s',
    async (action) => {
      copyText.mockResolvedValue(false);
      writeClipboard.mockRejectedValue(new Error('clipboard denied'));
      const hook = setup({
        captureScreenshot: vi.fn().mockResolvedValue({ ...screenshot, imageDataUrl: undefined }),
      });
      await hook.actions[action]();
      expect(hook.setStatus).not.toHaveBeenCalledWith('Copied');
      expect(hook.setStatus).not.toHaveBeenCalledWith('URL copied');
      if (action === 'handleCopyScreenshot') {
        expect(hook.setStatus).toHaveBeenCalledWith(copyScreenshotImageErrorsEn.missingImage);
        expect(writeClipboard).not.toHaveBeenCalled();
      } else {
        expect(hook.setStatus).toHaveBeenCalledWith(expect.stringMatching(/copy|clipboard/i));
      }
      if (action === 'handleCopyScreenshot') {
        expect(hook.completePlaywrightEvent).not.toHaveBeenCalledWith(
          'event-1',
          'complete',
          expect.anything(),
          expect.anything()
        );
      }
    }
  );
});

describe('workbench screenshot image copy', () => {
  it('writes a real image/png ClipboardItem for a PNG screenshot', async () => {
    const hook = setup({ captureScreenshot: vi.fn().mockResolvedValue(screenshot) });
    await hook.actions.handleCopyScreenshot();
    expect(writeClipboard).toHaveBeenCalledTimes(1);
    const item = clipboardItems[0];
    expect(item.types).toEqual(['image/png']);
    const blob = await item.getType('image/png');
    expect(blob.type).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      new Uint8Array([104, 101, 108, 108, 111]) // "hello"
    );
    expect(hook.onScreenshotCopied).toHaveBeenCalledOnce();
    expect(hook.setStatus).toHaveBeenCalledWith('Screenshot copied. Paste it into a chat.');
    expect(copyText).not.toHaveBeenCalled();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith('event-1', 'complete', 'Preview', {
      source: 'desktop-window',
    });
  });

  it('never fakes success with a data URL or path when the clipboard refuses the image', async () => {
    writeClipboard.mockRejectedValue(new Error('clipboard denied'));
    const hook = setup({ captureScreenshot: vi.fn().mockResolvedValue(screenshot) });
    await hook.actions.handleCopyScreenshot();
    expect(hook.setStatus).not.toHaveBeenCalledWith('Copied');
    expect(hook.onScreenshotCopied).not.toHaveBeenCalled();
    expect(hook.setStatus).toHaveBeenCalledWith(copyScreenshotImageErrorsEn.clipboardRejected);
    expect(copyText).not.toHaveBeenCalled();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
  });

  it('leaves the clipboard untouched when the capture only has a path', async () => {
    const hook = setup({
      captureScreenshot: vi.fn().mockResolvedValue({ ...screenshot, imageDataUrl: undefined }),
    });
    await hook.actions.handleCopyScreenshot();
    expect(copyText).not.toHaveBeenCalled();
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(hook.setStatus).toHaveBeenCalledWith(copyScreenshotImageErrorsEn.missingImage);
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
  });

  it('fails clearly when the capture carries neither image data nor a local reference', async () => {
    const hook = setup({
      captureScreenshot: vi.fn().mockResolvedValue({
        ...screenshot,
        imageDataUrl: undefined,
        imagePath: undefined,
      }),
    });
    await hook.actions.handleCopyScreenshot();
    expect(hook.setStatus).toHaveBeenCalledWith(expect.stringMatching(/screenshot/i));
    expect(copyText).not.toHaveBeenCalled();
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(hook.onEvidenceItem).not.toHaveBeenCalled();
    expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
      'event-1',
      'error',
      expect.any(String),
      { source: 'unavailable' }
    );
  });
});

describe('copyScreenshotImage', () => {
  const png = 'data:image/png;base64,aGVsbG8=';

  it('copies PNG data URLs as image/png without touching text clipboard APIs', async () => {
    await copyScreenshotImage(png, copyScreenshotImageErrorsEn);
    expect(writeClipboard).toHaveBeenCalledTimes(1);
    expect(clipboardItems[0].types).toEqual(['image/png']);
    expect(copyText).not.toHaveBeenCalled();
  });

  it.each([
    ['', copyScreenshotImageErrorsEn.missingImage],
    ['sha256:abc123', copyScreenshotImageErrorsEn.unsupportedImage],
    ['data:image/png;base64,not base64!', copyScreenshotImageErrorsEn.unsupportedImage],
    ['data:text/plain;base64,aGVsbG8=', copyScreenshotImageErrorsEn.unsupportedImage],
  ])('rejects unusable input %j with a clear message', async (value, message) => {
    await expect(copyScreenshotImage(value, copyScreenshotImageErrorsEn)).rejects.toThrow(message);
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
  });

  it('explains when the environment cannot place images on the clipboard', async () => {
    writeClipboard.mockImplementation(() => undefined as never);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copyText },
    });
    await expect(copyScreenshotImage(png, copyScreenshotImageErrorsEn)).rejects.toThrow(
      copyScreenshotImageErrorsEn.clipboardUnavailable
    );
    expect(copyText).not.toHaveBeenCalled();
  });

  it('reports a clear error when the system clipboard refuses the image', async () => {
    writeClipboard.mockRejectedValue(new Error('NotAllowedError: permission denied'));
    await expect(copyScreenshotImage(png, copyScreenshotImageErrorsEn)).rejects.toThrow(
      copyScreenshotImageErrorsEn.clipboardRejected
    );
    expect(copyText).not.toHaveBeenCalled();
  });

  it('rejects non-PNG screenshots that cannot be converted to PNG', async () => {
    const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    vi.stubGlobal(
      'Image',
      class {
        onerror?: () => void;
        set src(_source: string) {
          this.onerror?.();
        }
      }
    );
    await expect(copyScreenshotImage(jpeg, copyScreenshotImageErrorsEn)).rejects.toThrow(
      copyScreenshotImageErrorsEn.conversionFailed
    );
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('does not write after navigation', async () => {
    await copyScreenshotImage(png, copyScreenshotImageErrorsEn, () => false);
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
  });
});

describe('Hermes evidence request lifetime', () => {
  it.each(['handleCapture', 'handleAssets'] as const)(
    'ignores successful and failed old %s requests after navigation, scope switch, or unmount',
    async (action) => {
      for (const transition of ['navigate', 'scope', 'unmount']) {
        for (const outcome of ['resolve', 'reject']) {
          let resolve!: (value: unknown) => void;
          let reject!: (error: Error) => void;
          const pending = new Promise((done, fail) => {
            resolve = done;
            reject = fail;
          });
          const hook = setup(
            {
              [action === 'handleCapture' ? 'captureScreenshot' : 'listPageAssets']: () => pending,
            },
            'native-a'
          );
          const running = hook.actions[action]();
          if (transition === 'unmount') hook.unmount();
          else
            hook.rerender({
              activeUrl:
                transition === 'navigate' ? 'http://localhost:3000/next' : 'http://localhost:3000',
              scopeId: transition === 'scope' ? 'native-b' : 'native-a',
            });
          if (outcome === 'reject') reject(new Error('old page failed'));
          else
            resolve(
              action === 'handleCapture'
                ? screenshot
                : { ok: true, source: 'desktop-shell', url: 'http://localhost:3000', assets: [] }
            );
          await expect(running).resolves.toBeUndefined();
          expect(hook.onBrowserEvidence).not.toHaveBeenCalled();
          expect(hook.onEvidenceItem).not.toHaveBeenCalled();
          expect(hook.setStatus).not.toHaveBeenCalled();
          expect(hook.completePlaywrightEvent).not.toHaveBeenCalled();
          hook.unmount();
        }
      }
    }
  );
});

describe('save a screenshot to a chosen file', () => {
  it.each([true, false])(
    'reports save or cancel without sending to chat (saved %s)',
    async (saved) => {
      const captureScreenshot = vi.fn().mockResolvedValue(screenshot);
      const hook = setup({ captureScreenshot }, 'local-project');
      const save = vi.fn(async () => ({ ok: true, saved }));
      Object.assign(window.electronAPI, { savePngDataUrl: save });
      await hook.actions.handleSaveImage();
      expect(captureScreenshot).toHaveBeenCalledWith(
        expect.objectContaining({ scopeId: 'local-project', purpose: 'export' })
      );
      expect(save).toHaveBeenCalledExactlyOnceWith(screenshot.imageDataUrl, 'Preview');
      expect(hook.setStatus).toHaveBeenCalledWith(saved ? 'Image saved' : 'Save canceled');
      expect(hook.onEvidenceItem).toHaveBeenCalledTimes(saved ? 1 : 0);
      expect(hook.completePlaywrightEvent).toHaveBeenCalledWith(
        'event-1',
        saved ? 'complete' : 'canceled',
        expect.any(String),
        expect.anything()
      );
      expect(hook.onBrowserEvidence).not.toHaveBeenCalled();
      expect(writeClipboard).not.toHaveBeenCalled();
    }
  );
});
