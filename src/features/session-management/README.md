# Session Management

## Responsibility

- Own stable session message factories and lightweight conversation helper copy.
- Generate plan-mode steps from the configured Agent response when available, with a deterministic local fallback when the Agent is unavailable or returns unparseable text.
- Keep user/assistant/welcome message creation consistent across session flows.

## Non-Goals

- Does not persist sessions.
- Does not call AgentBridge.
- Does not render chat UI.

## Current Status

- `useChatSessions` owns React state, persistence calls, and AgentBridge orchestration.
- Pure transformation helpers for session message/session updates now live in `model/` including:
  - user message construction + title/context updates
  - regeneration target truncation
  - plan approval transitions
  - assistant message transitions
- Plan approval now creates a visible Act-mode execution request from the approved steps instead of appending a local-only notice.
- Plan execution status is expected to be surfaced by the caller as run activity / status digest events, so the top-right progress inspector can show approved-plan running, completion, and failure states.
- New/plan response/message/agent-unconfigured copy is still grouped in this feature for consistency.

## Extraction Targets

- Keep this feature pure (data transforms only). Runtime I/O and orchestration remain in hooks/services.
- Keep plan-mode prompts tool-free and parse numbered/bulleted model output into actionable `PlanStep` items; only fall back to local generated steps when parsing fails.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
