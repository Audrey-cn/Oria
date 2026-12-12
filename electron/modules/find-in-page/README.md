# Find in Page

## Responsibility

Native in-page search (Cmd/Ctrl+F) for the desktop shells. The renderer's
find bar drives Electron's `webContents.findInPage` over IPC so search works
on the rendered page — including virtualized transcripts — with native match
highlighting, instead of DOM `window.find` hacks.

## Fixed API

- `find-in-page:start` (invoke, `(query, options)`): runs `findInPage` on the
  sender's window. Options: `{ forward?: boolean; findNext?: boolean }`.
  An empty query stops the current find and clears highlights.
- `find-in-page:stop` (invoke): stops the find and clears the selection.
- `find-in-page:result` (main → renderer): forwards every `found-in-page`
  event as `{ requestId, activeMatchOrdinal, matches, finalUpdate }`.

## Lifecycle

Handlers resolve the requesting window via
`BrowserWindow.fromWebContents(event.sender)` so a Cmd+F in a secondary
window searches THAT window. A `found-in-page` forwarder is installed lazily
per sender `webContents` and removed when the sender is destroyed; results
are always sent back to the same sender. Guards: destroyed webContents are
no-ops, empty queries stop instead of searching (Electron rejects empty
search strings).

## Verification

- `tests/unit/find-in-page.test.ts` covers the pure guards, payload
  projection, forwarder lifecycle, and IPC handler routing.
- Run `npm run typecheck` and `npx vitest run tests/unit/preload-api-contract.test.ts`
  for bridge consistency.
