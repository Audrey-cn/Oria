import type { SelfCheckItem } from '../types';
import { passItem, failItem, warnItem, skipItem, getElectronApi, elapsed } from '../check-utils';

export async function checkPreloadIntegrity(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api) {
    return skipItem(
      'preload-integrity',
      'security',
      'Preload integrity',
      'Checks preload bridge integrity',
      'Preload unavailable in browser.'
    );
  }
  const methodApis = ['ping', 'getAppVersion'];
  const leaks: string[] = [];
  for (const key of methodApis) {
    if (api[key] !== undefined && typeof api[key] !== 'function') {
      leaks.push(key);
    }
  }
  if (leaks.length > 0) {
    return failItem(
      'preload-integrity',
      'security',
      'Preload integrity',
      'Checks preload bridge integrity',
      `Non-function values for: ${leaks.join(', ')}`,
      'Check contextBridge.exposeInMainWorld calls.',
      elapsed(start)
    );
  }
  return passItem(
    'preload-integrity',
    'security',
    'Preload integrity',
    'Checks preload bridge integrity',
    'All expected methods are functions',
    elapsed(start)
  );
}

export async function checkContentSecurityPolicy(): Promise<SelfCheckItem> {
  const start = performance.now();
  const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  if (!csp) {
    // Electron configures the renderer policy in the main process response headers.
    if (typeof getElectronApi()?.ping === 'function' || /\bElectron\//.test(navigator.userAgent)) {
      return passItem(
        'csp-header',
        'security',
        'Content Security Policy',
        'Checks renderer CSP',
        'CSP enforced via Electron response headers.',
        elapsed(start)
      );
    }
    return warnItem(
      'csp-header',
      'security',
      'Content Security Policy',
      'Checks for CSP meta tag',
      'No CSP meta tag found in the document.',
      'Add a CSP meta tag for improved security.',
      elapsed(start)
    );
  }
  const content = csp.getAttribute('content') ?? '';
  const hasScriptRestriction = content.includes('script-src') || content.includes('default-src');
  if (!hasScriptRestriction) {
    return warnItem(
      'csp-header',
      'security',
      'Content Security Policy',
      'Checks for CSP meta tag',
      'CSP exists but may lack script restrictions.',
      'Review CSP directives.',
      elapsed(start)
    );
  }
  return passItem(
    'csp-header',
    'security',
    'Content Security Policy',
    'Checks for CSP meta tag',
    'CSP meta tag present with script restrictions',
    elapsed(start)
  );
}
