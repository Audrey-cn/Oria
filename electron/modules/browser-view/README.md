# Browser View

## Responsibility

This module hosts sandboxed Electron `WebContentsView` instances for renderer-owned URL previews.
Each record is keyed by `webContents.id` plus a caller-supplied `scopeId`, so two windows may reuse
the same scope and one window may own multiple independent views without sharing state.

It is an Electron-only presentation adapter. It does not provide agent-facing browser automation,
CDP/Playwright access, arbitrary JavaScript evaluation, history persistence, or renderer UI chrome.

## Fixed API

`registerBrowserViewIpc` exposes scoped open/close/navigation, bounds, zoom, read, and hit-test
operations. `goBack`, `goForward`, and `reload` use native history, await completion, and report
failures; `getNavigationState` provides URL, back/forward availability, and loading state.
`setBounds(null)` hides the native view while preserving its viewport and stays hidden on parent-window
resize. Restoring positive bounds shows the view at those exact coordinates. `read` runs one static main-owned script to obtain URL, title, and visible body text; paging
is normalized and capped at 24,000 characters. URL and navigation-state events include `scopeId`.
Zoom is isolated per native view, clamped to 50–200%, and preserved across navigation. Nonfinite
zoom requests fail. Native mouse passthrough is unsupported: `setInteractive(false)` reports an
error while ordinary interactive browsing remains available.

Main-process evidence handlers can capture the scoped native page and list its real DOM and
performance resources through `captureScreenshot` and `listPageAssets`; missing, foreign-owner,
or closed records fail without falling back to another browser surface.

The legacy React hook uses the fixed scope `legacy-in-app-browser`. Hermes preview scopes use
`oria-core-preview:<publicSessionId>:<tabId>`.

## URL policy

Open and navigate requests accept validated `http:` and `https:` URLs only. Loopback HTTP(S),
including normalized `localhost` and `127.*` targets, is intentionally allowed for local preview
servers. Other private-network targets are rejected. Navigation, redirect, popup, and request-level
guards reapply the same policy; DNS resolution to a private address fails closed while loopback
remains allowed. Allowed popup destinations navigate in the same view; all native popup windows
are denied.

## Lifecycle

Opening an existing owner/scope reuses its record and serializes requested navigation. Closing a scope does not affect other
scopes or renderers. Destroying a renderer closes every view it owns, detaches resize listeners, and
removes the records. The service sends events only to the owning `WebContents`; it never falls back
to the main window or focuses a background owner.

Views start hidden until the renderer supplies explicit bounds. Explicit bounds and visibility
remain authoritative across window resizes. Closed records remove all owner event
listeners. Idle views enter the warm pool only after a blank load and history reset; busy views
are destroyed so a late navigation cannot mutate another scope.

## Verification

- `tests/unit/browser-view-service.test.ts` covers owner/scope isolation, bounds, cleanup, and reads.
- `tests/unit/browser-view-ipc.test.ts` covers strict schemas and URL validation.
- `tests/unit/browser-view-navigation-security.test.ts` covers navigation and DNS guards.
- Run `npm run typecheck` and `npm run verify:ipc` for bridge consistency.
