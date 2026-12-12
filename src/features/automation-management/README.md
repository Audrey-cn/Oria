# Automation Management

## Responsibility

- Own Settings UI for automation creation, editing, deletion, run-now actions, output display, and error display.

## Non-Goals

- Does not own the desktop scheduler implementation.
- Does not execute shell commands directly from renderer code.

## Current Status

- Boundary created in Phase 2.
- Codex-style split list, details rail, prompt-focused edit form, run-now action, previous runs, and error display live in `ui/AutomationManagementSection.tsx`.
- Runtime state, section-open refresh, interval validation, create/update/delete, enable/disable, run-now, and Electron IPC handlers now live in `model/useAutomationManagement.ts`.
- `SettingsPanel` should consume the hook result and should not own automation registry state.
- Automation runs append a bounded run history with started/finished timestamps, status, output, and error.
- The form now mirrors Codex's title/prompt body with compact footer controls for execution environment, project, schedule, model, and reasoning.
- Suggested automation templates mirror Codex's automation quick-start set and prefill prompt plus RRULE schedule.
- Previous runs are shown as Codex-style relative labels without the old all/success/error filter.

## Extraction Targets

- Future cron/heartbeat style scheduler.
- Per-automation permission policy preview once background execution approval is implemented.
- Real model/project/environment selectors once the automation runner exposes those choices.

The footer controls remain basic text/default selectors until those runtime enumerations exist. Do
not populate them with mock projects or models. Capability state is read from the backend product
protocol and should disable future-only actions rather than imply successful configuration.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- `cmd /c npm run -s verify:ui`
- Electron smoke: create/run/remove a temporary automation, verify previous runs, and confirm the full-window automation panel leaves the macOS traffic-light inset clear.
