# Window State

## Responsibility

- Persist the main window's position, size, and maximized state to `<userData>/window-state.json`.
- Restore saved bounds when the application launches, with display-aware validation.
- Track window resize, move, maximize, unmaximize, and close events to keep persisted state current.

## Non-Goals

- Does not manage multiple windows; only one window's state is tracked.
- Does not handle fullscreen state or display-specific DPI scaling.
- Does not own window creation; it applies state to an existing `BrowserWindow`.

## Public Entry

- `index.ts`: exports `applyWindowState`, `trackWindowState`, `getWindowState`.
- `service.ts`: all implementation.

## IPC / Events

None. This module is consumed internally by the main process during window creation.

## Safety Boundary

- `isValidPosition()` checks that the saved x/y coordinates fall within a connected display's work area, preventing the window from appearing off-screen after a monitor is disconnected.
- Minimum bounds of 800x600 are enforced to prevent the window from becoming unusable.
- File read/write errors are silently caught to avoid crashing the app during startup.

## Verification

- `npm run typecheck`
- `npm run lint`
- Launch the app, move/resize the window, quit, and relaunch to confirm the window restores to the saved position.
- Disconnect a monitor and relaunch to confirm the window appears on a valid display.

## Known Gaps

- Only one window is tracked; multi-window apps would need to extend the state file keying.
- No DPI/zoom-factor awareness; bounds are stored in logical pixels.
- The save-on-close event can race with app quit on some platforms, potentially losing the final position.
