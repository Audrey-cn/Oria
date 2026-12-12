# ADR 0009: Unified Permission Engine

- Status: Accepted
- Date: 2026-08-04
- Scope: Superseded by ADR-0010 for Hermes-owned runtime operations; retained for legacy migration
  surfaces and Electron-only effects

## Context

New CC previously accumulated overlapping consent decisions in tool classification, command
execution, sandbox configuration, workspace wrappers, plugin runners, and background automation.
Those paths could disagree about the same effect, made Run Mode difficult to explain, and allowed a
downstream component to reinterpret an upstream approval.

## Decision

`NewCcPermissionEngine` is the sole production authority for permission decisions. Every supported
surface creates the same canonical request and receives exactly one terminal disposition:
`allow | prompt | deny | unavailable`.

Evaluation is ordered: capability and OS facts, non-overridable hardline rules, explicit user
denials, exact grants, Run Mode, then bounded Smart Mode evaluation. A downstream executor may
validate structure and capability, but it may not create or broaden consent.

## Run Mode contract

- **Strict** automatically permits only metadata-safe reads and prompts for recoverable effects.
- **Standard** permits safe reads and bounded high-confidence Smart Mode results. Uncertain,
  unavailable, malformed, or evaluator-error cases fail closed to a prompt or structured
  unavailability.
- **Full access** skips New CC prompts for recoverable interactive effects. It does not override
  hardline denials, user denials, absent capabilities, OS permissions, or unattended consent.

The renderer sends one mode value and version. Workspace persistence and the long-lived permission
engine must acknowledge that exact version before the UI commits it. If either side fails, the
controller performs a rollback to the last acknowledged profile; rollback failure is surfaced as an
inconsistent-state error rather than hidden.

## Grants and execution

Every grant must be active, match its rule and surface, and match the exact canonical target set;
an optional expiry is honored when present. Once grants match request and tool-call identity.
Session grants match session and run identity. Always grants match the common rule, surface, and
exact target set. They may be durable grants, but do not implicitly acquire unattended scope.

Only unattended grants additionally require an exact project, canonical workspace, mandatory future
expiry, policy version/fingerprint, and exact network origins. Automation execution further scopes
that grant to the automation and capability. Full access does not authorize unattended execution.

An allowed decision issues an opaque, one-shot authorization token. Terminal adapters derive and
consume a receipt bound to the exact effect claims. A token or receipt cannot be replayed, widened,
or treated as a generic permission flag.

## Migration

The migration retires the executable allowlist, command-executor policy, sandbox consent rules,
independent workspace denials, plugin command consent, legacy per-setting permission setters, and
the Worker Dangerous Policy. Risk classification remains preview metadata only. Structural
workspace, sandbox, capability, and OS checks remain, but report facts to the single authority.

## Consequences

- Users see one explainable decision and one approval owner for each effect.
- All product surfaces share the same hardline and grant semantics.
- Unsupported capability is distinct from denial and cannot be bypassed by changing Run Mode.
- Adding a new effectful surface requires a canonical adapter and terminal receipt verification,
  not a new permission subsystem.

## Attribution

Selected permission-safety behavior was independently adapted in TypeScript after studying an
MIT-licensed external implementation. The license and scope statement are recorded in
`THIRD_PARTY_NOTICES.md`; the upstream Python runtime is not a New CC product dependency.
