# Execution policy

## Responsibility

Provides the Oria permission decision engine and process-local execution
authorization contracts. It normalizes permission requests, checks capability
availability, applies shell hardlines and literal user deny rules, matches
grants, applies run mode, and optionally asks a Smart Approval evaluator.
It also owns the approval queue's ordering and terminal-resolution model.

## Non-Goals

Does not execute commands or tools, register renderer IPC, implement an OS
sandbox, or govern the separate Hermes runtime permission protocol. A decision
is useful only when the calling execution surface enforces it. The command
parser intentionally rejects ambiguous or unsupported shell constructs; it is
not a complete interpreter for every shell dialect.

## Public Entry

[`index.ts`](index.ts) exports the module contracts. The main entry is
`NewCcPermissionEngine` in [`service.ts`](service.ts), with `setProfile`,
`getProfile`, `evaluate` and `resolvePrompt`. `PermissionRequest`,
`PermissionDecision` and `PolicyProfile` are defined in [`types.ts`](types.ts).

[`tool-registry/service.ts`](../tool-registry/service.ts) composes the production
engine with database grants/audits and `createSurfaceCapabilityResolver`.
[`tool-registry/approval-manager.ts`](../tool-registry/approval-manager.ts)
adapts tool requests, manages prompts and issues execution authorization.
Database persistence adapters live in
[`services/database-execution-policy.ts`](../../services/database-execution-policy.ts),
outside this module. A standalone engine defaults to in-memory grants, a no-op
audit store and no Smart Approval evaluator.

## Submodules

| Source                                                                                                                             | Responsibility                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`command-parser.ts`](command-parser.ts)                                                                                           | Bounded shell/structured command parsing, wrappers, substitutions and redirects.                                          |
| [`request-normalizer.ts`](request-normalizer.ts), [`surface-adapters.ts`](surface-adapters.ts)                                     | Canonical typed requests and host capability facts for shell, file, network, browser, desktop, MCP and subagent surfaces. |
| [`hardline-guard.ts`](hardline-guard.ts), [`dangerous-rules.ts`](dangerous-rules.ts), [`user-deny-policy.ts`](user-deny-policy.ts) | Deterministic shell denial and recoverable-risk rules.                                                                    |
| [`permission-grants.ts`](permission-grants.ts), [`unattended-policy.ts`](unattended-policy.ts)                                     | Exact grant scopes, matching and unattended invariants.                                                                   |
| [`smart-reviewer.ts`](smart-reviewer.ts), [`audit-recorder.ts`](audit-recorder.ts)                                                 | Bounded reviewer adapter and best-effort decision audit.                                                                  |
| [`approval-queue.ts`](approval-queue.ts)                                                                                           | Root session/run ordering, resolution claims and retained terminal outcomes.                                              |
| [`authorized-execution.ts`](authorized-execution.ts)                                                                               | Paired issuer/verifier, single-use tokens/receipts and request fingerprints.                                              |

## IPC / Events

This is an internal module with no registered IPC or push channels. The tool
registry and its approval manager own renderer-facing integration. Execution
tokens and receipts are opaque objects tracked by a paired authority's
`WeakMap`; serialized renderer objects cannot recreate them.

## Safety Boundary

The engine reparses shell source during normalization and takes run mode from
its acknowledged profile. Capability availability is always checked. Shell
hardlines and user deny rules run before grant or mode allowances in Strict,
Balanced (`standard`) and Trusted (`free`). Explicitly confirmed Full Auto
(`full-auto`) bypasses those policy interceptions. Strict prompts for effects;
Balanced allows safe reads and routine workspace writes, prompts for risky or
outside-workspace actions, and can use Smart Approval for bounded cautious actions. Reviewer absence,
timeout, error or malformed output escalates to a prompt; only a high-confidence
approve verdict permits automatic approval. Production composition currently
does not supply a Smart Approval evaluator.

Automation effects require an exact unattended grant in Strict, Balanced and
Trusted, except the safe file-read path. Full Auto bypasses the policy prompt. Unattended matching binds project, workspace, surface,
rule, target set, origins, expiry and policy version/fingerprint. Session grants
bind the root session and run. Prompt resolution requires the same pending
request identity and fingerprint, rechecks non-bypassable conditions, and
rejects replay. Allow-once resolution is itself the single use and does not
persist a second grant.

Authorization claims bind request, tool call, run, normalized rule, policy and
request fingerprint. Tokens are consumed into receipts; receipt consumption and
fan-out derivation enforce the paired process-local authority. Subagent boundary
handles are host-issued and tied to a live root run. Callers must supply trusted
owner/workspace/capability facts and consume the receipt at the actual effect.
Audit recording is deliberately best-effort and cannot be treated as an
execution or durability receipt.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/execution-policy-command-parser.test.ts tests/unit/execution-policy-rules.test.ts tests/unit/execution-policy-service.test.ts tests/unit/execution-policy-grants.test.ts tests/unit/execution-policy-approval-queue.test.ts tests/unit/execution-policy-surfaces.test.ts tests/unit/execution-policy-subagent-boundary.test.ts tests/unit/execution-policy-unattended-integration.test.ts tests/unit/authorized-execution.test.ts tests/unit/execution-policy-review-regressions.test.ts
```

Integration coverage also includes `tests/unit/execution-policy-shell-integration.test.ts`
and `tests/unit/database-execution-policy.test.ts`. These test local policy and
adapter enforcement, not a universal shell sandbox or live reviewer quality.
