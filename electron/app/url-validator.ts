import type { WebContents } from 'electron';

type ExternalUrlOpener = (url: string) => void | Promise<unknown>;

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:']);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function rendererUrlIdentity(value: string): string | null {
  const parsed = parseUrl(value);
  if (!parsed) return null;

  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function isTrustedRendererUrl(targetUrl: string, rendererUrl: string): boolean {
  const targetIdentity = rendererUrlIdentity(targetUrl);
  const trustedIdentity = rendererUrlIdentity(rendererUrl);
  return targetIdentity !== null && trustedIdentity !== null && targetIdentity === trustedIdentity;
}

export function isSafeExternalUrl(value: string): boolean {
  const parsed = parseUrl(value);
  return parsed !== null && SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol);
}

export function attachAppWindowNavigationGuards(
  webContents: Pick<WebContents, 'on' | 'setWindowOpenHandler'>,
  rendererUrl: string,
  openExternal?: ExternalUrlOpener,
  trustsUrl = isTrustedRendererUrl
): void {
  const openSafeExternalUrl = (url: string) => {
    if (isSafeExternalUrl(url)) {
      void openExternal?.(url);
    }
  };

  const guardNavigation = (event: { preventDefault: () => void }, url: string) => {
    if (trustsUrl(url, rendererUrl)) return;

    event.preventDefault();
    openSafeExternalUrl(url);
  };

  webContents.on('will-navigate', guardNavigation);
  webContents.on('will-redirect', guardNavigation);
  webContents.setWindowOpenHandler(({ url }) => {
    if (!trustsUrl(url, rendererUrl)) {
      openSafeExternalUrl(url);
    }
    return { action: 'deny' };
  });
}
