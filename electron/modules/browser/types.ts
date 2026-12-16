export type PermissionLevel = 'safe' | 'cautious' | 'dangerous' | 'blocked';

export type BrowserAction =
  | 'navigate'
  | 'click'
  | 'type'
  | 'scroll'
  | 'screenshot'
  | 'getText'
  | 'getElement'
  | 'executeScript'
  | 'uploadFile'
  | 'downloadFile'
  | 'tabCreate'
  | 'tabClose'
  | 'tabSwitch'
  | 'tabReload';

export interface Viewport {
  id: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  deviceScaleFactor?: number;
  isMobile?: boolean;
  hasTouch?: boolean;
}

export interface Tab {
  id: string;
  title: string;
  url: string;
  isActive: boolean;
  isLoading?: boolean;
  faviconUrl?: string;
  createdAt: string;
  lastAccessedAt: string;
}

export interface ScreenshotOptions {
  url?: string;
  title?: string;
  viewport?: Viewport;
  clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  fullPage?: boolean;
  format?: 'png' | 'jpeg';
  quality?: number;
}

export interface ScreenshotResult {
  ok: boolean;
  url: string;
  title?: string;
  capturedAt: string;
  imageDataUrl?: string;
  imagePath?: string;
  source: 'desktop-window' | 'browser-mock' | 'renderer-preview' | 'unavailable';
  error?: string;
}

export interface PermissionRule {
  id: string;
  action: BrowserAction;
  pattern: string;
  level: PermissionLevel;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export type BrowserControlOwner = 'agent' | 'user';

export interface BrowserReadiness {
  playwrightAvailable: boolean;
  chromiumAvailable: boolean;
  cuaDriverHealthy: boolean;
  /** Tier used by the most recent connect, null when disconnected. */
  activeTier?: 'builtin' | 'system-cdp' | 'playwright-fallback' | null;
  /** Skipped tiers of the most recent connect, "<tier>: <reason>". */
  fallthroughReasons?: string[];
  /** Local Chrome/Edge/Arc CDP status; hint is set when no endpoint was found. */
  systemCdp?: { available: boolean; reason?: string; hint?: string };
  summary: string;
}

export interface BrowserControlResponse {
  ok: boolean;
  controlOwner?: BrowserControlOwner;
  error?: string;
}

export interface BrowserAgentActivity {
  id: string;
  tool: string;
  phase: 'running' | 'complete' | 'error' | 'control';
  timestamp: number;
  url?: string;
  controlOwner: BrowserControlOwner;
  scopeId?: string;
  error?: string;
}

export interface BrowserActionCursor {
  tabId: string;
  x: number;
  y: number;
  action: 'click' | 'type' | 'scroll' | 'navigate';
  label: string;
  url: string;
  active: boolean;
}

export interface BrowserRuntimeState {
  controlOwner: BrowserControlOwner;
  controlScopeId?: string;
  isVisible: boolean;
  activeTabId?: string;
  tabs: Tab[];
  viewport: Viewport;
  permissions: PermissionRule[];
  capabilities: {
    browser: BrowserRuntimeCapability[];
    tab: BrowserRuntimeCapability[];
  };
}

export type BrowserAssetType = 'document' | 'script' | 'style' | 'image' | 'font' | 'other';

export type BrowserCapabilityStatus = 'available' | 'mock' | 'unavailable';

export type BrowserCapabilitySource = 'desktop-shell' | 'browser-mock' | 'unavailable';

export interface BrowserRuntimeCapability {
  id: 'viewport' | 'visibility' | 'pageAssets';
  description: string;
  scope: 'browser' | 'tab';
  status: BrowserCapabilityStatus;
  source: BrowserCapabilitySource;
}

export interface BrowserAsset {
  type: BrowserAssetType;
  url: string;
  label?: string;
  size?: number;
  mimeType?: string;
}

export interface BrowserAssetList {
  ok: boolean;
  url: string;
  title?: string;
  source: 'browser-mock' | 'desktop-shell' | 'renderer-preview' | 'unavailable';
  message?: string;
  assets: BrowserAsset[];
  error?: string;
}

export interface BrowserCaptureRequest {
  scopeId?: string;
  purpose?: 'thumbnail';
  url: string;
  title?: string;
  viewport?: Viewport;
  clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface BrowserAssetRequest {
  scopeId?: string;
  url: string;
  title?: string;
}

export interface BrowserViewportRequest {
  id: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  url?: string;
}

export interface BrowserCapabilitiesResponse {
  ok: boolean;
  source: 'desktop-shell' | 'browser-mock' | 'unavailable';
  browser: BrowserRuntimeCapability[];
  tab: BrowserRuntimeCapability[];
  assets?: Array<{ type: string; url: string }>;
  error?: string;
}

export interface BrowserSetViewportResponse {
  ok: boolean;
  id: string;
  width: number;
  height: number;
  source: 'desktop-shell' | 'browser-mock' | 'unavailable';
}

export interface BrowserSetVisibilityResponse {
  ok: boolean;
  visible: boolean;
  source: 'desktop-shell' | 'browser-mock' | 'unavailable';
}
