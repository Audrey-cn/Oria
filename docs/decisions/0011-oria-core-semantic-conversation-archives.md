# ADR-0011: Hermes Semantic Conversation Archives

- Status: Accepted
- Date: 2026-08-11
- Extends: ADR-0010 Hermes-First Agent Runtime

## Context

Hermes' native session archive is a non-destructive visibility flag. Its context compression reduces live model context but deliberately keeps original turns on disk and in full-text search. Permanent session deletion removes the remaining history. These behaviors leave a useful product gap: most users want to retain enough context to understand and continue old work without keeping every original message indefinitely.

Hermes Memory helps recover durable cross-session facts, but Memory is intentionally selective and cannot represent the complete session-specific narrative, artifacts, decisions, and unresolved work.

## Decision

Hermes will own a versioned semantic archive attached to a logical conversation. The archive is a detailed, structured, searchable snapshot intended to seed a new conversation. It is explicitly lossy and is never presented as exact transcript restoration.

Creation is user-initiated in the first release. A committed semantic archive starts a 30-day grace period during which the original source remains available. Hermes may purge the source only after revalidating that the artifact is complete, the source digest and lineage are unchanged, the conversation is inactive, and the user has not selected indefinite source retention.

After source purge, Hermes retains the semantic artifact and a lightweight session shell. Continuing from the archive creates a distinct session with archive provenance and normal current Memory loading. Ordinary archive remains a soft hide, and permanent deletion remains a separate confirmation that removes both semantic and raw data.

Exact cold storage is not automatic. Existing full export/import capabilities remain the opt-in path for conversations that require turn-by-turn recovery.

## Authority Boundary

Semantic archive persistence, generation, source digests, retention timestamps, source purge, Memory coordination, and continuation provenance are Hermes-owned. Electron/New CC uses Hermes-native interfaces and renders returned state. It must not create a renderer-owned archive registry or edit Hermes' private database directly.

Semantic archives are session-scoped artifacts, not global Memory entries. Archive creation may trigger Memory extraction, but archive completeness cannot depend on Memory being enabled or successful.

## Consequences

- Most archived work can be kept in a compact, useful form without building a mandatory cold-storage system.
- Users receive a reversible review period before lossy cleanup.
- Exact original messages cannot be recovered after source purge unless the user exported them separately.
- Logical database usage and raw-message FTS size decrease after purge, while physical SQLite file shrink remains a separate maintenance operation.
- Hermes gains a small, versioned session artifact surface and maintenance path; New CC remains a projection rather than a second data authority.
- Automatic refinement of ordinary archives, scheduled-run rollups, and mandatory lossless bundles remain deferred until demonstrated usage justifies them.

## Verification Reference

Detailed lifecycle, data model, safety fences, UI states, and acceptance tests are defined in `docs/superpowers/specs/2026-08-11-hermes-semantic-conversation-archive-design.md`.
