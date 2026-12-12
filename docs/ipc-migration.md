# IPC Migration: Deprecated Permission Fields

## Status

Complete. Canonical renderer settings now expose only
`runMode: 'standard' | 'free' | 'strict'`. Renderer and Electron permission
consumers derive behavior from `runMode` plus the run-mode profile mapping
instead of reading the five legacy fields.

## Removed Fields

| Field                   | Old type                              | Replaced by              |
| ----------------------- | ------------------------------------- | ------------------------ |
| `permissionMode`        | `'safe' \| 'cautious' \| 'dangerous'` | `runMode` profile lookup |
| `guardianMode`          | `'off' \| 'standard' \| 'strict'`     | `runMode` profile lookup |
| `shellConfirmation`     | `boolean`                             | `runMode` profile lookup |
| `fileWriteConfirmation` | `boolean`                             | `runMode` profile lookup |
| `autoApproveReadOnly`   | `boolean`                             | `runMode` profile lookup |

## Migration Details

- `AppSettings` and `AppSettingsSchema` are canonical and contain only
  `runMode`.
- Tool registry policy projection now stores `runMode`; it no longer carries
  `permissionMode`, `guardianMode`, `shellConfirmation`,
  `fileWriteConfirmation`, or `autoApproveReadOnly`.
- The workspace contract no longer carries a `permissionMode` field.
- The sandbox renderer API now exposes resource-isolation config only
  (`level`, `maxExecutionTimeMs`, `maxMemoryMb`) and no longer exposes the old
  permission-mode fields.

## Remaining Read-Only Migration Surface

There is no runtime IPC adapter for the deprecated fields. The only remaining
legacy surface is one-release persistence migration:

- `LegacyPermissionSettings` is an input-only compatibility type.
- `PersistedAppSettingsReadSchema` still accepts legacy keys while reading old
  local settings.
- `migrateStoredRunMode()` maps an exact legacy profile to a canonical
  `runMode`; ambiguous or incomplete records fail closed to `strict`.
- Writes through `canonicalSettingsRecord()` strip all legacy policy keys.

No settings database column migration is required. The permission-policy audit
table already stores the authoritative `run_mode`.

## Timeline

- v2.0 migration completed 2026-08-19.
- A later release can narrow or remove `LegacyPermissionSettings` and the
  permissive `PersistedAppSettingsReadSchema` after one successful canonical
  write has migrated existing local settings.
