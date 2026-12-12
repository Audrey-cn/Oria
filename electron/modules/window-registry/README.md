# Window Registry

## Responsibility

- Track all open application windows in an in-memory map keyed by window ID.
- Associate each window with its `webContentsId`, type (`main` or `thread`), and optional session ID.
- Provide lookup by window ID or session ID for targeted message delivery.
- Send IPC messages to a specific session's window or broadcast to all registered windows.

## Non-Goals

- Does not create or destroy windows; `BrowserWindow` creation is owned by `quick-window` and the main process.
- Does not persist window state across app restarts; `window-state` handles bounds persistence.
- Does not manage window focus, visibility, or z-order.

## Public Entry

- `index.ts`: exports `windowRegistryService`, `WindowEntry`, `WindowRegistryState`.
- `service.ts`: `windowRegistryService` singleton with `register()`, `unregister()`, `getById()`, `getBySessionId()`, `getAll()`, `sendToSession()`, `broadcast()`, `updateSessionId()`.
- `types.ts`: `WindowEntry` and `WindowRegistryState` interfaces.

## IPC / Events

None. This module is consumed internally by the main process to route messages to renderer windows.

## Safety Boundary

- `sendToSession()` and `broadcast()` check that `webContents` is not destroyed before sending, preventing crashes from stale references.
- No direct renderer access; messages go through Electron's `webContents.send()` channel.

## Verification

- `npm run typecheck`
- `npm run lint`
- Register a window, verify `getById()` and `getBySessionId()` return the correct entry.
- Unregister and confirm lookup returns `undefined`.

## Known Gaps

- No duplicate detection; registering the same ID twice silently overwrites the previous entry.
- `broadcast()` iterates all entries synchronously; no batching or priority ordering.
- Thread windows (`type: 'thread'`) are tracked but their lifecycle management is not enforced here.
