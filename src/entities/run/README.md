# Run Entity

## Responsibility

- Own Agent run state, run steps, run blocks, tool call state, terminal line state, and diff summaries.

## Non-Goals

- Does not own UI rendering.
- Does not own Electron-side event production.

## Current Status

- Canonical run, step, tool call, terminal, plan, and diff contracts now live in `entities/run/model/types.ts`.
- Run status translation helpers live in `entities/run/lib/runStatusText.ts`.
- `modules/chat-shell/types.ts` remains as a compatibility facade for older imports during the split.

## Extraction Target

- Keep AgentBridge event mapping behind a feature or model layer.
- Move run-state aggregation out of `chat-shell/hooks/useAgentActivity` when the execution feature boundary is ready.
