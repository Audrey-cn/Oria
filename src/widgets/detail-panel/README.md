# Detail Panel Widget

## Responsibility

- Own the right-side workspace details for changes, preview, terminal, files, and the read-only Context/Timeline explorers.
- Progress remains the concise run summary and entry surface; Context and Timeline are real singleton Workspace tabs for retained evidence.

## Non-Goals

- Does not own run-state aggregation, terminal process management, or file diff calculation.

## Current Status

- Implementation moved to `widgets/detail-panel/ui/DetailSidePanel.tsx`.
- The widget is imported through `widgets/detail-panel`.
- It consumes run, terminal, and plan contracts from `entities/run`.
- It consumes project contracts from `entities/session`.

## Extraction Target

- Keep file diff operations behind Electron preload/change-tracker APIs.
- Move right-panel data loading helpers into feature/entity layers only when they become reusable outside this widget.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
