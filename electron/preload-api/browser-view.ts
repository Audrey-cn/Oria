import type {
  BrowserAssistanceRequest,
  BrowserAssistanceTarget,
} from '../shared/browser-assistance';
import type { IpcRenderer } from 'electron';
import type {
  BrowserViewBounds,
  BrowserViewConsoleMessage,
  BrowserViewDownloadAction,
  BrowserViewDownloadUpdated,
  BrowserViewElementPicked,
  BrowserViewHit,
  BrowserViewNavigationState,
  BrowserViewPageMeta,
  BrowserViewReadResult,
  BrowserViewViewport,
} from '../modules/browser-view/service';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export interface BrowserViewScopeRequest {
  scopeId: string;
}

export function createBrowserViewApi(ipcRenderer: IpcRenderer) {
  return {
    open: (input: BrowserViewScopeRequest & { url: string }) =>
      ipcRenderer.invoke(ch('browser-view:open'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    close: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:close'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    navigate: (input: BrowserViewScopeRequest & { url: string }) =>
      ipcRenderer.invoke(ch('browser-view:navigate'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    goBack: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:go-back'), input) as Promise<{
        ok: boolean;
        state?: BrowserViewNavigationState;
        error?: string;
      }>,
    goForward: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:go-forward'), input) as Promise<{
        ok: boolean;
        state?: BrowserViewNavigationState;
        error?: string;
      }>,
    reload: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:reload'), input) as Promise<{
        ok: boolean;
        state?: BrowserViewNavigationState;
        error?: string;
      }>,
    clearSiteData: (input: Partial<BrowserViewScopeRequest> & { origin?: string }) =>
      ipcRenderer.invoke(ch('browser-view:clear-site-data'), input) as Promise<{
        ok: boolean;
        origin?: string;
        error?: string;
      }>,
    captureFrame: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:capture-frame'), input) as Promise<{
        ok: boolean;
        imageDataUrl?: string;
        error?: string;
      }>,
    stop: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:stop'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    openDevTools: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:open-devtools'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    toggleDevTools: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:toggle-devtools'), input) as Promise<{
        ok: boolean;
        opened: boolean;
      }>,
    findInPage: (
      input: BrowserViewScopeRequest & {
        text: string;
        options?: { forward?: boolean; findNext?: boolean; matchCase?: boolean };
      }
    ) =>
      ipcRenderer.invoke(ch('browser-view:find-in-page'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    downloadAction: (
      input: BrowserViewScopeRequest & { downloadId: string; action: BrowserViewDownloadAction }
    ) =>
      ipcRenderer.invoke(ch('browser-view:download-action'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    listDownloads: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:list-downloads'), input) as Promise<{
        ok: boolean;
        downloads?: BrowserViewDownloadUpdated[];
        error?: string;
      }>,
    getNavigationState: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:get-navigation-state'), input) as Promise<{
        ok: boolean;
        state?: BrowserViewNavigationState;
        error?: string;
      }>,
    getUrl: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:get-url'), input) as Promise<{
        ok: boolean;
        url: string | null;
        error?: string;
      }>,
    setBounds: (
      input: BrowserViewScopeRequest & {
        bounds: BrowserViewBounds | null;
        viewport?: BrowserViewViewport;
      }
    ) =>
      ipcRenderer.invoke(ch('browser-view:set-bounds'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    assist: (input: BrowserAssistanceRequest) =>
      ipcRenderer.invoke(ch('browser-view:assist'), input) as Promise<{
        ok: boolean;
        value?: string;
        error?: string;
      }>,
    cancelAssist: (input: BrowserAssistanceTarget) =>
      ipcRenderer.invoke(ch('browser-view:cancel-assist'), input) as Promise<{ ok: boolean }>,
    read: (
      input: BrowserViewScopeRequest & { start?: number; count?: number; manualCopy?: true }
    ) =>
      ipcRenderer.invoke(ch('browser-view:read'), input) as Promise<{
        ok: boolean;
        value?: BrowserViewReadResult;
        error?: string;
      }>,
    getAudioMuted: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser:get-audio-muted'), input) as Promise<{
        ok: boolean;
        audioMuted?: boolean;
        error?: string;
      }>,
    setAudioMuted: (input: BrowserViewScopeRequest & { muted: boolean }) =>
      ipcRenderer.invoke(ch('browser:set-audio-muted'), input) as Promise<{
        ok: boolean;
        audioMuted?: boolean;
        error?: string;
      }>,
    setZoom: (input: BrowserViewScopeRequest & { zoomFactor: number }) =>
      ipcRenderer.invoke(ch('browser-view:set-zoom'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    getZoom: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:get-zoom'), input) as Promise<{
        ok: boolean;
        zoomFactor: number | null;
        error?: string;
      }>,
    setInteractive: (input: BrowserViewScopeRequest & { interactive: boolean }) =>
      ipcRenderer.invoke(ch('browser-view:set-interactive'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    hitTest: (input: BrowserViewScopeRequest & { x: number; y: number }) =>
      ipcRenderer.invoke(ch('browser-view:hit-test'), input) as Promise<{
        ok: boolean;
        hit?: BrowserViewHit | null;
        error?: string;
      }>,
    startElementPicker: (input: BrowserViewScopeRequest & { language?: 'zh' | 'en' }) =>
      ipcRenderer.invoke(ch('browser-view:start-element-picker'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    stopElementPicker: (input: BrowserViewScopeRequest) =>
      ipcRenderer.invoke(ch('browser-view:stop-element-picker'), input) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    onElementPicked: (callback: (event: BrowserViewElementPicked) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BrowserViewElementPicked) =>
        callback(value);
      ipcRenderer.on('browser-view:element-picked', handler);
      return () => ipcRenderer.removeListener('browser-view:element-picked', handler);
    },
    onNavigationStateChanged: (
      callback: (event: BrowserViewNavigationState & { scopeId: string }) => void
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: BrowserViewNavigationState & { scopeId: string }
      ) => callback(value);
      ipcRenderer.on('browser-view:navigation-state-changed', handler);
      return () => ipcRenderer.removeListener('browser-view:navigation-state-changed', handler);
    },
    onPageMeta: (callback: (event: BrowserViewPageMeta) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BrowserViewPageMeta) =>
        callback(value);
      ipcRenderer.on('browser-view:page-meta', handler);
      return () => ipcRenderer.removeListener('browser-view:page-meta', handler);
    },
    onFindRequested: (callback: (event: { scopeId: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: { scopeId: string }) =>
        callback(value);
      ipcRenderer.on('browser-view:find-requested', handler);
      return () => ipcRenderer.removeListener('browser-view:find-requested', handler);
    },
    onDownloadUpdated: (callback: (event: BrowserViewDownloadUpdated) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BrowserViewDownloadUpdated) =>
        callback(value);
      ipcRenderer.on('browser-view:download-updated', handler);
      return () => ipcRenderer.removeListener('browser-view:download-updated', handler);
    },
    onUrlChanged: (callback: (event: { scopeId: string; url: string }) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        value: { scopeId: string; url: string }
      ) => callback(value);
      ipcRenderer.on('browser-view:url-changed', handler);
      return () => ipcRenderer.removeListener('browser-view:url-changed', handler);
    },
    onConsoleMessage: (callback: (event: BrowserViewConsoleMessage) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BrowserViewConsoleMessage) =>
        callback(value);
      ipcRenderer.on('browser-view:console-message', handler);
      return () => ipcRenderer.removeListener('browser-view:console-message', handler);
    },
  };
}
