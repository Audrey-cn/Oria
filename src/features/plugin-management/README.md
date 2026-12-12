# Plugin Management

## Responsibility

- Own Settings UI for plugin registry, local plugin creation, enable/disable controls, and plugin error display.

## Non-Goals

- Does not execute plugin tools directly.
- Does not bypass tool permission or registry policy.

## Current Status

- Boundary created in Phase 2.
- Plugin registry list, local plugin form, enable/disable controls, and local remove action now live in `ui/PluginManagementSection.tsx`.
- Runtime state, section-open refresh, local plugin creation, enable/disable, remove confirmation, and Electron IPC handlers now live in `model/usePluginManagement.ts`.
- `SettingsPanel` should consume the hook result and should not own plugin registry state.
- Plugin cards show manifest details when `.codex-plugin/plugin.json` is available: permissions, tools, skills, commands, manifest name, and version.
- Plugin cards now show registered tool-registry capabilities for enabled plugins when `window.electronAPI.tool.getCapabilities()` is available.

## Extraction Targets

- Reference/local source filters.
- Execution adapters for registered plugin tools. Metadata registration is complete, but tool execution is still intentionally not implemented here.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- Electron IPC smoke: add local plugin -> list -> `tool.getCapabilities` -> remove -> capabilities clear.
