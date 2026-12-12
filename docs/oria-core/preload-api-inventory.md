# Hermes Desktop Preload API Inventory

Documentation-only inventory of the exact API surface that the official Hermes
Desktop preload script exposes to its renderer, classified against New CC's
typed bridge. Produced by parity task **D2**; the parity map registers this
area as `planned` ("Inventory exact APIs before exposing new renderer
methods"). No code files were modified.

## Sources and method

- Official surface: `runtime/hermes-agent/apps/desktop/electron/preload.ts`
  (single `contextBridge.exposeInMainWorld('hermesDesktop', { ... })` call).
  Every row below was verified against that source; shapes are inferred from
  the preload call sites (the preload itself is untyped — argument names are
  reproduced verbatim, return kinds from IPC semantics: `invoke` = request /
  response, `send` = fire-and-forget, `on` = subscription returning an
  unsubscribe function).
- New CC typed bridge: `src/types/electron-api-oria-core.d.ts`
  (`ElectronAPI.hermes`, backed by `electron/modules/hermes-runtime/service.ts`),
  plus the existing New CC preload namespaces under `electron/preload-api/`
  (`core`, `filesystem`, `git-panel`, `worktree`, `terminal`, `notifications`,
  `logger`, `auto-updater`, `plugins`, ...) and main-process owners
  (`electron/app/deep-link.ts`, `electron/modules/window-state/`,
  `electron/modules/native-menu/`, `electron/modules/workspace-fs/`).

## Oria desktop IPC negotiation

Oria adds `electronAPI.oriaCore.getIpcProtocol()` outside the upstream counts.
The read-only `oria-engine:get-ipc-protocol` handler reports the running main
process's IPC version and capabilities without creating a session owner or
contacting the gateway. This version is independent of the app and gateway
versions. The renderer shares one successful negotiation per bridge instance.

In version 1, `capabilities.nullableSessionListProfile === true` permits
`listSessions({ profile: null })` for the default profile. A missing or false
flag uses the explicit `'default'` alias. Named profiles remain unchanged.
Omission requests the aggregate catalog and is never a scoped fallback.
An unknown version or malformed declaration stops scoped reads.

An older preload may lack the method. Only its exact null-validation failure
allows one retry with `'default'`. When a newer preload reaches an older main
that lacks this specific handler, the renderer uses the alias immediately.

## Counts

The preload exposes **164 leaf API methods**: 115 `ipcRenderer.invoke`
request/response methods, 20 `ipcRenderer.send` fire-and-forget methods, 28
`ipcRenderer.on` subscriptions (each returning an unsubscribe function), and 1
synchronous `webUtils.getPathForFile` wrapper. They are grouped into 16
namespaces/objects (`wakeIndicator`, `petOverlay`, `hud`, `quickEntry`,
`cloud`, `profile`, `dataUrlReadMax`, `settings`, `zoom`, `uninstall`,
`updates`, `themes`, `git`, `git.review`, `terminal`, plus top-level methods).
This document has **164 table rows**, one per leaf method.

## Classification legend

- `covered` — New CC already exposes an equivalent typed bridge method (owner cited).
- `needed` — capability is wanted by parity work but not bridged yet.
- `rejected` — would require a generic gateway passthrough, violates the
  narrow-typed-bridge rule (see parity map "Rejected Integration Paths"), or is
  superseded by New CC architecture such that adding the renderer method would
  be a dead or unsafe surface.
- `deferred` — needs OS permission / safety / product design first (voice,
  HUD, wake word, pet, quick entry, remote backend, cloud...).

---

## 1. Connection and backend lifecycle

| API                    | Shape                | Official purpose                                                       | Class      | New CC owner / rationale                                                                                                                                                                                                           |
| ---------------------- | -------------------- | ---------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getConnection`        | `(profile) → invoke` | Connection descriptor/state for a profile's backend                    | `covered`  | `ElectronAPI.hermes.getStatus()` / `getAuthority()` (`src/types/electron-api-oria-core.d.ts`, `electron/modules/hermes-runtime/service.ts`); shape differs, truthful local/remote/cloud status still partial per parity map        |
| `revalidateConnection` | `() → invoke`        | Re-probe backend connection health                                     | `covered`  | `ElectronAPI.hermes.revalidateConnection()` (`electron/modules/hermes-runtime/ipc.ts` + `service.ts`): truthful liveness read of the managed backend; no remote rebuild concept (`rebuilt: false`); consumed by `OriaEngineRepair` |
| `touchBackend`         | `(profile) → invoke` | Renderer keep-alive touch so the backend is not reclaimed              | `rejected` | Superseded: `electron/modules/hermes-runtime/supervisor.ts` owns lifecycle in the main process; a renderer keep-alive would add an unneeded renderer→backend lifecycle dependency                                                  |
| `getGatewayWsUrl`      | `(profile) → invoke` | Hand the renderer the raw gateway WebSocket URL to dial                | `rejected` | Violates narrow-typed-bridge rule: New CC's main process owns the gateway WS (`service.ts`); exposing the raw endpoint invites generic gateway traffic from the renderer                                                           |
| `onBackendExit`        | `(cb) → unsubscribe` | Backend process exited; renderer reacts                                | `covered`  | `ElectronAPI.hermes.onStatus` (states include `stopped`/`crashed`) + `getCrashForensics`                                                                                                                                           |
| `onConnectionApplied`  | `(cb) → unsubscribe` | Soft gateway-mode apply finished; renderer wipes sessions and re-dials | `deferred` | Belongs to the remote/connection-apply family, which needs the remote-backend design first (see section 9)                                                                                                                         |

## 2. Window management

| API                    | Shape                        | Official purpose                                               | Class     | New CC owner / rationale                                                                                                                                                                                     |
| ---------------------- | ---------------------------- | -------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openSessionWindow`    | `(sessionId, opts) → invoke` | Open a secondary window bound to a session                     | `covered` | `core.openThreadWindow(sessionId)` (`src/types/electron-api-core.d.ts`, `electron/preload-api/core.ts`)                                                                                                      |
| `openWindow`           | `() → invoke`                | Open/focus the main app window                                 | `covered` | Top-level `electronAPI.openWindow()` (`electron/preload-api/window-chrome.ts`, handler in `electron/ipc/app.ipc.ts` → `restorePrimaryWindow`)                                                                |
| `readWindowBelow`      | `() → invoke`                | Read what is under the app window (desktop-read for the agent) | `covered` | `ElectronAPI.hermes.readWindowBelow()` (`electron/modules/hermes-runtime/window-below.ts`, wired in `electron/modules/hermes-runtime/ipc.ts`)                                                                |
| `onWindowStateChanged` | `(cb) → unsubscribe`         | Maximize/fullscreen/restore changes for renderer chrome        | `covered` | Top-level `electronAPI.onWindowStateChanged()` (`electron/preload-api/window-chrome.ts`, `installWindowStatePush` in `electron/modules/window-chrome/ipc.ts`); consumed by `useWindowState` in `src/App.tsx` |

## 3. Ambient cues

| API               | Shape            | Official purpose                                 | Class      | New CC owner / rationale                                                                                |
| ----------------- | ---------------- | ------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------- |
| `claimAmbientCue` | `(key) → invoke` | Claim a named ambient cue so one surface owns it | `deferred` | Ambient/voice surface family; parity map defers voice & ambient pending OS-permission and safety design |

## 4. `wakeIndicator` namespace

| API                      | Shape                | Official purpose                  | Class      | New CC owner / rationale                                                                |
| ------------------------ | -------------------- | --------------------------------- | ---------- | --------------------------------------------------------------------------------------- |
| `wakeIndicator.getState` | `() → invoke`        | Current wake-word indicator state | `deferred` | Parity map: "Pet overlay and wake indicator" deferred, keep out of first parity program |
| `wakeIndicator.setState` | `(state) → send`     | Set wake-word indicator state     | `deferred` | Same as above                                                                           |
| `wakeIndicator.onState`  | `(cb) → unsubscribe` | Subscribe to wake-indicator state | `deferred` | Same as above                                                                           |

## 5. `petOverlay` namespace

| API                         | Shape                | Official purpose                                                   | Class      | New CC owner / rationale                                      |
| --------------------------- | -------------------- | ------------------------------------------------------------------ | ---------- | ------------------------------------------------------------- |
| `petOverlay.open`           | `(request) → invoke` | Open the pet overlay window (`{ bounds, screen }` → actual bounds) | `deferred` | Parity map: pet overlay deferred (no New CC Hermes owner yet) |
| `petOverlay.close`          | `() → invoke`        | Close the pet overlay                                              | `deferred` | Same as above                                                 |
| `petOverlay.setBounds`      | `(bounds) → send`    | Move/resize the overlay (drag)                                     | `deferred` | Same as above                                                 |
| `petOverlay.setIgnoreMouse` | `(ignore) → send`    | Click-through toggle                                               | `deferred` | Same as above                                                 |
| `petOverlay.setFocusable`   | `(focusable) → send` | Make overlay focusable while composer needs keys                   | `deferred` | Same as above                                                 |
| `petOverlay.pushState`      | `(payload) → send`   | Main renderer → overlay: push latest pet state                     | `deferred` | Same as above                                                 |
| `petOverlay.control`        | `(payload) → send`   | Overlay → main renderer: pop-in / composer submit                  | `deferred` | Same as above                                                 |
| `petOverlay.onState`        | `(cb) → unsubscribe` | Overlay subscribes to state pushes                                 | `deferred` | Same as above                                                 |
| `petOverlay.onControl`      | `(cb) → unsubscribe` | Main renderer subscribes to overlay control messages               | `deferred` | Same as above                                                 |

## 6. `hud` namespace (chrome-free floating chat)

| API                  | Shape                | Official purpose                                              | Class      | New CC owner / rationale                                                    |
| -------------------- | -------------------- | ------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------- |
| `hud.open`           | `(request) → invoke` | Open the HUD floating-bar window                              | `deferred` | Parity map: HUD deferred, requires separate OS permission and safety design |
| `hud.close`          | `() → invoke`        | Close the HUD                                                 | `deferred` | Same as above                                                               |
| `hud.setIgnoreMouse` | `(ignore) → send`    | HUD click-through toggle                                      | `deferred` | Same as above                                                               |
| `hud.moveBy`         | `(delta) → send`     | Move HUD by delta                                             | `deferred` | Same as above                                                               |
| `hud.setBounds`      | `(bounds) → send`    | Set HUD bounds                                                | `deferred` | Same as above                                                               |
| `hud.setVibrancy`    | `(on) → invoke`      | Toggle HUD vibrancy                                           | `deferred` | Same as above                                                               |
| `hud.setSession`     | `(sessionId) → send` | HUD tells main which session it shows (re-home on close)      | `deferred` | Same as above                                                               |
| `hud.onGoto`         | `(cb) → unsubscribe` | Main asks HUD to show a session                               | `deferred` | Same as above                                                               |
| `hud.onChanged`      | `(cb) → unsubscribe` | HUD open/close state for window toggles                       | `deferred` | Same as above                                                               |
| `hud.onCursor`       | `(cb) → unsubscribe` | Linux-only cursor position substitute for forwarded mousemove | `deferred` | Same as above                                                               |

## 7. `quickEntry` namespace (global-hotkey mini composer)

| API                      | Shape                | Official purpose                                                    | Class      | New CC owner / rationale                                                               |
| ------------------------ | -------------------- | ------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------- |
| `quickEntry.getSettings` | `() → invoke`        | Read persisted quick-entry settings (hotkey etc.)                   | `deferred` | Parity map: Quick Entry deferred, requires OS permission/safety design (global hotkey) |
| `quickEntry.setSettings` | `(patch) → invoke`   | Update quick-entry settings                                         | `deferred` | Same as above                                                                          |
| `quickEntry.submit`      | `(payload) → send`   | Quick window hands captured text back for submission                | `deferred` | Same as above                                                                          |
| `quickEntry.dismiss`     | `() → send`          | Dismiss the quick window                                            | `deferred` | Same as above                                                                          |
| `quickEntry.pushState`   | `(payload) → send`   | Primary renderer → quick window: connection state + recent sessions | `deferred` | Same as above                                                                          |
| `quickEntry.onState`     | `(cb) → unsubscribe` | Quick window subscribes to state pushes                             | `deferred` | Same as above                                                                          |
| `quickEntry.onSubmit`    | `(cb) → unsubscribe` | Primary renderer receives a quick-window submit                     | `deferred` | Same as above                                                                          |
| `quickEntry.onShown`     | `(cb) → unsubscribe` | Quick window told it was summoned (reset draft + refocus)           | `deferred` | Same as above                                                                          |

## 8. Boot progress

| API               | Shape                | Official purpose                         | Class     | New CC owner / rationale                                                                                                                                                                           |
| ----------------- | -------------------- | ---------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getBootProgress` | `() → invoke`        | Snapshot of staged backend boot progress | `covered` | `ElectronAPI.hermes.getStatus()` (+ `getCrashForensics`) in `src/types/electron-api-oria-core.d.ts`; New CC surfaces boot state via the runtime status model rather than staged-progress snapshots |
| `onBootProgress`  | `(cb) → unsubscribe` | Live boot-progress events                | `covered` | `ElectronAPI.hermes.onStatus` / `onEvent` push lifecycle transitions                                                                                                                               |

## 9. Connection config and SSH (remote backend family)

| API                           | Shape                  | Official purpose                          | Class      | New CC owner / rationale                                                                                                                                                                                   |
| ----------------------------- | ---------------------- | ----------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getConnectionConfig`         | `(profile) → invoke`   | Read a profile's remote/connection config | `deferred` | Remote Hermes backend is a separate milestone needing design first (gap analysis P5; parity map SSH row). New CC `electron/modules/ssh/` manages its own connection store, not official connection configs |
| `saveConnectionConfig`        | `(payload) → invoke`   | Save connection config                    | `deferred` | Same as above                                                                                                                                                                                              |
| `applyConnectionConfig`       | `(payload) → invoke`   | Apply config (soft gateway-mode swap)     | `deferred` | Same as above                                                                                                                                                                                              |
| `testConnectionConfig`        | `(payload) → invoke`   | Test a connection config                  | `deferred` | Same as above (New CC has its own truthful `ssh.test` probe for SSH connection entries, but not for official connection configs)                                                                           |
| `probeConnectionConfig`       | `(remoteUrl) → invoke` | Probe an existing remote URL              | `deferred` | Same as above                                                                                                                                                                                              |
| `oauthLoginConnectionConfig`  | `(remoteUrl) → invoke` | OAuth login against a remote              | `deferred` | Same as above; OAuth safety design belongs with the remote-backend milestone                                                                                                                               |
| `oauthLogoutConnectionConfig` | `(remoteUrl) → invoke` | OAuth logout against a remote             | `deferred` | Same as above                                                                                                                                                                                              |
| `sshConfigHosts`              | `() → invoke`          | List hosts from `~/.ssh/config`           | `deferred` | Same as above                                                                                                                                                                                              |
| `sshResolveHost`              | `(host) → invoke`      | Resolve an SSH host alias                 | `deferred` | Same as above                                                                                                                                                                                              |

## 10. `cloud` namespace (Hermes Cloud portal)

| API                 | Shape                     | Official purpose                                 | Class      | New CC owner / rationale                                                                                               |
| ------------------- | ------------------------- | ------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `cloud.status`      | `() → invoke`             | Hermes Cloud login status                        | `deferred` | No New CC Hermes Cloud topology and no parity-roadmap item; needs cloud product + auth/safety design before any bridge |
| `cloud.login`       | `() → invoke`             | Portal login                                     | `deferred` | Same as above                                                                                                          |
| `cloud.logout`      | `() → invoke`             | Portal logout                                    | `deferred` | Same as above                                                                                                          |
| `cloud.discover`    | `(org) → invoke`          | Discover cloud agents for an org                 | `deferred` | Same as above                                                                                                          |
| `cloud.agentSignIn` | `(dashboardUrl) → invoke` | Silent per-agent sign-in against a dashboard URL | `deferred` | Same as above                                                                                                          |

## 11. `profile` namespace

| API           | Shape             | Official purpose      | Class     | New CC owner / rationale                                                                                            |
| ------------- | ----------------- | --------------------- | --------- | ------------------------------------------------------------------------------------------------------------------- |
| `profile.get` | `() → invoke`     | Active profile name   | `covered` | `ElectronAPI.hermes.getProfileContext()` / `listProfiles()` (`src/types/electron-api-oria-core.d.ts`, `service.ts`) |
| `profile.set` | `(name) → invoke` | Switch active profile | `covered` | `ElectronAPI.hermes.setActiveProfile({ profile })`                                                                  |

## 12. Generic gateway passthrough

| API   | Shape                | Official purpose                                                            | Class      | New CC owner / rationale                                                                                                                                                                                                                                  |
| ----- | -------------------- | --------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api` | `(request) → invoke` | Generic passthrough: renderer sends arbitrary Hermes REST requests via main | `rejected` | Exactly the parity map "Rejected Integration Paths" row "Generic renderer gateway escape hatch": add narrow typed bridges instead of exposing arbitrary Hermes requests. New CC equivalent capability lives in the 151 typed `ElectronAPI.hermes` methods |

## 13. Notifications and session focus

| API                    | Shape                | Official purpose                                                                  | Class     | New CC owner / rationale                                                                                                     |
| ---------------------- | -------------------- | --------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `notify`               | `(payload) → invoke` | Show a native notification                                                        | `covered` | `notifications.show` (`src/types/electron-api-system.d.ts`, `electron/preload-api/notifications.ts`)                         |
| `onNotificationAction` | `(cb) → unsubscribe` | Notification click/action routed to renderer                                      | `covered` | `notifications.onNavigate` (open-session navigation)                                                                         |
| `onFocusSession`       | `(cb) → unsubscribe` | Main asks primary renderer to focus a session (notification click, other windows) | `covered` | Purpose distributed across `notifications.onNavigate` + `core.openThreadWindow` (each thread window is standalone in New CC) |

## 14. Voice / microphone

| API                       | Shape         | Official purpose                 | Class      | New CC owner / rationale                                                                                                                                                      |
| ------------------------- | ------------- | -------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requestMicrophoneAccess` | `() → invoke` | Request OS microphone permission | `deferred` | Parity map: voice deferred pending OS permission and safety design (New CC `voiceInput` bridge exists for push-to-talk but the Hermes voice-conversation surface is deferred) |

## 15. Files, clipboard, images

| API                        | Shape                  | Official purpose                                          | Class     | New CC owner / rationale                                                                                                                                                                                                            |
| -------------------------- | ---------------------- | --------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readFileText`             | `(filePath) → invoke`  | Read a file as text                                       | `covered` | `filesystem.readFile` (`electron/preload-api/filesystem.ts`)                                                                                                                                                                        |
| `readFileDataUrl`          | `(filePath) → invoke`  | Read a file as data URL (preview)                         | `covered` | `filesystem.readFileDataUrl(filePath, sessionId?)` (`electron/preload-api/filesystem.ts`, main owner `electron/modules/binary-read/`, image preview `src/modules/hermes-shell/components/HermesFilePreview.tsx`); landed 2026-08-19 |
| `readFileDataUrlForAttach` | `(filePath) → invoke`  | Read a file as data URL for attachment                    | `covered` | Same F6 module (`filesystem.readFileDataUrlForAttach`), fixed official 256 MiB attach cap independent of the Settings cap                                                                                                           |
| `dataUrlReadMax.get`       | `() → invoke`          | Max MB for data-URL reads                                 | `covered` | Same F6 module (`filesystem.dataUrlReadMax.get`); cap persisted in `userData/data-url-read-max.json` with the official 16 MB default                                                                                                |
| `dataUrlReadMax.set`       | `(maxMb) → invoke`     | Set max MB for data-URL reads                             | `covered` | Same F6 module (`filesystem.dataUrlReadMax:set`); official 1–4096 MB clamp, non-numeric input rejected, atomic persist                                                                                                              |
| `selectPaths`              | `(options) → invoke`   | Open-dialog path picker (files/dirs, options-driven)      | `covered` | `filesystem.selectWorkspace()` (directory) + `filesystem.selectFiles()` (files)                                                                                                                                                     |
| `selectSavePath`           | `(options) → invoke`   | Save-dialog path picker                                   | `covered` | `filesystem.saveFile(defaultPath, content)` (dialog + write combined)                                                                                                                                                               |
| `writeClipboard`           | `(text) → invoke`      | Write text to OS clipboard via main                       | `covered` | Top-level `writeClipboard(text)` (`electron/preload-api/clipboard.ts`, main owner `electron/modules/clipboard-bridge/`); official `String(text                                                                                      |     | '')` coercion; landed 2026-08-19 |
| `readClipboard`            | `() → invoke`          | Read OS clipboard via main                                | `covered` | Same F8 module (top-level `readClipboard()`); main-side read avoids the renderer focus gate                                                                                                                                         |
| `saveImageFromUrl`         | `(url) → invoke`       | Download an image URL to a local file                     | `covered` | Same F8 module (top-level `saveImageFromUrl(url)`); http/https only (hardened vs official `file:`/`data:` support), fixed 16 MB cap, atomic write; landed 2026-08-19                                                                |
| `saveImageBuffer`          | `(data, ext) → invoke` | Save raw image buffer to file                             | `covered` | `filesystem.saveClipboardFile(fileName, base64Data)` (`electron/preload-api/filesystem.ts`)                                                                                                                                         |
| `saveClipboardImage`       | `() → invoke`          | Save OS-clipboard image to file                           | `covered` | Composer paste path (`src/widgets/composer/ui/InputArea.tsx` reads `clipboardData.files` in renderer) + `filesystem.saveClipboardFile`                                                                                              |
| `getPathForFile`           | `(file) → string`      | Synchronous `webUtils.getPathForFile` for drag/drop files | `covered` | `plugins.getPathForFile` (`electron/preload-api/plugins.ts`)                                                                                                                                                                        |

## 16. Preview targets and file watching

| API                        | Shape                        | Official purpose                             | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                             |
| -------------------------- | ---------------------------- | -------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `normalizePreviewTarget`   | `(target, baseDir) → invoke` | Resolve a preview target against a base dir  | `covered` | `ElectronAPI.hermes.resolvePreviewTarget({ sessionId, target })` (`electron/modules/hermes-runtime/preview-target.ts`)                                                                                                                                                                                               |
| `watchPreviewFile`         | `(url) → invoke`             | Watch a preview file for changes             | `covered` | Top-level quartet `ElectronAPI.watchPreviewFile` (`electron/preload-api/preview-watch.ts`, main owner `electron/modules/preview-watch/`, live reload `src/modules/hermes-shell/hooks/usePreviewFileWatch.ts`); landed 2026-08-19                                                                                     |
| `watchDirectory`           | `(dir) → invoke`             | Watch a directory for changes                | `covered` | Same quartet (`ElectronAPI.watchDirectory`)                                                                                                                                                                                                                                                                          |
| `stopPreviewFileWatch`     | `(id) → invoke`              | Stop a watch by id                           | `covered` | Same quartet (`ElectronAPI.stopPreviewFileWatch`)                                                                                                                                                                                                                                                                    |
| `onPreviewFileChanged`     | `(cb) → unsubscribe`         | Watch events for preview reload              | `covered` | Same quartet (`ElectronAPI.onPreviewFileChanged`)                                                                                                                                                                                                                                                                    |
| `onClosePreviewRequested`  | `(cb) → unsubscribe`         | Menu/shortcut asks renderer to close preview | `covered` | F9 preview chrome: top-level `onClosePreviewRequested(cb)` (`electron/preload-api/preview-chrome.ts`, main owner `electron/modules/preview-chrome/`); ⌘W/Ctrl+W intercept → `preview:close-requested`, renderer decides tab-vs-window (`src/modules/hermes-shell/hooks/usePreviewCloseChrome.ts`); landed 2026-08-19 |
| `setPreviewShortcutActive` | `(active) → send`            | Enable/disable the preview shortcut          | `covered` | Same F9 module (top-level `setPreviewShortcutActive(active)` → `preview:set-shortcut-active`); main stores `Boolean(active)` in a module flag — vestigial in the official (written, never read), kept for surface parity; landed 2026-08-19                                                                          |
| `openPreviewInBrowser`     | `(url) → invoke`             | Open preview URL in system browser           | `covered` | `core.openExternalUrl` (`electron/preload-api/core.ts`)                                                                                                                                                                                                                                                              |

## 17. Window chrome, theming, system

| API                      | Shape                | Official purpose                                              | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | -------------------- | ------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setActiveWork`          | `(payload) → send`   | Report the renderer's active work to main (OS-level surfaces) | `covered` | Same window-chrome module (top-level `setActiveWork(payload)` → `chrome:set-active-work`); official `normalizeActiveWork` per-webContents registry + `mergeActiveWork` export for future quit-guard/stream-throttle consumers; renderer reports `{ count, titles }` from `useChatSessions` responding sessions (batch 14); landed 2026-08-20               |
| `setTitleBarTheme`       | `(payload) → send`   | Sync titlebar color with app theme                            | `covered` | Same window-chrome module (top-level `setTitleBarTheme(payload)` → `chrome:set-titlebar-theme`); official six-digit-hex validation + `setTitleBarOverlay` repaint on every open window (mac height 0 / WSLg skip / Win+Linux transparent bar); renderer reports `--app-bg`/`--t9` HSL colors as hex from `syncTitleBarTheme` (batch 14); landed 2026-08-20 |
| `setNativeTheme`         | `(mode) → send`      | Set native light/dark/system theme source                     | `covered` | F14 window chrome: top-level `setNativeTheme(mode)` (`electron/preload-api/window-chrome.ts`, module `electron/modules/window-chrome/`); THEME_SOURCES validation + `native-theme.json` persistence + cold-launch pin before the renderer; landed 2026-08-19                                                                                               |
| `setTranslucency`        | `(payload) → send`   | Window translucency/vibrancy                                  | `covered` | Same F14 module (top-level `setTranslucency(payload)` → `chrome:set-translucency`); official clamp + opacity mapping, `translucency.json` persistence, applied at window creation + re-applied to every open window on change; landed 2026-08-19                                                                                                           |
| `setKeepAwake`           | `(on) → send`        | powerSaveBlocker keep-awake                                   | `covered` | Same F14 module (top-level `setKeepAwake(on)` → `chrome:set-keep-awake`); one prevent-app-suspension blocker via the official `createKeepAwake` state machine, `keep-awake.json` persistence, ready-time restore; landed 2026-08-19                                                                                                                        |
| `zoom.get`               | `() → invoke`        | Current window zoom `{ level, percent }`                      | `covered` | `zoom` namespace (`electron/preload-api/zoom.ts`, module `electron/modules/zoom/`); persisted `zoom-state.json` + menu/shortcut/wheel funnel (F10); landed 2026-08-19                                                                                                                                                                                      |
| `zoom.setPercent`        | `(percent) → send`   | Set zoom percent                                              | `covered` | Same F10 `zoom` namespace; clamped + persisted + `zoom:changed` notify; landed 2026-08-19                                                                                                                                                                                                                                                                  |
| `zoom.onChanged`         | `(cb) → unsubscribe` | Zoom change events (incl. keyboard shortcuts)                 | `covered` | Same F10 `zoom` namespace; fires on menu/shortcut/wheel/restore changes; landed 2026-08-19                                                                                                                                                                                                                                                                 |
| `onOpenFolderRequested`  | `(cb) → unsubscribe` | Menu "Open Folder" → renderer flow                            | `covered` | F18 menu events: top-level `onOpenFolderRequested(cb)` (`electron/preload-api/menu-events.ts`); File > Open Folder… (no accelerator — rebindable ⌘O renderer keybind) → `menu:open-folder-requested`; consumers: hermes-shell `projectsController.addPath()` upsert, chat-shell `handleCreateProject` workspace flow; landed 2026-08-20                    |
| `onOpenUpdatesRequested` | `(cb) → unsubscribe` | Menu "Check for updates" → renderer panel                     | `covered` | Same F18 module (top-level `onOpenUpdatesRequested(cb)` → `menu:open-updates-requested`); Check for Updates… in mac app submenu after About / first Help item on Win+Linux → both shells open Settings on the About section; landed 2026-08-20                                                                                                             |

## 18. External links

| API              | Shape            | Official purpose                        | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ---------------- | --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openExternal`   | `(url) → invoke` | Open URL in system browser              | `covered` | `core.openExternalUrl`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fetchLinkTitle` | `(url) → invoke` | Fetch a URL's page title for link chips | `covered` | Flat top-level `fetchLinkTitle` (`electron/preload-api/link-title.ts`, module `electron/modules/link-title/`, channel `link-title:fetch`): official two-tier resolver — curl tier with official args + 96 KiB budget, hidden sandboxed BrowserWindow fallback on partitioned `hermes:link-titles` session, 500-entry LRU cache with inflight dedup, error/captcha title filtering, 240-char cap (F20); landed 2026-08-20. Renderer consumer landed the same day (batch 13): `@url:` directive chips resolve page titles through `useLinkTitle` (`src/modules/chat-shell/lib/linkTitle.ts`) with cache/dedupe/subscribers, failing back to the URL text |

## 19. Workspace and default directories

| API                              | Shape                  | Official purpose                          | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------- | ---------------------- | ----------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sanitizeWorkspaceCwd`           | `(cwd) → invoke`       | Normalize/validate a workspace cwd        | `covered` | Purpose owned by main: `electron/modules/workspace-fs/root-registry.ts` validates/realpaths workspace roots per window; no renderer method needed                                                                                                                                                                                                                                           |
| `settings.getDefaultProjectDir`  | `() → invoke`          | Default project directory                 | `covered` | `modelSettings.getDefaultProjectDir` (`electron/preload-api/model-settings.ts`, module `electron/modules/default-project-dir/`); official `project-dir.json` persistence, dir-exists read gate, `{ dir, defaultLabel, resolvedCwd }` shape (F16); landed 2026-08-20                                                                                                                         |
| `settings.setDefaultProjectDir`  | `(dir) → invoke`       | Set default project directory             | `covered` | Same F16 module (`modelSettings.setDefaultProjectDir`); trim-or-clear normalization, mkdir-before-persist, New CC error envelope with the official `Could not create directory:` wording; landed 2026-08-20                                                                                                                                                                                 |
| `settings.pickDefaultProjectDir` | `() → invoke`          | Pick default project directory via dialog | `covered` | Same F16 module (`modelSettings.pickDefaultProjectDir`); official dialog title/properties, seeded at the persisted dir else home; landed 2026-08-20                                                                                                                                                                                                                                         |
| `gitRoot`                        | `(startPath) → invoke` | Find the git root above a path            | `covered` | `filesystem.gitRoot` (`electron/preload-api/filesystem.ts`, handler + exported `findGitRoot` in `electron/ipc/filesystem.ipc.ts`); port of the official `git-root.ts` walk — 50-hop cap, `.git` existsSync probe, dir/file stat branch, stat-failure fallback — workspace-scoped via the read-style validator with fail-closed `null`, raw string-or-null contract (F23); landed 2026-08-20 |

## 20. Logs

| API             | Shape         | Official purpose                 | Class     | New CC owner / rationale                                                     |
| --------------- | ------------- | -------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `revealLogs`    | `() → invoke` | Reveal log files in file manager | `covered` | `logger.openLogFile` / `logger.getLogDir` (`electron/preload-api/logger.ts`) |
| `getRecentLogs` | `() → invoke` | Recent log lines                 | `covered` | `logger.getRecentLogs`                                                       |

## 21. Filesystem operations

| API                  | Shape                            | Official purpose                               | Class      | New CC owner / rationale                                                                                                                                                                                                       |
| -------------------- | -------------------------------- | ---------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `readDir`            | `(dirPath) → invoke`             | List a directory                               | `covered`  | `filesystem.readDirectory`                                                                                                                                                                                                     |
| `revealPath`         | `(targetPath) → invoke`          | Show item in file manager                      | `covered`  | `core.showItemInFolder`                                                                                                                                                                                                        |
| `openDir`            | `(dirPath) → invoke`             | Open a directory in the OS file manager/app    | `covered`  | `core.openFilePath`                                                                                                                                                                                                            |
| `desktopPluginsRoot` | `() → invoke`                    | Path to the official Desktop plugins directory | `deferred` | Official Desktop plugin ecosystem integration is not decided (gap analysis: plugins REST door evaluated after P1); New CC's own `electron/modules/plugins/` owns its own roots                                                 |
| `renamePath`         | `(targetPath, newName) → invoke` | Rename a file/directory                        | `covered`  | `filesystem.renamePath` (F12; official validation rules, workspace-scoped source, `{ success, error }` envelopes); landed 2026-08-19; UI consumer landed 2026-08-19 (f15 inline rename in the shared `FileExplorer`)           |
| `writeTextFile`      | `(filePath, content) → invoke`   | Write a text file                              | `covered`  | `filesystem.writeFile`                                                                                                                                                                                                         |
| `trashPath`          | `(targetPath) → invoke`          | Move a path to the OS trash                    | `covered`  | `filesystem.trashPath` (F12; `shell.trashItem` OS-trash, workspace-scoped, `{ success, error }` envelopes); landed 2026-08-19; UI consumer landed 2026-08-19 (f15 shared OS-trash confirm dialog in the shared `FileExplorer`) |

## 22. `git` namespace

| API                  | Shape                                        | Official purpose                             | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------- | -------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git.worktreeList`   | `(repoPath) → invoke`                        | List a repo's worktrees                      | `covered` | `gitPanel.listWorktrees({ sessionId })` (F24; `git-panel:list-worktrees` — official `git worktree list --porcelain` parsing + `{ path, branch, isMain, detached, locked }` mapping ported verbatim; session-scoped instead of repoPath, fail-closed `[]`); landed 2026-08-20                                                                                                                                                       |
| `git.worktreeAdd`    | `(repoPath, options) → invoke`               | Add a worktree                               | `covered` | `worktree.hermes.create(project)` (`electron/preload-api/worktree.ts`, `electron/modules/worktree/oria-core-task-coordinator.ts`)                                                                                                                                                                                                                                                                                                  |
| `git.worktreeRemove` | `(repoPath, worktreePath, options) → invoke` | Remove a worktree                            | `covered` | `worktree.hermes.delete` (+ `retryCleanup`)                                                                                                                                                                                                                                                                                                                                                                                        |
| `git.branchSwitch`   | `(repoPath, branch) → invoke`                | Switch branch                                | `covered` | `gitPanel.switchBranch` (`electron/preload-api/git-panel.ts`; session-scoped instead of repoPath)                                                                                                                                                                                                                                                                                                                                  |
| `git.branchList`     | `(repoPath) → invoke`                        | List branches                                | `covered` | `gitPanel.listBranches`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `git.baseBranchList` | `(repoPath) → invoke`                        | Branches eligible as base refs               | `covered` | `gitPanel.listBaseBranches({ sessionId })` (F24; `git-panel:list-base-branches` — official `for-each-ref` listing + origin/HEAD → init.defaultBranch → main/master default-branch chain ported verbatim; session-scoped instead of repoPath, fail-closed `[]`); landed 2026-08-20                                                                                                                                                  |
| `git.repoStatus`     | `(repoPath) → invoke`                        | Repo status (branch + changed files)         | `covered` | `gitPanel.getStatus({ sessionId })`                                                                                                                                                                                                                                                                                                                                                                                                |
| `git.fileDiff`       | `(repoPath, filePath) → invoke`              | Diff for one file                            | `covered` | `ElectronAPI.hermes.readWorkspaceFileDiff({ sessionId, filePath })`                                                                                                                                                                                                                                                                                                                                                                |
| `git.scanRepos`      | `(roots, options) → invoke`                  | Scan directories for git repos (repo picker) | `covered` | `gitPanel.scanRepos({ sessionId, roots, options })` (F25; `git-panel:scan-repos` — official `git-repo-scan.ts` depth-capped pure-fs walk ported verbatim: default depth 3, concurrency 32, junk-dir skip, `.git/HEAD` probe, root dedupe, empty roots → home, `enabled:false` no disk reads; session-authorized but workspace-lease-free because it scans renderer-supplied configured roots, fail-closed `[]`); landed 2026-08-20 |

## 23. `git.review` namespace

| API                        | Shape                                                   | Official purpose                                  | Class     | New CC owner / rationale                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------- | ------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git.review.list`          | `(repoPath, scope, baseRef) → invoke`                   | Changed files for a review scope                  | `covered` | `ElectronAPI.hermes.readWorkspaceChanges(sessionId)`                                                                                                                                                                                                                                                    |
| `git.review.diff`          | `(repoPath, filePath, scope, baseRef, staged) → invoke` | Review diff for one file                          | `covered` | `ElectronAPI.hermes.readWorkspaceFileDiff`                                                                                                                                                                                                                                                              |
| `git.review.stage`         | `(repoPath, filePath) → invoke`                         | Stage a file                                      | `covered` | `gitPanel.stage`                                                                                                                                                                                                                                                                                        |
| `git.review.unstage`       | `(repoPath, filePath) → invoke`                         | Unstage a file                                    | `covered` | `gitPanel.unstage`                                                                                                                                                                                                                                                                                      |
| `git.review.revert`        | `(repoPath, filePath) → invoke`                         | Revert a file's changes                           | `covered` | `gitPanel.revert({ sessionId, filePath })` (`git-panel:revert` — official checkout-HEAD + clean -fd flow ported; destructive, workspace-scoped via the session lease; fail-closed `{ ok: false, error }` only when both git restore commands fail, where official always reports ok); landed 2026-08-20 |
| `git.review.revParse`      | `(repoPath, ref) → invoke`                              | Resolve a ref to a SHA                            | `covered` | `gitPanel.revParse({ sessionId, ref })` (`git-panel:rev-parse` — official `git rev-parse` with HEAD default, fail-closed `null`; raw `string \| null` contract); landed 2026-08-20                                                                                                                      |
| `git.review.commit`        | `(repoPath, message, push) → invoke`                    | Commit (optionally push)                          | `covered` | `gitPanel.commit` + `gitPanel.push`                                                                                                                                                                                                                                                                     |
| `git.review.commitContext` | `(repoPath) → invoke`                                   | Context for the commit box (branch, staged state) | `covered` | `gitPanel.getStatus` provides branch + staged/changed files                                                                                                                                                                                                                                             |
| `git.review.push`          | `(repoPath) → invoke`                                   | Push                                              | `covered` | `gitPanel.push`                                                                                                                                                                                                                                                                                         |
| `git.review.shipInfo`      | `(repoPath) → invoke`                                   | "Ship" info (PR/readiness state)                  | `covered` | `gitPanel.shipInfo({ sessionId })` (`git-panel:ship-info` — official gh auth-status + pr-view flow, `{ ghReady, pr }`; gh missing/unauthenticated → `ghReady: false`); landed 2026-08-20                                                                                                                |
| `git.review.prList`        | `(repoPath, branches, numbers) → invoke`                | List PRs for branches                             | `covered` | `gitPanel.prList({ sessionId, branches, numbers })` (`git-panel:pr-list` — official 50-per-chunk GraphQL by branch/number with cross-repo filtering, caps 300; gh missing/no GitHub remote → `{ ghReady: false, prs: [] }`); landed 2026-08-20                                                          |
| `git.review.createPr`      | `(repoPath) → invoke`                                   | Create a PR                                       | `covered` | `gitPanel.createPr({ sessionId })` (`git-panel:create-pr` — push current branch then `gh pr create --fill`, returns `{ url }`; gh failure → typed `{ ok: false, error }`, never throws); landed 2026-08-20                                                                                              |

## 24. `terminal` namespace

| API                | Shape                    | Official purpose                              | Class     | New CC owner / rationale                                                            |
| ------------------ | ------------------------ | --------------------------------------------- | --------- | ----------------------------------------------------------------------------------- |
| `terminal.cwd`     | `(id) → invoke`          | Current cwd of a terminal                     | `covered` | `terminal.cwd` (`electron/preload-api/terminal.ts`); ported `readProcessCwd` helper |
| `terminal.dispose` | `(id) → invoke`          | Dispose a terminal                            | `covered` | `terminal.kill` (`electron/preload-api/terminal.ts`)                                |
| `terminal.resize`  | `(id, size) → invoke`    | Resize a terminal                             | `covered` | `terminal.resize`                                                                   |
| `terminal.start`   | `(options) → invoke`     | Start a terminal                              | `covered` | `terminal.create` / `terminal.createProject`                                        |
| `terminal.write`   | `(id, data) → invoke`    | Write input to a terminal                     | `covered` | `terminal.write`                                                                    |
| `terminal.onData`  | `(id, cb) → unsubscribe` | Terminal output stream (per-terminal channel) | `covered` | `terminal.onData` (single stream keyed by `sessionId` in payload)                   |
| `terminal.onExit`  | `(id, cb) → unsubscribe` | Terminal exit event                           | `covered` | `terminal.onExit`                                                                   |

## 25. Deep links

| API                   | Shape                | Official purpose                           | Class      | New CC owner / rationale                                                                                                                                                                                                            |
| --------------------- | -------------------- | ------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onDeepLink`          | `(cb) → unsubscribe` | Renderer receives `hermes://` deep links   | `rejected` | Superseded: New CC deep links are main-owned — `electron/app/deep-link.ts` parses `newcc://threads/<id>` and opens the thread window via `core.openThreadWindow`; replicating a renderer subscription model would be a dead surface |
| `signalDeepLinkReady` | `() → invoke`        | Renderer signals it can receive deep links | `rejected` | Superseded: readiness is owned by the main-process deep-link controller; no renderer handshake needed                                                                                                                               |

## 26. Power

| API                | Shape                | Official purpose                                         | Class      | New CC owner / rationale                                                                                                                           |
| ------------------ | -------------------- | -------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onPowerResume`    | `(cb) → unsubscribe` | System resumed from sleep; renderer revalidates          | `rejected` | Superseded: New CC renderers do not own connection revalidation — `supervisor.ts` manages lifecycle and `ElectronAPI.hermes.onStatus` pushes state |
| `getOnBattery`     | `() → invoke`        | AC vs battery (renderers slow backstop polls on battery) | `rejected` | No renderer backstop polling exists in New CC (event-driven typed bridge); nothing to optimize                                                     |
| `onBatteryChanged` | `(cb) → unsubscribe` | Battery transition events                                | `rejected` | Same as above                                                                                                                                      |

## 27. Bootstrap (first-launch install)

| API                      | Shape                | Official purpose                       | Class      | New CC owner / rationale                                                                        |
| ------------------------ | -------------------- | -------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `getBootstrapState`      | `() → invoke`        | Snapshot of first-launch install state | `rejected` | New CC has no installer (parity map: repair gate escalates to repair, "no installer in New CC") |
| `continueBootstrapLocal` | `() → invoke`        | Continue local install stage           | `rejected` | Same as above                                                                                   |
| `resetBootstrap`         | `() → invoke`        | Reset install state                    | `rejected` | Same as above                                                                                   |
| `repairBootstrap`        | `() → invoke`        | Repair the installation                | `rejected` | Same as above (repair lives in `OriaEngineRepair` + `hermes doctor` direct spawn instead)       |
| `cancelBootstrap`        | `() → invoke`        | Cancel install                         | `rejected` | Same as above                                                                                   |
| `onBootstrapEvent`       | `(cb) → unsubscribe` | Live install-stage events              | `rejected` | Same as above                                                                                   |

## 28. Version and remote display

| API                      | Shape         | Official purpose                   | Class      | New CC owner / rationale                                                                                                        |
| ------------------------ | ------------- | ---------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `getVersion`             | `() → invoke` | App version                        | `covered`  | `core.getAppVersion` (`electron/preload-api/core.ts`); runtime version also carried by `ElectronAPI.hermes.getStatus().version` |
| `getRemoteDisplayReason` | `() → invoke` | Why the remote-display UI is shown | `deferred` | Remote backend family — needs the remote design first (section 9)                                                               |

## 29. `uninstall` namespace

| API                 | Shape             | Official purpose               | Class      | New CC owner / rationale                                    |
| ------------------- | ----------------- | ------------------------------ | ---------- | ----------------------------------------------------------- |
| `uninstall.summary` | `() → invoke`     | What an uninstall would remove | `rejected` | No installer/uninstaller in New CC; would be a dead surface |
| `uninstall.run`     | `(mode) → invoke` | Run the uninstall              | `rejected` | Same as above                                               |

## 30. `updates` namespace

| API                  | Shape                | Official purpose                    | Class      | New CC owner / rationale                                                                                                                                                                         |
| -------------------- | -------------------- | ----------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `updates.check`      | `() → invoke`        | Check for updates                   | `covered`  | `autoUpdater.checkForUpdates` (`electron/preload-api/auto-updater.ts`)                                                                                                                           |
| `updates.apply`      | `(opts) → invoke`    | Download/apply an update            | `covered`  | `autoUpdater.downloadUpdate` + `quitAndInstall`                                                                                                                                                  |
| `updates.getBranch`  | `() → invoke`        | Current update channel (git branch) | `rejected` | New CC updates via `electron-updater` (check/download/install), which has no git-branch update-channel concept; exposing a branch surface would be a dead API (user-adopted rejection, batch 13) |
| `updates.setBranch`  | `(name) → invoke`    | Switch update channel               | `rejected` | Same as above; rejected with `updates.getBranch` (user-adopted, batch 13)                                                                                                                        |
| `updates.onProgress` | `(cb) → unsubscribe` | Update download progress            | `covered`  | `autoUpdater.onDownloadProgress` (+ `onUpdateAvailable` / `onUpdateDownloaded` / `onError`)                                                                                                      |

## 31. `themes` namespace (VS Code Marketplace themes)

| API                        | Shape              | Official purpose                    | Class    | New CC owner / rationale                                    |
| -------------------------- | ------------------ | ----------------------------------- | -------- | ----------------------------------------------------------- |
| `themes.fetchMarketplace`  | `(id) → invoke`    | Fetch one VS Code Marketplace theme | `needed` | Gap analysis W5: themes system missing from New CC settings |
| `themes.searchMarketplace` | `(query) → invoke` | Search VS Code Marketplace themes   | `needed` | Same as above                                               |

## 32. Find in page

| API              | Shape                       | Official purpose                                             | Class     | New CC owner / rationale                                                                                                                                                                         |
| ---------------- | --------------------------- | ------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `findInPage`     | `(query, options) → invoke` | `webContents.findInPage` on the sender's window (Cmd/Ctrl+F) | `covered` | Top-level trio `ElectronAPI.findInPage` (`electron/preload-api/find-in-page.ts`, main owner `electron/modules/find-in-page/`, floating bar `src/shared/ui/FindInPageBar.tsx`); landed 2026-08-19 |
| `stopFindInPage` | `() → invoke`               | Stop the in-page search                                      | `covered` | Same trio (`ElectronAPI.stopFindInPage`)                                                                                                                                                         |
| `onFoundInPage`  | `(cb) → unsubscribe`        | Find results stream                                          | `covered` | Same trio (`ElectronAPI.onFoundInPage`)                                                                                                                                                          |

---

## Summary

**Counts (164 leaf APIs total):**

| Classification | Count |
| -------------- | ----- |
| `covered`      | 95    |
| `needed`       | 2     |
| `rejected`     | 18    |
| `deferred`     | 49    |

Notes on the distribution:

- Most `covered` rows map official desktop surfaces onto New CC's existing
  typed namespaces (`filesystem`, `gitPanel`, `terminal`, `notifications`,
  `logger`, `autoUpdater`, `worktree.hermes`, `core`) and the
  `ElectronAPI.hermes` runtime bridge. Official repoPath-scoped git methods
  correspond to session-scoped New CC methods (session resolves the workspace).
- The big `deferred` blocks are exactly the parity-map deferred areas:
  voice/ambient/mic (1+1), wake indicator (3), pet overlay (9), HUD (10),
  Quick Entry (8), the remote connection-config/SSH family (9 + 2 satellites),
  Hermes Cloud (5), and the official Desktop plugins root (1).
- `rejected` rows are: the generic `api()` passthrough and `getGatewayWsUrl`
  (narrow-bridge rule), installer/bootstrap (6) and uninstall (2) surfaces
  (no installer in New CC), and renderer-lifecycle remnants superseded by
  main-process ownership (`touchBackend`, power events, deep-link handshake).

**Top 3 `needed` APIs recommended for the next typed-bridge slice:**

(The find-in-page trio — previous recommendation #1 — landed 2026-08-19 as
the native Cmd/Ctrl+F find bar, commit `099ef57c`. The preview file-watch
family — previous recommendation #2 — landed 2026-08-19 as the F4
watch-driven right-rail live reload: `electron/modules/preview-watch/` +
`ElectronAPI.watchPreviewFile` quartet + `usePreviewFileWatch`. Binary file
reads — previous recommendation #1 again — landed 2026-08-19 as the F6
binary-read bridge: `electron/modules/binary-read/` +
`filesystem.readFileDataUrl` / `readFileDataUrlForAttach` /
`dataUrlReadMax.get` / `dataUrlReadMax.set` + right-rail image preview in
`HermesFilePreview.tsx`. The clipboard trio — previous recommendation #1
again — landed 2026-08-19 as the F8 clipboard bridge:
`electron/modules/clipboard-bridge/` + top-level `writeClipboard` /
`readClipboard` / `saveImageFromUrl` (hardened http/https-only download with
a fixed 16 MB cap and atomic write).)

(The preview chrome pair — previous recommendation #1 — landed 2026-08-19
as the F9 preview-chrome bridge: `electron/modules/preview-chrome/` +
top-level `onClosePreviewRequested` / `setPreviewShortcutActive`, with the
⌘W/Ctrl+W intercept routing the close decision to the renderer and the
native-menu File>Close item rewired through the same request. The zoom trio
— previous recommendation #2 — landed 2026-08-19 as the F10 zoom bridge:
`electron/modules/zoom/` + namespaced `zoom.get` / `zoom.setPercent` /
`zoom.onChanged`, with device-local `zoom-state.json` persistence and the
menu/shortcut/wheel paths rewired through the official persist+notify
funnel. The Appearance "UI Scale" renderer control landed 2026-08-19 as the F13 settings row: `useZoomPercent` renderer mirror + preset `SegmentedControl` in the Appearance section of `SettingsPanel.tsx`, consuming the F10 bridge with no optimistic updates.)

(Filesystem trash/rename — previous recommendation #1 — landed 2026-08-19
as the F12 bridge: `filesystem.renamePath` / `filesystem.trashPath` in the
existing filesystem namespace (official validation rules, workspace-scoped
paths, `shell.trashItem` OS-trash semantics, `{ success, error }`
envelopes). The FilesTab row-action UI consumer landed 2026-08-19 as f15:
opt-in `fileActions` on the shared `FileExplorer` widget — hover
rename/delete affordances, VS Code-style inline rename (Enter/blur commit,
Esc cancel, unchanged-name no-write, error envelope keeps focus for retry),
one shared OS-trash confirm dialog, widget-local zh/en copy, fail-closed
when the bridge is absent; enabled on the files-browser surface via the
detail-panel `FilesTab` and inherited by the hermes-shell workspace view.)
