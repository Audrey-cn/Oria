# ADR-0002: Self-Owned Core with Hermes Experience Parity

- Status: Superseded by ADR-0010
- Date: 2026-07-28

## Context

At decision time, New CC already ran its main turns through `packages/agent-core`, but active production code still relied on `@cline/core` for default tools and `@cline/shared` for model/tool types. Product copy also contained legacy descriptions such as “powered by the Cline SDK bridge”. This made the implementation boundary and product identity inconsistent. The P1 migration recorded by this ADR has since removed those active dependencies from the working implementation.

The locally installed Hermes is a heavily used and customized system rather than an upstream-default installation. Its combination of skills, memory, context continuity, delegation, automation, and coding workflows currently provides the strongest daily Agent experience available to the project owner.

## Decision

1. New CC Agent Core remains the sole Agent execution kernel and think→tool→observe loop; Electron remains the host-composition layer for desktop lifecycle, permissions, persistence, diff, and observability.
2. New CC will remove all active runtime dependencies on `@cline/*` through owned contracts and incremental replacements.
3. The customized local Hermes experience becomes the primary behavioral and product benchmark for the next development phase.
4. New CC will independently implement parity. Hermes is not embedded as the mandatory runtime and its source code is not copied.
5. Claude Code and Codex CLI may remain optional, manually triggered, read-only advisers behind bounded contracts, but cannot own New CC sessions, permissions, persistence, or product identity. Their full native experience remains a terminal workflow.
6. Parity is accepted through reproducible task outcomes and safety metrics, not feature-name matching.

## Consequences

### Positive

- Product identity, architecture, and user-facing copy converge on one owned core.
- The roadmap is driven by a proven daily experience rather than isolated feature requests.
- New CC preserves control over approvals, workspace boundaries, diffs, persistence, and UI behavior.
- Cline package upgrades no longer constrain the main runtime after migration completes.

### Negative

- New CC must own and maintain file, search, command, patch, model, and tool contracts previously supplied by Cline.
- Experience parity requires a benchmark harness and disciplined behavioral testing.
- The migration temporarily keeps compatibility adapters and duplicate types.
- Matching a customized local installation requires separating portable workflows from private configuration and memory.

## Guardrails

- Do not remove a Cline package until its runtime callers have owned replacements and focused tests.
- Do not rename a Cline-backed implementation to imply it is already independent.
- Do not store local Hermes credentials, memory contents, session transcripts, or private workspace data in fixtures.
- Preserve historical documents and third-party attribution; mark them historical instead of rewriting provenance.
- Every parity feature must preserve New CC's existing safety and review boundaries.
- External advisers must use progressive disclosure: no first-run promotion, no top-level settings identity, no persistent Composer prominence, and no automatic delegation.

## Execution reference

The implementation sequence and verification gates are defined in `docs/superpowers/plans/2026-07-28-self-owned-core-hermes-experience-parity.md`.
