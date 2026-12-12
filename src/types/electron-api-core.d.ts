// Auto-extracted from vite-env.d.ts — domain-specific ElectronAPI declarations.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.

declare global {
  interface FindInPageOptions {
    forward?: boolean;
    findNext?: boolean;
  }

  interface FoundInPageResult {
    requestId: number;
    activeMatchOrdinal: number;
    matches: number;
    finalUpdate: boolean;
  }

  interface PreviewWatchResponse {
    ok: boolean;
    id?: string;
    path?: string;
    error?: string;
  }

  interface PreviewWatchStopResponse {
    ok: boolean;
    stopped?: boolean;
    error?: string;
  }

  interface PreviewFileChangedPayload {
    id: string;
    path: string;
    url: string;
  }

  interface BinaryReadDataUrlResponse {
    ok: boolean;
    dataUrl?: string;
    mimeType?: string;
    byteSize?: number;
    code?: string;
    error?: string;
  }

  interface DataUrlReadMaxResponse {
    ok: boolean;
    maxMb?: number;
    defaultMaxMb?: number;
    maxBytes?: number;
    code?: string;
    error?: string;
  }

  interface ClipboardWriteResponse {
    ok: boolean;
    code?: string;
    error?: string;
  }

  interface ClipboardReadResponse {
    ok: boolean;
    text?: string;
    code?: string;
    error?: string;
  }

  interface SaveImageFromUrlResponse {
    ok: boolean;
    saved?: boolean;
    filePath?: string;
    code?: string;
    error?: string;
  }

  interface SavePngDataUrlResponse {
    ok: boolean;
    saved?: boolean;
    filePath?: string;
    code?: string;
    error?: string;
  }

  interface ZoomGetResponse {
    ok: boolean;
    level: number;
    percent: number;
  }

  interface ZoomChangedPayload {
    level: number;
    percent: number;
  }

  interface ElectronAPI {
    ping: () => Promise<string>;
    getAppVersion?: () => Promise<string>;
    openDataDirectory?: () => Promise<{ ok: boolean; path: string; error?: string }>;
    openExternalUrl?: (url: string) => Promise<{ ok: boolean }>;
    openFilePath?: (
      filePath: string,
      sessionId?: string
    ) => Promise<{ ok: boolean; code?: string; error?: string }>;
    showItemInFolder?: (
      filePath: string,
      sessionId?: string
    ) => Promise<{ ok: boolean; code?: string; error?: string }>;
    openThreadWindow?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
    toggleQuickWindow?: () => void;
    sendQuickMessage?: (message: string) => Promise<AgentMessageResponse>;
    findInPage?: (
      query: string,
      options?: FindInPageOptions
    ) => Promise<{ ok: boolean; error?: string }>;
    stopFindInPage?: () => Promise<{ ok: boolean; error?: string }>;
    onFoundInPage?: (callback: (result: FoundInPageResult) => void) => () => void;
    watchPreviewFile?: (url: string) => Promise<PreviewWatchResponse>;
    watchDirectory?: (dir: string) => Promise<PreviewWatchResponse>;
    stopPreviewFileWatch?: (id: string) => Promise<PreviewWatchStopResponse>;
    onPreviewFileChanged?: (callback: (payload: PreviewFileChangedPayload) => void) => () => void;
    writeClipboard?: (text: string) => Promise<ClipboardWriteResponse>;
    readClipboard?: () => Promise<ClipboardReadResponse>;
    saveImageFromUrl?: (url: string) => Promise<SaveImageFromUrlResponse>;
    savePngDataUrl?: (dataUrl: string, title?: string) => Promise<SavePngDataUrlResponse>;
    setPreviewShortcutActive?: (active: boolean) => void;
    onPreviewFrameEscape?: (callback: () => void) => () => void;
    onClosePreviewRequested?: (callback: () => void) => () => void;
    zoom?: {
      get: () => Promise<ZoomGetResponse>;
      setPercent: (percent: number) => void;
      onChanged: (callback: (payload: ZoomChangedPayload) => void) => () => void;
    };
    setNativeTheme?: (mode: string) => void;
    getNativeThemeMode?: () => Promise<{ mode: 'light' | 'dark' | 'auto' }>;
    onThemeChanged?: (
      callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void
    ) => () => void;
    /** Quick Entry subset (quick-preload) — theme snapshot + change feed. */
    theme?: {
      get: () => Promise<{ mode: 'light' | 'dark' | 'auto' }>;
      onChanged: (callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void) => () => void;
    };
    setTranslucency?: (payload: { intensity?: number }) => void;
    setKeepAwake?: (on: boolean) => void;
    setActiveWork?: (payload: { count: number; titles: string[] }) => void;
    setTitleBarTheme?: (payload: { background: string; foreground: string }) => void;
    openWindow?: () => Promise<{ ok: boolean }>;
    onWindowStateChanged?: (
      callback: (state: {
        isFullscreen: boolean;
        isMinimized: boolean;
        isVisible: boolean;
        isMaximized: boolean;
      }) => void
    ) => () => void;
    onOpenFolderRequested?: (callback: () => void) => () => void;
    onOpenUpdatesRequested?: (callback: () => void) => () => void;
    onOpenSettingsRequested?: (callback: () => void) => () => void;
    onNewChatRequested?: (callback: () => void) => () => void;
    onToggleSidebarRequested?: (callback: () => void) => () => void;
    onCommandPaletteRequested?: (callback: () => void) => () => void;
    fetchLinkTitle?: (url: string) => Promise<string>;
  }
}

export {};
