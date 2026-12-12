import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('browser preview screenshot bridge', () => {
  it('draws labels as plain text and uses the PNG encoder for persisted evidence and thumbnails', async () => {
    const state = readState();
    const { browser } = createMockApi(state);
    const fillText = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillText,
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    // DOM emulators have no rasterizer. The browser verifier decodes the
    // actual PNG and checks the dimensions on the rendered composer chip.
    const encoded = 'data:image/png;base64,iVBORw0KGgo=';
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(encoded);
    const request = {
      url: 'http://localhost:4199/preview?x=1&y=2',
      title: '<script>示例</script>',
    };
    const thumbnail = await browser!.captureScreenshot({ ...request, purpose: 'thumbnail' });
    expect(thumbnail).toMatchObject({ ok: true, imageDataUrl: encoded, source: 'browser-mock' });
    expect(thumbnail.imagePath).toBeUndefined();
    expect(Object.values(state.files)).not.toContain(encoded);
    const capture = await browser!.captureScreenshot(request);
    expect(capture.imagePath).toMatch(/\.png$/);
    expect(capture.imageDataUrl).toBe(encoded);
    expect(state.files[capture.imagePath!]).toBe(encoded);
    expect(fillText.mock.calls.map(([text]) => text)).toEqual(
      expect.arrayContaining([request.title, request.url])
    );
    expect(encode.mock.calls).toEqual([['image/png'], ['image/png']]);
    const files = { ...state.files };
    encode.mockReturnValueOnce('data:,');
    await expect(browser!.captureScreenshot(request)).rejects.toThrow(/encode a PNG/);
    expect(state.files).toEqual(files);
  });

  it('does not persist a non-image when the canvas cannot be drawn', async () => {
    const state = readState();
    const initial = Object.keys(state.files);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(
      createMockApi(state).browser!.captureScreenshot({ url: 'http://localhost/' })
    ).rejects.toThrow(/canvas/i);
    expect(Object.keys(state.files)).toEqual(initial);
  });
});
