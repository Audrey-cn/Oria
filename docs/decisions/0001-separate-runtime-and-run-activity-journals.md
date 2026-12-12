# ADR 0001: Separate runtime and run-activity journals

- Status: Accepted
- Date: 2026-07-22

## Context

The agent core persists ordered `RuntimeEvent` records for recovery and gap detection, while the
renderer persists normalized `AgentRunEvent` records for activity-history hydration. These payloads
have different schemas and retention keys. Storing both in `run_events` allowed token-level runtime
events to evict renderer records that the UI could actually parse.

## Decision

- Store normalized renderer activity in `run_events`.
- Store raw agent-core events in `runtime_events`.
- Retain the latest 80 rows independently in each journal.
- Append records incrementally in a transaction instead of deleting and rewriting the journal.
- Keep renderer streaming records stable by logical retention key and only upsert changed records.

## Consequences

The journals can evolve and compact independently without corrupting each other's retention. Existing
`run_events` rows remain readable; `runtime_events` is created with `CREATE TABLE IF NOT EXISTS` during
normal schema initialization. The file fallback gains a matching `runtimeEvents` collection.
