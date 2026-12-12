/**
 * Pure helpers for the native find-in-page bridge (Cmd/Ctrl+F).
 *
 * The renderer drives Electron's `webContents.findInPage` over IPC so the
 * user gets the native in-page search experience (incremental search, match
 * highlights, Enter to step, Shift+Enter to step backwards, Escape to
 * clear) across every shell. Everything in this module is pure with respect
 * to its inputs so the guards and payload shaping can be unit-tested without
 * booting a BrowserWindow.
 *
 * Multi-window correctness: the IPC handlers in `./ipc.ts` resolve the
 * requesting window via `BrowserWindow.fromWebContents(event.sender)` so a
 * Cmd+F pressed in a secondary window searches THAT window, not the primary.
 * `found-in-page` results are forwarded back to the same sender — see
 * {@link installFoundInPageForwarder}.
 */

/** Match options accepted by the renderer's `findInPage` bridge call. */
export interface FindInPageOptions {
  /** Step direction. Defaults to `true` (forward). */
  forward?: boolean;
  /**
   * `true` to advance to the next/previous match using the previous query;
   * `false` to (re)search the current `query` from scratch. The renderer
   * passes `false` on a fresh query and `true` on Enter / Shift+Enter.
   */
  findNext?: boolean;
}

/**
 * Payload forwarded to the renderer on every `found-in-page` event.
 * Defensive projection of Electron's result: Electron exposes more fields
 * (selectionArea, etc.) that the renderer does not need; keeping the
 * projection explicit makes the wire shape auditable and keeps tests
 * independent of the runtime type.
 */
export interface FoundInPageResult {
  /** Opaque id of the find request this result belongs to. */
  requestId: number;
  /** 1-indexed ordinal of the active match, or 0 when none. */
  activeMatchOrdinal: number;
  /** Total matches in the document for the current query. */
  matches: number;
  /** `true` when this is the final update for the request. */
  finalUpdate: boolean;
}

/** Raw `found-in-page` result shape as emitted by Electron. */
export type RawFoundInPageResult = Partial<FoundInPageResult> | null | undefined;

/** Defensively coerce an Electron `found-in-page` result into the wire shape. */
export function formatFoundInPage(result: RawFoundInPageResult): FoundInPageResult {
  return {
    requestId: Number(result?.requestId ?? 0),
    activeMatchOrdinal: Number(result?.activeMatchOrdinal ?? 0),
    matches: Number(result?.matches ?? 0),
    finalUpdate: Boolean(result?.finalUpdate),
  };
}

/**
 * Issue a `findInPage` against the given `webContents`. Guards, mirroring
 * the official desktop module:
 * - No-op when the webContents is missing or destroyed — surfaces as a
 *   silent miss rather than throwing across the IPC boundary.
 * - An empty query stops the current find and clears highlights instead of
 *   searching, matching the renderer's "clearing the input clears matches"
 *   expectation (Electron itself rejects empty search strings).
 */
export function performFind(
  webContents: Electron.WebContents | null | undefined,
  query: string,
  options: FindInPageOptions | null | undefined
): void {
  if (!webContents || webContents.isDestroyed()) {
    return;
  }

  const text = String(query ?? '');
  if (!text) {
    stopFind(webContents);
    return;
  }

  const opts = options && typeof options === 'object' ? options : {};
  webContents.findInPage(text, {
    forward: opts.forward !== false,
    findNext: Boolean(opts.findNext),
  });
}

/**
 * Stop the current find and clear highlights. The default `action` matches
 * what the renderer sends on Escape / close.
 */
export function stopFind(
  webContents: Electron.WebContents | null | undefined,
  action: 'clearSelection' | 'keepSelection' | 'activateSelection' = 'clearSelection'
): void {
  if (!webContents || webContents.isDestroyed()) {
    return;
  }

  webContents.stopFindInPage(action);
}

/**
 * Install a `found-in-page` listener on the given sender `webContents` and
 * forward each result back to the SAME renderer (via `webContents.send`).
 *
 * Returns an uninstall function. Call it from `webContents.on('destroyed', …)`
 * to avoid leaking the listener when the window goes away — Electron does
 * not auto-detach webContents listeners on close.
 *
 * The forwarder is intentionally bound to a single sender rather than the
 * primary window: a Cmd+F pressed in a secondary window must highlight
 * matches in THAT window, and the match counter must reflect THAT window's
 * DOM, not the primary's.
 */
export function installFoundInPageForwarder(
  webContents: Electron.WebContents | null | undefined
): () => void {
  if (!webContents || webContents.isDestroyed()) {
    return () => {};
  }

  const handler = (_event: Electron.Event, result: RawFoundInPageResult) => {
    if (webContents.isDestroyed()) {
      return;
    }

    webContents.send('find-in-page:result', formatFoundInPage(result));
  };

  webContents.on('found-in-page', handler);

  return () => {
    webContents.off('found-in-page', handler);
  };
}
