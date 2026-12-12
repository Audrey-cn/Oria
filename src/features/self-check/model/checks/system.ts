import type { SelfCheckItem } from '../types';
import { passItem, failItem, warnItem, elapsed } from '../check-utils';

export async function checkBrowserEnvironment(): Promise<SelfCheckItem> {
  const start = performance.now();
  const info = [
    `UA: ${navigator.userAgent.slice(0, 80)}`,
    `Platform: ${navigator.platform}`,
    `Online: ${navigator.onLine}`,
    `Lang: ${navigator.language}`,
    `Cores: ${navigator.hardwareConcurrency ?? 'unknown'}`,
  ];
  return passItem(
    'env-browser',
    'system',
    'Browser environment',
    'Checks renderer runtime basics',
    info.join(' | '),
    elapsed(start)
  );
}

export async function checkNetworkConnectivity(): Promise<SelfCheckItem> {
  const start = performance.now();
  if (!navigator.onLine) {
    return failItem(
      'env-network',
      'system',
      'Network',
      'Checks whether the renderer reports online status',
      'The browser reports offline status.',
      'Check the network connection and try again.',
      elapsed(start)
    );
  }
  return passItem(
    'env-network',
    'system',
    'Network',
    'Checks whether the renderer reports online status',
    'Online',
    elapsed(start)
  );
}

export async function checkSettingsPersistence(): Promise<SelfCheckItem> {
  const start = performance.now();
  try {
    const testKey = 'new-cc-selfcheck-test';
    localStorage.setItem(testKey, 'ok');
    const readBack = localStorage.getItem(testKey);
    localStorage.removeItem(testKey);
    if (readBack === 'ok') {
      return passItem(
        'settings-persistence',
        'system',
        'Settings storage',
        'Checks localStorage read/write',
        'Read/write/delete succeeded',
        elapsed(start)
      );
    }
    return failItem(
      'settings-persistence',
      'system',
      'Settings storage',
      'Checks localStorage read/write',
      'Stored value did not round-trip.',
      'Check storage permissions.',
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'settings-persistence',
      'system',
      'Settings storage',
      'Checks localStorage read/write',
      error instanceof Error ? error.message : String(error),
      'Check storage permissions.',
      elapsed(start)
    );
  }
}

export async function checkErrorBoundary(): Promise<SelfCheckItem> {
  const start = performance.now();
  const bodyText = document.body.innerText;
  const patterns = [
    'Something went wrong',
    'Objects are not valid',
    'electronAPI is not defined',
    '\u754c\u9762\u6e32\u67d3\u5df2\u6062\u590d',
    'Error: Minified React error',
    'Uncaught',
  ];
  const found = patterns.filter((pattern) => bodyText.includes(pattern));
  if (found.length > 0) {
    return failItem(
      'error-boundary',
      'system',
      'Error boundary',
      'Checks whether the app is showing a renderer error',
      `Detected: ${found.join(', ')}`,
      'Refresh the app or inspect the console.',
      elapsed(start)
    );
  }
  return passItem(
    'error-boundary',
    'system',
    'Error boundary',
    'Checks whether the app is showing a renderer error',
    'No renderer error boundary text detected',
    elapsed(start)
  );
}

export async function checkConsoleErrors(): Promise<SelfCheckItem> {
  const start = performance.now();
  const globalErrors = (window as unknown as { __lastErrors?: Array<{ msg: string }> })
    .__lastErrors;
  if (globalErrors && globalErrors.length > 0) {
    return warnItem(
      'console-errors',
      'system',
      'Console errors',
      'Checks for persistent console errors',
      `${globalErrors.length} error(s) logged`,
      'Inspect the DevTools console for details.',
      elapsed(start),
      true
    );
  }
  return passItem(
    'console-errors',
    'system',
    'Console errors',
    'Checks for persistent console errors',
    'No stored console errors found',
    elapsed(start)
  );
}
