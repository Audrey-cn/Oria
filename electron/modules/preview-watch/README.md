# Preview Watch

## Responsibility

Watch-driven live reload for the right-rail preview (F4 parity with the
official Hermes Desktop). The renderer registers a watch on the file behind
an open preview; main watches the parent directory with `fs.watch`, filters
events to the target basename, debounces them 120ms, verifies the file still
exists, and emits `{ id, path, url }` back to the requesting window so the
preview reloads in place. Also provides the official `watchDirectory`
companion for directory entry churn.

## Fixed API

- `preview-watch:file` (invoke, `(urlOrPath)`): watch a file. Accepts an
  absolute path, a relative path, or a `file://` URL. Replies
  `{ ok: true, id, path }` or `{ ok: false, error }`. Watch ids are 12
  random base64url bytes — unguessable and map-owned.
- `preview-watch:directory` (invoke, `(dir)`): watch a directory for entry
  churn. The directory must exist and be a directory, otherwise
  `{ ok: false, error: 'Not a directory: …' }`.
- `preview-watch:stop` (invoke, `(id)`): stop a watch by id. Replies
  `{ ok: true, stopped }`; unknown ids return `stopped: false`.
- `preview-watch:changed` (main → renderer): debounced change event
  `{ id, path, url }` for the watch that fired.

## Lifecycle

Handlers resolve the requesting window via
`BrowserWindow.fromWebContents(event.sender)` and each sender webContents
gets its own registry, so change events forward to the window that created
the watch (find-in-page forwarder pattern). Destroying a sender closes its
watchers and clears their debounce timers; `closePreviewWatchers()` tears
down everything on `will-quit`. Guards: invalid/empty paths return an error
envelope (never a crash), destroyed webContents are no-op forwards, and
`stop`/teardown clear pending debounce timers before closing the OS watcher.

## Verification

- `tests/unit/preview-watch.test.ts` covers the pure registry semantics
  (debounce timing, basename filter, existence check, directory validation,
  stop-by-id, close-all), IPC routing (sender forwarding, fail-closed
  without a window), and the preload surface.
- Run `npm run typecheck` and `npx vitest run tests/unit/preview-watch.test.ts`
  for bridge consistency.
