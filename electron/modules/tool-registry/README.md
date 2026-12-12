# Tool Registry

## Responsibility

- Assemble Oria-owned core tools and enabled plugin capabilities.
- Normalize a tool call into the canonical permission request used by `NewCcPermissionEngine`.
- Mediate owner-bound, FIFO approval prompts and issue one-shot authorization tokens/receipts.
- Expose capability metadata, durable grant administration, and non-authoritative risk previews.

## Non-Goals

- Does not maintain an independent command policy, workspace permission gate, or plugin approval
  authority.
- Does not treat risk classification, sandbox configuration, or an executable name as consent.
- Does not render approval or Settings UI.

## Unified Permission Flow

Every production effect follows one path:

1. The registry canonicalizes the surface, action, target, origin, workspace, and input fingerprint.
2. `NewCcPermissionEngine` evaluates capability facts, hardline rules, user denials, exact durable
   grants, and the active Run Mode.
3. `allow` issues an opaque one-shot authorization; `prompt` enters the owner-bound approval queue;
   `deny` and `unavailable` stop before execution.
4. The terminal executor consumes a receipt whose claims exactly match the authorized effect.

Approval actions are deny once, allow once, allow for the active session, create an exact durable
grant, and revoke an existing grant. Session or durable approval never becomes a broad tool-name or
command-prefix exception.

## Run Mode and Preview Metadata

The renderer submits only the canonical Run Mode (`strict`, `standard`, `free`, or `full-auto`) with a version.
The main process atomically compiles and acknowledges the resulting profile. Static risk helpers
remain available for display and tests, but are not execution authorities and cannot auto-approve a
production effect.

Full access does not authorize unattended execution (the legacy `free` identity is
now shown as Trusted). It removes Oria prompts for recoverable
interactive actions only; hardline denials, missing capabilities, OS controls, exact unattended
grants, and workspace identity remain enforced. Confirmed `full-auto` additionally
bypasses approval and risk policy interceptions; capability and OS constraints remain.

## Core Tools and Capabilities

`core-tools/` owns the local read, search, command, patch, automation, checkpoint, and related tool
implementations. Enabled plugin manifests contribute capability descriptors and handles. All core
and plugin effects enter the same unified permission flow; a plugin script or command does not run
through an additional consent policy.

File and workspace helpers may still canonicalize paths and reject malformed or structurally
impossible input. Those checks produce facts consumed by the permission engine; they do not infer
approval.

## Execution Audit

Permission decisions and plugin execution attempts are recorded with bounded metadata. The audit
distinguishes request, approval or rejection, execution completion, and error outcomes. It does not
store reusable authorization secrets.

## Verification

- `npm run typecheck`
- `npm run check:boundaries`
- `npx vitest run tests/unit/tool-approval-manager.test.ts`
- `npx vitest run tests/unit/authorized-execution.test.ts`
- `npx vitest run tests/unit/execution-policy-branding.test.ts`
