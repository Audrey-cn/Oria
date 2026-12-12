# ADR-0012: Hermes Native Turn Queue

- Status: Accepted
- Date: 2026-08-13
- Extends: ADR-0010 Hermes-First Agent Runtime

## Context

The production Hermes shell currently routes both ordinary Enter and
`Cmd/Ctrl+Enter` to active-turn Steer. A sortable queue exists in the Legacy New
CC shell, but it is Electron/renderer-owned and lacks the fencing needed for
safe renderer crash recovery. Hermes' existing busy-prompt queue is process
memory, has no stable editable item identity, and is cleared by Stop.

The confirmed product semantics require Queue, Steer, and Stop to remain
distinct: Queue creates a next turn, Steer changes the current turn at a safe
boundary, and Stop interrupts only the current turn while preserving and
pausing queued follow-ups.

## Decision

Hermes will own a durable, profile-scoped next-turn queue keyed by the durable
stored session identity. Queue items have stable IDs, ordered positions,
revisions, and fenced dispatch tokens. Hermes performs automatic advancement,
pause/resume, idempotent acknowledgement, and restart reconciliation.

Electron authorizes and adapts typed RPCs. The renderer displays Hermes queue
snapshots and sends compare-and-swap mutations. Neither Electron nor the
renderer owns queue dispatch, and New CC's Legacy `thread_turn_queue` is not a
production authority for Hermes sessions.

Stop places the session queue in `paused-by-stop` without deleting its items.
Normal completion advances an active queue. Turn failure or uncertain recovery
places it in `paused-by-error`. Continue queue and send-now are explicit and
have separate semantics.

The first delivery supports text-only queued turns. Attachment-bearing queued
turns require a later lifecycle design.

## Consequences

- Queue state survives renderer loss and Hermes restart without relying on a
  mounted component to dispatch work.
- Stale claimants cannot acknowledge or release a newer dispatch generation.
- Named profiles and identical public IDs remain isolated by durable authority.
- The current Hermes Steer-only Composer tests must be rewritten to express the
  confirmed Queue/Steer split.
- The Legacy queue may remain for Legacy-only behavior until a separately
  authorized cleanup, but it cannot mirror or drive Hermes production work.
- Queue migrations and recovery require additional Hermes schema and Gateway
  complexity, justified by the need for exact-once side-effect safety.

## Verification Reference

The data model, state machine, RPC behavior, recovery rules, UI semantics, and
acceptance matrix are defined in
`docs/superpowers/specs/2026-08-13-hermes-native-turn-queue-design.md`.
