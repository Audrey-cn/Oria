# Session Entity

## Responsibility

- Own session, message, plan step, and project context types.
- Provide a stable domain entry for features and widgets that work with conversations.

## Non-Goals

- Does not own rendering.
- Does not own AgentBridge execution.

## Current Status

- Canonical session, message, mode, and project contracts now live in `entities/session/model/types.ts`.
- `modules/chat-shell/types.ts` remains as a compatibility facade for older imports during the split.

## Extraction Target

- Move session helpers out of `useChatSessions` once persistence boundaries are clearer.
- Keep run-related contracts in `entities/run`; session messages only reference them by public entity entry.
