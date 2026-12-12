import type { AgentTool } from '@oria/agent-core';
import { makeTool } from '../tool-registry/tool-definition';
import { browserRuntimeService } from './service';

const DANGEROUS_PATTERNS = [/file:\/\//i, /javascript:/i, /data:/i];

function classifyUrlSafety(url: string): 'safe' | 'dangerous' {
  try {
    const parsed = new URL(url);

    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(url)) return 'dangerous';
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'dangerous';

    return 'safe';
  } catch {
    return 'dangerous';
  }
}

function checkBrowserPermission(
  _action: string,
  url: string
): { allowed: boolean; reason?: string } {
  const safety = classifyUrlSafety(url);
  if (safety === 'dangerous') {
    return {
      allowed: false,
      reason: `URL ${url} uses an unsupported or malformed protocol`,
    };
  }

  return { allowed: true };
}

export function buildBrowserAgentTools(): AgentTool[] {
  const tools = [
    makeTool({
      name: 'browser_navigate',
      description:
        'Navigate the built-in visual browser to a URL. Use ONLY when visual/interactive browsing, JS-rendered UI, or user-requested preview is needed; prefer headless web_search / web_fetch for ordinary lookups and reading. Returns an error if the browser runtime is not initialized.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          url: { type: 'string' as const, description: 'The URL to navigate to' },
          waitUntil: {
            type: 'string' as const,
            enum: ['load', 'domcontentloaded', 'networkidle'],
            description: 'When to consider navigation complete (default: load)',
          },
        },
        required: ['url'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Browser runtime is not available. Please initialize the browser first.';
          }
          const url = String(input.url ?? '');
          if (!url) {
            return 'Navigation failed: url is required.';
          }
          const permCheck = checkBrowserPermission('navigate', url);
          if (!permCheck.allowed) {
            return `Navigation blocked: ${permCheck.reason}`;
          }
          const waitUntil = (
            input.waitUntil === 'domcontentloaded' || input.waitUntil === 'networkidle'
              ? input.waitUntil
              : 'load'
          ) as 'load' | 'domcontentloaded' | 'networkidle';
          if (!url) {
            return 'Navigation failed: url is required.';
          }
          await browserRuntimeService.navigate(url, waitUntil);
          return `Navigated to ${url} (waitUntil: ${waitUntil})`;
        } catch (error) {
          return `Navigation failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_screenshot',
      description:
        'Take a screenshot of the current browser page. Returns a base64 data URL or an error message.',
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
          quality: {
            type: 'number' as const,
            description: 'JPEG quality 0-100 (only for jpeg format)',
          },
        },
        required: [],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Browser runtime is not available. Please initialize the browser first.';
          }
          const fullPage = input.fullPage === true;
          const format = input.format === 'jpeg' ? 'jpeg' : 'png';
          const quality =
            typeof input.quality === 'number' && format === 'jpeg' ? input.quality : undefined;
          const result = await browserRuntimeService.takeScreenshot({
            fullPage,
            format,
            quality,
          });
          if (!result.ok) {
            return `Screenshot failed: ${result.error ?? 'Unknown error'}`;
          }
          if (!result.imageDataUrl) {
            return `Screenshot captured at ${result.capturedAt}. Image unavailable.`;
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
      name: 'browser_list_page_assets',
      description:
        'List assets (scripts, styles, images) on the current browser page. Returns an error if the browser runtime is not initialized.',
      inputSchema: {
        type: 'object' as const,
        properties: {},
        required: [],
      },
      execute: async () => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Browser runtime is not available. Please initialize the browser first.';
          }
          const result = await browserRuntimeService.getPageAssets();
          if (!result.ok) {
            return `Failed to list page assets: ${result.error ?? 'Unknown error'}`;
          }
          const lines = result.assets.map(
            (asset) => `[${asset.type}] ${asset.url}${asset.label ? ` (${asset.label})` : ''}`
          );
          return `Page assets for ${result.url}:\n${lines.join('\n')}`;
        } catch (error) {
          return `Failed to list page assets: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_set_viewport',
      description:
        'Set the browser viewport size and device profile. Accepted ids: desktop, tablet, mobile.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          id: {
            type: 'string' as const,
            enum: ['desktop', 'tablet', 'mobile'],
            description: 'Viewport device profile id',
          },
          width: { type: 'number' as const, description: 'Viewport width in pixels' },
          height: { type: 'number' as const, description: 'Viewport height in pixels' },
        },
        required: ['id', 'width', 'height'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Browser runtime is not available. Please initialize the browser first.';
          }
          const id = input.id as 'desktop' | 'tablet' | 'mobile';
          const width = Number(input.width);
          const height = Number(input.height);
          if (!id || !width || !height) {
            return 'Viewport set failed: id, width, and height are required.';
          }
          const result = await browserRuntimeService.setViewport({
            id,
            width,
            height,
            deviceScaleFactor: 1,
            isMobile: id === 'mobile',
            hasTouch: id === 'mobile',
          });
          if (!result.ok) {
            return `Viewport set failed: unknown error`;
          }
          return `Viewport set to ${result.id} (${result.width}x${result.height}, source: ${result.source})`;
        } catch (error) {
          return `Viewport set failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_visibility',
      description:
        'Show or hide the built-in browser. Use `set true` to show the browser to the user, `set false` to hide it and keep browser work in the background.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          visible: { type: 'boolean' as const, description: 'true to show, false to hide' },
        },
        required: ['visible'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady())) {
            return 'Browser runtime is not available.';
          }
          const visible = input.visible === true;
          const result = browserRuntimeService.setVisibility(visible);
          return result.ok
            ? `Browser visibility set to ${visible ? 'visible' : 'hidden'}.`
            : 'Failed to set browser visibility.';
        } catch (error) {
          return `Visibility control failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_click',
      description:
        'Click an element on the page. Use a CSS selector (e.g. "#id", ".class button", "a[href="/login"]") or Playwright-style text locator (e.g. "text=Sign in", "button:has-text("Submit")").',
      inputSchema: {
        type: 'object' as const,
        properties: {
          selector: {
            type: 'string' as const,
            description: 'CSS selector or text locator to click',
          },
          timeoutMs: { type: 'number' as const, description: 'Max wait time in ms (default 5000)' },
        },
        required: ['selector'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.click(
            String(input.selector),
            input.timeoutMs as number | undefined
          );
          return `Clicked element: ${input.selector}`;
        } catch (error) {
          return `Click failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_fill',
      description:
        'Clear and fill a form field. Use a CSS selector (e.g. "input[name="email"]", "#username"). This clears the existing value before typing — preferred over browser_type for form fields.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          selector: { type: 'string' as const, description: 'CSS selector for the input element' },
          value: { type: 'string' as const, description: 'Text to fill into the field' },
          timeoutMs: { type: 'number' as const, description: 'Max wait time in ms (default 5000)' },
        },
        required: ['selector', 'value'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.fill(
            String(input.selector),
            String(input.value),
            input.timeoutMs as number | undefined
          );
          return `Filled "${input.value}" into ${input.selector}`;
        } catch (error) {
          return `Fill failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_type',
      description:
        'Type text into an element character by character (simulates human typing with 50ms delay). Use a CSS selector for the target element.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          selector: { type: 'string' as const, description: 'CSS selector for the target element' },
          text: { type: 'string' as const, description: 'Text to type' },
          delay: {
            type: 'number' as const,
            description: 'Delay between keystrokes in ms (default 50)',
          },
          timeoutMs: { type: 'number' as const, description: 'Max wait time in ms (default 5000)' },
        },
        required: ['selector', 'text'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.typeText(
            String(input.selector),
            String(input.text),
            input.delay as number | undefined,
            input.timeoutMs as number | undefined
          );
          return `Typed "${input.text}" into ${input.selector}`;
        } catch (error) {
          return `Type failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_hover',
      description:
        'Hover the mouse over an element. Useful for triggering tooltips, dropdown menus, or hover-reveal UI.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          selector: {
            type: 'string' as const,
            description: 'CSS selector for the element to hover',
          },
          timeoutMs: { type: 'number' as const, description: 'Max wait time in ms (default 5000)' },
        },
        required: ['selector'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.hover(
            String(input.selector),
            input.timeoutMs as number | undefined
          );
          return `Hovered over ${input.selector}`;
        } catch (error) {
          return `Hover failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_scroll',
      description: 'Scroll the page up or down. Amount defaults to 500px.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          direction: {
            type: 'string' as const,
            enum: ['down', 'up'],
            description: 'Scroll direction',
          },
          amount: { type: 'number' as const, description: 'Pixels to scroll (default 500)' },
        },
        required: ['direction'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.scroll(
            input.direction as 'down' | 'up',
            input.amount as number | undefined
          );
          return `Scrolled ${input.direction} by ${input.amount ?? 500}px`;
        } catch (error) {
          return `Scroll failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_press_key',
      description:
        'Press a keyboard key. Use key names like "Enter", "Escape", "Tab", "ArrowDown", "ArrowUp", "Backspace", or single characters "a", "B", "1".',
      inputSchema: {
        type: 'object' as const,
        properties: {
          key: { type: 'string' as const, description: 'Key name or character to press' },
        },
        required: ['key'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.pressKey(String(input.key));
          return `Pressed key: ${input.key}`;
        } catch (error) {
          return `Key press failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_select_option',
      description: 'Select an option in a <select> dropdown by value.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          selector: {
            type: 'string' as const,
            description: 'CSS selector for the <select> element',
          },
          value: { type: 'string' as const, description: 'Option value to select' },
          timeoutMs: { type: 'number' as const, description: 'Max wait time in ms (default 5000)' },
        },
        required: ['selector', 'value'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          await browserRuntimeService.selectOption(
            String(input.selector),
            String(input.value),
            input.timeoutMs as number | undefined
          );
          return `Selected "${input.value}" in ${input.selector}`;
        } catch (error) {
          return `Select failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_dom_snapshot',
      description:
        'Get a structured snapshot of the current page DOM, including interactive elements (buttons, inputs, links) with their roles, names, and CSS selectors. Use this to understand what elements are available before clicking or filling.',
      inputSchema: {
        type: 'object' as const,
        properties: {},
        required: [],
      },
      execute: async () => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          const snap = await browserRuntimeService.getDomSnapshot();
          const elements = snap.interactiveElements
            .filter((el) => el.visible)
            .map((el) => `${el.role} "${el.name}" [${el.selector}]`)
            .join('\n');
          return `URL: ${snap.url}\nTitle: ${snap.title}\n\nBody text (first 5000 chars):\n${snap.bodyText}\n\nInteractive elements:\n${elements}`;
        } catch (error) {
          return `DOM snapshot failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_evaluate',
      description:
        'Execute JavaScript in the browser page context and return the result. Use for extracting data, reading element properties, or performing custom DOM queries.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          script: {
            type: 'string' as const,
            description: 'JavaScript code to execute in the page',
          },
        },
        required: ['script'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          if (!(await browserRuntimeService.ensureReady()))
            return 'Browser runtime is not available.';
          const script = String(input.script ?? '');
          if (!script) return 'Evaluate failed: script is required.';
          const activeTab = browserRuntimeService.getActiveTab();
          const tabUrl = activeTab?.url ?? '';
          const permCheck = checkBrowserPermission('executeScript', tabUrl);
          if (!permCheck.allowed) {
            return `Script execution blocked: ${permCheck.reason}`;
          }
          const raw = await browserRuntimeService.evaluate(script);
          let text: string;
          try {
            text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
            if (text.length > 4000) text = text.slice(0, 4000) + '\n... (truncated)';
          } catch {
            text = String(raw).slice(0, 2000);
          }
          return `Evaluate result:\n${text}`;
        } catch (error) {
          return `Evaluate failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),

    makeTool({
      name: 'browser_finalize',
      description:
        'Finalize the browser tab after completing a task. Use status "deliverable" to keep the tab open for the user to review; use "handoff" to close.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          status: {
            type: 'string' as const,
            enum: ['deliverable', 'handoff'],
            description: 'deliverable = keep tab open for user, handoff = close the tab',
          },
        },
        required: ['status'],
      },
      execute: async (input: Record<string, unknown>) => {
        try {
          const status = (input.status as string) || 'deliverable';
          return status === 'deliverable'
            ? 'Browser tab left open for user review.'
            : 'Browser tab closed.';
        } catch (error) {
          return `Finalize failed: ${error instanceof Error ? error.message : 'Unknown error'}`;
        }
      },
    }),
  ];
  return tools.map((tool) => ({
    ...tool,
    execute: async (input, context) => {
      const result = await browserRuntimeService.runAgentAction(tool.name, async () => {
        const action =
          tool.name === 'browser_navigate'
            ? 'navigate'
            : tool.name === 'browser_click'
              ? 'click'
              : ['browser_fill', 'browser_type'].includes(tool.name)
                ? 'type'
                : tool.name === 'browser_scroll'
                  ? 'scroll'
                  : undefined;
        if (!action || !(await browserRuntimeService.ensureReady()))
          return tool.execute(input, context);
        const values = input as Record<string, unknown>;
        const selector = typeof values.selector === 'string' ? values.selector : undefined;
        return browserRuntimeService.runCursorAction(
          action,
          selector ? `${action}: ${selector}` : action,
          async () => tool.execute(input, context),
          { selector, ...(action === 'navigate' ? { url: String(values.url ?? '') } : {}) }
        );
      });
      // Close after this action settles so shutdown cancels queued work without
      // cancelling the finalizer's own successful result.
      if (
        tool.name === 'browser_finalize' &&
        (input as Record<string, unknown>).status === 'handoff'
      )
        await browserRuntimeService.close();
      return result;
    },
  }));
}
