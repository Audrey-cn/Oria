/**
 * Pure helpers for the preview chrome pair (F9).
 *
 * The renderer owns ⌘W semantics: main intercepts the plain ⌘W (mac) /
 * Ctrl+W (other platforms) key chord on the window's webContents via
 * `before-input-event`, ALWAYS claims it (preventDefault), and asks the
 * renderer what to close via a main→renderer event; the renderer decides
 * tab-vs-window (close the open right-rail preview, or fall back to closing
 * the window). The companion renderer→main send reports whether the preview
 * shortcut surface is active and is stored as a module-level boolean.
 *
 * Ported from the official Hermes Desktop implementation:
 * - `installPreviewShortcut(window)` (official main.ts ~L5599-5614):
 *   `key === 'w'` lowercased + meta (mac) / control (others), no alt/shift;
 *   always preventDefault on a match — there is deliberately NO
 *   `previewShortcutActive` gate, so the chord works for every closeable
 *   surface.
 * - `sendClosePreviewRequested()` (official main.ts ~L5304-5316): guards a
 *   destroyed window and destroyed webContents before sending.
 * - `oria-core:previewShortcutActive` handler (official main.ts L10625-10626):
 *   stores `Boolean(active)` in a module-level flag. NOTE: in the official
 *   this flag is written but NEVER read (vestigial — verified by full grep;
 *   the only other mention is a comment explaining the shortcut does not
 *   gate on it). It is ported faithfully for surface parity and exposed to
 *   tests via a reader.
 *
 * Everything decision-critical lives here as pure logic over injected
 * window/webContents shapes so the routing matrix can be unit-tested without
 * booting a BrowserWindow; the Electron IPC wiring lives in `./ipc.ts`.
 */

/**
 * The slice of Electron's `before-input-event` input the shortcut decision
 * needs. Optional members so deterministic fakes can supply any subset.
 */
export interface PreviewChromeKeyInput {
  type?: string;
  isAutoRepeat?: boolean;
  key?: string;
  meta?: boolean;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** Event shape passed to a `before-input-event` listener. */
export interface PreviewChromeInputEvent {
  preventDefault(): void;
}

/** Minimal webContents surface the close-request send needs. */
export interface PreviewChromeWebContentsLike {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

/** Minimal window surface the close-request send needs. */
export interface PreviewChromeWindowLike {
  isDestroyed(): boolean;
  webContents: PreviewChromeWebContentsLike;
}

/**
 * Official shortcut decision (main.ts `installPreviewShortcut`): plain `w`
 * (case-insensitive) plus meta on macOS / control elsewhere, with NO alt or
 * shift. Any missing modifier reads falsy, so partial fakes behave like a
 * chord without that modifier.
 */
export function isPreviewCloseShortcut(
  input: PreviewChromeKeyInput | null | undefined,
  options: { isMac: boolean }
): boolean {
  const key = String(input?.key || '').toLowerCase();
  const hasPrimaryModifier = options.isMac ? Boolean(input?.meta) : Boolean(input?.control);
  return key === 'w' && hasPrimaryModifier && !input?.alt && !input?.shift;
}

/**
 * Official send guards (main.ts `sendClosePreviewRequested`): skip a missing
 * or destroyed window, skip a missing or destroyed webContents, otherwise
 * deliver the close-requested event to THAT window's renderer. Returns
 * whether the event was sent so tests can assert the no-op paths.
 */
export function sendClosePreviewRequestedToWindow(
  window: PreviewChromeWindowLike | null | undefined
): boolean {
  if (!window || window.isDestroyed()) {
    return false;
  }

  const { webContents } = window;

  if (!webContents || webContents.isDestroyed()) {
    return false;
  }

  webContents.send('preview:close-requested');
  return true;
}

export interface PreviewShortcutListenerOptions {
  /** macOS claims the chord with meta; every other platform uses control. */
  isMac: boolean;
  /** Invoked after preventDefault when the chord matches. */
  sendCloseRequested(): void;
}

/**
 * Official `before-input-event` listener (main.ts `installPreviewShortcut`).
 * Always claims the matching chord via preventDefault — the File>Close menu
 * item must not also bind the accelerator, and the renderer decides
 * tab-vs-window. Non-matching input passes through untouched.
 */
export function createPreviewShortcutListener(
  options: PreviewShortcutListenerOptions
): (event: PreviewChromeInputEvent, input: PreviewChromeKeyInput) => void {
  return (event, input) => {
    if (!isPreviewCloseShortcut(input, { isMac: options.isMac })) {
      return;
    }

    event.preventDefault();
    // A physical chord produces both keyDown and keyUp. Only its initial press
    // may dismiss a surface, even if the first dismissal already unmounted it.
    if ((input.type === undefined || input.type === 'keyDown') && !input.isAutoRepeat) {
      options.sendCloseRequested();
    }
  };
}

// ─── Shortcut-active flag (official semantics; vestigial upstream) ────────

/**
 * Module-level shortcut-active flag, mirroring the official
 * `previewShortcutActive` (main.ts L1133). The official writes it from the
 * `oria-core:previewShortcutActive` handler but never reads it — kept here for
 * surface parity, with a reader so tests can observe the store.
 */
let previewShortcutActive = false;

/** Official coercion: `Boolean(active)` — any truthy value activates. */
export function setPreviewShortcutActiveState(active: unknown): void {
  previewShortcutActive = Boolean(active);
}

/** Current stored value (test/inspection seam; official never reads it). */
export function isPreviewShortcutActive(): boolean {
  return previewShortcutActive;
}

/** Test-only: restore the initial `false` between cases. */
export function resetPreviewShortcutActiveStateForTesting(): void {
  previewShortcutActive = false;
}
