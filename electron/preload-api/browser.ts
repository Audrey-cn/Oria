import type { IpcRenderer } from 'electron';
import type { BrowserSubagentSessionSummary } from '../modules/browser/browser-subagent';
import type {
  Tab,
  Viewport,
  BrowserRuntimeState,
  BrowserReadiness,
  BrowserControlResponse,
  BrowserAgentActivity,
  ScreenshotResult,
  BrowserAssetList,
  BrowserCapabilitiesResponse,
  BrowserSetViewportResponse,
  BrowserSetVisibilityResponse,
} from '../modules/browser/types';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export function createBrowserApi(ipcRenderer: IpcRenderer) {
  return {
    // Tab management
    createTab: (url?: string, title?: string) =>
      ipcRenderer.invoke(ch('browser:create-tab'), url, title) as Promise<{
        ok: boolean;
        tab?: Tab;
        error?: string;
      }>,

    closeTab: (tabId: string) =>
      ipcRenderer.invoke(ch('browser:close-tab'), tabId) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    listTabs: () =>
      ipcRenderer.invoke(ch('browser:list-tabs')) as Promise<{
        ok: boolean;
        tabs?: Tab[];
        error?: string;
      }>,

    activateTab: (tabId: string) =>
      ipcRenderer.invoke(ch('browser:activate-tab'), tabId) as Promise<{
        ok: boolean;
        tab?: Tab;
        error?: string;
      }>,

    navigate: (url: string, waitUntil?: 'load' | 'domcontentloaded' | 'networkidle') =>
      ipcRenderer.invoke(ch('browser:navigate'), url, waitUntil) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    click: (selector: string, timeoutMs?: number) =>
      ipcRenderer.invoke(ch('browser:click'), selector, timeoutMs) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    fill: (selector: string, value: string, timeoutMs?: number) =>
      ipcRenderer.invoke(ch('browser:fill'), selector, value, timeoutMs) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    evaluate: (script: string) =>
      ipcRenderer.invoke(ch('browser:evaluate'), script) as Promise<{
        ok: boolean;
        value?: unknown;
        error?: string;
      }>,

    getPlaywrightAutoDownload: () =>
      ipcRenderer.invoke(ch('browser:get-playwright-auto-download')) as Promise<boolean>,

    setPlaywrightAutoDownload: (enabled: boolean) =>
      ipcRenderer.invoke(ch('browser:set-playwright-auto-download'), enabled) as Promise<boolean>,

    checkReadiness: () =>
      ipcRenderer.invoke(ch('browser:check-readiness')) as Promise<BrowserReadiness>,

    takeOver: (request: { scopeId: string } | { browserSessionId: string }) =>
      ipcRenderer.invoke(ch('browser:take-over'), request) as Promise<BrowserControlResponse>,

    handBack: (request: { scopeId: string }) =>
      ipcRenderer.invoke(ch('browser:hand-back'), request) as Promise<BrowserControlResponse>,

    onAgentActivity: (callback: (activity: BrowserAgentActivity) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, activity: BrowserAgentActivity) =>
        callback(activity);
      ipcRenderer.on(ch('browser:agent-activity'), listener);
      return () => ipcRenderer.removeListener(ch('browser:agent-activity'), listener);
    },

    getSubagentSessions: () =>
      ipcRenderer.invoke(ch('browser:get-subagent-sessions')) as Promise<
        BrowserSubagentSessionSummary[]
      >,

    resumeSubagent: (request: {
      browserSessionId: string;
      instruction?: string;
      scopeId?: string;
    }) =>
      ipcRenderer.invoke(ch('browser:resume-subagent'), request) as Promise<{
        ok: boolean;
        status?: BrowserSubagentSessionSummary['status'];
        error?: string;
      }>,

    onSubagentStateChanged: (callback: (session: BrowserSubagentSessionSummary) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        session: BrowserSubagentSessionSummary
      ) => callback(session);
      ipcRenderer.on(ch('browser:subagent-state-changed'), listener);
      return () => ipcRenderer.removeListener(ch('browser:subagent-state-changed'), listener);
    },

    // Capabilities
    initialize: () =>
      ipcRenderer.invoke(ch('browser:initialize')) as Promise<{
        ok: boolean;
        available: boolean;
        error?: string;
      }>,

    close: () =>
      ipcRenderer.invoke(ch('browser:close')) as Promise<{
        ok: boolean;
        error?: string;
      }>,

    listCapabilities: () =>
      ipcRenderer.invoke(ch('browser:list-capabilities')) as Promise<BrowserCapabilitiesResponse>,

    captureScreenshot: (request: {
      scopeId?: string;
      purpose?: 'thumbnail' | 'export';
      url: string;
      title?: string;
      viewport?: Viewport;
      clip?: {
        x: number;
        y: number;
        width: number;
        height: number;
      };
    }) =>
      ipcRenderer.invoke(ch('browser:capture-screenshot'), request) as Promise<ScreenshotResult>,

    listPageAssets: (request: { url: string; title?: string; scopeId?: string }) =>
      ipcRenderer.invoke(ch('browser:list-page-assets'), request) as Promise<BrowserAssetList>,

    setViewport: (request: Viewport & { url?: string }) =>
      ipcRenderer.invoke(
        ch('browser:set-viewport'),
        request
      ) as Promise<BrowserSetViewportResponse>,

    setVisibility: (visible: boolean) =>
      ipcRenderer.invoke(
        ch('browser:set-visibility'),
        visible
      ) as Promise<BrowserSetVisibilityResponse>,

    // State
    getState: () =>
      ipcRenderer.invoke(ch('browser:get-state')) as Promise<{
        ok: boolean;
        state?: BrowserRuntimeState;
        error?: string;
      }>,

    isAvailable: () =>
      ipcRenderer.invoke(ch('browser:is-available')) as Promise<{
        ok: boolean;
        available: boolean;
      }>,

    // CDP enhanced preview features
    cdpConsoleLogs: () =>
      ipcRenderer.invoke(ch('preview:cdp-console-logs')) as Promise<{
        ok: boolean;
        logs: Array<{ type: string; text: string; timestamp: number; stack?: string }>;
        error?: string;
      }>,

    cdpPageInfo: () =>
      ipcRenderer.invoke(ch('preview:cdp-page-info')) as Promise<{
        ok: boolean;
        url?: string;
        title?: string;
        documentSize?: { width: number; height: number };
        resourceCount?: number;
        error?: string;
      }>,
  };
}
