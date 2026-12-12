import { describe, expect, it, vi } from 'vitest';
import {
  attachBrowserViewNavigationGuards,
  shouldAllowBrowserViewNavigation,
} from '@electron/modules/browser-view/security';

describe('browser view navigation security', () => {
  it('rejects unsafe protocols and private IPv6 navigation targets', () => {
    expect(shouldAllowBrowserViewNavigation('https://example.com')).toBe(true);
    expect(shouldAllowBrowserViewNavigation('javascript:alert(1)')).toBe(false);
    expect(shouldAllowBrowserViewNavigation('file:///etc/passwd')).toBe(false);
    expect(shouldAllowBrowserViewNavigation('http://[fc00::1]/')).toBe(false);
  });

  it('prevents unsafe navigation and redirect events', () => {
    const listeners = new Map<
      string,
      (event: { preventDefault: () => void }, url: string) => void
    >();
    const setWindowOpenHandler = vi.fn();
    const onBeforeRequest = vi.fn();
    const webContents = {
      loadURL: vi.fn(async () => undefined),
      on: vi.fn((eventName: string, listener) => {
        listeners.set(eventName, listener);
      }),
      setWindowOpenHandler,
      session: {
        webRequest: {
          onBeforeRequest,
        },
      },
    };

    attachBrowserViewNavigationGuards(webContents as never);

    for (const eventName of ['will-navigate', 'will-redirect']) {
      const preventDefault = vi.fn();
      listeners.get(eventName)?.({ preventDefault }, 'http://[fe80::1]/');
      expect(preventDefault).toHaveBeenCalled();
    }
    expect(setWindowOpenHandler).toHaveBeenCalled();
    const handler = setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => {
      action: 'allow' | 'deny';
    };
    expect(handler({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(webContents.loadURL).toHaveBeenCalledWith('https://example.com');
    expect(webContents.loadURL).toHaveBeenCalledTimes(1);
  });

  it('catches popup load failures and synchronous teardown errors', async () => {
    const setWindowOpenHandler = vi.fn();
    const contents = {
      on: vi.fn(),
      setWindowOpenHandler,
      loadURL: vi.fn().mockRejectedValue(new Error('gone')),
      session: { webRequest: { onBeforeRequest: vi.fn() } },
    };
    attachBrowserViewNavigationGuards(contents as never);
    const handler = setWindowOpenHandler.mock.calls[0][0];
    expect(handler({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    await Promise.resolve();
    contents.loadURL.mockImplementation(() => {
      throw new Error('destroyed');
    });
    expect(handler({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
  });
});
