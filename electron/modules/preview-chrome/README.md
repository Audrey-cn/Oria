# Preview Chrome

## Responsibility

Preview chrome pair for the right-rail preview (F9 parity with the official
Hermes Desktop): main intercepts the plain ⌘W (mac) / Ctrl+W (other
platforms) chord on the main window's webContents via `before-input-event`,
ALWAYS claims it (`preventDefault`), and asks the renderer what to close via
a main→renderer event; the renderer decides tab-vs-window (close the open
preview, or fall back to closing the window). The companion renderer→main
send reports whether the preview shortcut surface is active and is stored as
a module-level boolean.

Ported from the official `main.ts`: `installPreviewShortcut` (~L5599-5614),
`sendClosePreviewRequested` (~L5304-5316), and the
`oria-core:previewShortcutActive` handler (L10625-10626), plus the official
preload pair `onClosePreviewRequested` (L259-264) /
`setPreviewShortcutActive` (L177).

NOTE on the shortcut-active flag: in the official it is written but NEVER
read (vestigial — verified by full grep of the official main process; the
shortcut handler deliberately does not gate on it, so ⌘W works for every
closeable surface). It is ported faithfully for surface parity and exposed
to tests via a reader.

Scope note: the official installs the intercept on every window via
`wireCommonWindowHandlers` but always routes the event to the main window;
this slice installs it on the app's main window only (where the right-rail
preview lives) and delivers the event to that same window.

## Fixed API

- `preview:set-shortcut-active` (send, `(active)`): stores `Boolean(active)`
  in the module-level shortcut-active flag (official coercion; fire-and-
  forget, no reply).
- `preview:close-requested` (on, main→renderer): emitted on the main
  window's webContents when the plain ⌘W / Ctrl+W chord is intercepted.
  Carries no payload; the renderer decides what to close.

Module exports:

- `installPreviewShortcut(window)` — attaches the `before-input-event`
  listener to one window (called from `createMainWindow`).
- `registerPreviewChromeIpc()` — registers the send-channel handler.
- Pure helpers (`isPreviewCloseShortcut`, `sendClosePreviewRequestedToWindow`,
  `createPreviewShortcutListener`) plus the flag store
  (`setPreviewShortcutActiveState` / `isPreviewShortcutActive`).

## Lifecycle

The chord intercept is installed once per main window at creation
(`electron/app/main-window.ts`), matching the official wiring point. The
send path guards a destroyed window and destroyed webContents (official
`sendClosePreviewRequested` semantics) and never throws. The shortcut-active
flag is plain module state; it is never read in the main process (official
parity) and survives until the process exits.

## Verification

- `tests/unit/preview-chrome.test.ts` covers the routing matrix (mac meta vs
  non-mac ctrl; alt/shift/other-key variants ignored; destroyed
  window/webContents no-ops), event delivery to the correct window, the
  flag-store coercion (`Boolean(active)`), the preload surface (exact
  channels/args/unsubscribe), and the renderer decision helper (preview
  open → close preview; preview closed → close window). No test boots a
  real BrowserWindow.
- Run `npm run typecheck` and
  `npx vitest run tests/unit/preview-chrome.test.ts` for bridge consistency.
