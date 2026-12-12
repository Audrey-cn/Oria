# Run Activity

## Responsibility

- Convert raw Electron Agent run events into stable renderer activity snapshots.
- Build human-readable run steps, compact run blocks, latest event, running count, and aggregate status.
- Keep the main conversation output and the right-side progress panel on one shared interpretation of a run.

## Non-Goals

- Does not subscribe to Electron IPC directly.
- Does not render progress UI.
- Does not execute tools or mutate files.

## Current Status

- `normalizeRawRunEvent` converts unknown payload fields into safe display text and typed run event data.
- `buildRunActivity` derives `RunState`, compact `RunBlock[]`, latest event, and running flags from normalized events.
- `buildRunActivity` also accepts live hints for pending tool approval and active tool calls, so the Codex-style status popover can surface "waiting for approval" without scraping modal text or raw logs.
- `chat-shell/hooks/useAgentActivity` remains the React subscription hook, but pure transformation logic is owned here.

## Extraction Targets

- Move the IPC subscription hook here if another page needs the same runtime activity stream.
- Add focused unit tests for event ordering, terminal completion, failed steps, and diff summaries.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
