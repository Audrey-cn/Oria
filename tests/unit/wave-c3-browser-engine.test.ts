import type { BrowserWindow, WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  attachBrowserViewNavigationGuards,
  isAuthPopupRequest,
} from '@electron/modules/browser-view/security';
import {
  _setWarmPoolMax,
  browserViewService,
  sanitizeBrowserUserAgent,
} from '@electron/modules/browser-view/service';

const { createView } = vi.hoisted(() => ({ createView: vi.fn() }));

vi.mock('electron', () => ({
  default: {
    WebContentsView: class {
      constructor(options: unknown) {
        return createView(options);
      }
    },
  },
}));

const chromeUserAgent = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
const electronUserAgent = chromeUserAgent.replace(
  ' Safari',
  '  Oria/1.2.3\tElectron/44.10.1 Safari'
);

type WindowOpenHandler = (details: Parameters<typeof isAuthPopupRequest>[0]) => unknown;

function createContents(userAgent = electronUserAgent) {
  return Object.assign(new EventEmitter(), {
    id: 42,
    close: vi.fn(),
    getURL: () => '',
    getUserAgent: vi.fn(() => userAgent),
    isDestroyed: () => false,
    isLoading: () => false,
    setUserAgent: vi.fn(),
    setWindowOpenHandler: vi.fn<(handler: WindowOpenHandler) => void>(),
    loadURL: vi.fn(async () => undefined),
    session: { on: vi.fn(), webRequest: { onBeforeRequest: vi.fn() } },
    setZoomFactor: vi.fn(),
    setZoomMode: vi.fn(),
  });
}

describe('Wave C3 browser engine', () => {
  it('strips Electron and Oria product tokens and normalizes whitespace', () => {
    expect(sanitizeBrowserUserAgent(`  ${electronUserAgent}\t`)).toBe(chromeUserAgent);
    expect(sanitizeBrowserUserAgent(chromeUserAgent)).toBe(chromeUserAgent);
  });

  it.each([
    { url: 'https://accounts.google.com/' },
    { url: 'https://appleid.apple.com/' },
    { url: 'https://login.microsoftonline.com/' },
    { url: 'https://github.com/login' },
    { url: 'https://example.com/oauth/authorize' },
    { url: 'https://example.com/signin-oidc' },
    { url: 'https://example.com/auth/callback' },
    { url: 'https://example.com/sso', disposition: 'new-window', features: 'width=520,height=680' },
  ])('recognizes auth popups from $url', (details) => {
    expect(isAuthPopupRequest(details)).toBe(true);
  });

  it.each([
    { url: 'https://example.com/docs', disposition: 'foreground-tab' },
    { url: 'https://example.com/docs', disposition: 'new-window', features: '   ' },
    { url: 'https://accounts.google.com.example.com/' },
    { url: 'https://example.com/?next=/oauth/authorize' },
    { url: 'file:///tmp/login', disposition: 'new-window', features: 'width=520' },
    { url: 'javascript:alert(1)', disposition: 'new-window', features: 'width=520' },
  ])('does not classify $url as an auth popup', (details) => {
    expect(isAuthPopupRequest(details)).toBe(false);
  });

  it('opens sandboxed auth windows and routes ordinary links without a subresource hook', () => {
    const contents = createContents();
    const navigate = vi.fn();
    attachBrowserViewNavigationGuards(contents as unknown as WebContents, navigate);

    expect(contents.session.webRequest.onBeforeRequest).not.toHaveBeenCalled();
    const [[open]] = contents.setWindowOpenHandler.mock.calls;
    expect(open({ url: 'https://accounts.google.com/' })).toEqual({
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 680,
        autoHideMenuBar: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          partition: 'persist:browser-preview',
          backgroundThrottling: false,
        },
      },
    });

    for (const url of ['file:///tmp/login', 'javascript:alert(1)']) {
      expect(open({ url, disposition: 'new-window', features: 'width=520' })).toEqual({
        action: 'deny',
      });
      for (const event of ['will-navigate', 'will-redirect']) {
        const preventDefault = vi.fn();
        contents.emit(event, { preventDefault }, url);
        expect(preventDefault).toHaveBeenCalledOnce();
      }
    }

    const url = 'http://localhost:3000/docs';
    for (const event of ['will-navigate', 'will-redirect']) {
      const preventDefault = vi.fn();
      contents.emit(event, { preventDefault }, url);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(open({ url, disposition: 'foreground-tab' })).toEqual({ action: 'deny' });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(url);
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it('configures the warm view before its first load and applies the same guards to popup children', async () => {
    const contents = createContents();
    const owner = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
    }) as unknown as WebContents;
    const parent = Object.assign(new EventEmitter(), {
      contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      isDestroyed: () => false,
    }) as unknown as BrowserWindow;
    createView.mockReturnValue({ webContents: contents, setBounds: vi.fn(), setVisible: vi.fn() });
    _setWarmPoolMax(0);

    try {
      await browserViewService.open(owner, parent, 'preview', 'https://example.com');
      expect(createView).toHaveBeenCalledWith({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          partition: 'persist:browser-preview',
          backgroundThrottling: false,
        },
      });
      expect(contents.setUserAgent).toHaveBeenCalledExactlyOnceWith(chromeUserAgent);
      expect(contents.setUserAgent).toHaveBeenCalledBefore(contents.loadURL);

      const childContents = createContents();
      contents.emit('did-create-window', { webContents: childContents });
      expect(childContents.setUserAgent).toHaveBeenCalledExactlyOnceWith(chromeUserAgent);
      expect(childContents.session.webRequest.onBeforeRequest).not.toHaveBeenCalled();
      for (const event of ['will-navigate', 'will-redirect']) {
        const preventDefault = vi.fn();
        childContents.emit(event, { preventDefault }, 'file:///tmp/blocked');
        expect(preventDefault).toHaveBeenCalledOnce();
      }
    } finally {
      browserViewService.close(owner, 'preview');
      _setWarmPoolMax(-1);
    }
  });
});
