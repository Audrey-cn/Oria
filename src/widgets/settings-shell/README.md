# Settings Shell

## Responsibility

- Own the full-page Settings shell, canonical navigation, legacy deep-link resolution, and layout composition.
- Host feature panels until they are extracted into `features/*` modules.

## Non-Goals

- Does not own provider persistence, plugin registry, automation storage, or permission policy.
- Does not expose Electron APIs directly.

## Public Entry

- `index.ts`

## Extraction Plan

- Static Settings types now live in `model/types.ts`.
- Settings i18n now lives in `model/i18n.ts`.
- Shared field row UI now lives in `shared/ui/SettingsField.tsx`.
- Provider cards and model fetch UI now live in `features/model-management/ui/ModelManagementSection.tsx`.
- Next model-management step: move provider state and IPC handlers into a feature hook.
- Plugin registry UI now lives in `features/plugin-management/ui/PluginManagementSection.tsx`.
- Next plugin-management step: move plugin registry state and IPC handlers into a feature hook.
- Automation UI now lives in `features/automation-management/ui/AutomationManagementSection.tsx`.
- Permission controls now live in `features/permission-settings/ui/PermissionSettingsSection.tsx`.
- Data, Notifications, Shortcuts, and About pages live under `features/settings-maintenance`.
- Release navigation is exactly: General, Models, Permissions, Data & privacy, and Advanced.
- Legacy section ids resolve through `model/navigation.ts`; Account/Appearance/Notifications land on General, while Connections/Sub-agents/Integrations/SSH resolve to the External advisers view under Advanced.
- Memory, SSH, App Server, Device Key, and settings without verified runtime consumers remain hidden from the release surface. Their lower-level APIs are retained for compatibility and future completion.
- Scheduled task definitions and plugin management live under the Settings capability center; run outcomes surface through Inbox, and neither capability is duplicated as a primary sidebar destination.
- The private REST surface is named Local Control API and does not claim Codex App Server compatibility.
- Settings Shell owns layout, navigation, compatibility routing, and feature composition; persistence and runtime policy remain in stores/features.

## Verification

- `npm run typecheck`
- `npm run lint`
- `npm run check:boundaries`
- `npm run build`
- `npm run verify:ui:edge`
