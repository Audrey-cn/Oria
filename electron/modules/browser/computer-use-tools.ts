import type { AgentTool } from '@oria/agent-core';
import { makeTool } from '../tool-registry/tool-definition';
import { browserRuntimeService } from './service';
import { desktopCapturer } from 'electron';

async function captureNativeScreen(
  displayId?: number
): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    });
    const source = displayId !== undefined ? sources[displayId] : sources[0];
    if (!source) {
      return { ok: false, error: 'No display source available' };
    }
    const thumbnail = source.thumbnail;
    if (thumbnail.isEmpty()) {
      return { ok: false, error: 'Captured thumbnail is empty' };
    }
    const dataUrl = thumbnail.toDataURL();
    return { ok: true, dataUrl };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function buildComputerUseTools(): AgentTool[] {
  const tools = [
    makeTool({
      name: 'computer_use_desktop_screenshot',
      description:
        'Take a screenshot of the entire desktop (all windows) using the native OS screen capture. This works even when no browser is open. Returns a base64 data URL of the screenshot.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          displayId: {
            type: 'number' as const,
            description: 'Display index to capture (default: 0 for primary display)',
          },
        },
        required: [],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          const displayId = typeof input.displayId === 'number' ? input.displayId : undefined;
          const result = await captureNativeScreen(displayId);
          if (!result.ok) {
            return `Desktop screenshot failed: ${result.error ?? 'Unknown error'}`;
          }
          if (!result.dataUrl) {
            return 'Desktop screenshot captured successfully. Image unavailable.';
          }
          return {
            output: 'Desktop screenshot captured successfully.',
            images: [{ image: result.dataUrl, mediaType: 'image/png' }],
          };
        } catch (error) {
          return `Desktop screenshot failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'computer_use_screenshot',
      description:
        'Take a screenshot of the current computer screen via the browser runtime. Returns an error if the browser runtime is not ready.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          fullPage: {
            type: 'boolean' as const,
            description: 'Capture the full scrollable page (default: false)',
          },
          format: {
            type: 'string' as const,
            enum: ['png', 'jpeg'],
            description: 'Image format (default: png)',
          },
        },
        required: [],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Computer use error: Browser runtime is not ready. Please initialize the browser first.';
          }
          const fullPage = input.fullPage === true;
          const format = input.format === 'jpeg' ? 'jpeg' : 'png';
          const result = await browserRuntimeService.takeScreenshot({ fullPage, format });
          if (!result.ok) {
            return `Screenshot failed: ${result.error ?? 'Unknown error'}`;
          }
          if (!result.imageDataUrl) {
            return `Screenshot captured from ${result.url} at ${result.capturedAt}. Image unavailable.`;
          }
          return {
            output: `Screenshot captured from ${result.url} at ${result.capturedAt}.`,
            images: [{ image: result.imageDataUrl, mediaType: `image/${format}` }],
          };
        } catch (error) {
          return `Screenshot failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'computer_use_click',
      description:
        'Click at the specified coordinates on the page. Coordinates are in pixels relative to the viewport top-left.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          x: { type: 'number' as const, description: 'X coordinate in pixels' },
          y: { type: 'number' as const, description: 'Y coordinate in pixels' },
          button: {
            type: 'string' as const,
            enum: ['left', 'right', 'middle'],
            description: 'Mouse button (default: left)',
          },
        },
        required: ['x', 'y'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Computer use error: Browser runtime is not ready. Please initialize the browser first.';
          }
          const x = Number(input.x);
          const y = Number(input.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return 'Click failed: x and y must be valid numbers.';
          }
          const button =
            input.button === 'right' || input.button === 'middle' ? input.button : 'left';
          const page = browserRuntimeService.getCDPClient().getPage();
          if (!page) {
            return 'Click failed: No active page available.';
          }
          await page.mouse.click(x, y, { button: button as 'left' | 'right' | 'middle' });
          return `Clicked at (${x}, ${y}) with ${button} button`;
        } catch (error) {
          return `Click failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'computer_use_type',
      description: 'Type text into the currently focused element on the page.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          text: { type: 'string' as const, description: 'The text to type' },
          delay: {
            type: 'number' as const,
            description: 'Delay between keystrokes in ms (default: 0)',
          },
        },
        required: ['text'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Computer use error: Browser runtime is not ready. Please initialize the browser first.';
          }
          const text = String(input.text ?? '');
          if (!text) {
            return 'Type failed: text is required.';
          }
          const delay = typeof input.delay === 'number' ? input.delay : 0;
          const page = browserRuntimeService.getCDPClient().getPage();
          if (!page) {
            return 'Type failed: No active page available.';
          }
          await page.keyboard.type(text, { delay });
          return `Typed "${text}" (delay: ${delay}ms)`;
        } catch (error) {
          return `Type failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'computer_use_scroll',
      description: 'Scroll the page in the specified direction and amount.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          direction: {
            type: 'string' as const,
            enum: ['up', 'down'],
            description: 'Scroll direction (default: down)',
          },
          amount: {
            type: 'number' as const,
            description: 'Scroll amount in pixels (default: 300)',
          },
        },
        required: [],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Computer use error: Browser runtime is not ready. Please initialize the browser first.';
          }
          const direction = input.direction === 'up' ? 'up' : 'down';
          const amount = typeof input.amount === 'number' ? input.amount : 300;
          const page = browserRuntimeService.getCDPClient().getPage();
          if (!page) {
            return 'Scroll failed: No active page available.';
          }
          const delta = direction === 'up' ? -amount : amount;
          await page.mouse.wheel(0, delta);
          return `Scrolled ${direction} by ${amount}px`;
        } catch (error) {
          return `Scroll failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),
  ];
  return tools.map((tool) => ({
    ...tool,
    execute: (input, context) =>
      browserRuntimeService.runAgentAction(tool.name, async () => {
        const action =
          tool.name === 'computer_use_click'
            ? 'click'
            : tool.name === 'computer_use_type'
              ? 'type'
              : tool.name === 'computer_use_scroll'
                ? 'scroll'
                : undefined;
        if (!action || !(await browserRuntimeService.ensureReady()))
          return tool.execute(input, context);
        const values = input as Record<string, unknown>;
        return browserRuntimeService.runCursorAction(
          action,
          action,
          async () => tool.execute(input, context),
          {
            ...(typeof values.x === 'number' && Number.isFinite(values.x) ? { x: values.x } : {}),
            ...(typeof values.y === 'number' && Number.isFinite(values.y) ? { y: values.y } : {}),
          }
        );
      }),
  }));
}
