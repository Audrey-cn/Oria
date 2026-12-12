import type { WebContents } from 'electron';
import { validateExternalNavigationUrl } from '../../shared/url-safety';

const AUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
]);

export function shouldAllowBrowserViewNavigation(url: string): boolean {
  return validateExternalNavigationUrl(url, { allowLocalHttp: true }).ok;
}

export function isAuthPopupRequest(details: {
  url: string;
  disposition?: string;
  features?: string;
}): boolean {
  if (!shouldAllowBrowserViewNavigation(details.url)) return false;
  if (details.disposition === 'new-window' && details.features?.trim()) return true;

  const { hostname, pathname } = new URL(details.url);
  return (
    AUTH_POPUP_HOSTS.has(hostname) || /\/(?:oauth|authorize|signin|login|auth\/)/i.test(pathname)
  );
}

export function attachBrowserViewNavigationGuards(
  webContents: WebContents,
  navigate?: (url: string) => Promise<void> | void
): void {
  const guardNavigation = (event: { preventDefault: () => void }, url: string) => {
    if (!shouldAllowBrowserViewNavigation(url)) {
      event.preventDefault();
    }
  };

  webContents.on('will-navigate', guardNavigation);
  webContents.on('will-redirect', guardNavigation);
  webContents.setWindowOpenHandler((details) => {
    if (isAuthPopupRequest(details)) {
      return {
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
      };
    }

    const { url } = details;
    if (shouldAllowBrowserViewNavigation(url)) {
      try {
        // Ordinary target=_blank links stay in their current view or window.
        void Promise.resolve(navigate ? navigate(url) : webContents.loadURL(url)).catch(
          () => undefined
        );
      } catch {
        // A popup arriving while the view is being torn down must not escape.
      }
    }
    return { action: 'deny' };
  });
}
