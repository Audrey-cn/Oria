# Model Settings Compatibility Facade

## Responsibility

- Preserve the existing `modules/model-settings` import path while Settings UI moves into `widgets/settings-shell`.
- Keep current callers stable during Phase 2.

## Non-Goals

- New Settings UI code should not be added here.
- Provider, plugin, automation, and permission logic should move into `features/*` modules over time.

## Public Entry

- `index.ts`

## Migration Notes

Current compatibility export:

```ts
export { SettingsPanel } from '../../widgets/settings-shell';
```

Future callers should import Settings UI from `widgets/settings-shell` directly once the transition is complete.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s build`
