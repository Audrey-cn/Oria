import {
  CDPClient,
  createCDPClient,
  type CDPClientConfig,
  type CDPConsoleMessage,
  type CDPPageInfo,
} from './CDPClient';
import {
  explainBuiltinTargetUnavailable,
  resolveFocusedBuiltinBrowserTarget,
  resolveFocusedBrowserOwner,
} from './builtin-target';
import { windowRegistryService } from '../window-registry';
import { TabManager } from './tab-manager';
import { loggerService } from '../logger';
import { startComputerUse, stopComputerUse, updateScreenshot } from '../computer-use/service';
import { checkBrowserReadiness } from './readiness';
import { sessionStore } from '../session-store/service';
import type { CookiesSetDetails } from 'electron';
import type {
  Tab,
  Viewport,
  ScreenshotOptions,
  ScreenshotResult,
  BrowserRuntimeState,
  BrowserReadiness,
  BrowserAgentActivity,
  BrowserActionCursor,
  BrowserControlResponse,
  PermissionRule,
  BrowserAction,
  PermissionLevel,
  BrowserAsset,
  BrowserAssetList,
  BrowserRuntimeCapability,
  BrowserCapabilitiesResponse,
  BrowserSetViewportResponse,
  BrowserSetVisibilityResponse,
} from './types';

const DEFAULT_VIEWPORT: Viewport = {
  id: 'desktop',
  width: 1280,
  height: 720,
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
};

const log = loggerService.createModuleLogger('browser');

export interface BrowserRuntimeConfiguration extends Pick<
  CDPClientConfig,
  'policy' | 'resolveBuiltinTarget'
> {
  emitActionCursor?: (event: BrowserActionCursor) => void;
}

interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: number;
  sameSite?: 'Strict' | 'Lax' | 'None';
  partitionKey?: unknown;
  partitionKeyOpaque?: boolean;
}

function cookieMatchesHost(domain: string, hostname: string): boolean {
  const normalized = domain.toLowerCase();
  return (
    normalized === hostname ||
    (normalized.startsWith('.') &&
      (hostname === normalized.slice(1) || hostname.endsWith(normalized)))
  );
}

function cookieKey(cookie: { name: string; domain: string; path: string }): string {
  return JSON.stringify([cookie.name, cookie.domain, cookie.path]);
}

function cookieUrl(cookie: { domain: string; path: string; secure?: boolean }): string {
  return `${cookie.secure ? 'https' : 'http'}://${cookie.domain.replace(/^\./, '')}${cookie.path}`;
}

export class BrowserRuntimeService {
  private static instance: BrowserRuntimeService | null = null;
  private cdpClient: CDPClient;
  private tabManager: TabManager;
  private state: BrowserRuntimeState;
  private isInitialized: boolean = false;
  private initPromise: Promise<void> | null = null;
  private closePromise: Promise<void> | null = null;
  private isShuttingDown = false;
  private lifecycle = new AbortController();
  private actionQueue: Promise<unknown> = Promise.resolve();
  private activeAction: Promise<unknown> | null = null;
  private handoffQueue: Promise<unknown> = Promise.resolve();
  private controlLease: { ownerId: number; scopeId: string } | null = null;
  private controlGate: Promise<void> | null = null;
  private releaseGate: (() => void) | null = null;
  private readonly activityListeners = new Set<(event: BrowserAgentActivity) => void>();
  private nextActivityId = 0;
  private readonly cursorListeners = new Set<(event: BrowserActionCursor) => void>();
  private cursorEmitter?: (event: BrowserActionCursor) => void;
  private activeActionOwner: Awaited<ReturnType<typeof resolveFocusedBrowserOwner>> = null;

  private constructor() {
    this.cdpClient = createCDPClient({
      resolveBuiltinTarget: resolveFocusedBuiltinBrowserTarget,
      explainBuiltinTarget: explainBuiltinTargetUnavailable,
      getAllowPlaywrightAutoDownload: () => {
        const value = sessionStore.getSettings()?.allowPlaywrightAutoDownload;
        return typeof value === 'boolean' ? value : undefined;
      },
    });
    this.tabManager = new TabManager();
    this.state = {
      controlOwner: 'agent',
      isVisible: true,
      tabs: [],
      viewport: DEFAULT_VIEWPORT,
      permissions: [],
      capabilities: {
        browser: [],
        tab: [],
      },
    };
    this.initializeCapabilities();
  }

  static getInstance(): BrowserRuntimeService {
    if (!BrowserRuntimeService.instance) {
      BrowserRuntimeService.instance = new BrowserRuntimeService();
    }
    return BrowserRuntimeService.instance;
  }

  getPlaywrightAutoDownload(): boolean {
    return this.cdpClient.getPolicy().allowPlaywrightAutoDownload;
  }

  setPlaywrightAutoDownload(allowPlaywrightAutoDownload: boolean): boolean {
    sessionStore.saveSettings({ allowPlaywrightAutoDownload });
    return this.getPlaywrightAutoDownload();
  }

  configure(configuration: BrowserRuntimeConfiguration): void {
    const { emitActionCursor, ...clientConfiguration } = configuration;
    this.cdpClient.configure(clientConfiguration);
    this.cursorEmitter = emitActionCursor;
  }

  subscribeActionCursor(listener: (event: BrowserActionCursor) => void): () => void {
    this.cursorListeners.add(listener);
    return () => {
      this.cursorListeners.delete(listener);
    };
  }

  /** Lifecycle events go directly to the owning view's renderer, never arbitrary windows. */
  async runCursorAction<T>(
    action: BrowserActionCursor['action'],
    label: string,
    operation: () => Promise<T>,
    details: { selector?: string; x?: number; y?: number; url?: string } = {}
  ): Promise<T> {
    const explicitEmitter = this.cursorEmitter;
    // Capture before initialization: launching a chosen external browser may move
    // focus away from the app, but its final event still belongs to this renderer.
    const initialOwner =
      this.activeActionOwner ?? (!explicitEmitter ? await resolveFocusedBrowserOwner() : null);
    await this.ensureReadyOrThrow();
    const target = this.cdpClient.getBuiltinTarget?.();
    const owner = target?.owner ?? initialOwner;
    const page = this.cdpClient.getPage();
    const tabId = target?.tabId ?? this.getActiveTab()?.id ?? '';
    let x = details.x ?? this.state.viewport.width / 2;
    let y = details.y ?? this.state.viewport.height / 2;
    if (details.x === undefined && details.y === undefined && page?.evaluate) {
      try {
        const center = (await page.evaluate('({ x: innerWidth / 2, y: innerHeight / 2 })')) as {
          x: number;
          y: number;
        };
        if (Number.isFinite(center?.x) && Number.isFinite(center?.y)) {
          x = center.x;
          y = center.y;
        }
      } catch {
        /* Keep the configured viewport center if geometry is unavailable. */
      }
    }
    if (details.selector && page?.locator) {
      try {
        const box = await page.locator(details.selector).first().boundingBox({ timeout: 1000 });
        if (box) {
          x = box.x + box.width / 2;
          y = box.y + box.height / 2;
        }
      } catch {
        /* The operation reports invalid or missing locators through its normal result. */
      }
    }
    const readUrl = () => {
      try {
        return page?.url() || this.getActiveTab()?.url || '';
      } catch {
        return this.getActiveTab()?.url || '';
      }
    };
    const event = {
      tabId,
      x,
      y,
      action,
      label,
      url: details.url ?? readUrl(),
      active: true,
    };
    const emit = (payload: BrowserActionCursor) => {
      try {
        if (owner && !owner.isDestroyed()) {
          // `payload.url` is the automation page's location — the shared
          // session's active tab on the external tiers, the same data class
          // `browser:agent-activity` gates. Non-main owners keep the cursor
          // geometry their overlay draws; `''` is `readUrl()`'s own "no URL".
          const sharedSession = windowRegistryService.getByWebContentsId(owner.id)?.type === 'main';
          owner.send('browser:action-cursor', sharedSession ? payload : { ...payload, url: '' });
        } else if (!target?.owner) explicitEmitter?.(payload);
      } catch (error) {
        log.warn('Browser cursor delivery failed', { error });
      }
      for (const listener of this.cursorListeners) {
        try {
          listener(payload);
        } catch (error) {
          log.warn('Browser cursor listener failed', { error });
        }
      }
    };
    emit(event);
    try {
      return await operation();
    } finally {
      emit({ ...event, url: readUrl() || event.url, active: false });
    }
  }

  static resetInstance(): void {
    if (BrowserRuntimeService.instance) {
      BrowserRuntimeService.instance.close();
      BrowserRuntimeService.instance = null;
    }
  }

  private initializeCapabilities(): void {
    const browserCaps: BrowserRuntimeCapability[] = [
      {
        id: 'viewport',
        description: 'Control viewport size and device settings',
        scope: 'browser',
        status: 'available',
        source: 'desktop-shell',
      },
      {
        id: 'visibility',
        description: 'Control browser visibility',
        scope: 'browser',
        status: 'available',
        source: 'desktop-shell',
      },
      {
        id: 'pageAssets',
        description: 'Access page resources and assets',
        scope: 'browser',
        status: 'available',
        source: 'desktop-shell',
      },
    ];

    const tabCaps: BrowserRuntimeCapability[] = [
      {
        id: 'viewport',
        description: 'Tab-level viewport control',
        scope: 'tab',
        status: 'available',
        source: 'desktop-shell',
      },
    ];

    this.state.capabilities = {
      browser: browserCaps,
      tab: tabCaps,
    };
  }

  async initialize(): Promise<void> {
    if (this.isShuttingDown) throw new Error('Browser runtime is shut down.');
    if (this.closePromise) await this.closePromise;
    if (this.isShuttingDown) throw new Error('Browser runtime is shut down.');
    if (this.lifecycle.signal.aborted) this.lifecycle = new AbortController();
    if (this.isInitialized) {
      console.warn('[BrowserRuntimeService] Already initialized');
      return;
    }
    // Single-flight: if several callers race to initialize (e.g. startup, an agent
    // browser tool, and the preview opening at once), they must share ONE launch.
    // Otherwise each awaits its own cdpClient.connect() and spawns a Chromium.
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async doInitialize(): Promise<void> {
    console.info('[BrowserRuntimeService] Initializing...');

    try {
      await this.cdpClient.connect();
      this.tabManager.createTab('about:blank', 'Home');
      this.isInitialized = true;
      this.updateStateFromManagers();
      console.info('[BrowserRuntimeService] Initialized successfully');
    } catch (error) {
      console.warn(
        '[BrowserRuntimeService] Initialization skipped (non-fatal):',
        error instanceof Error ? error.message : error
      );
    }
  }

  /** Terminal app cleanup; unlike close(), no later agent action may reopen it. */
  async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    await this.close();
  }

  async abortActiveAgentAction(): Promise<void> {
    if (this.activeAction) await this.close();
  }

  async close(): Promise<void> {
    this.lifecycle.abort();
    this.releaseControl();
    stopComputerUse();
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.doClose();
    try {
      await this.closePromise;
    } finally {
      this.closePromise = null;
    }
  }

  private async doClose(): Promise<void> {
    const initializing = this.initPromise;
    if (initializing) {
      // A browser may have been requested just before quit. Reuse its launch
      // promise so close cannot race initialization and leak the child process.
      await initializing.catch(() => undefined);
    }
    if (!this.isInitialized) {
      return;
    }

    console.info('[BrowserRuntimeService] Closing...');

    try {
      await this.cdpClient.disconnect().catch((error) => {
        log.warn('CDP disconnect during close failed', { error: error?.message });
      });
      this.tabManager.closeAllTabs();
      this.isInitialized = false;
      this.updateStateFromManagers();
    } catch (error) {
      console.warn(
        '[BrowserRuntimeService] Close warning (expected during shutdown):',
        (error as Error).message
      );
    }
  }

  isReady(): boolean {
    return (
      !this.closePromise &&
      !this.lifecycle.signal.aborted &&
      this.isInitialized &&
      this.cdpClient.isConnected()
    );
  }

  getState(): Readonly<BrowserRuntimeState> {
    return this.state;
  }

  createTab(url: string = 'about:blank', title: string = 'New Tab'): Tab {
    const tab = this.tabManager.createTab(url, title);
    this.updateStateFromManagers();
    return tab;
  }

  closeTab(tabId: string): boolean {
    const result = this.tabManager.closeTab(tabId);
    this.updateStateFromManagers();
    return result;
  }

  activateTab(tabId: string): boolean {
    const result = this.tabManager.activateTab(tabId);
    this.updateStateFromManagers();
    return result;
  }

  getTab(tabId: string): Tab | null {
    return this.tabManager.getTab(tabId);
  }

  getActiveTab(): Tab | null {
    return this.tabManager.getActiveTab();
  }

  getAllTabs(): Tab[] {
    return this.tabManager.getAllTabs();
  }

  updateTab(
    tabId: string,
    updates: Partial<{ title: string; url: string; isLoading: boolean; faviconUrl: string }>
  ): Tab | null {
    const tab = this.tabManager.updateTab(tabId, updates);
    if (tab) {
      this.updateStateFromManagers();
    }
    return tab;
  }

  async setViewport(viewport: Viewport): Promise<BrowserSetViewportResponse> {
    if (
      !Number.isInteger(viewport.width) ||
      !Number.isInteger(viewport.height) ||
      viewport.width < 1 ||
      viewport.height < 1 ||
      viewport.width > 16_384 ||
      viewport.height > 16_384
    ) {
      throw new Error('Viewport dimensions must be positive integers no greater than 16384.');
    }
    const page = this.cdpClient.getPage();
    if (page) await page.setViewportSize({ width: viewport.width, height: viewport.height });
    this.state.viewport = viewport;
    console.info('[BrowserRuntimeService] Viewport set:', viewport);
    return {
      ok: true,
      id: viewport.id,
      width: viewport.width,
      height: viewport.height,
      source: 'desktop-shell',
    };
  }

  setVisibility(visible: boolean): BrowserSetVisibilityResponse {
    this.cdpClient.getBuiltinTarget?.()?.setVisible?.(visible);
    this.state.isVisible = visible;
    console.info('[BrowserRuntimeService] Visibility set:', visible);
    return {
      ok: true,
      visible,
      source: 'desktop-shell',
    };
  }

  async navigate(
    url: string,
    waitUntil: 'load' | 'domcontentloaded' | 'networkidle' = 'load'
  ): Promise<void> {
    await this.ensureReadyOrThrow();

    const activeTab = this.tabManager.getActiveTab();
    if (activeTab) {
      this.tabManager.updateTab(activeTab.id, { url, isLoading: true });
      this.updateStateFromManagers();
    }

    try {
      await this.cdpClient.navigate(url, waitUntil);
    } finally {
      if (activeTab) {
        this.tabManager.updateTab(activeTab.id, { isLoading: false, title: url });
        this.updateStateFromManagers();
      }
    }
  }

  async takeScreenshot(options?: ScreenshotOptions): Promise<ScreenshotResult> {
    await this.ensureReadyOrThrow();

    const activeTab = this.tabManager.getActiveTab();
    const url = activeTab?.url || 'about:blank';
    const title = activeTab?.title || 'Untitled';

    try {
      const screenshotBuffer = await this.cdpClient.screenshot({
        fullPage: options?.fullPage,
        clip: options?.clip,
        quality: options?.quality,
        type: options?.format,
      });

      const imageDataUrl = `data:image/${options?.format || 'png'};base64,${screenshotBuffer.toString('base64')}`;

      return {
        ok: true,
        url,
        title,
        capturedAt: new Date().toISOString(),
        imageDataUrl,
        source: 'desktop-window',
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      console.error('[BrowserRuntimeService] Screenshot failed:', msg);
      // Auto-reconnect on page closed errors
      if (msg.includes('closed') || msg.includes('Target page')) {
        try {
          await this.cdpClient.connect();
          const screenshotBuffer = await this.cdpClient.screenshot({
            fullPage: options?.fullPage,
            clip: options?.clip,
            quality: options?.quality,
            type: options?.format,
          });
          const imageDataUrl = `data:image/${options?.format || 'png'};base64,${screenshotBuffer.toString('base64')}`;
          return {
            ok: true,
            url,
            title,
            capturedAt: new Date().toISOString(),
            imageDataUrl,
            source: 'desktop-window',
          };
        } catch {
          // reconnect also failed
        }
      }
      return {
        ok: false,
        url,
        title,
        capturedAt: new Date().toISOString(),
        source: 'unavailable',
        error: msg,
      };
    }
  }

  async click(selector: string, timeoutMs?: number): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.click(selector, { timeoutMs });
  }

  async fill(selector: string, value: string, timeoutMs?: number): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.fill(selector, value, { timeoutMs });
  }

  async typeText(
    selector: string,
    text: string,
    delay?: number,
    timeoutMs?: number
  ): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.type(selector, text, { delay, timeoutMs });
  }

  async hover(selector: string, timeoutMs?: number): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.hover(selector, { timeoutMs });
  }

  async scroll(direction: 'down' | 'up', amount?: number): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.scroll(direction, amount);
  }

  async pressKey(key: string): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.pressKey(key);
  }

  async selectOption(selector: string, value: string, timeoutMs?: number): Promise<void> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.selectOption(selector, value, { timeoutMs });
  }

  async getDomSnapshot(): Promise<ReturnType<typeof this.cdpClient.domSnapshot>> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.domSnapshot();
  }

  async evaluate(script: string): Promise<unknown> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.evaluate(script);
  }

  async getPageAssets(): Promise<BrowserAssetList> {
    await this.ensureReadyOrThrow();

    const activeTab = this.tabManager.getActiveTab();
    const url = activeTab?.url || 'about:blank';
    const title = activeTab?.title || 'Untitled';

    const page = this.cdpClient.getPage();
    if (!page) {
      return {
        ok: false,
        url,
        title,
        source: 'unavailable',
        assets: [],
        error: 'Page not available',
      };
    }

    try {
      const assets: BrowserAsset[] = [];

      const scripts = await page.$$eval('script', (elements) =>
        elements.map((el) => ({
          src: el.getAttribute('src'),
          type: el.getAttribute('type'),
        }))
      );

      scripts.forEach((script) => {
        if (script.src) {
          assets.push({
            type: 'script',
            url: script.src,
            mimeType: script.type || 'application/javascript',
          });
        }
      });

      const styles = await page.$$eval('link[rel="stylesheet"]', (elements) =>
        elements.map((el) => el.getAttribute('href'))
      );

      styles.forEach((styleUrl) => {
        if (styleUrl) {
          assets.push({
            type: 'style',
            url: styleUrl,
            mimeType: 'text/css',
          });
        }
      });

      const images = await page.$$eval('img', (elements) =>
        elements.map((el) => ({
          src: el.getAttribute('src'),
          alt: el.getAttribute('alt'),
        }))
      );

      images.forEach((img) => {
        if (img.src) {
          assets.push({
            type: 'image',
            url: img.src,
            label: img.alt || undefined,
          });
        }
      });

      return {
        ok: true,
        url,
        title,
        source: 'desktop-shell',
        assets,
      };
    } catch (error) {
      console.error('[BrowserRuntimeService] Failed to get page assets:', error);
      return {
        ok: false,
        url,
        title,
        source: 'unavailable',
        assets: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  getCapabilities(): BrowserCapabilitiesResponse {
    return {
      ok: true,
      source: 'desktop-shell',
      browser: this.state.capabilities.browser,
      tab: this.state.capabilities.tab,
    };
  }

  addPermissionRule(rule: Omit<PermissionRule, 'id' | 'createdAt' | 'updatedAt'>): PermissionRule {
    const now = new Date().toISOString();
    const newRule: PermissionRule = {
      ...rule,
      id: `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: now,
      updatedAt: now,
    };
    this.state.permissions.push(newRule);
    console.info('[BrowserRuntimeService] Added permission rule:', newRule);
    return newRule;
  }

  removePermissionRule(ruleId: string): boolean {
    const index = this.state.permissions.findIndex((rule) => rule.id === ruleId);
    if (index !== -1) {
      this.state.permissions.splice(index, 1);
      console.info('[BrowserRuntimeService] Removed permission rule:', ruleId);
      return true;
    }
    return false;
  }

  checkPermission(action: BrowserAction, url: string): PermissionLevel {
    const matchingRule = this.state.permissions.find((rule) => {
      const pattern = new RegExp(rule.pattern.replace(/\*/g, '.*'));
      return rule.action === action && pattern.test(url);
    });

    return matchingRule?.level || 'safe';
  }

  getConsoleLogs(): CDPConsoleMessage[] {
    return this.cdpClient.getConsoleLogs();
  }

  clearConsoleLogs(): void {
    this.cdpClient.clearConsoleLogs();
  }

  async getPageInfo(): Promise<CDPPageInfo> {
    await this.ensureReadyOrThrow();
    return this.cdpClient.pageInfo();
  }

  /**
   * Lazily launch the CDP browser on first use and report whether it's ready.
   * initialize() is idempotent + single-flight, so racing callers share one launch.
   * Agent browser / computer-use tools call this and surface a friendly "not
   * available" message when it returns false (e.g. Playwright Chromium missing).
   */
  async ensureReady(): Promise<boolean> {
    if (this.isReady()) return true;
    await this.initialize();
    return this.isReady();
  }

  private async ensureReadyOrThrow(): Promise<void> {
    if (this.lifecycle.signal.aborted) throw new Error('Browser runtime is closed.');
    if (!(await this.ensureReady())) {
      throw new Error('BrowserRuntimeService is not ready (browser failed to launch).');
    }
  }

  private updateStateFromManagers(): void {
    this.state.tabs = this.tabManager.getAllTabs();
    this.state.activeTabId = this.tabManager.getActiveTab()?.id;
  }

  checkReadiness(): Promise<BrowserReadiness> {
    return checkBrowserReadiness(this.cdpClient.getRouting?.());
  }

  subscribeAgentActivity(listener: (event: BrowserAgentActivity) => void): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  private emitActivity(
    id: string,
    tool: string,
    phase: BrowserAgentActivity['phase'],
    error?: string
  ): void {
    const event: BrowserAgentActivity = {
      id,
      tool,
      phase,
      timestamp: Date.now(),
      url: this.cdpClient.getPage()?.url() || this.getActiveTab()?.url,
      controlOwner: this.state.controlOwner,
      ...(this.controlLease ? { scopeId: this.controlLease.scopeId } : {}),
      ...(error ? { error } : {}),
    };
    for (const listener of this.activityListeners) {
      try {
        listener(event);
      } catch (error) {
        log.warn('Browser activity listener failed', { error });
      }
    }
  }

  /** All agent tool entry points, including raw CUA page calls, share this queue. */
  runAgentAction<T>(tool: string, action: () => Promise<T>): Promise<T> {
    if (this.isShuttingDown) return Promise.reject(new Error('Browser runtime is shut down.'));
    const closing = this.closePromise;
    // A close ends one reusable browser session. Only newly submitted work gets
    // a fresh signal; already queued work retains its captured aborted signal.
    if (this.lifecycle.signal.aborted) this.lifecycle = new AbortController();
    const signal = this.lifecycle.signal;
    const task = this.actionQueue
      .catch(() => undefined)
      .then(async () => {
        if (closing) await this.untilClosed(closing, signal);
        while (this.controlGate) await this.untilClosed(this.controlGate, signal);
        if (signal.aborted) throw new Error('Browser runtime is closed.');
        this.activeActionOwner = await resolveFocusedBrowserOwner();
        if (signal.aborted) {
          this.activeActionOwner = null;
          throw new Error('Browser runtime is closed.');
        }
        const id = `browser-action-${++this.nextActivityId}`;
        const active = (async () => {
          startComputerUse(tool);
          this.emitActivity(id, tool, 'running');
          try {
            const result = await this.untilClosed(
              Promise.resolve().then(() => {
                if (signal.aborted) throw new Error('Browser runtime is closed.');
                return action();
              }),
              signal
            );
            const output = result as {
              imageDataUrl?: string;
              images?: Array<{ image?: string }>;
              ok?: boolean;
              error?: string;
            } | null;
            const screenshot =
              output && typeof output === 'object'
                ? output.imageDataUrl || output.images?.find((image) => image.image)?.image
                : undefined;
            if (screenshot) updateScreenshot(screenshot);
            const error =
              typeof result === 'string' &&
              /^Failed\b|\bfailed[:.]|\berror:|\bnot available\b|\bnot ready\b|\bblocked:/i.test(
                result
              )
                ? result
                : output && typeof output === 'object' && output.ok === false
                  ? output.error || 'Browser action failed.'
                  : undefined;
            this.emitActivity(id, tool, error ? 'error' : 'complete', error);
            return result;
          } catch (error) {
            this.emitActivity(
              id,
              tool,
              'error',
              error instanceof Error ? error.message : String(error)
            );
            throw error;
          } finally {
            stopComputerUse();
          }
        })();
        this.activeAction = active;
        try {
          return await active;
        } finally {
          if (this.activeAction === active) this.activeAction = null;
          this.activeActionOwner = null;
        }
      });
    this.actionQueue = task.catch(() => undefined);
    return task;
  }

  private untilClosed<T>(promise: Promise<T>, signal = this.lifecycle.signal): Promise<T> {
    if (signal.aborted) return Promise.reject(new Error('Browser runtime is closed.'));
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(new Error('Browser runtime is closed.'));
      signal.addEventListener('abort', abort, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  private serializeHandoff<T>(action: () => Promise<T>): Promise<T> {
    const signal = this.lifecycle.signal;
    const transition = this.handoffQueue
      .catch(() => undefined)
      .then(() => {
        if (signal.aborted) throw new Error('Browser runtime is closed.');
        return this.untilClosed(action(), signal);
      });
    this.handoffQueue = transition.catch(() => undefined);
    return transition;
  }

  private async syncHandoffCookies(
    ownerId: number,
    scopeId: string,
    url: string,
    toNative: boolean,
    isCurrent: () => boolean
  ): Promise<void> {
    try {
      const target = new URL(url);
      if (!['http:', 'https:'].includes(target.protocol)) return;
      const context = this.cdpClient.getContext();
      if (!context || !isCurrent()) return;
      const [{ session, webContents }, { BROWSER_PREVIEW_PARTITION, browserViewService }] =
        await Promise.all([import('electron'), import('../browser-view/service')]);
      const nativeSession = session.fromPartition(BROWSER_PREVIEW_PARTITION);
      const native = nativeSession.cookies;
      const owner = webContents.fromId(ownerId);
      if (!owner || !isCurrent()) return;
      const preview = browserViewService.getHandoffWebContents(owner, scopeId);
      if (!preview || preview.session !== nativeSession) return;
      const readNative = async (): Promise<CdpCookie[]> => {
        const debuggerApi = preview.debugger;
        let attachedHere = false;
        try {
          if (!debuggerApi.isAttached()) {
            debuggerApi.attach('1.3');
            attachedHere = true;
          }
          // Electron cookies.get() drops CHIPS partition keys. Read through a
          // target in the preview session so partitions cannot be promoted
          // into unpartitioned authentication cookies on hand-back.
          const result: { cookies: CdpCookie[] } =
            await debuggerApi.sendCommand('Storage.getCookies');
          return result.cookies;
        } finally {
          if (attachedHere && !preview.isDestroyed() && debuggerApi.isAttached())
            debuggerApi.detach();
        }
      };
      const [agentResult, nativeCookies] = await Promise.all([
        // Playwright's public cookies() drops opaque partition metadata too.
        // Network is scoped to CDPClient's current page/context.
        this.cdpClient.sendCDPCommand('Network.getAllCookies') as Promise<{ cookies: CdpCookie[] }>,
        readNative(),
      ]);
      if (!isCurrent()) return;
      // Read the whole jar so paths other than the current URL's path survive
      // handoff, but never copy/delete cookies outside the active host's domain.
      const scopedCookies = (cookies: CdpCookie[]) =>
        cookies.flatMap((cookie) => {
          if (cookie.partitionKey || cookie.partitionKeyOpaque) return [];
          const domain = cookie.domain;
          if (!cookieMatchesHost(domain, target.hostname)) return [];
          return [
            {
              name: cookie.name,
              value: cookie.value,
              domain,
              path: cookie.path || '/',
              secure: Boolean(cookie.secure),
              httpOnly: Boolean(cookie.httpOnly),
              ...(cookie.expires >= 0 ? { expires: cookie.expires } : {}),
              ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
            },
          ];
        });
      const agent = scopedCookies(agentResult.cookies);
      const user = scopedCookies(nativeCookies);
      const source = toNative ? agent : user;
      const destination = toNative ? user : agent;
      const replacements = new Map(source.map((cookie) => [cookieKey(cookie), cookie]));
      const nativeDetails = (cookie: (typeof source)[number]): CookiesSetDetails => ({
        url: cookieUrl(cookie),
        name: cookie.name,
        value: cookie.value,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        ...(cookie.domain.startsWith('.') ? { domain: cookie.domain } : {}),
        ...(cookie.expires !== undefined && cookie.expires >= 0
          ? { expirationDate: cookie.expires }
          : {}),
        ...(cookie.sameSite
          ? {
              sameSite: ({ Strict: 'strict', Lax: 'lax', None: 'no_restriction' } as const)[
                cookie.sameSite
              ],
            }
          : {}),
      });
      const bestEffort = async (action: () => Promise<unknown>) => {
        if (!isCurrent()) return;
        try {
          await action();
        } catch {
          log.warn('Cookie transfer skipped an unavailable cookie operation');
        }
      };
      // Mirror deletions as well as changes so logout is not undone on return.
      for (const cookie of destination) {
        const replacement = replacements.get(cookieKey(cookie));
        // Electron's setter cannot downgrade an existing protected cookie.
        // Expire that identity with its original access flags before replacing.
        const losesProtection =
          toNative &&
          replacement &&
          ((cookie.httpOnly && !replacement.httpOnly) || (cookie.secure && !replacement.secure));
        if (replacement && !losesProtection) continue;
        await bestEffort(() =>
          toNative
            ? // Expire this exact domain/path identity. remove(url, name) could
              // also delete a parent host-only cookie or a different path.
              native.set({ ...nativeDetails(cookie), value: '', expirationDate: 0 })
            : // Playwright clearCookies(filters) clears/rebuilds the entire jar,
              // losing opaque partition metadata even for unrelated domains.
              this.cdpClient
                .sendCDPCommand('Network.setCookie', {
                  ...cookie,
                  value: '',
                  expires: 0,
                })
                .then((result) => {
                  if ((result as { success?: boolean })?.success === false)
                    throw new Error('Unable to expire browser cookie.');
                })
        );
      }
      for (const cookie of source) {
        if (toNative) {
          await bestEffort(() => native.set(nativeDetails(cookie)));
        } else {
          await bestEffort(() => context.addCookies([cookie]));
        }
      }
    } catch {
      // Missing/closed cookie APIs must never prevent the URL/control handoff.
      log.warn('Cookie transfer unavailable during browser handoff');
    }
  }

  takeOver(
    ownerId: number,
    scopeId: string,
    syncNativeUrl: (url: string) => Promise<void>
  ): Promise<BrowserControlResponse> {
    return this.serializeHandoff(async () => {
      if (this.controlLease) {
        this.requireControlLease(ownerId, scopeId);
        return { ok: true, controlOwner: 'user' };
      }
      const lease = { ownerId, scopeId };
      this.controlLease = lease;
      this.state.controlOwner = 'user';
      this.state.controlScopeId = scopeId;
      this.controlGate = new Promise((resolve) => {
        this.releaseGate = resolve;
      });
      try {
        if (this.activeAction) await this.untilClosed(this.activeAction.catch(() => undefined));
        if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
        const url = await this.cdpClient.currentUrl();
        if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
        if (url)
          await this.untilClosed(
            this.syncHandoffCookies(
              ownerId,
              scopeId,
              url,
              true,
              () => this.controlLease === lease && !this.lifecycle.signal.aborted
            )
          );
        if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
        if (url) await this.untilClosed(syncNativeUrl(url));
        if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
        this.emitActivity(`browser-control-${++this.nextActivityId}`, 'take-over', 'control');
        return { ok: true, controlOwner: 'user' };
      } catch (error) {
        if (this.controlLease === lease) {
          this.releaseControl();
          this.emitActivity(
            `browser-control-${++this.nextActivityId}`,
            'take-over',
            'control',
            error instanceof Error ? error.message : String(error)
          );
        }
        throw error;
      }
    });
  }

  handBack(
    ownerId: number,
    scopeId: string,
    readNativeUrl: () => Promise<string>
  ): Promise<BrowserControlResponse> {
    return this.serializeHandoff(async () => {
      this.requireControlLease(ownerId, scopeId);
      const lease = this.controlLease;
      const url = await this.untilClosed(readNativeUrl());
      if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
      if (url)
        await this.untilClosed(
          this.syncHandoffCookies(
            ownerId,
            scopeId,
            url,
            false,
            () => this.controlLease === lease && !this.lifecycle.signal.aborted
          )
        );
      if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
      if (url) await this.untilClosed(this.navigate(url));
      if (this.controlLease !== lease) throw new Error('Browser control owner was closed.');
      this.releaseControl();
      this.emitActivity(`browser-control-${++this.nextActivityId}`, 'hand-back', 'control');
      return { ok: true, controlOwner: 'agent' };
    });
  }

  private requireControlLease(ownerId: number, scopeId: string): void {
    if (
      !this.controlLease ||
      this.controlLease.ownerId !== ownerId ||
      this.controlLease.scopeId !== scopeId
    ) {
      throw new Error('Browser control belongs to another owner or scope.');
    }
  }

  releaseControlForScope(ownerId: number, scopeId: string): void {
    if (this.controlLease?.ownerId === ownerId && this.controlLease.scopeId === scopeId) {
      this.releaseControlForOwner(ownerId);
    }
  }

  releaseControlForOwner(ownerId: number): void {
    if (this.controlLease?.ownerId !== ownerId) return;
    this.releaseControl();
    this.emitActivity(`browser-control-${++this.nextActivityId}`, 'owner-closed', 'control');
  }

  private releaseControl(): void {
    this.controlLease = null;
    this.state.controlOwner = 'agent';
    delete this.state.controlScopeId;
    const release = this.releaseGate;
    this.controlGate = null;
    this.releaseGate = null;
    release?.();
  }

  getCDPClient(): CDPClient {
    return this.cdpClient;
  }

  getTabManager(): TabManager {
    return this.tabManager;
  }
}

export const browserRuntimeService = BrowserRuntimeService.getInstance();
