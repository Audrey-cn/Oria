# Link Title

## Responsibility

F20 bridge: main-process `fetchLinkTitle` — a faithful port of the
official Hermes Desktop two-tier link-title resolver used by composer
link chips. Tier 1 fetches the URL with `curl` and parses `<title>`;
tier 2 (only when curl came back empty or with a known error/captcha
title) briefly loads the URL in a hidden, sandboxed, audio-muted
`BrowserWindow` on a cache-disabled partitioned session and reads the
page title. Ported from the official
`runtime/hermes-agent/apps/desktop/electron/main.ts` (~L4558-4848,
handler L11514) and `electron/link-title-window.ts`.

No renderer consumer in this slice — the official consumer is the
composer link-chip surface, a later slice; the bridge is renderer-ready.

## Fixed API

- `link-title:fetch` (invoke, `(url)`) → `Promise<string>`: the resolved
  page title, or `''` when unresolvable. Flat top-level preload member
  `fetchLinkTitle`, matching the official preload shape.

## Semantics (official, preserved)

- Canonical cache key: trim; empty → `''`; URL parse → host (leading
  `www.` stripped, lowercased) + pathname (`'/'` kept, trailing slashes
  trimmed) + search; parse failure → the raw trimmed string is the key.
- LRU cache of 500 titles (oldest-first eviction); concurrent fetches
  per key are deduped via an inflight map; the final result (even `''`)
  is cached.
- Tier 1: official curl argument list (Chrome UA, `--max-redirs 3`,
  `--max-time 5`, `--connect-timeout 4`, identity encoding, `--raw`),
  stdout capped at 96 KiB; spawn error or empty output → `''`.
- `usableTitle` drops titles matching the error/captcha regex; results
  are capped at 240 chars in both tiers.
- Tier 2: queue with 2 concurrent hidden-window jobs; partitioned
  session `oria-core:link-titles` (`cache: false`) created lazily only
  while the app is ready; blocked resource types (cspReport, font,
  imageset, media, object, ping, stylesheet) cancelled before the
  network fires; `will-download` items cancelled; audio muted on
  create; 8 s hard timer plus a re-arming 700 ms grace timer on
  `page-title-updated` / `did-finish-load`; main-frame `did-fail-load`
  → `''`; `loadURL` with the official Google referrer and UA.

## Ports and test seams

`index.ts` is pure logic over `LinkTitlePorts`: `spawnCurl` (tier-1
curl runner), `isAppReady`, `createLinkTitleSession`, and
`createLinkTitleWindow` (tier-2 factories). `createLinkTitleResolver`
owns per-instance cache/inflight/session/queue state, so
`tests/unit/link-title-bridge.test.ts` runs without Electron or
network. `ipc.ts` supplies the real adapters (node `spawn` with
`windowsHide: true`, `session.fromPartition`, hidden `BrowserWindow`)
and a `setLinkTitleResolverForTesting` override seam.

## Deviations from the official

- The official wraps the curl spawn options in
  `hiddenWindowsChildOptions()`; Oria passes `windowsHide: true`
  directly (documented no-op off Windows) — same observable behavior.
- Official module-level mutable state (cache, inflight, session, queue)
  lives per resolver instance behind `createLinkTitleResolver`.
- Official channel `oria-core:fetchLinkTitle` is exposed here as the
  Oria convention `link-title:fetch`.
