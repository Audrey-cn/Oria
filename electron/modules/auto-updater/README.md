# Desktop updates

The main window asks for a check after startup and on demand in About. The main
process never schedules a download or an installation. In development, checks
return `unavailable` and do not contact GitHub.

## Release selection

`releases.ts` reads up to 100 recent public GitHub releases from Audrey-cn/Oria
without cookies or tokens. It selects the highest compatible semantic version.
Prerelease builds can see newer prereleases and stable releases. Stable builds
skip prereleases. Invalid or unavailable release data produces an error.

On installed Windows x64 NSIS and Linux x64 AppImage builds, a fresh
`electron-updater` provider is pinned to the selected tag. The manifest must
identify the same version and a single supported installer with matching
asset name, size and SHA-512 metadata. The updater verifies the actual download.
Missing or unusable metadata, unsupported packaging and macOS builds use the
[manual download page](https://github.com/Audrey-cn/Oria/releases).

## IPC and state

- `auto-updater:is-enabled` indicates whether packaged release checks are enabled.
- `auto-updater:check-for-updates` returns `available`, `current`, `error`,
  `unavailable`, `downloading` or `ready`. Only `canInstall: true` permits a download.
- `auto-updater:download-update` starts one transfer on request. A check during
  a transfer or while waiting for restart returns the current state.
- `auto-updater:quit-and-install` requires an explicit action after a verified
  download. The pending file is checked again against the manifest SHA-512
  immediately before installation. Normal quit never installs an update.

The three actions require the main window. Live renderers receive validated
availability, progress, completion and generic error events. Raw release notes,
installer paths and exception details stay out of IPC.

## Verification

Run `node_modules/.bin/vitest run tests/unit/oria-update-service.test.ts`
for offline checks using synthetic releases and simulated transfers.
