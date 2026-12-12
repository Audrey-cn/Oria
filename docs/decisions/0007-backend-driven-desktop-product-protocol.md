# ADR 0007: Backend-driven desktop product protocol

- Status: Accepted
- Date: 2026-08-01

## Context

The desktop renderer previously reconstructed product truth from database rows, display events,
component-local state and historical context packs. This allowed a completed task to remain
“running” after restart, and allowed the top context meter and Context panel to display different
model capacities. The embedded App Server amplified the problem by returning successful placeholder
responses for empty threads, settings and plugins.

Codex demonstrates the useful architectural property to align with: the backend owns typed thread,
turn, token-usage and capability state; the UI projects that state. New CC must preserve its own
runtime and contracts rather than copying proprietary implementation.

## Decision

1. `electron/modules/app-protocol` is the versioned, read-only product protocol boundary. It joins
   database records, the live kernel run, pending approvals, subagent tasks, active model metadata
   and capability health into `ThreadSnapshot`, `AppSnapshot` and `CapabilitySnapshot`.
2. Only a live kernel diagnostic may produce `ThreadStatus.active`. Persisted `turn.started` is
   historical evidence; after restart it cannot resurrect an active run. Persisted terminal events
   still determine the latest turn outcome.
3. The renderer consumes snapshots through `app-protocol:*` IPC. Legacy event inference remains a
   compatibility fallback only when the protocol is unavailable.
4. The current `ModelRuntimeProfile` is authoritative for context capacity. A historical context
   pack supplies usage and explainability, while both the top donut and Context panel resolve their
   denominator from the active profile.
5. App Server routes delegate to protocol and command ports. A missing command port returns a stable
   unavailable error; routes must never manufacture `sent`, enabled or empty-data success.
6. Incomplete product areas publish `available`, `limited` or `unavailable` plus exact supported
   actions and a future direction. Unavailable actions are not rendered as working controls.
7. Plugin discovery errors are scoped to registry, builtin catalog, marketplace or runtime action.
   One failed source does not clear data from other successful sources.

## Consequences

- Positive: one backend fact has one UI projection; restart reconciliation and context capacity are
  testable without component heuristics; external access and desktop UI share the same truth.
- Cost: snapshot polling is the first transport and adds bounded database reads. A future delta/event
  stream must preserve the same versioned snapshot contract and revision ordering.
- Limitation: capability presence is not proof of production completeness. SSH remains registry-only,
  voice input remains platform/basic, Buddy is a read-only subagent view, and remote connections are
  unavailable until their owning runtime exists.

## Verification

- `tests/unit/app-protocol-thread-snapshot.test.ts`
- `tests/unit/app-server-real-state.test.ts`
- `tests/unit/backend-ui-invariants.test.ts`
- `tests/electron/backend-driven-ui-parity.spec.ts`
- `npm run quality:ci`
