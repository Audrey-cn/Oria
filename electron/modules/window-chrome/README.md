# Window Chrome

## Responsibility

Window-chrome bridge for the renderer (F14 + batch 14 parity with the
official Hermes Desktop top-level chrome sends): `setNativeTheme` /
`setTranslucency` / `setKeepAwake` / `setActiveWork` /
`setTitleBarTheme`. Main owns the OS-level levers —
`nativeTheme.themeSource`, the window opacity, and the one
`powerSaveBlocker` (plus the active-work registry and the native titlebar
overlay colors) — so the settings consumers all funnel through one
validated, persisted state per concern. Ported from the official
`main.ts` handlers (~L11245-11331), the theme/translucency persistence
block (~L706-796), and the `power-save.ts` `createKeepAwake` factory.

## Fixed API

- `chrome:set-native-theme` (send, `(mode)`): validates
  `mode ∈ {'dark','light','system'}` (official THEME_SOURCES set);
  invalid input is a silent no-op; a CHANGED source is applied to
  `nativeTheme.themeSource` and persisted.
- `chrome:set-translucency` (send, `(payload)`): clamps
  `payload.intensity` (round, [0,100], non-finite → 0); an unchanged
  value no-ops; a change persists and re-applies opacity to EVERY open
  window at runtime — no window recreation.
- `chrome:set-keep-awake` (send, `(on)`): `Boolean(on)` coercion, then
  the one machine-global blocker through the idempotent state machine
  (`prevent-app-suspension`); persists `{ on }` (write failure → log
  only, never throw).
- `chrome:set-active-work` (send, `({ count, titles })`): each renderer
  reports the turns it has in flight; main normalizes the payload
  (official `normalizeActiveWork`), keeps one entry per webContents id,
  and forgets it when that webContents is destroyed. `getMergedActiveWork()`
  exposes the merged picture for future quit-guard / stream-throttle
  consumers; no quit prompt is wired (Oria lifecycle owns its own
  graceful-quit cleanup).
- `chrome:set-titlebar-theme` (send, `({ background, foreground })`):
  validates both colors as six-digit hex (official `isHexColor`; invalid
  input is a silent no-op), then repaints the native overlay on every open
  window via `setTitleBarOverlay` (official options: macOS keeps the inset
  traffic lights with height 0, WSLg skips the overlay, Win/Linux paint the
  transparent bar with the renderer's symbol color). A missing /
  destroyed window or a build without `setTitleBarOverlay` is skipped;
  a throwing call is logged, never propagated.

## Lifecycle

Persistence lives in three JSON files under `app.getPath('userData')`
with the official names and shapes: `native-theme.json`
(`{ themeSource }`), `translucency.json` (`{ intensity }`),
`keep-awake.json` (`{ on }`). Writes are atomic (temp file → fsync →
rename → directory fsync via `shared/durable-fs`) and best-effort like
the official: a disk failure logs and never breaks the chrome UX. Reads
that fail fall back to the official defaults ('system' / 0 / off).

Cold-launch wiring mirrors the official timing:

- Native theme — pinned at IPC registration (`startPrimaryInstance`,
  BEFORE `app.whenReady()` and before any window exists), mirroring the
  official module-level pin so the first window paints natively correct
  before the renderer loads.
- Translucency — the persisted intensity is applied through the
  `opacity` BrowserWindow constructor option in `createAppWindow`
  (official `opacity: windowOpacity()`); runtime changes re-apply to all
  open windows.
- Keep awake — restored once the app is ready in
  `electron/app/lifecycle.ts` (`restoreWindowChromeState()`), because
  `powerSaveBlocker.start` needs app ready; the official restores it in
  its whenReady block.

Active-work and titlebar-theme carry no persistence: active work is a live
per-renderer registry, and the titlebar overlay is repainted on every theme
report (no cold-launch background reservation in Oria; the app is
macOS-first hiddenInset and paints its own chrome).

Opacity mapping is the official `1 - (intensity / 100) * 0.7`: 0 → 1
(fully opaque), 100 → the 0.3 usability floor. `setOpacity` is a no-op
on Linux, which is fine — it just stays opaque there. No renderer UI
this slice — the settings consumers (theme sync, translucency slider,
keep-awake toggle) are later slices; the bridge is renderer-ready.

## Verification

- `tests/unit/window-chrome.test.ts` covers the theme-source validation
  matrix (dark/light/system pass; others no-op), the unchanged-theme
  skip, the translucency clamp table (0/100 bounds, rounding, non-finite
  → 0, negative → 0, >100 → 100), the unchanged-intensity skip, the
  persist+apply-to-all-windows order, the destroyed-window guard, the
  keep-awake state machine (start once, stop, set-same no-op, Boolean
  coercion), persistence round trips + corrupt-JSON → defaults, and the
  preload surface (exact channels/args).
- Run `npm run typecheck` and
  `npx vitest run tests/unit/window-chrome.test.ts` for bridge
  consistency.
