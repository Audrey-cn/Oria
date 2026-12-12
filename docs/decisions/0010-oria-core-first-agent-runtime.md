# ADR-0010: Hermes-First Agent Runtime

- Status: Accepted
- Date: 2026-08-11
- Supersedes: ADR-0002 implementation-source boundary
- Narrows: ADR-0009 to legacy migration surfaces and Electron-only effects

## Context

New CC's self-developed Agent Core accumulated execution, tool, approval, session, recovery,
delegation, memory, and automation behavior that overlaps with Hermes while remaining less complete
in real long-running tasks. Continuing to independently recreate Hermes would retain two semantic
systems and make every Electron feature responsible for reconciling their differences.

The product decision is therefore to use the pinned, attributed Hermes distribution as the Agent
foundation while retaining New CC's Electron shell and genuinely desktop-specific enhancements.

## Decision

Hermes is the sole production Agent authority. New CC ships an attributed, version-pinned Hermes
distribution and adapts the Electron product shell to Hermes-native contracts, paths, lifecycle,
storage, approvals, and terminal outcomes.

The first source snapshot is Hermes `0.20.0` at commit
`fafbdd25ad0e81758df8d30ef34aceb1a8add647`. It is imported into
`runtime/hermes-agent` in this repository, accompanied by its MIT license, exact provenance,
dependency-lock identity, runtime digests, and an explicit localization ledger.

Electron owns application lifecycle, windows, updates, packaging, diagnostics, operating-system
permissions, and Electron-only integrations. Hermes owns Agent loops, providers, tools, approvals,
sessions, profiles, skills, plugins, memory, cron, delegation, recovery, and runtime data.

## No shadow runtime

New CC must not create a second writable session store, management registry, approval engine, tool
registry, or silent legacy-kernel fallback for a Hermes-owned domain. Renderer state is a disposable
projection of Hermes data and events; it cannot become an alternative source of truth.

The legacy `packages/agent-core`, `NewCcPermissionEngine`, legacy tool registry, and legacy session
database may remain temporarily for explicit migration work and read-only historical access. They
must not sit in series with Hermes, reinterpret Hermes approvals or outcomes, or receive automatic
fallback traffic. Final production registration is removed after capability reconciliation.

Hermes-native `HERMES_HOME`, profile behavior, storage formats, paths, and management operations are
authoritative. Electron management pages call Hermes-native interfaces instead of editing private
databases or copying skills/plugins into legacy New CC paths.

## Integration contract

Electron launches the bundled Python interpreter with Hermes' `tui_gateway.entry` module and uses
newline-framed JSON-RPC 2.0 over stdio. The application is not ready until Hermes emits
`gateway.ready`. Native Hermes events remain semantically distinct across IPC, including completion,
tools, approval, clarification, sudo, secrets, interruption, delegation, and process failure.

The UI uses Hermes terminal status as authority. A crash, interruption, timeout, or budget limit is
never transformed into successful completion, and a startup failure produces a repair state rather
than legacy-kernel fallback.

## Consequences

- New CC stops paying the cost of maintaining a less complete duplicate Agent runtime.
- The application becomes larger because it bundles Python and Hermes dependencies.
- Upstream Hermes updates require source-diff, upstream-test, localization, packaging, and Electron
  compatibility verification before a New CC release.
- Legacy New CC conversations remain readable but are not resumable as Hermes execution sessions.
- ADR-0002 remains historical evidence but no longer governs the implementation source boundary.
- ADR-0009 remains applicable to legacy migration surfaces and Electron-only effects, but it is not
  an approval authority for Hermes-owned runtime operations.

## Verification reference

The staged implementation and acceptance gates are defined in
`docs/superpowers/plans/2026-08-11-hermes-foundation-stage-0-1-runtime-shell.md` and the approved design
`docs/superpowers/specs/2026-08-11-hermes-foundation-migration-design.md`.
