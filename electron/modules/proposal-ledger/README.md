# Proposal Ledger

## Responsibility

- Track agent proposals (memory entries or skill definitions) through a lifecycle: pending, approved, rejected, archived, applied.
- Generate deterministic proposal IDs from content hashes to deduplicate repeated submissions.
- Apply approved proposals: memory proposals are appended to `.oria/memory.md` (or the existing `.newcc/memory.md` when the primary file is absent); skill proposals write a `SKILL.md` draft file.
- Persist the ledger as `proposal-ledger.json` under Electron's production `userData` root (injected by the production factory).
- Support filtered listing by status, kind, and session ID.

## Non-Goals

- Does not render the proposal review UI; the renderer owns the approval/rejection interface.
- Does not evaluate or score proposals; all decisions come from the user or agent.
- Does not manage the actual memory or skill registries after a proposal is applied.
- Does not provide undo for applied proposals; applied state is final.

## Public Entry

- `service.ts`: `createProposalLedgerService` -- pure root-injected factory that returns a `ProposalLedgerService` instance with `recordProposal`, `decideProposal`, `applyProposal`, `getProposal`, `listProposals`.
- `production.ts`: resolves the shared Electron `userData` learning root and creates the production ledger service used by IPC and automatic learning.
- `ipc.ts`: `registerProposalLedgerIpc` -- registers all IPC handlers (uses a default service instance).
- `types.ts`: `ProposalKind`, `ProposalScope`, `ProposalStatus`, `ProposalDecision`, `ProposalRecordInput`, `ProposalLedgerItem`, `ProposalListFilter`, `ProposalApplyOptions`.
- `index.ts`: re-exports all public symbols.

## IPC / Events

IPC handlers registered via `registerProposalLedgerIpc`:

- `proposal-ledger:list` -- list proposals with optional filter (status, kind, sessionId).
- `proposal-ledger:record` -- record a new proposal or update an existing one (matched by content hash).
- `proposal-ledger:decide` -- set a proposal's decision (approved, rejected, archived).
- `proposal-ledger:apply` -- apply an approved proposal (writes file, marks as applied).

## Safety Boundary

- Proposal IDs are SHA-256 content hashes, preventing ID guessing or collision attacks.
- The store uses atomic write (write to `.tmp`, then rename) to prevent corruption on crash.
- `applyProposal` requires the proposal to be in `approved` status before writing files.
- Memory proposals with `scope: 'project'` require an explicit `workspaceRoot` in options; without it, application is refused.
- Skill draft paths are constrained to `skills/<slug>/SKILL.md` under the application root.

## Verification

- Record a proposal, verify it appears in `listProposals` with status `pending`.
- Decide it as `approved`, then apply it and verify the file was written and status changed to `applied`.
- Record the same proposal twice and verify the ID is stable (deduplication works).
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- No concurrent access protection; multiple IPC calls writing simultaneously could race on the JSON file.
- The slugify function for skill names is simplistic and may produce unexpected slugs for non-ASCII input.
- Applied memory entries are appended without deduplication; repeated apply on the same proposal would duplicate content.
- No migration strategy for the JSON store format; schema changes require manual file handling.
