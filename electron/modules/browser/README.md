# Browser

## Responsibility

- Own the desktop-side browser runtime used by preview, browser tools, and browser-adjacent Computer Use tools.
- Manage native debugger and optional Playwright/CDP lifecycle through `BrowserRuntimeService` and `CDPClient`.
- Track lightweight tab state, viewport state, page assets, console logs, page info, and screenshot evidence.
- Provide browser agent tools such as navigation, screenshot, click, fill, typing, DOM snapshot, and script evaluation.

## Non-Goals

- Does not render the preview UI; renderer widgets own layout and visual state.
- Does not bypass Tool Registry, Agent Bridge, or Workspace Contract for agent-triggered actions.
- Does not own whole-desktop state; native desktop screenshot/state lives in `computer-use`.
- Does not persist browser history or credentials.

## Public Entry

- `service.ts`: `browserRuntimeService`
- `CDPClient.ts`: Playwright/CDP client wrapper.
- `browser-tools.ts`: browser tools registered through Tool Registry.
- `computer-use-tools.ts`: browser-runtime-backed Computer Use tools.
- `types.ts`: browser runtime state and result types.

## IPC / Events

IPC handlers are registered from `electron/ipc/browser.ipc.ts` and exposed through `preload-api/browser.ts`.

- `browser:initialize`
- `browser:close`
- `browser:create-tab`
- `browser:close-tab`
- `browser:list-tabs`
- `browser:activate-tab`
- `browser:navigate`
- `browser:click`
- `browser:fill`
- `browser:evaluate`
- `browser:capture-screenshot`
- `browser:list-page-assets`
- `browser:set-viewport`
- `browser:set-visibility`
- `browser:get-state`
- `browser:is-available`
- `preview:cdp-console-logs`
- `preview:cdp-page-info`
- `browser:action-cursor`: `{ tabId, x, y, action, label, url, active }` sent to the captured owning renderer around AI navigation, click, typing and scroll. Typed text is excluded from labels.

## Safety Boundary

- Agent access to browser tools must go through Tool Registry and Agent Bridge policy.
- URL safety rules in `browser-tools.ts` block local/internal hosts and dangerous protocols for agent browser navigation.
- `browser:evaluate` executes in the active browser page context only; it does not grant filesystem or main-process access.
- Explicit Playwright fallback runs headless in `NEW_CC_E2E=1`.

## Verification

- `npm run verify:mainline-capabilities`
- `npm run verify:electron`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

Focused E2E coverage:

- V-4 in `tools/verify-electron.mjs` initializes the runtime, navigates to a test page, fills an input, clicks a button, evaluates DOM state, reads page info, captures a screenshot, and closes the runtime.

## Known Gaps

- Browser permission rules are in-memory runtime state; durable per-site browser permission policy is not implemented.
- Tier 1 requires a visible native browser panel in the focused registered window; it does not create or reveal a hidden browsing surface. Native Electron execution still needs live UI verification in addition to mocked tests.

## Browser routing policy

The default policy is `{ tier: 'builtin', allowPlaywrightAutoDownload: false }`.
Configure it through `browserRuntimeService.configure({ policy })`, or use
`NEW_CC_BROWSER_TIER` and `NEW_CC_ALLOW_PLAYWRIGHT_AUTO_DOWNLOAD=1`.

1. `builtin` selects exactly one visible, positive-sized WebContentsView in
   the focused registered app window's native view tree, including clipping containers.
   Existing browser-view construction owns sandboxing and navigation guards. The runtime
   uses that view's `webContents.debugger` and CDP input without host mouse movement,
   Playwright imports, external browser launch or downloads. Commands reject a target
   that is closed, replaced, hidden or moved out of its owning tree. Disconnect detaches
   its debugger and leaves the view open.
2. `system-cdp` connects to a configured loopback `systemCdpEndpoint` (or
   `NEW_CC_SYSTEM_CDP_ENDPOINT`), or detects a running Chrome/Edge/Arc endpoint using
   local `DevToolsActivePort` files and ports 9222/9223. The default builtin tier tries
   this tier when its native target is unavailable. It creates an automation tab and
   preserves existing user tabs and contexts.
3. `playwright-fallback` explicitly permits standalone Chromium launch. The existing
   managed executable, `NEW_CC_PLAYWRIGHT_EXECUTABLE_PATH` and installed Playwright cache
   revisions remain supported. Setting `allowPlaywrightAutoDownload: true` also permits
   fallback from earlier tiers and installs Chromium through the bundled Playwright CLI
   when no executable is installed. Explicit tier 3 with auto-download false uses existing
   installations only. No automatic download runs under the default policy.

`configure` optionally accepts `resolveBuiltinTarget` for a composition-owned view and
`emitActionCursor` for a composition-owned sender. Builtin events go directly to the
native target's owner. External tiers capture the focused registered renderer once at
action start and retain it for completion; they do not broadcast across windows.
