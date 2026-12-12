# Binary Read

## Responsibility

Binary / data-URL file reads for the renderer (F6 parity with the official
Hermes Desktop): the right-rail image preview and attachment flows read
workspace files as base64 data URLs over IPC. Main owns the size budget —
the preview path honours a persisted MB cap (`data-url-read-max.json` under
`app.getPath('userData')`, official default 16 MB, clamp bounds 1–4096 MB),
and the dedicated attachment reader uses the fixed official 256 MiB upload
cap. Ported from the official `hardening.ts` (`clampDataUrlReadMaxMb`,
`dataUrlReadMaxBytesFromMb`, `readFileDataUrlForIpc`) and the `main.ts`
persistence/handler pair.

## Fixed API

- `filesystem:readFileDataUrl` (invoke, `(filePath, sessionId?)`): read a
  workspace file as `data:<mime>;base64,…` under the persisted cap. Replies
  `{ ok: true, dataUrl, mimeType, byteSize }` or
  `{ ok: false, code, error }`. Codes: `invalid-path`, `outside-workspace`,
  `file-too-large` (names the limit, never a partial data URL), `ENOENT`,
  `EISDIR`, `read-error`, …
- `filesystem:readFileDataUrlForAttach` (invoke, `(filePath, sessionId?)`):
  same read under the fixed 256 MiB attachment cap, independent of the
  Settings-configurable preview cap.
- `filesystem:dataUrlReadMax:get` (invoke, `()`): replies
  `{ ok: true, maxMb, defaultMaxMb, maxBytes }`.
- `filesystem:dataUrlReadMax:set` (invoke, `(maxMb)`): clamps finite
  numbers into the official bounds and persists atomically; non-numeric
  input is rejected with `{ ok: false, code: 'invalid-max-mb', error }`.

## Lifecycle

The cap is loaded once from userData at registration (any parse/read
failure falls back to the official default) and kept in memory; every read
computes its byte budget from the current value. `set` writes the JSON
atomically (temp file → fsync → rename → directory fsync via
`shared/durable-fs`) and only then updates the in-memory cap — a write
failure returns an error envelope and keeps the previous value.

Path trust matches `filesystem:readFile`: targets must resolve inside a
workspace root bound to the requesting webContents
(`workspace-fs/root-registry`). A `sessionId` argument scopes the read to
that session's bound root (hermes sessions bind via
`oria-core-runtime:activateWorkspace`); without one the sender's active
workspace root is used. Missing file, directory target, unreadable file,
and oversize files are fail-closed error envelopes — never a crash, never
a partial data URL.

## Verification

- `tests/unit/binary-read.test.ts` covers the pure helpers (clamp bounds
  incl. official default/min/max, byte budget, MIME map, data-URL
  assembly, size-exceeded envelope), the reader over an injected fs port
  (no real binary I/O timing), IPC routing (envelopes, invalid input,
  outside-workspace refusal, set/persist semantics), and the preload
  surface (exact channels/args).
- Run `npm run typecheck` and `npx vitest run tests/unit/binary-read.test.ts`
  for bridge consistency.
