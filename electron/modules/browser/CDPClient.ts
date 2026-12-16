import { isConnectorWebsite } from '../../shared/connector-websites';
import { hasOriaEnvFlag, readOriaEnv } from '../../shared/oria-env';
import type { Browser, BrowserContext, Page, CDPSession } from 'playwright';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { arch, homedir, platform } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { loggerService } from '../logger';
import {
  createBuiltinPage,
  requireGeneralBrowserPage,
  type BuiltinBrowserTarget,
} from './builtin-page';
import {
  diagnoseSystemCdp,
  type SystemCdpDiscovery,
  resolveBrowserPolicy,
  type BrowserPolicy,
  type BrowserPolicyTier,
} from './policy';

export type { BuiltinBrowserTarget } from './builtin-page';
export type { BrowserPolicy, BrowserPolicyTier } from './policy';

const log = loggerService.createModuleLogger('cdp-client');

export interface CDPEvent {
  method: string;
  params?: Record<string, unknown>;
}

export interface CDPConsoleMessage {
  type: 'log' | 'warn' | 'error' | 'info' | 'debug';
  text: string;
  timestamp: number;
  stack?: string;
}

export interface CDPPageInfo {
  url: string;
  title: string;
  documentSize: { width: number; height: number };
  resourceCount: number;
}

export interface CDPClientConfig {
  policy?: Partial<BrowserPolicy>;
  getAllowPlaywrightAutoDownload?: () => boolean | undefined;
  resolveBuiltinTarget?: () => Promise<BuiltinBrowserTarget | null>;
  /** Optional: explains why resolveBuiltinTarget returned null (for routing telemetry). */
  explainBuiltinTarget?: () => Promise<string>;
  headless?: boolean;
  slowMo?: number;
  viewport?: {
    width: number;
    height: number;
  };
}

function isChromiumCandidate(executable: string): boolean {
  if (!existsSync(executable)) return false;
  if (platform() !== 'darwin') return true;

  // The macOS launcher can survive a partial install without the library it loads.
  // Only apply the bundle layout check to known Playwright apps, not custom wrappers.
  const name = basename(executable);
  if (name !== 'Google Chrome for Testing' && name !== 'Chromium') return true;
  if (!executable.endsWith(join(`${name}.app`, 'Contents', 'MacOS', name))) return true;

  const library = `${name} Framework`;
  const framework = join(dirname(dirname(executable)), 'Frameworks', `${library}.framework`);
  const hasLibrary = (dir: string) => {
    const file = statSync(join(dir, library), { throwIfNoEntry: false });
    return file?.isFile() && file.size > 0;
  };
  try {
    if (hasLibrary(framework)) return true;
    const versions = join(framework, 'Versions');
    return readdirSync(versions).some((version) => hasLibrary(join(versions, version)));
  } catch {
    // An inaccessible or incomplete bundle must not hide another installed revision.
    return false;
  }
}

function chromiumExecutableCandidates(defaultPath: string): string[] {
  const explicit = readOriaEnv('PLAYWRIGHT_EXECUTABLE_PATH');
  const candidates = explicit ? [explicit] : [];
  if (defaultPath) candidates.push(defaultPath);

  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cacheRoot =
    browsersPath && browsersPath !== '0'
      ? browsersPath
      : platform() === 'darwin'
        ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
        : platform() === 'win32'
          ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
          : join(homedir(), '.cache', 'ms-playwright');

  try {
    const revisions = readdirSync(cacheRoot)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse();
    for (const revision of revisions) {
      const root = join(cacheRoot, revision);
      if (platform() === 'darwin') {
        candidates.push(
          join(
            root,
            arch() === 'arm64' ? 'chrome-mac-arm64' : 'chrome-mac-x64',
            'Google Chrome for Testing.app',
            'Contents',
            'MacOS',
            'Google Chrome for Testing'
          )
        );
      } else if (platform() === 'win32') {
        candidates.push(join(root, 'chrome-win', 'chrome.exe'));
      } else {
        candidates.push(join(root, 'chrome-linux', 'chrome'));
      }
    }
  } catch {
    // A missing or unreadable Playwright cache is handled by the normal launch error.
  }

  return [...new Set(candidates)].filter(isChromiumCandidate);
}

/** Checks installed runtime files only; capability inspection never launches Chromium. */
export async function probePlaywrightAvailability(): Promise<{
  playwrightAvailable: boolean;
  chromiumAvailable: boolean;
}> {
  try {
    const { chromium } = await import('playwright');
    return {
      playwrightAvailable: true,
      chromiumAvailable: chromiumExecutableCandidates(chromium.executablePath()).length > 0,
    };
  } catch {
    return { playwrightAvailable: false, chromiumAvailable: false };
  }
}

export interface BrowserRoutingInfo {
  tier: BrowserPolicyTier | null;
  /** One entry per tier that was skipped, formatted "<tier>: <reason>". */
  fallthroughReasons: string[];
  systemCdp?: SystemCdpDiscovery;
}

export class CDPClient {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cdpSession: CDPSession | null = null;
  private eventListeners: Map<string, Set<(params?: Record<string, unknown>) => void>> = new Map();
  private consoleLogs: CDPConsoleMessage[] = [];
  private config: CDPClientConfig;
  private builtinTarget: BuiltinBrowserTarget | null = null;
  private detachBuiltinListener: (() => void) | null = null;
  private attachedBuiltinDebugger = false;
  private activeTier: BrowserPolicyTier | null = null;
  private ownsContext = false;
  private routing: BrowserRoutingInfo = { tier: null, fallthroughReasons: [] };

  constructor(config: CDPClientConfig = {}) {
    this.config = {
      headless: hasOriaEnvFlag('E2E'),
      slowMo: 0,
      viewport: { width: 1280, height: 720 },
      ...config,
    };
  }

  configure(config: Pick<CDPClientConfig, 'policy' | 'resolveBuiltinTarget'>): void {
    if (this.isConnected())
      throw new Error('Close the browser before changing its runtime policy.');
    this.config = { ...this.config, ...config };
  }

  getPolicy(): BrowserPolicy {
    return resolveBrowserPolicy({
      ...this.config.policy,
      allowPlaywrightAutoDownload:
        this.config.getAllowPlaywrightAutoDownload?.() ??
        this.config.policy?.allowPlaywrightAutoDownload,
    });
  }
  getRouting(): BrowserRoutingInfo {
    return { ...this.routing, fallthroughReasons: [...this.routing.fallthroughReasons] };
  }
  private noteFallthrough(tier: BrowserPolicyTier, reason: string): void {
    this.routing.fallthroughReasons.push(`${tier}: ${reason}`);
    log.info('Browser tier fell through', { tier, reason });
  }
  getActiveTier(): BrowserPolicyTier | null {
    return this.activeTier;
  }
  getBuiltinTarget(): BuiltinBrowserTarget | null {
    return this.builtinTarget;
  }

  private async connectBuiltin(): Promise<boolean> {
    let target: BuiltinBrowserTarget | null | undefined;
    try {
      target = await this.config.resolveBuiltinTarget?.();
    } catch (error) {
      log.warn('Built-in browser target unavailable', { error });
      return false;
    }
    if (!target || target.webContents.isDestroyed()) {
      const reason = target
        ? 'target webContents destroyed'
        : ((await this.config.explainBuiltinTarget?.().catch(() => undefined)) ??
          'no usable built-in browser view');
      this.noteFallthrough('builtin', reason);
      return false;
    }
    // Do not treat an account page as a missing browser and switch profiles.
    requireGeneralBrowserPage(target.webContents.getURL());
    const debuggerApi = target.webContents.debugger;
    try {
      if (!debuggerApi.isAttached()) {
        debuggerApi.attach('1.3');
        this.attachedBuiltinDebugger = true;
      }
      this.builtinTarget = target;
      const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
        if (target?.isCurrent?.() === false || target?.webContents.isDestroyed()) return;
        if (target && isConnectorWebsite(target.webContents.getURL())) return;
        this.handleEvent({ method, params });
        if (method === 'Runtime.consoleAPICalled') {
          const args = (params.args as Array<{ value?: unknown; description?: string }>) ?? [];
          this.consoleLogs.push({
            type: (params.type as CDPConsoleMessage['type']) ?? 'log',
            text: args.map((arg) => String(arg.value ?? arg.description ?? '')).join(' '),
            timestamp: Date.now(),
          });
          if (this.consoleLogs.length > 500) this.consoleLogs = this.consoleLogs.slice(-400);
        }
      };
      debuggerApi.on('message', onMessage);
      this.detachBuiltinListener = () => debuggerApi.off('message', onMessage);
      for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable'])
        await debuggerApi.sendCommand(method);
      this.page = createBuiltinPage(target);
      target.setVisible?.(true);
      this.activeTier = 'builtin';
      this.routing.tier = 'builtin';
      return true;
    } catch (error) {
      await this.disconnect();
      log.warn('Built-in browser debugger unavailable', { error });
      this.noteFallthrough('builtin', 'debugger attach failed');
      return false;
    }
  }

  async connect(): Promise<void> {
    console.info('[CDPClient] Connecting to browser...');

    // Never launch a second Chromium while one is already live. Each launch starts a
    // full ~5-process Chromium instance that Playwright keeps alive until .close();
    // reassigning this.browser without closing the old one orphans those processes.
    // The screenshot path calls connect() again to auto-reconnect on "page closed"
    // errors, so without this guard a burst of failures (or any repeated reconnect)
    // would pile up dozens of orphaned Chromium instances and exhaust system memory.
    if (this.browser || this.context || this.page || this.cdpSession) {
      console.warn('[CDPClient] Existing browser detected on connect(); tearing it down first');
      await this.disconnect().catch((error) => {
        log.warn('CDP teardown before reconnect failed', { error: error?.message });
      });
    }

    this.routing = { tier: null, fallthroughReasons: [] };
    try {
      const policy = this.getPolicy();
      if (policy.tier === 'builtin' && (await this.connectBuiltin())) return;
      if (policy.tier !== 'playwright-fallback') {
        const discovery = await diagnoseSystemCdp(policy.systemCdpEndpoint);
        this.routing.systemCdp = discovery;
        const endpoint = discovery.endpoint;
        if (endpoint) {
          const { chromium } = await import('playwright');
          this.browser = await chromium.connectOverCDP(endpoint);
          const existingContext = this.browser.contexts()[0];
          this.ownsContext = !existingContext;
          this.context = existingContext ?? (await this.browser.newContext());
          // A new page keeps automation out of the user's existing browser tabs.
          this.page = await this.context.newPage();
          this.cdpSession = await this.context.newCDPSession(this.page);
          for (const method of ['Page.enable', 'Network.enable', 'Runtime.enable'])
            await this.cdpSession.send(method as never);
          this.listenConsole();
          this.activeTier = 'system-cdp';
          this.routing.tier = 'system-cdp';
          return;
        }
        this.noteFallthrough('system-cdp', `${discovery.reason}. ${discovery.hint}`);
        if (!policy.allowPlaywrightAutoDownload) {
          throw new Error(
            `Built-in browser unavailable and no local Chrome/Edge/Arc CDP endpoint found. ${discovery.hint ?? ''} Playwright fallback requires explicit opt-in.`.replace(
              / {2,}/g,
              ' '
            )
          );
        }
      }
      // Lazily load Playwright so the main process never hard-depends on it at
      // startup. The in-app browser is optional and needs `playwright install`;
      // if a package omits Playwright this dynamic import simply rejects and the
      // caller treats browser init as a non-fatal skip (see BrowserRuntimeService).
      const { chromium } = await import('playwright');
      const defaultExecutable = chromium.executablePath();
      let candidates = chromiumExecutableCandidates(defaultExecutable);
      if (candidates.length === 0 && this.getPolicy().allowPlaywrightAutoDownload) {
        // Playwright trusts its installation marker even if the framework went missing.
        const repair = platform() === 'darwin' && existsSync(defaultExecutable);
        await this.installPlaywrightChromium(repair);
        candidates = chromiumExecutableCandidates(defaultExecutable);
      }
      // Without a path, headed Playwright would reuse the rejected default launcher.
      // Headless Playwright can still use its separately installed headless shell.
      if (!candidates.length && !this.config.headless && platform() === 'darwin') {
        throw new Error(
          'No complete Playwright Chromium bundle found. Reinstall Chromium or enable automatic download.'
        );
      }
      let launchError: unknown;
      for (const executablePath of candidates.length ? candidates : [undefined]) {
        try {
          this.browser = await chromium.launch({
            headless: this.config.headless,
            slowMo: this.config.slowMo,
            ...(executablePath ? { executablePath } : {}),
          });
          if (executablePath && executablePath !== defaultExecutable) {
            console.warn(`[CDPClient] Using fallback Chromium executable: ${executablePath}`);
          }
          launchError = undefined;
          break;
        } catch (error) {
          launchError = error;
        }
      }
      if (!this.browser) throw launchError ?? new Error('Unable to launch Chromium');

      this.context = await this.browser.newContext({
        // No userAgent override: Chromium's real UA matches the host OS and version.
        viewport: this.config.viewport,
      });
      this.ownsContext = true;
      this.activeTier = 'playwright-fallback';
      this.routing.tier = 'playwright-fallback';

      this.page = await this.context.newPage();
      this.cdpSession = await this.page.context().newCDPSession(this.page);

      await this.cdpSession.send('Page.enable');
      await this.cdpSession.send('Network.enable');
      await this.cdpSession.send('Runtime.enable');

      this.cdpSession.on('event', (event) => {
        this.handleEvent(event as unknown as CDPEvent);
      });

      this.listenConsole();

      console.info('[CDPClient] Connected successfully');
    } catch (error) {
      await this.disconnect();
      console.error('[CDPClient] Connection failed:', error);
      throw error;
    }
  }

  private async installPlaywrightChromium(repair: boolean): Promise<void> {
    // This path is reachable only after an explicit allowPlaywrightAutoDownload.
    const [{ createRequire }, { execFile }, { promisify }, electron] = await Promise.all([
      import('node:module'),
      import('node:child_process'),
      import('node:util'),
      import('electron'),
    ]);
    const requireRuntime = createRequire(join(electron.app.getAppPath(), 'package.json'));
    const cli = join(dirname(requireRuntime.resolve('playwright/package.json')), 'cli.js');
    const args = [cli, 'install', 'chromium'];
    if (repair) args.push('--force', '--no-shell', '--no-remove');
    await promisify(execFile)(process.execPath, args, {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
  }

  async disconnect(): Promise<void> {
    console.info('[CDPClient] Disconnecting from browser...');

    try {
      if (this.builtinTarget) {
        const contents = this.builtinTarget.webContents;
        this.detachBuiltinListener?.();
        this.detachBuiltinListener = null;
        if (
          this.attachedBuiltinDebugger &&
          !contents.isDestroyed() &&
          contents.debugger.isAttached()
        )
          contents.debugger.detach();
        this.attachedBuiltinDebugger = false;
        this.builtinTarget = null;
        this.page = null;
      }
      if (this.cdpSession) {
        await this.cdpSession.detach();
        this.cdpSession = null;
      }

      if (this.page) {
        await this.page.close();
        this.page = null;
      }

      if (this.context && this.ownsContext) {
        await this.context.close();
        this.context = null;
      }

      if (this.browser) {
        await this.browser.close();
        this.browser = null;
      }

      this.consoleLogs = [];
      this.eventListeners.clear();
      console.info('[CDPClient] Disconnected successfully');
    } catch (error) {
      // During app shutdown the browser may already be closed — this is expected
      console.warn(
        '[CDPClient] Disconnection warning (expected during shutdown):',
        (error as Error).message
      );
    } finally {
      this.page = null;
      this.context = null;
      this.browser = null;
      this.cdpSession = null;
      this.builtinTarget = null;
      this.activeTier = null;
      this.routing.tier = null;
      this.ownsContext = false;
    }
  }

  async navigate(
    url: string,
    waitUntil: 'load' | 'domcontentloaded' | 'networkidle' = 'load'
  ): Promise<void> {
    if (!this.page) {
      throw new Error('CDPClient is not connected. Call connect() first.');
    }

    if (this.builtinTarget) requireGeneralBrowserPage(url);
    console.info(`[CDPClient] Navigating to: ${url}`);

    try {
      await this.page.goto(url, { waitUntil });
      console.info(`[CDPClient] Navigation completed: ${url}`);
    } catch (error) {
      console.error(`[CDPClient] Navigation failed for ${url}:`, error);
      throw error;
    }
  }

  async screenshot(options?: {
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number };
    quality?: number;
    type?: 'png' | 'jpeg';
  }): Promise<Buffer> {
    if (!this.page) {
      throw new Error('CDPClient is not connected. Call connect() first.');
    }

    console.info('[CDPClient] Taking screenshot...');

    try {
      const screenshotBuffer = await this.page.screenshot(options);
      console.info('[CDPClient] Screenshot taken');
      return screenshotBuffer;
    } catch (error) {
      console.error('[CDPClient] Screenshot failed:', error);
      throw error;
    }
  }

  on(event: string, listener: (params?: Record<string, unknown>) => void): () => void {
    if (!this.eventListeners.has(event)) {
      this.eventListeners.set(event, new Set());
    }
    const listeners = this.eventListeners.get(event)!;
    listeners.add(listener);

    console.debug(`[CDPClient] Added listener for event: ${event}`);

    return () => {
      this.off(event, listener);
    };
  }

  off(event: string, listener: (params?: Record<string, unknown>) => void): void {
    const listeners = this.eventListeners.get(event);
    if (listeners) {
      listeners.delete(listener);
      console.debug(`[CDPClient] Removed listener for event: ${event}`);
    }
  }

  removeAllListeners(event?: string): void {
    if (event) {
      this.eventListeners.delete(event);
      console.debug(`[CDPClient] Removed all listeners for event: ${event}`);
    } else {
      this.eventListeners.clear();
      console.debug('[CDPClient] Removed all event listeners');
    }
  }

  private listenConsole(): void {
    this.cdpSession?.on('Runtime.consoleAPICalled', (params: unknown) => {
      const p = params as Record<string, unknown>;
      const args = (p.args as Array<Record<string, unknown>>) ?? [];
      const type = (p.type as string) ?? 'log';
      const text = args
        .map((arg) => {
          if (arg.value !== undefined) return String(arg.value);
          if (arg.description) return arg.description;
          return JSON.stringify(arg);
        })
        .join(' ');
      this.consoleLogs.push({
        type: type as CDPConsoleMessage['type'],
        text,
        timestamp: Date.now(),
      });
      if (this.consoleLogs.length > 500) {
        this.consoleLogs = this.consoleLogs.slice(-400);
      }
    });

    this.cdpSession?.on('Runtime.exceptionThrown', (params: unknown) => {
      const p = params as Record<string, unknown>;
      const exceptionDetails = p.exceptionDetails as Record<string, unknown> | undefined;
      const text = (exceptionDetails?.text as string) ?? 'Unknown exception';
      const stack = exceptionDetails?.stackTrace as string | undefined;
      this.consoleLogs.push({
        type: 'error',
        text,
        timestamp: Date.now(),
        stack,
      });
      if (this.consoleLogs.length > 500) {
        this.consoleLogs = this.consoleLogs.slice(-400);
      }
    });
  }

  getConsoleLogs(): CDPConsoleMessage[] {
    return [...this.consoleLogs];
  }

  clearConsoleLogs(): void {
    this.consoleLogs = [];
  }

  async evaluate(script: string): Promise<unknown> {
    if (!this.page) {
      throw new Error('CDPClient is not connected. Call connect() first.');
    }
    return this.page.evaluate(script);
  }

  get pageRef(): Page | null {
    return this.page;
  }

  async click(selector: string, options?: { timeoutMs?: number }): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page
      .locator(selector)
      .first()
      .click({ timeout: options?.timeoutMs ?? 5000 });
  }

  async fill(selector: string, value: string, options?: { timeoutMs?: number }): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page
      .locator(selector)
      .first()
      .fill(value, { timeout: options?.timeoutMs ?? 5000 });
  }

  async type(
    selector: string,
    text: string,
    options?: { delay?: number; timeoutMs?: number }
  ): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page
      .locator(selector)
      .first()
      .type(text, {
        delay: options?.delay ?? 50,
        timeout: options?.timeoutMs ?? 5000,
      });
  }

  async hover(selector: string, options?: { timeoutMs?: number }): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page
      .locator(selector)
      .first()
      .hover({ timeout: options?.timeoutMs ?? 5000 });
  }

  async scroll(direction: 'down' | 'up', amount?: number): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    const px = amount ?? 500;
    await this.page.mouse.wheel(0, direction === 'down' ? px : -px);
  }

  async pressKey(key: string): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page.keyboard.press(key);
  }

  async selectOption(
    selector: string,
    value: string,
    options?: { timeoutMs?: number }
  ): Promise<void> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    await this.page
      .locator(selector)
      .first()
      .selectOption(value, { timeout: options?.timeoutMs ?? 5000 });
  }

  async domSnapshot(): Promise<{
    url: string;
    title: string;
    bodyText: string;
    interactiveElements: Array<{
      tag: string;
      role: string;
      name: string;
      selector: string;
      visible: boolean;
    }>;
  }> {
    if (!this.page) throw new Error('CDPClient is not connected. Call connect() first.');
    // Use Function constructor to avoid TypeScript DOM type checking in Node context
    const fn = new Function(`return (() => {
      var url = window.location.href;
      var title = document.title;
      var bodyText = (document.body && document.body.innerText || '').slice(0, 5000);
      var interactive = [];
      var seen = {};
      var els = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"], [onclick], [tabindex]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var tag = el.tagName.toLowerCase();
        var name = el.getAttribute('aria-label') || el.getAttribute('data-testid') || (el.textContent || '').trim().slice(0, 60) || '';
        var role = el.getAttribute('role') || tag;
        var sel = tag;
        if (el.id) sel = '#' + el.id;
        else if (name) sel = tag + '[aria-label="' + name.replace(/"/g, '\\"') + '"]';
        var key = role + ':' + name;
        if (seen[key]) continue;
        seen[key] = true;
        var rect = el.getBoundingClientRect();
        interactive.push({ tag: tag, role: role, name: name, selector: sel.slice(0, 120), visible: rect.width > 0 && rect.height > 0 });
        if (interactive.length >= 50) break;
      }
      return { url: url, title: title, bodyText: bodyText, interactiveElements: interactive };
    })()`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.page.evaluate as any)(fn) as any;
  }

  async currentUrl(): Promise<string> {
    if (!this.page) return '';
    return this.page.url();
  }

  async pageInfo(): Promise<CDPPageInfo> {
    if (!this.page) {
      throw new Error('CDPClient is not connected. Call connect() first.');
    }
    const url = this.page.url();
    const title = await this.page.title();
    const size = (await this.page.evaluate(`
      ({
        width: Math.max(document.body?.scrollWidth ?? 0, document.documentElement?.scrollWidth ?? 0),
        height: Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0),
      })
    `)) as { width: number; height: number };
    const resourceCount = (await this.page.evaluate(
      `document.querySelectorAll('script, link[rel=stylesheet], img, iframe').length`
    )) as number;
    return { url, title, documentSize: size, resourceCount };
  }

  async sendCDPCommand(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.builtinTarget) {
      if (
        this.builtinTarget.owner?.isDestroyed() ||
        this.builtinTarget.webContents.isDestroyed() ||
        this.builtinTarget.isCurrent?.() === false
      )
        throw new Error('Built-in browser target ownership changed.');
      const contents = this.builtinTarget.webContents;
      requireGeneralBrowserPage(contents.getURL());
      if (method === 'Page.navigate' && typeof params?.url === 'string')
        requireGeneralBrowserPage(params.url);
      const result = await contents.debugger.sendCommand(method, params);
      requireGeneralBrowserPage(contents.getURL());
      return result;
    }
    if (!this.cdpSession) {
      throw new Error('CDPClient is not connected. Call connect() first.');
    }

    console.debug(`[CDPClient] Sending CDP command: ${method}`, params);

    try {
      const result = await this.cdpSession.send(method as never, params as never);
      console.debug(`[CDPClient] CDP command ${method} completed`);
      return result;
    } catch (error) {
      console.error(`[CDPClient] CDP command ${method} failed:`, error);
      throw error;
    }
  }

  isConnected(): boolean {
    if (this.builtinTarget)
      return (
        !this.builtinTarget.webContents.isDestroyed() &&
        this.builtinTarget.webContents.debugger.isAttached()
      );
    return (
      this.browser !== null &&
      this.context !== null &&
      this.page !== null &&
      this.cdpSession !== null
    );
  }

  getPage(): Page | null {
    return this.page;
  }

  getBrowser(): Browser | null {
    return this.browser;
  }

  getContext(): BrowserContext | null {
    return this.context;
  }

  private handleEvent(event: CDPEvent): void {
    const listeners = this.eventListeners.get(event.method);
    if (listeners) {
      console.debug(`[CDPClient] Dispatching event: ${event.method}`);
      listeners.forEach((listener) => {
        try {
          listener(event.params);
        } catch (error) {
          console.error(`[CDPClient] Error in listener for event ${event.method}:`, error);
        }
      });
    }
  }
}

export function createCDPClient(config?: CDPClientConfig): CDPClient {
  return new CDPClient(config);
}
