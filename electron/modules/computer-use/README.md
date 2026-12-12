# Computer Use

## Responsibility

- Own the desktop-side Computer Use session state shown to the renderer.
- Track whether Computer Use is active, the current action label, start time, and latest screenshot data URL.
- Broadcast `computer-use:state-changed` to all windows.

## Non-Goals

- Does not implement the full browser/CDP action library; browser-runtime mouse and keyboard tools live in `browser/computer-use-tools.ts`.
- Does not own Agent Bridge tool routing or approval.
- Does not persist Computer Use sessions.
- Does not perform real SSH, terminal, or filesystem actions.

## Public Entry

- `service.ts`: `startComputerUse`, `stopComputerUse`, `updateScreenshot`, `getComputerUseState`, `subscribeStateChange`.
- `ipc.ts`: `registerComputerUseIpc`.

## IPC / Events

Preload API: `window.electronAPI.computerUse`.

- `computer-use:start`
- `computer-use:stop`
- `computer-use:get-state`
- `computer-use:update-screenshot`
- Event: `computer-use:state-changed`

## Safety Boundary

- The module only stores state and screenshot data handed to it.
- Agent-triggered Computer Use actions must be exposed through Tool Registry tools and approval policy, not direct renderer calls.
- Native desktop screenshot tool implementation lives in `browser/computer-use-tools.ts` and uses Electron `desktopCapturer`.

## Verification

- `npm run verify:mainline-capabilities`
- `npm run verify:electron`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

Focused E2E coverage:

- V-5 in `tools/verify-electron.mjs` verifies start, screenshot handoff, state readback, stop, and inactive state.
- V-4 covers browser/CDP mouse and keyboard-style control for the shared runtime.

## Known Gaps

- Whole-desktop coordinate click/type execution is not a separate native automation layer yet; current interactive control is browser/CDP-backed.
