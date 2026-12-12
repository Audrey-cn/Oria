# Settings Maintenance

## Responsibility

- Own maintenance-oriented Settings pages and their renderer-side interaction state.
- Keep Data, Shortcuts, and About pages readable, bilingual, and non-misleading.
- Preserve real controls for existing `AppSettings` fields and expose only actions backed by runtime services.

## Non-Goals

- Does not implement memory storage or shortcut rebinding.
- Does not own Electron service implementations; renderer sections may call their typed preload APIs.
- Does not own Settings navigation or modal layout.

## Current Status

- `DataSettingsSection` manages local-first data status, opens the desktop data directory, exports data, clears runtime caches, and manages archived conversations through typed desktop APIs.
- `ShortcutsSettingsSection` documents current keyboard flows. Low-frequency interface toggles such as line numbers live under Settings > Advanced > Interface details.
- `AboutSettingsSection` summarizes the product posture, current stack, and maintenance documentation role.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- `cmd /c npm run -s verify:ui`
