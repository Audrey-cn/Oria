# Zoom

## Responsibility

Window zoom trio for the renderer (F10 parity with the official Hermes
Desktop): `zoom.get` / `zoom.setPercent` / `zoom.onChanged`. Main owns
`webContents.setZoomLevel`, so the View menu items, the Ctrl/Cmd
shortcuts, the Ctrl+wheel gesture, and the Appearance "UI Scale" control all funnel through one clamped scale — factor base
1.2, level clamp [-9, 9], half-step 0.1, and a 100% default. The level is persisted device-locally in `zoom-state.json` under
`app.getPath('userData')` (primary store, survives crash recovery).
Ported from the official `zoom.ts` pure module and the `main.ts`
`setAndPersistZoomLevel` / `restorePersistedZoomLevel` /
`installZoomShortcuts` machinery.

## Fixed API

- `zoom:get` (invoke, `()`): replies `{ ok: true, level, percent }` for
  the asking window. A gone/destroyed sender window falls back to the
  ship default (official semantics — never an error).
- `zoom:set-percent` (send, `(percent)`): clamps through
  `percentToZoomLevel` (non-finite or ≤ 0 → ship default), then applies
  - notifies + persists through the single funnel.
- `zoom:changed` (main → renderer): `{ level, percent }` on EVERY zoom
  change — set-percent, menu items, keyboard shortcuts, Ctrl+wheel,
  restore-on-load, and lifecycle re-assert — so a renderer control can
  never drift from the applied level.

## Lifecycle

Every change funnels through `applyZoomLevel` (clamp → `setZoomLevel` →
notify, in that order) and then persists the clamped level atomically
(temp file → fsync → rename → directory fsync via `shared/durable-fs`).
Persistence is best-effort like the official: a disk failure logs and
never breaks the zoom UX. Restore on window creation reads the JSON
(any read/parse failure → ship default) on every `did-finish-load` —
not `once`, so crash-recovery reloads keep zoom — and re-asserts on
show/restore/resize/move transitions (Linux's noisy pair debounced by
100 ms).

Window wiring follows the official `ZOOM_WINDOW_CONFIG` contract: chat
windows (main + thread, created via `createAppWindow` in
`electron/app/main-window.ts`) are wired through
`installZoomOnAppWindow`; the Quick Entry composer opts out because it
sizes its own frameless OS window. The View menu items are custom click
handlers through the same funnel (labels and accelerators preserved:
`CmdOrCtrl+0` / `CmdOrCtrl+Plus` / `CmdOrCtrl+-`); a
`before-input-event` fallback catches any chord the menu does not
consume. Divergences from the official: no renderer-localStorage mirror
(Oria has no pre-JSON installs to migrate) and `zoom:get` adds the
Oria `ok` envelope flag.

## Verification

- `tests/unit/zoom-trio.test.ts` covers the official math table (clamp
  bounds, percent↔level round trips including the 100% default, non-finite/≤0
  → default, rounding), the apply-funnel order (set BEFORE notify,
  clamped payload), get fallback for a destroyed window, set-percent
  persist+notify, persistence round trip + corrupt-JSON → default, the
  window wiring (shortcuts, wheel, re-assert, restore), and the preload
  surface (exact channels/args/unsubscribe).
- Run `npm run typecheck` and `npx vitest run tests/unit/zoom-trio.test.ts`
  for bridge consistency.
