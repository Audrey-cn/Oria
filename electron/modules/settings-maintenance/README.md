# Settings Maintenance

## Responsibility

- Export local application data (model settings, store, automations, plugins, MCP servers, agent kernels) to a JSON file chosen by the user via a save dialog.
- Bundle data files (`oria.db`, WAL/SHM, `oria-store.json`, proposal ledger) as base64 inside the export payload. Legacy files are included when the corresponding canonical store is absent.
- Restore bundled data files to a new offline user data directory. Legacy database, sidecar and store entries are restored under their Oria filenames.
- Redact secrets (API keys, tokens, passwords) from all exported data before writing to disk.
- Clear runtime cache directories (Chromium Cache, GPU Cache, Shader Cache, blob_storage, logs, Crashpad) from the user data folder.

## Non-Goals

- Settings values in the export's `data` object are outside the bundled-file restore.
- Does not manage application settings values; `model-settings` and `store` own those.
- Does not clear user data files (databases, config JSONs); only cache directories are removed.

## Public Entry

- `index.ts`: exports `registerSettingsMaintenanceIpc`, `clearRuntimeCache`, `exportLocalData`.
- `service.ts` implements `exportLocalData()`, `importData(bundlePath, destination)` and `clearRuntimeCache()`. Restore is a service API for offline use.
- `ipc.ts`: `registerSettingsMaintenanceIpc()` — registers IPC handlers.

## IPC / Events

- `settings-maintenance:export-data` — trigger the export flow; opens a native save dialog and writes the JSON bundle.
- `settings-maintenance:clear-cache` — remove safe cache directories and return the list of removed paths.

## Safety Boundary

- Secret redaction (`redactSecretFields`) strips fields matching `apikey`, `token`, `password`, `secret` patterns from all nested objects before export.
- `clearRuntimeCache` only removes directories listed in `SAFE_CACHE_PATHS`; a path validation (`isSafeCachePath`) ensures the resolved path is a direct child of `userData` with a whitelisted basename.
- The user must confirm the save dialog before any export file is written.

## Verification

- `npm run typecheck`
- `npm run lint`
- Call `exportLocalData()` and verify the output JSON contains no API key or token values.
- Call `clearRuntimeCache()` and confirm only cache directories under `userData` are removed.

## Known Gaps

- Database files (`.db`, `-wal`, `-shm`) are exported as raw base64 blobs without schema validation.
