/**
 * Real Electron/process adapters + IPC registration for the F20 link-title
 * bridge. Ported from the official Hermes Desktop
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` L11514 handler and
 * `electron/link-title-window.ts`).
 *
 * Registered channel: `link-title:fetch` (invoke, one url param) →
 * `fetchLinkTitle(url): Promise<string>` — flat top-level preload API,
 * matching the official `fetchLinkTitle` shape.
 */

import { spawn } from 'node:child_process';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import type { Session } from 'electron';

import {
  createLinkTitleResolver,
  LINK_TITLE_PARTITION,
  normalizeLinkTitleUrl,
  RENDER_TITLE_BLOCKED_RESOURCES,
  type CurlChildPort,
  type LinkTitleResolver,
  type LinkTitleWindowEventMap,
  type LinkTitleWindowPort,
} from './index';

// ─── Tier-1 curl runner (real) ─────────────────────────────────────────────

/**
 * Real curl spawn. Adaptation note: the official wraps the spawn options in
 * `hiddenWindowsChildOptions()` (its `windows-child-options.ts`), which
 * amounts to `windowsHide: true` on Windows with the caller's options
 * preserved otherwise. Node's `windowsHide` is a documented no-op off
 * Windows, so New CC passes it unconditionally — same observable behavior,
 * one less platform shim.
 */
function realCurlSpawn(args: string[]): CurlChildPort {
  const child = spawn('curl', args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const stdout = child.stdout;
  if (!stdout) {
    // stdio above pins stdout to a pipe; this cannot happen in practice.
    throw new Error('[link-title] curl stdout unavailable');
  }

  return {
    stdout: {
      on: (_event, listener) => {
        stdout.on('data', listener);
      },
    },
    on: (event, listener) => {
      child.on(event, listener);
    },
  };
}

// ─── Tier-2 session factory (real) ─────────────────────────────────────────

// Cancel any download the title-fetch window triggers. Without this, a link
// artifact URL served with Content-Disposition: attachment auto-downloads every
// time the Artifacts page renders and fetchLinkTitle loads it.
function guardLinkTitleSession(partitionSession: Session): void {
  try {
    partitionSession.on('will-download', (_event, item) => item.cancel());
  } catch {
    // best-effort; worst case is a spurious download
  }
}

/**
 * Lazily created partitioned session (cache disabled) with the official
 * request blocking: RENDER_TITLE_BLOCKED_RESOURCES are cancelled before the
 * network even fires — keeps the hidden renderer fast and cuts third-party
 * tracking noise.
 */
function realCreateLinkTitleSession(): Session {
  const partitionSession = session.fromPartition(LINK_TITLE_PARTITION, { cache: false });
  partitionSession.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        RENDER_TITLE_BLOCKED_RESOURCES.has(details.resourceType) ||
        !normalizeLinkTitleUrl(details.url),
    });
  });
  guardLinkTitleSession(partitionSession);

  return partitionSession;
}

// ─── Tier-2 window factory (real) ──────────────────────────────────────────

// Hidden BrowserWindow used by tier-2 link-title resolution: when curl can't
// read a page <title> (bot walls, JS-rendered pages), we briefly load the URL
// in an offscreen window and read its title. That window loads arbitrary
// user-linked pages, so it must never emit sound or trigger real downloads.
function linkTitleWindowOptions(
  partitionSession: Session
): Electron.BrowserWindowConstructorOptions {
  return {
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      // Deliberately throttled: this hidden window loads arbitrary user-linked
      // pages, and an unthrottled heavy page burns full CPU for the window's
      // whole lifetime. Title resolution rides load events
      // (page-title-updated / did-finish-load) plus main-process timers, none
      // of which the renderer clamp touches — hidden-page throttling only
      // slows the page's own timer-driven JS, and the grace window already
      // absorbs that.
      contextIsolation: true,
      javascript: true,
      nodeIntegration: false,
      sandbox: true,
      session: partitionSession,
      webSecurity: true,
    },
  };
}

/** Adapt a real BrowserWindow onto the port surface the pure job drives. */
function adaptLinkTitleWindow(window: BrowserWindow): LinkTitleWindowPort {
  return {
    webContents: {
      setUserAgent: (userAgent) => window.webContents.setUserAgent(userAgent),
      on: (event, listener) => {
        // Electron's webContents.on is overloaded per event name, so branch
        // explicitly instead of passing the union through.
        if (event === 'did-fail-load') {
          const failListener = listener as LinkTitleWindowEventMap['did-fail-load'];
          window.webContents.on('did-fail-load', (_e, _code, _desc, _validatedURL, isMainFrame) =>
            failListener(isMainFrame)
          );
          return;
        }
        const plainListener = listener as () => void;
        if (event === 'page-title-updated') {
          window.webContents.on('page-title-updated', () => plainListener());
          return;
        }
        window.webContents.on('did-finish-load', () => plainListener());
      },
      getTitle: () => window.webContents.getTitle(),
      isDestroyed: () => window.webContents.isDestroyed(),
    },
    loadURL: (url, options) => window.loadURL(url, options),
    isDestroyed: () => window.isDestroyed(),
    destroy: () => window.destroy(),
  };
}

// Create the offscreen title-fetch window and immediately mute it. Without the
// mute, autoplaying media on the loaded page (e.g. a YouTube link) leaks ~2s of
// audio every time a session containing such links is re-rendered. See #49505.
function realCreateLinkTitleWindow(partitionSession: Session): LinkTitleWindowPort {
  const window = new BrowserWindow(linkTitleWindowOptions(partitionSession));

  try {
    window.webContents.setAudioMuted(true);
  } catch {
    // webContents may be unavailable in degraded/headless environments; muting
    // is best-effort and the window is destroyed within a few seconds anyway.
  }

  return adaptLinkTitleWindow(window);
}

// ─── Registration ──────────────────────────────────────────────────────────

let activeResolver: LinkTitleResolver | null = null;

function ensureResolver(): LinkTitleResolver {
  if (!activeResolver) {
    activeResolver = createLinkTitleResolver<Session>({
      spawnCurl: realCurlSpawn,
      isAppReady: () => app.isReady(),
      createLinkTitleSession: realCreateLinkTitleSession,
      createLinkTitleWindow: realCreateLinkTitleWindow,
    });
  }
  return activeResolver;
}

/** Official `oria-core:fetchLinkTitle` handler semantics on the F20 channel. */
export function registerLinkTitleIpc(): void {
  ipcMain.handle('link-title:fetch', (_event, rawUrl: unknown): Promise<string> => {
    const url = normalizeLinkTitleUrl(rawUrl);
    return url ? ensureResolver().fetchLinkTitle(url) : Promise.resolve('');
  });
}

// ─── Test seams ────────────────────────────────────────────────────────────

/**
 * Test-only seam: swap (or clear, with null) the active resolver so
 * integration-style tests can register the channel without spawning curl
 * or Electron windows. Production callers never use this.
 */
export function setLinkTitleResolverForTesting(resolver: LinkTitleResolver | null): void {
  activeResolver = resolver;
}
