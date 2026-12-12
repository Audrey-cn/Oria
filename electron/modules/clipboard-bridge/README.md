# Clipboard Bridge

## Responsibility

Clipboard trio bridge for the renderer (F8 parity with the official Hermes
Desktop): write text to the OS clipboard, read text from it, and download a
remote image to a user-chosen file. Main owns the clipboard, the network
fetch, the native save dialog, and the atomic write; the renderer only sees
`{ ok, ... }` envelopes. Ported from the official `main.ts`
(`oria-core:writeClipboard` / `oria-core:readClipboard` handlers, `saveImageFromUrl`
with its `filenameFromUrl` / `extensionForMimeType` helpers). Official
`saveClipboardImage` is OUT of scope for this slice.

Hardened relative to the official: `saveImageFromUrl` fetches only
`http:`/`https:` URLs and fails closed on every other scheme (`file:` /
`data:` included), so the fetch path cannot be aimed at local files or inline
payloads to exfiltrate them through the save dialog. Downloads are bounded by
a fixed 16 MB cap (the official has none; the bound reuses the official
default data-URL read budget also used by the F6 binary-read ship default),
and the write is atomic (temp file → fsync → rename → directory fsync), so a
failed save never leaves a partial image behind.

## Fixed API

- `clipboard:write` (invoke, `(text)`): coerces exactly like the official
  (`String(text || '')` — null/undefined/empty collapse to `''`) and writes
  to the OS clipboard. Replies `{ ok: true }` or
  `{ ok: false, code: 'clipboard-write-failed', error }`. Never throws.
- `clipboard:read` (invoke, `()`): replies `{ ok: true, text }` or
  `{ ok: false, code: 'clipboard-read-failed', error }`.
- `clipboard:saveImageFromUrl` (invoke, `(url)`): fetches the URL, shows the
  native save dialog (official title `Save Image`, default filename derived
  from the URL path or the fetched MIME type), and writes the file atomically.
  Replies `{ ok: true, saved: true, filePath }`, `{ ok: true, saved: false }`
  when the dialog is canceled, or `{ ok: false, code, error }`. Codes:
  `invalid-url`, `blocked-url-scheme` (anything but http/https),
  `fetch-failed`, `image-too-large` (names the 16 MB limit), `dialog-failed`,
  `write-failed`.
- `clipboard:savePngDataUrl` (invoke, `(dataUrl, title)`): Oria-native PNG
  save, independent of `saveImageFromUrl` (whose http/https-only gate is not
  loosened). Accepts only a self-contained `data:image/png;base64,…` payload
  up to 4 MB with a valid PNG signature and IEND terminator; `title` is a
  default-filename hint only. The main process re-validates and opens the
  native save dialog (`Save Image`), then writes atomically to the
  user-chosen path — the caller can never name a write path. Replies
  `{ ok: true, saved: true, filePath }`, `{ ok: true, saved: false }` when the
  dialog is canceled, or `{ ok: false, code: 'invalid-png' | 'dialog-failed' |
  'write-failed', error }`.

## Lifecycle

All four side-effect surfaces (clipboard, URL fetch, save dialog, file write)
are injected ports with real Electron/`node:` bindings; a test-only seam
(`setClipboardBridgePortsForTesting`) swaps in deterministic fakes. The
module keeps no state of its own. Validation order for a save is fail-closed
end to end: URL parse → scheme allow-list → fetch → size cap → dialog →
atomic write; any failure returns a coded envelope and nothing throws across
IPC. The renderer never receives raw buffers — the download stays in the main
process from fetch to disk.

## Verification

- `tests/unit/clipboard-bridge.test.ts` covers the pure helpers (official
  string coercion incl. null/undefined → `''`, envelope on port error, URL
  scheme validation fail-closed, size cap, filename/MIME derivation, dialog
  cancel → `saved: false`, write port receives the exact buffer/name), IPC
  routing (exact channels, envelopes), and the preload surface (exact
  channels/args). The same file covers `clipboard:savePngDataUrl` (PNG/size
  validation fail-closed, dialog-cancel → `saved: false` without a write,
  dialog/write error codes, title-hint filename, no caller-supplied path).
  No test touches the real clipboard, network, dialog, or
  disk.
- Run `npm run typecheck` and `npx vitest run tests/unit/clipboard-bridge.test.ts`
  for bridge consistency.
