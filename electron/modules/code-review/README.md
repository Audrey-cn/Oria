# Code Review

## Responsibility

- Run AI-powered code reviews over git diffs and persist findings as review sessions.
- Collect diffs across multiple scopes: uncommitted changes, staged-only (`git diff --cached`), branch vs base, specific commit, last 7/30 days.
- Confirm-before-send preview: `previewOnly: true` returns `preview { snapshotId, files, omitted, recipient, partial }` without calling the model; the follow-up call echoes `snapshotId` and is rejected when staged content changed. Workspace session and project ownership are checked in the main process (`workspaceSessionId`). Outcome separates `findings` / `no-issues` (explicit sentinel only) / `unparsed` / `partial`.
- The UI keeps `current-changes` for the whole project; `staged` only for "review the N staged files".
- Parse model output into structured findings with severity, checker category, confidence, file path, and line range.
- Track finding lifecycle: open, fixing, fixed, ignored.
- Provide an agent-facing review path (`reviewDiffForAgent`) that returns findings inline without database persistence.
- Clean up old sessions automatically (keeps the 20 most recent).

## Non-Goals

- Does not perform static analysis or linting itself; all analysis is delegated to an LLM via the configured model provider.
- Does not fix code; it identifies issues and suggestions for the user or agent to act on.
- Does not own model provider configuration; reads settings from `model-settings` service.
- Does not manage git operations beyond diff collection.

## Public Entry

- `service.ts`: `codeReviewService` -- `startReview`, `listSessions`, `getFindings`, `updateFindingStatus`, `reviewDiffForAgent`.
- `ipc.ts`: `registerCodeReviewIpc` -- registers all IPC handlers.
- `types.ts`: `StartReviewRequest`, `ReviewSession`, `ReviewFinding`, `ReviewSeverity`, `ReviewChecker`, `FindingStatus`, `ReviewScope`.
- `index.ts`: re-exports all public symbols.

## IPC / Events

IPC handlers registered via `registerCodeReviewIpc`:

- `code-review:start` -- start a new review session with a `StartReviewRequest`.
- `code-review:list-sessions` -- return all persisted review sessions.
- `code-review:get-findings` -- return findings for a given session ID.
- `code-review:update-finding` -- update a finding's status.

## Safety Boundary

- Git commands run with a timeout (10-30s) and max buffer limit (1-4 MB) to prevent hangs on large repos.
- Diffs are truncated to 16,000 characters before sending to the model.
- Model temperature is set to 0.2 for deterministic output.
- Old sessions are automatically pruned beyond 20 to bound database growth.

## Verification

- Start a review on a repo with uncommitted changes and verify findings are returned.
- List sessions and confirm the new session appears with status `completed`.
- Update a finding status to `fixed` and verify the change persists.
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- Finding parsing relies on the model outputting well-formed JSON; malformed output is silently skipped.
- No retry logic for model API failures; transient errors surface as empty findings.
- The `installTectonic` placeholder returns `false`; automatic engine installation is not implemented.
- Confidence field is optional; models that do not emit it produce findings without confidence metadata.
