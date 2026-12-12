import { describe, expect, it, vi } from 'vitest';
import {
  attachAppWindowNavigationGuards,
  isSafeExternalUrl,
  isTrustedRendererUrl,
} from '@electron/app/url-validator';

describe('main window URL validation', () => {
  it('only trusts the configured development renderer route', () => {
    const rendererUrl = 'http://localhost:4188/';

    expect(
      isTrustedRendererUrl('http://localhost:4188/?sessionId=thread-1#latest', rendererUrl)
    ).toBe(true);
    expect(isTrustedRendererUrl('http://localhost.attacker.example:4188/', rendererUrl)).toBe(
      false
    );
    expect(isTrustedRendererUrl('http://localhost:4189/', rendererUrl)).toBe(false);
    expect(isTrustedRendererUrl('http://127.0.0.1:4188/', rendererUrl)).toBe(false);
  });

  it('only trusts the configured production renderer file', () => {
    const rendererUrl =
      'file:///Applications/New%20CC.app/Contents/Resources/app.asar/out/renderer/index.html';

    expect(isTrustedRendererUrl(`${rendererUrl}?sessionId=thread-1#latest`, rendererUrl)).toBe(
      true
    );
    expect(isTrustedRendererUrl('file:///etc/passwd', rendererUrl)).toBe(false);
    expect(
      isTrustedRendererUrl(
        'file:///Applications/New%20CC.app/Contents/Resources/app.asar/out/renderer/quick.html',
        rendererUrl
      )
    ).toBe(false);
  });

  it('only allows HTTP(S) URLs to be handed to the operating system', () => {
    expect(isSafeExternalUrl('https://example.com/docs')).toBe(true);
    expect(isSafeExternalUrl('http://localhost.attacker.example')).toBe(true);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,pwned')).toBe(false);
    expect(isSafeExternalUrl('custom-protocol://payload')).toBe(false);
  });

  it('guards navigation, redirects, and window.open with the same URL policy', () => {
    const listeners = new Map<
      string,
      (event: { preventDefault: () => void }, url: string) => void
    >();
    const setWindowOpenHandler = vi.fn();
    const openExternal = vi.fn(async () => undefined);
    const webContents = {
      on: vi.fn((eventName: string, listener) => listeners.set(eventName, listener)),
      setWindowOpenHandler,
    };
    const rendererUrl = 'http://localhost:4188/';

    attachAppWindowNavigationGuards(webContents as never, rendererUrl, openExternal);

    expect(listeners.has('will-navigate')).toBe(true);
    expect(listeners.has('will-redirect')).toBe(true);

    const trustedEvent = { preventDefault: vi.fn() };
    listeners.get('will-navigate')?.(trustedEvent, `${rendererUrl}?sessionId=thread-1`);
    expect(trustedEvent.preventDefault).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();

    const spoofedLocalhostEvent = { preventDefault: vi.fn() };
    listeners.get('will-navigate')?.(
      spoofedLocalhostEvent,
      'http://localhost.attacker.example/redirect'
    );
    expect(spoofedLocalhostEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledWith('http://localhost.attacker.example/redirect');

    const fileRedirectEvent = { preventDefault: vi.fn() };
    listeners.get('will-redirect')?.(fileRedirectEvent, 'file:///etc/passwd');
    expect(fileRedirectEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).not.toHaveBeenCalledWith('file:///etc/passwd');

    const handler = setWindowOpenHandler.mock.calls[0][0] as (details: { url: string }) => {
      action: 'allow' | 'deny';
    };

    expect(handler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs');

    expect(handler({ url: 'http://localhost.attacker.example/popup' })).toEqual({
      action: 'deny',
    });
    expect(openExternal).toHaveBeenCalledWith('http://localhost.attacker.example/popup');

    expect(handler({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalledWith('javascript:alert(1)');

    expect(handler({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalledWith('file:///etc/passwd');
  });
});
