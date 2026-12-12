# Permission Settings

## Responsibility

- Own Settings UI for the canonical Run Mode and evaluator-model presentation.
- Keep Run Mode in sync with the main-process permission engine through one versioned acknowledgement.
- Offer Strict, Balanced and Trusted as defaults for new conversations. Existing sessions keep their own policy.
- Keep Full Auto behind a separate persisted opt-in (`allowFullAutoMode`, default false) with an accessible risk confirmation.
- Expose Full Auto in the conversation shield only after that opt-in; hiding it never rewrites an existing session.
- Save the new-conversation default through the acknowledged settings API. Never rewrite native global execution policy from this selector.
- Keep evaluator selection and native allowlists inside Advanced safety rules.

## Non-Goals

- Does not decide tool risk in renderer code.
- Does not grant permissions outside the approved IPC path.
- Does not treat Full access as background or OS consent.
- Does not expose a durable-grant list or revoke client until a Hermes-native contract is designed.

## Current Status

- Boundary created in Phase 2.
- Presentation-only Run Mode labels live in `model/permissionModes.ts`.
- The Run Mode selector and evaluator-model control live in `ui/PermissionSettingsSection.tsx`.
- Hermes safety configuration remains owned by `SafetySettingsSection`.
- Local permission subpage state now lives in `model/usePermissionSettings.ts`.
- Canonical Run Mode updates flow through `useAppStore.setRunMode`; generic Settings writes cannot bypass its acknowledgement.
- New drafts inherit the default once and retain explicit permission choices. Their selected policy is acknowledged by the runtime before the first prompt is admitted.
- Opening an existing session only reads its permission state; changes to the new-conversation default never rewrite it.
- `useAppStore` calls only `window.electronAPI.tool.setRunMode` and commits after the exact mode/version acknowledgement.
- Electron `tool-registry` applies workspace compatibility and compiles the same long-lived permission engine atomically.

## Runtime Policy

- `strict` = Strict: approval for terminal commands and file writes; safe file reads remain automatic.
- `standard` = Balanced: read-only and routine workspace writes are automatic; risky actions and
  outside-workspace access require approval. Bounded cautious actions can use Smart Approval.
- `free` = Trusted: routine and cross-directory actions are automatic; irreversible hardlines and
  explicit denials remain. Previously persisted `free` values keep this behavior.
- `full-auto` = Full Auto: a separate explicitly confirmed value that bypasses approval prompts,
  high-risk hardlines, explicit deny rules, and Hermes terminal pre-execution security blocks.
  Capability availability, operating-system permissions, argument validity and file integrity remain
  properties of the underlying execution surface.
- Hermes stores `approvals.execution_policy` beside its native `approvals.mode`; the latter stays
  manual / smart / off / off for compatibility with the native session permission protocol.
- Trusted does not authorize unattended effects without the existing exact durable grant.
- Detailed approval behavior is compiled by `NewCcPermissionEngine`; the renderer does not compose
  policy fields.
- There is no durable-grant list/revoke client in this feature. Any future surface requires a Hermes-native authorization contract first.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- `cmd /c npm run -s verify:ui`
- Electron IPC smoke: set and read back the canonical Run Mode through preload.
- Focused test: `npx vitest run tests/unit/execution-policy-branding.test.ts`
