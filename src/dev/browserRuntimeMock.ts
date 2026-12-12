/**
 * Browser runtime mock entry point.
 * Installs a mock `window.electronAPI` when running outside Electron (dev preview).
 */

import { shouldInstallMock, readState, resolveBrowserPreviewSession } from './mock-data/state';
import { createMockApi } from './mock-data/handlers';
import { writeSummaryPanelPinned } from '../widgets/codex-shell';

export function applyBrowserPreviewPreferences() {
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId');
  if (
    params.get('mockOriaCore') !== '1' ||
    params.get('mockSummary') !== '0' ||
    !resolveBrowserPreviewSession(window.location.search) ||
    !sessionId
  ) {
    return;
  }

  writeSummaryPanelPinned(sessionId, false);
}

export function installBrowserRuntimeMock() {
  if (!shouldInstallMock()) return;

  const state = readState();
  window.__NEW_CC_BROWSER_RUNTIME__ = {
    kind: 'browser-mock',
    version: '1.0.0',
    label: {
      zh: '\u6d4b\u8bd5\u8fd0\u884c\u65f6',
      en: 'Test runtime',
    },
  };
  window.electronAPI = createMockApi(state);
}
