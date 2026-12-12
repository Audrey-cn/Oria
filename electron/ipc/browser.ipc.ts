import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { validateExternalNavigationUrl } from '../shared/url-safety';
import { windowRegistryService } from '../modules/window-registry';
import type { AttachmentRef } from '@oria/agent-core';
import { browserRuntimeService } from '../modules/browser/service';
import type { BrowserSubagentSessionSummary } from '../modules/browser/browser-subagent';
import { browserViewService } from '../modules/browser-view/service';
import { storeLocalAttachmentBytes } from '../modules/attachments';

type BrowserCapabilityStatus = 'available' | 'mock' | 'unavailable';
type BrowserCapabilitySource = 'desktop-shell' | 'browser-mock' | 'unavailable';

interface BrowserRuntimeCapability {
  id: 'viewport' | 'visibility' | 'pageAssets';
  description: string;
  scope: 'browser' | 'tab';
  status: BrowserCapabilityStatus;
  source: BrowserCapabilitySource;
}

interface BrowserCaptureRequest {
  scopeId?: string;
  purpose?: 'thumbnail' | 'export';
  url: string;
  title?: string;
  viewport?: {
    id: 'desktop' | 'tablet' | 'mobile';
    width: number;
    height: number;
  };
  clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface BrowserScreenshotSuccess {
  ok: true;
  url: string;
  title?: string;
  capturedAt: string;
  imageDataUrl?: string;
  imagePath?: string;
  attachmentId?: string;
  attachmentRef?: AttachmentRef;
  source: 'desktop-window' | 'browser-mock' | 'renderer-preview' | 'unavailable';
}

interface BrowserAssetRequest {
  scopeId?: string;
  url: string;
  title?: string;
}

interface BrowserViewportRequest {
  id: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  url?: string;
}

function safeScreenshotName(title?: string) {
  const stem = Array.from(title || 'browser-evidence')
    .map((char) => (char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char))
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 48);
  return stem || 'browser-evidence';
}

function pngFilename(title?: string): string {
  return `${safeScreenshotName(title)}.png`;
}

function bytesFromDataUrl(dataUrl?: string): Buffer | undefined {
  const match = /^data:[^;,]+;base64,(.+)$/i.exec(dataUrl ?? '');
  if (!match?.[1]) return undefined;
  try {
    return Buffer.from(match[1], 'base64');
  } catch {
    return undefined;
  }
}

async function attachScreenshotEvidence(
  result: BrowserScreenshotSuccess,
  bytes: Buffer | undefined
): Promise<BrowserScreenshotSuccess> {
  if (!bytes || bytes.length === 0) throw new Error('Screenshot capture returned an empty image.');
  const attachmentRef = await storeLocalAttachmentBytes(bytes, pngFilename(result.title));
  return {
    ...result,
    imagePath: attachmentRef.id,
    attachmentId: attachmentRef.id,
    attachmentRef,
  };
}

const handoffRequest = z
  .object({
    scopeId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value.trim() === value && Boolean(value.trim())),
  })
  .strict();
const subagentRequest = z
  .object({
    browserSessionId: z.string().min(1).max(128),
  })
  .strict();
const resumeSubagentRequest = subagentRequest.extend({
  instruction: z.string().max(8_000).optional(),
  scopeId: handoffRequest.shape.scopeId.optional(),
});
const transitioningSubagents = new Set<string>();
let unsubscribeActivity: (() => void) | undefined;
let unsubscribeViewClosed: (() => void) | undefined;
const handoffOwners = new WeakSet<WebContents>();

type BrowserIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

// `browserRuntimeService` is a single module-level automation browser shared by
// every window, so it has no per-window owner for `requireOwnedView` to scope
// to. Anything that drives its active tab, mutates its tab set/lifecycle or
// reads its tab list or its active tab's content is main-window-only.
// `requireOwnedView` stays the control for the per-window `browserViewService`
// paths below.
function isMainWindowSender(event: BrowserIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    windowRegistryService.getByWebContentsId(sender.id)?.type === 'main'
  );
}

function assertMainWindowAuthorized(event: BrowserIpcEvent | null | undefined): void {
  if (!isMainWindowSender(event)) {
    throw new Error('Main window access required.');
  }
}

function requireOwnedView(sender: WebContents, scopeId: string): string {
  if (sender.isDestroyed() || !windowRegistryService.getByWebContentsId(sender.id)) {
    throw new Error('Registered app renderer access required.');
  }
  const url = browserViewService.getUrl(sender, scopeId);
  if (url === null) throw new Error('Browser view not found for this owner and scope.');
  return url;
}

function requireSafeHandoffUrl(url: string): string {
  if (url === 'about:blank') return url;
  const validation = validateExternalNavigationUrl(url, { allowLocalHttp: true });
  if (!validation.ok) throw new Error(validation.error);
  return validation.url;
}

async function loadBrowserSubagentManager() {
  const { getProductionBrowserSubagentManager } = await import('../app/tool-builder-composition');
  return getProductionBrowserSubagentManager();
}

function canAccessSubagent(
  event: BrowserIpcEvent,
  session: BrowserSubagentSessionSummary
): boolean {
  const sender = event.sender;
  return (
    sender?.isDestroyed?.() !== true &&
    typeof sender?.id === 'number' &&
    (session.parentSessionId
      ? windowRegistryService.isSessionAuthorized(sender.id, session.parentSessionId)
      : isMainWindowSender(event))
  );
}

function watchHandoffOwner(sender: WebContents): void {
  if (handoffOwners.has(sender)) return;
  handoffOwners.add(sender);
  const release = () => browserRuntimeService.releaseControlForOwner(sender.id);
  sender.once('destroyed', release);
  sender.on('render-process-gone', release);
  sender.on('did-navigate', release);
}

function subagentControlScope(browserSessionId: string): string {
  return `browser-subagent:${browserSessionId}`;
}

export function registerBrowserIpcHandlers() {
  console.info('[IPC] Registering Browser IPC handlers');
  unsubscribeActivity?.();
  unsubscribeActivity = browserRuntimeService.subscribeAgentActivity?.((activity) => {
    for (const window of BrowserWindow.getAllWindows()) {
      const contents = window.webContents;
      if (!windowRegistryService.getByWebContentsId(contents.id) || contents.isDestroyed())
        continue;
      // `activity.url` is the shared automation browser's active tab — the same
      // data class `preview:cdp-page-info` gates. Every window keeps the activity
      // signal its indicator needs (tool, phase, control, scope); only the main
      // window keeps the shared session's URL.
      const delivered = { ...activity };
      if (!isMainWindowSender({ sender: contents })) delete delivered.url;
      try {
        contents.send('browser:agent-activity', delivered);
      } catch {
        /* A renderer may close during broadcast. */
      }
    }
  });
  unsubscribeViewClosed?.();
  unsubscribeViewClosed = browserViewService.subscribeClosed?.(({ ownerId, scopeId }) => {
    browserRuntimeService.releaseControlForScope(ownerId, scopeId);
  });

  // Stays open to every window: `check-readiness`, `list-capabilities` and
  // `is-available` reach `browserRuntimeService` unguarded, but return only
  // capability metadata with no session content; `take-over` / `hand-back` and
  // the `scopeId` paths of `capture-screenshot` / `list-page-assets` are already
  // `requireOwnedView` scoped. Those handlers' unscoped path reads the shared
  // automation browser and is therefore main-window-only; a non-main caller
  // falls through to its own window for `capture-screenshot` and must pass a
  // `scopeId` for `list-page-assets`, which has no per-window fallback. Every
  // remaining handler below — the tab/script/initialize/close family, `get-state`,
  // `set-viewport` / `set-visibility`, which drive the shared browser's own
  // viewport and visibility, and the `preview:cdp-console-logs` /
  // `preview:cdp-page-info` pair, which read the active tab's URL, title and
  // console — is main-window-only as well.
  ipcMain.handle('browser:get-playwright-auto-download', (event) => {
    assertMainWindowAuthorized(event);
    return browserRuntimeService.getPlaywrightAutoDownload();
  });

  ipcMain.handle('browser:set-playwright-auto-download', (event, enabled: unknown) => {
    assertMainWindowAuthorized(event);
    if (typeof enabled !== 'boolean') throw new Error('Expected a boolean browser preference.');
    return browserRuntimeService.setPlaywrightAutoDownload(enabled);
  });

  ipcMain.handle('browser:check-readiness', async () => browserRuntimeService.checkReadiness());

  ipcMain.handle('browser:get-subagent-sessions', async (event) => {
    if (event.sender.isDestroyed() || !windowRegistryService.getByWebContentsId(event.sender.id)) {
      throw new Error('Registered app renderer access required.');
    }
    const manager = await loadBrowserSubagentManager();
    return manager
      .listSessions()
      .filter(
        (session) =>
          (session.status === 'running' || session.status === 'paused_for_user') &&
          canAccessSubagent(event, session)
      );
  });

  ipcMain.handle('browser:resume-subagent', async (event, input: unknown) => {
    let claimedSessionId: string | undefined;
    try {
      const { browserSessionId, instruction, scopeId } = resumeSubagentRequest.parse(input);
      const manager = await loadBrowserSubagentManager();
      const session = manager
        .listSessions()
        .find((item) => item.browserSessionId === browserSessionId);
      if (!session || !canAccessSubagent(event, session))
        throw new Error('Browser subagent access denied.');
      if (session.status !== 'paused_for_user' || transitioningSubagents.has(browserSessionId)) {
        throw new Error('Browser subagent is no longer waiting for the user.');
      }
      claimedSessionId = browserSessionId;
      transitioningSubagents.add(browserSessionId);
      const control = browserRuntimeService.getState();
      if (control.controlOwner === 'user') {
        const sessionScope = subagentControlScope(browserSessionId);
        if (control.controlScopeId === sessionScope) {
          const result = await browserRuntimeService.handBack(
            event.sender.id,
            sessionScope,
            async () => ''
          );
          if (!result.ok) throw new Error(result.error ?? 'Browser hand-back failed.');
        } else if (scopeId && control.controlScopeId === scopeId) {
          const result = await browserRuntimeService.handBack(event.sender.id, scopeId, async () =>
            requireSafeHandoffUrl(requireOwnedView(event.sender, scopeId))
          );
          if (!result.ok) throw new Error(result.error ?? 'Browser hand-back failed.');
        } else {
          throw new Error('Resume from the browser pane that currently has control.');
        }
      }
      const result = await manager.resume({ browserSessionId, instruction });
      return { ok: result.status !== 'error', status: result.status, error: result.error };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (claimedSessionId) transitioningSubagents.delete(claimedSessionId);
    }
  });

  ipcMain.handle('browser:take-over', async (event, input: unknown) => {
    let claimedSessionId: string | undefined;
    try {
      const subagent = subagentRequest.safeParse(input);
      if (subagent.success) {
        const { browserSessionId } = subagent.data;
        const manager = await loadBrowserSubagentManager();
        const session = manager
          .listSessions()
          .find((item) => item.browserSessionId === browserSessionId);
        if (
          !session ||
          !canAccessSubagent(event, session) ||
          session.status !== 'paused_for_user' ||
          transitioningSubagents.has(browserSessionId)
        ) {
          throw new Error('Browser subagent is no longer waiting for this user.');
        }
        claimedSessionId = browserSessionId;
        transitioningSubagents.add(browserSessionId);
        const ready =
          browserRuntimeService.isReady() ||
          (!session.finalUrl && (await browserRuntimeService.ensureReady()));
        if (!ready) {
          throw new Error('The paused browser tab is unavailable.');
        }
        const cdp = browserRuntimeService.getCDPClient();
        const builtin = cdp.getBuiltinTarget();
        if (builtin && builtin.owner?.id !== event.sender.id)
          throw new Error('Browser tab belongs to another window.');
        watchHandoffOwner(event.sender);
        return await browserRuntimeService.takeOver(
          event.sender.id,
          subagentControlScope(browserSessionId),
          async () => {
            if (builtin) {
              builtin.setVisible?.(true);
              builtin.webContents.focus();
            } else {
              const page = cdp.getPage();
              if (!page) throw new Error('The paused browser tab is unavailable.');
              await page.bringToFront();
            }
          }
        );
      }
      const parsed = handoffRequest.safeParse(input);
      if (!parsed.success) throw new Error('Invalid browser handoff request.');
      const { scopeId } = parsed.data;
      requireOwnedView(event.sender, scopeId);
      watchHandoffOwner(event.sender);
      return await browserRuntimeService.takeOver(event.sender.id, scopeId, async (url) => {
        requireOwnedView(event.sender, scopeId);
        await browserViewService.navigate(event.sender, scopeId, requireSafeHandoffUrl(url));
        requireOwnedView(event.sender, scopeId);
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (claimedSessionId) transitioningSubagents.delete(claimedSessionId);
    }
  });

  ipcMain.handle('browser:hand-back', async (event, input: unknown) => {
    try {
      const parsed = handoffRequest.safeParse(input);
      if (!parsed.success) throw new Error('Invalid browser handoff request.');
      const { scopeId } = parsed.data;
      requireOwnedView(event.sender, scopeId);
      return await browserRuntimeService.handBack(event.sender.id, scopeId, async () =>
        requireSafeHandoffUrl(requireOwnedView(event.sender, scopeId))
      );
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Tab management — shared automation browser, main-window-only.
  ipcMain.handle('browser:create-tab', (event, url?: string, title?: string) => {
    assertMainWindowAuthorized(event);
    try {
      console.info('[IPC] Creating new browser tab');
      const tab = browserRuntimeService.createTab(url, title);
      return { ok: true, tab };
    } catch (error) {
      console.error('[IPC] Failed to create tab:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('browser:close-tab', (event, tabId: string) => {
    assertMainWindowAuthorized(event);
    try {
      console.info('[IPC] Closing tab:', tabId);
      browserRuntimeService.closeTab(tabId);
      return { ok: true };
    } catch (error) {
      console.error('[IPC] Failed to close tab:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // Tab URLs and titles are the user's shared browsing session, not per-window
  // state, so listing them is main-window-only too.
  ipcMain.handle('browser:list-tabs', (event) => {
    assertMainWindowAuthorized(event);
    try {
      const tabs = browserRuntimeService.getAllTabs();
      return { ok: true, tabs };
    } catch (error) {
      console.error('[IPC] Failed to list tabs:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('browser:activate-tab', (event, tabId: string) => {
    assertMainWindowAuthorized(event);
    try {
      console.info('[IPC] Activating tab:', tabId);
      browserRuntimeService.activateTab(tabId);
      const tab = browserRuntimeService.getActiveTab();
      return { ok: true, tab };
    } catch (error) {
      console.error('[IPC] Failed to activate tab:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(
    'browser:navigate',
    async (event, url: string, waitUntil?: 'load' | 'domcontentloaded' | 'networkidle') => {
      assertMainWindowAuthorized(event);
      try {
        console.info('[IPC] Navigating to:', url);
        await browserRuntimeService.navigate(url, waitUntil);
        return { ok: true };
      } catch (error) {
        console.error('[IPC] Failed to navigate:', error);
        return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    }
  );

  ipcMain.handle('browser:click', async (event, selector: string, timeoutMs?: number) => {
    assertMainWindowAuthorized(event);
    try {
      await browserRuntimeService.click(selector, timeoutMs);
      return { ok: true };
    } catch (error) {
      console.error('[IPC] Failed to click browser element:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(
    'browser:fill',
    async (event, selector: string, value: string, timeoutMs?: number) => {
      assertMainWindowAuthorized(event);
      try {
        await browserRuntimeService.fill(selector, value, timeoutMs);
        return { ok: true };
      } catch (error) {
        console.error('[IPC] Failed to fill browser element:', error);
        return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    }
  );

  // Arbitrary JS in whichever tab the shared automation browser has active.
  ipcMain.handle('browser:evaluate', async (event, script: string) => {
    assertMainWindowAuthorized(event);
    try {
      const value = await browserRuntimeService.evaluate(script);
      return { ok: true, value };
    } catch (error) {
      console.error('[IPC] Failed to evaluate browser script:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // Capabilities
  // Lifecycle of the shared automation browser is main-window-only: `close`
  // tears down whatever session the user is driving.
  ipcMain.handle('browser:initialize', async (event) => {
    assertMainWindowAuthorized(event);
    try {
      await browserRuntimeService.initialize();
      return { ok: true, available: browserRuntimeService.isReady() };
    } catch (error) {
      console.error('[IPC] Failed to initialize browser runtime:', error);
      return {
        ok: false,
        available: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle('browser:close', async (event) => {
    assertMainWindowAuthorized(event);
    try {
      await browserRuntimeService.close();
      return { ok: true };
    } catch (error) {
      console.error('[IPC] Failed to close browser runtime:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('browser:list-capabilities', () => {
    try {
      return browserRuntimeService.getCapabilities();
    } catch (error) {
      console.error('[IPC] Failed to list capabilities:', error);
      const browser: BrowserRuntimeCapability[] = [
        {
          id: 'viewport',
          description: 'Browser viewport override control.',
          scope: 'browser',
          status: 'available',
          source: 'desktop-shell',
        },
        {
          id: 'visibility',
          description: 'Browser side panel visibility control.',
          scope: 'browser',
          status: 'available',
          source: 'desktop-shell',
        },
      ];
      const tab: BrowserRuntimeCapability[] = [
        {
          id: 'pageAssets',
          description: 'Asset inventory for the current rendered page.',
          scope: 'tab',
          status: 'mock',
          source: 'browser-mock',
        },
      ];

      return {
        ok: true,
        source: 'desktop-shell' as const,
        browser,
        tab,
      };
    }
  });

  ipcMain.handle('browser:set-viewport', async (event, request: BrowserViewportRequest) => {
    assertMainWindowAuthorized(event);
    try {
      console.info('[IPC] Setting viewport:', request);
      const viewport = {
        id: request.id,
        width: request.width,
        height: request.height,
        deviceScaleFactor: 1,
        isMobile: request.id === 'mobile',
        hasTouch: request.id === 'mobile',
      };
      return await browserRuntimeService.setViewport(viewport);
    } catch (error) {
      console.error('[IPC] Failed to set viewport:', error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        source: 'desktop-shell',
      };
    }
  });

  ipcMain.handle('browser:set-visibility', (event, visible: boolean) => {
    assertMainWindowAuthorized(event);
    try {
      console.info('[IPC] Setting browser visibility:', visible);
      return browserRuntimeService.setVisibility(visible);
    } catch (error) {
      console.error('[IPC] Failed to set visibility:', error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        source: 'desktop-shell',
      };
    }
  });

  // A scoped request must capture that native view, never a separate automation tab.
  ipcMain.handle('browser:capture-screenshot', async (event, request: BrowserCaptureRequest) => {
    try {
      // PiP reads the active automation tab in memory. A missing tab must not
      // fall back to recording the Oria window or create evidence attachments.
      if (request.purpose === 'thumbnail') {
        assertMainWindowAuthorized(event);
        if (request.scopeId !== undefined || !browserRuntimeService.isReady()) {
          throw new Error('Automation browser preview unavailable.');
        }
        return await browserRuntimeService.takeScreenshot({ format: 'jpeg', quality: 55 });
      }
      if (request.scopeId !== undefined) {
        if (typeof request.scopeId !== 'string' || !request.scopeId.trim()) {
          throw new Error('Browser view scope is required.');
        }
        const image = await browserViewService.captureScreenshot(
          event.sender,
          request.scopeId,
          request.clip
        );
        const frame: BrowserScreenshotSuccess = {
          ok: true,
          url: browserViewService.getUrl(event.sender, request.scopeId) ?? request.url,
          title: request.title,
          capturedAt: new Date().toISOString(),
          imageDataUrl: image.toDataURL(),
          source: 'desktop-window',
        };
        // Keep a copy/save transient until the user approves a destination.
        if (request.purpose === 'export') return frame;
        return await attachScreenshotEvidence(frame, image.toPNG());
      }

      if (request.purpose === 'export') throw new Error('A page export requires a browser view.');
      // Preserve the standalone automation browser's established fallback, but
      // only for the main window: it is the shared cross-window session, and a
      // screenshot of its active tab outranks the tab list that is already
      // main-window-only. Other callers capture their own window below.
      let runtimeScreenshot:
        Awaited<ReturnType<typeof browserRuntimeService.takeScreenshot>> | undefined;
      if (isMainWindowSender(event)) {
        try {
          if (browserRuntimeService.isReady()) {
            runtimeScreenshot = await browserRuntimeService.takeScreenshot({
              clip: request.clip,
              format: 'png',
            });
          }
        } catch (error) {
          console.warn(
            '[IPC] Browser runtime screenshot failed, falling back to desktop window:',
            error
          );
        }
      }
      if (runtimeScreenshot?.ok) {
        return await attachScreenshotEvidence(
          runtimeScreenshot as BrowserScreenshotSuccess,
          bytesFromDataUrl(runtimeScreenshot.imageDataUrl)
        );
      }
      const sourceWindow =
        BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
      if (!sourceWindow) throw new Error('No active desktop window is available.');
      const image = await sourceWindow.webContents.capturePage(request.clip);
      return await attachScreenshotEvidence(
        {
          ok: true,
          url: request.url,
          title: request.title,
          capturedAt: new Date().toISOString(),
          imageDataUrl: image.toDataURL(),
          source: 'desktop-window',
        },
        image.toPNG()
      );
    } catch (error) {
      return {
        ok: false,
        url: request.url,
        title: request.title,
        capturedAt: new Date().toISOString(),
        source: 'unavailable' as const,
        error: error instanceof Error ? error.message : 'Screenshot failed.',
      };
    }
  });

  ipcMain.handle('browser:list-page-assets', async (event, request: BrowserAssetRequest) => {
    try {
      if (request.scopeId !== undefined) {
        if (typeof request.scopeId !== 'string' || !request.scopeId.trim()) {
          throw new Error('Browser view scope is required.');
        }
        const page = await browserViewService.listPageAssets(event.sender, request.scopeId);
        return { ...page, ok: true, source: 'desktop-shell' as const };
      }
      // There is no per-window fallback here, so an unscoped request can only
      // mean the shared automation browser: main-window-only. Any other caller
      // must pass a `scopeId` naming a view it owns.
      assertMainWindowAuthorized(event);
      if (!browserRuntimeService.isReady()) throw new Error('Browser runtime is not ready.');
      return await browserRuntimeService.getPageAssets();
    } catch (error) {
      return {
        ok: false,
        url: request.url,
        title: request.title,
        source: 'unavailable' as const,
        assets: [],
        error: error instanceof Error ? error.message : 'Page asset capture failed.',
      };
    }
  });

  // State — `tabs` carries the shared session's URLs and titles.
  ipcMain.handle('browser:get-state', (event) => {
    assertMainWindowAuthorized(event);
    try {
      const state = browserRuntimeService.getState();
      return { ok: true, state };
    } catch (error) {
      console.error('[IPC] Failed to get state:', error);
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle('browser:is-available', () => {
    try {
      return { ok: true, available: browserRuntimeService.isReady() };
    } catch (error) {
      console.error('[IPC] Failed to check browser availability:', error);
      return { ok: true, available: false };
    }
  });

  // CDP Console logs — returns accumulated logs and clears the buffer
  ipcMain.handle('preview:cdp-console-logs', (event) => {
    assertMainWindowAuthorized(event);
    try {
      if (!browserRuntimeService.isReady()) {
        return { ok: false, logs: [], error: 'Browser runtime is not ready.' };
      }
      const logs = browserRuntimeService.getConsoleLogs();
      browserRuntimeService.clearConsoleLogs();
      return { ok: true, logs };
    } catch (error) {
      console.error('[IPC] Failed to get CDP console logs:', error);
      return {
        ok: false,
        logs: [],
        error: error instanceof Error ? error.message : 'Console capture failed.',
      };
    }
  });

  // CDP Page info — get current URL, title, document size, resource count
  ipcMain.handle('preview:cdp-page-info', async (event) => {
    assertMainWindowAuthorized(event);
    try {
      if (!browserRuntimeService.isReady()) {
        return { ok: false, error: 'Browser runtime is not ready.' };
      }
      const info = await browserRuntimeService.getPageInfo();
      return {
        ok: true,
        url: info.url,
        title: info.title,
        documentSize: info.documentSize,
        resourceCount: info.resourceCount,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });
}
