# Session Store

## Responsibility

- Own Electron-side session persistence boundaries when session-specific storage is needed.

## Non-Goals

- Does not render session UI.
- Does not own generic database bootstrapping.

## Public Entry

- `index.ts`

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s build`
