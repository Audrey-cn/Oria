import { isConnectorWebsite } from '../../shared/connector-websites';
import type { WebContents } from 'electron';
import type { Page } from 'playwright';

// The general debugging bridge has arbitrary evaluate/keyboard access.
// Shared account websites use the separate, user-approved preview actions.
export function requireGeneralBrowserPage(url: string): void {
  if (isConnectorWebsite(url))
    throw new Error('Use the connector card and request approval for this website.');
}

/** The app composition supplies an owned, visible WebContentsView, never its renderer. */
export interface BuiltinBrowserTarget {
  webContents: WebContents;
  tabId?: string;
  // `id` only so the service can ask the window registry which kind of window it
  // is about to push shared-session data at; the renderer itself stays out of reach.
  owner?: Pick<WebContents, 'id' | 'send' | 'isDestroyed'>;
  setVisible?: (visible: boolean) => void;
  setViewport?: (viewport: { width: number; height: number }) => void | Promise<void>;
  isCurrent?: () => boolean;
}

function expression(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

/** Small page facade shared by existing browser/CUA tools. Input stays inside Chromium. */
export function createBuiltinPage(target: BuiltinBrowserTarget): Page {
  const contents = target.webContents;
  const requireCurrent = () => {
    if (contents.isDestroyed() || target.owner?.isDestroyed() || target.isCurrent?.() === false) {
      throw new Error('Built-in browser target is no longer owned and visible.');
    }
    requireGeneralBrowserPage(contents.getURL());
  };
  const send = (method: string, params?: Record<string, unknown>) => {
    requireCurrent();
    return contents.debugger.sendCommand(method, params).then((reply) => {
      requireCurrent();
      return reply;
    });
  };
  const evaluate = async (script: string | ((arg: unknown) => unknown), arg?: unknown) => {
    const source =
      typeof script === 'string' ? script : `(${script.toString()})(${expression(arg)})`;
    const result = await send('Runtime.evaluate', {
      expression: source,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          'Page evaluation failed.'
      );
    }
    return result.result?.value;
  };
  const resolve = (selector: string) => `(() => {
    const selector = ${expression(selector)};
    if (selector.startsWith('text=')) {
      const text = selector.slice(5).replace(/^['"]|['"]$/g, '');
      return Array.from(document.querySelectorAll('body *')).reverse().find(el => (el.textContent || '').trim().includes(text));
    }
    const match = /^(.*):has-text\\(["'](.*)["']\\)$/.exec(selector);
    if (match) return Array.from(document.querySelectorAll(match[1] || '*')).find(el => (el.textContent || '').includes(match[2]));
    return document.querySelector(selector);
  })()`;
  const point = async (selector: string, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    do {
      const hit = await evaluate(`(() => {
        const el = ${resolve(selector)};
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || el.disabled) return null;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      if (hit) return hit as { x: number; y: number };
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    } while (Date.now() < deadline && !contents.isDestroyed());
    throw new Error(`Element unavailable: ${selector}`);
  };
  const mouse = {
    click: async (x: number, y: number, options?: { button?: string }) => {
      const button = options?.button ?? 'left';
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button,
        clickCount: 1,
      });
    },
    move: async (x: number, y: number) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    },
    wheel: async (deltaX: number, deltaY: number) => {
      const size = await evaluate('({ width: innerWidth, height: innerHeight })');
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: size.width / 2,
        y: size.height / 2,
        deltaX,
        deltaY,
      });
    },
  };
  const keyboard = {
    type: async (text: string, options?: { delay?: number }) => {
      if (!options?.delay) {
        await send('Input.insertText', { text });
        return;
      }
      for (const character of text) {
        await send('Input.insertText', { text: character });
        await new Promise((resolveWait) => setTimeout(resolveWait, options.delay));
      }
    },
    press: async (shortcut: string) => {
      const parts = shortcut.split('+');
      const key = parts.pop() || shortcut;
      const modifiers = parts.reduce(
        (mask, part) => mask | ({ Alt: 1, Control: 2, Meta: 4, Shift: 8 }[part] ?? 0),
        0
      );
      const code =
        (
          {
            Enter: 13,
            Tab: 9,
            Backspace: 8,
            Escape: 27,
            ArrowLeft: 37,
            ArrowUp: 38,
            ArrowRight: 39,
            ArrowDown: 40,
            Delete: 46,
            Space: 32,
          } as Record<string, number>
        )[key] ?? key.toUpperCase().charCodeAt(0);
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        windowsVirtualKeyCode: code,
        modifiers,
        ...(key === 'Enter' ? { text: '\r' } : key.length === 1 && !modifiers ? { text: key } : {}),
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        windowsVirtualKeyCode: code,
        modifiers,
      });
    },
  };
  const locator = (selector: string) => {
    const result = {
      first: () => result,
      boundingBox: () =>
        evaluate(
          `(() => { const el = ${resolve(selector)}; if (!el) return null; const r = el.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height }; })()`
        ),
      click: async (options?: { timeout?: number }) => {
        const hit = await point(selector, options?.timeout);
        await mouse.click(hit.x, hit.y);
      },
      hover: async (options?: { timeout?: number }) => {
        const hit = await point(selector, options?.timeout);
        await mouse.move(hit.x, hit.y);
      },
      fill: async (value: string, options?: { timeout?: number }) => {
        await point(selector, options?.timeout);
        await evaluate(`(() => {
          const el = ${resolve(selector)}; el.focus();
          if (el.isContentEditable) el.textContent = ${expression(value)};
          else {
            const setter = Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')?.set;
            if (!setter) throw new Error('Element is not an editable input.');
            setter.call(el, ${expression(value)});
          }
          el.dispatchEvent(new Event('input', { bubbles:true }));
          el.dispatchEvent(new Event('change', { bubbles:true }));
        })()`);
      },
      type: async (text: string, options?: { timeout?: number; delay?: number }) => {
        await point(selector, options?.timeout);
        await evaluate(`(${resolve(selector)}).focus()`);
        await keyboard.type(text, options);
      },
      selectOption: async (value: string, options?: { timeout?: number }) => {
        await point(selector, options?.timeout);
        await evaluate(
          `(() => { const el = ${resolve(selector)}; el.value = ${expression(value)}; el.dispatchEvent(new Event('input', { bubbles:true })); el.dispatchEvent(new Event('change', { bubbles:true })); })()`
        );
      },
    };
    return result;
  };
  const page = {
    url: () => {
      requireCurrent();
      return contents.getURL();
    },
    title: () => {
      requireCurrent();
      return Promise.resolve(contents.getTitle());
    },
    goto: (url: string) => {
      requireCurrent();
      requireGeneralBrowserPage(url);
      return contents.loadURL(url);
    },
    evaluate,
    $$eval: (selector: string, fn: (elements: unknown) => unknown) =>
      evaluate(
        `(${fn.toString()})(Array.from(document.querySelectorAll(${expression(selector)})))`
      ),
    locator,
    mouse,
    keyboard,
    setViewportSize: async (viewport: { width: number; height: number }) => {
      await target.setViewport?.(viewport);
      await send('Emulation.setDeviceMetricsOverride', {
        ...viewport,
        deviceScaleFactor: 1,
        mobile: false,
      });
    },
    screenshot: async (options?: {
      type?: string;
      quality?: number;
      fullPage?: boolean;
      clip?: Record<string, number>;
    }) => {
      let clip = options?.clip;
      if (options?.fullPage && !clip) {
        const metrics = await send('Page.getLayoutMetrics');
        const size = metrics.cssContentSize ?? metrics.contentSize;
        if (size) clip = { x: 0, y: 0, width: size.width, height: size.height };
      }
      const result = await send('Page.captureScreenshot', {
        format: options?.type ?? 'png',
        ...(options?.type === 'jpeg' && options.quality !== undefined
          ? { quality: options.quality }
          : {}),
        captureBeyondViewport: options?.fullPage === true,
        ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
      });
      return Buffer.from(result.data, 'base64');
    },
  };
  // Existing callers use the common page surface above; Playwright is never loaded here.
  return page as unknown as Page;
}
