import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopCapturer } from 'electron';
import { buildBrowserAgentTools } from '@electron/modules/browser/browser-tools';
import { buildComputerUseTools } from '@electron/modules/browser/computer-use-tools';
import { browserRuntimeService } from '@electron/modules/browser/service';

vi.mock('electron', () => ({
  desktopCapturer: { getSources: vi.fn() },
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('browser screenshot model output', () => {
  it('returns the captured page as an explicit tool image part', async () => {
    vi.spyOn(browserRuntimeService, 'ensureReady').mockResolvedValue(true);
    vi.spyOn(browserRuntimeService, 'takeScreenshot').mockResolvedValue({
      ok: true,
      url: 'https://example.com',
      title: 'Example',
      capturedAt: '2026-07-28T00:00:00.000Z',
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      source: 'desktop-window',
    });
    const tool = buildBrowserAgentTools().find(({ name }) => name === 'browser_screenshot');
    if (!tool) throw new Error('browser_screenshot tool is missing');

    const output = await tool.execute({ format: 'png' }, { agentId: 'test-agent', iteration: 1 });

    expect(output).toEqual({
      output: 'Screenshot captured from https://example.com at 2026-07-28T00:00:00.000Z.',
      images: [{ image: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' }],
    });
  });

  it('returns browser-backed computer-use screenshots as image parts', async () => {
    vi.spyOn(browserRuntimeService, 'ensureReady').mockResolvedValue(true);
    vi.spyOn(browserRuntimeService, 'takeScreenshot').mockResolvedValue({
      ok: true,
      url: 'https://example.com/dashboard',
      title: 'Dashboard',
      capturedAt: '2026-07-28T00:01:00.000Z',
      imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      source: 'desktop-window',
    });
    const tool = buildComputerUseTools().find(({ name }) => name === 'computer_use_screenshot');
    if (!tool) throw new Error('computer_use_screenshot tool is missing');

    const output = await tool.execute({ format: 'jpeg' }, { agentId: 'test-agent', iteration: 1 });

    expect(output).toEqual({
      output: 'Screenshot captured from https://example.com/dashboard at 2026-07-28T00:01:00.000Z.',
      images: [{ image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', mediaType: 'image/jpeg' }],
    });
  });

  it('returns native desktop screenshots as image parts', async () => {
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([
      {
        thumbnail: {
          isEmpty: () => false,
          toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
        },
      },
    ] as never);
    const tool = buildComputerUseTools().find(
      ({ name }) => name === 'computer_use_desktop_screenshot'
    );
    if (!tool) throw new Error('computer_use_desktop_screenshot tool is missing');

    const output = await tool.execute({}, { agentId: 'test-agent', iteration: 1 });

    expect(output).toEqual({
      output: 'Desktop screenshot captured successfully.',
      images: [{ image: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' }],
    });
  });
});
