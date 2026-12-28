# RPE workflow

See [component updates](../../../runtime/rpe-wheels/UPDATES.md) for the signed release channel, runtime selection and rollback.

## Responsibility

Owns the Oria parent job references and the trusted window-to-RPE Host bridge.
The separate Host owns proposals, confirmations, runs, cancellation arbitration,
recovery guards, helper verification, and artifact records. The renderer receives
projections of these facts, including an unconditional `businessRulesChecked: false`.

## Desktop review boundary

Oria Core registers up to four model-safe MCP tools in the submitting desktop turn’s
scope. The main process binds the server to the window owner, conversation,
workspace and managed database. When the model drafts an operation, Oria
re-reads it from the Host before attaching it to the conversation.

The native ProposalCard confirms the reviewed digest and generation. Running the
confirmed operation takes a separate user action. The Host performs execution
and verification. The proposal ledger projects the confirmation and run IDs,
and verification outcomes feed the local RSI archive.

## Reusing a verified choice

An explicit request to repeat a verified task can recover one choice within
the same profile, canonical workspace, capability and input structure. CSV
deduplication matches ordered, unique headers and keeps the first row. CSV
filtering can reuse the column and equality operator for a new literal supplied
by the user. Values never enter the recipe. A verified switch to another
operator retires the old equality choice for that table. JSON
normalization reuses only `pretty` or `minify`. Object order and array length
do not matter. Member names, value types and the set of array item shapes
affect the structural digest. The JSON recipe stores a digest and the style.
No file paths, JSON keys or contents are copied into that recipe.

Only named, regular, single-link inputs directly in the workspace qualify.
JSON reuse stops above 1 MiB, depth 32 or 16,000 nodes, and on duplicate
members. This limit concerns optional recall, not the Host's execution limits.
A new instruction wins over history. Three consecutive verified deliveries
with the same settings and version can produce a reviewable default. The
user must accept it separately. A newer verified correction, withdrawal or
incompatible evidence invalidates the previous series. Withdrawal requires
both an owned learned run and its latest active receipt in the vault. An
empty projection immediately after restart is expected.

The desktop turn exposes structured arguments for capabilities and draft
submission by default. Explicit tool deferral is respected. On a recognized
request to ask first when reuse fails, the RPE tool list for that admission
contains only capabilities. A follow-up answer gets a fresh tool list.
The Host validates any submitted evidence and still requires confirmation.
Paths outside the workspace and malformed evidence mappings fail MCP
preflight before an operation is allocated. A genuine unresolved request
that reaches the Host remains a clarification, never a confirmation.

## Sharing a verified recipe

A successful, owned desktop MCP receipt can share its current choice with one
other local profile in the same workspace. The recipient must explicitly ask
to use the shared rule. Normal turns keep their own defaults. Bot checkpoints,
rejected operations and hidden roster data never authorize a lookup. The model
gets only a structured parameter hint. The Host still requires confirmation.

The main process checks the live session reservation, active vault event, both
profiles' learning settings, and the current profile directories. The linkage
stores a revision and opaque fingerprints of the sender, recipient and receipt.
Saving or stopping a grant requires the displayed revision. Recreating a profile,
superseding or withdrawing the receipt, or exceeding 90 days prevents reuse.
A shared miss cannot silently fall back to local history. No files, credentials,
raw task prompts or past filter values travel with the grant.

## Public Entry

`index.ts` exports `registerRpeWorkflowIpc`, `createRpeWorkflowService`,
`createRpeHostCliRunner`, the runner port and public contracts. `types.ts` contains
only Host projections and parent linkage types. `electron/shared/rpe-workflow.ts`
holds the shared types for preload and renderer declarations, re-exported by
the module's `types.ts`. `default-service.ts`
constructs one application service with a managed user-data database path and
the bundled Hermes manifest version.

## IPC / Events

The `electronAPI.rpeWorkflow` preload exposes status, enablement, inspection,
review, execution and reconciliation. A `rpe-workflow:reviews-changed` event
refreshes the owner window's conversation cards after ledger updates.
Owner identity comes exclusively from `event.sender.id`.
The main process maps that ID to the window registry's stable `main` or
`thread:<session>` identity; the renderer cannot choose an owner key.

## Background Bot review

A completed Bot task can still have a proposal waiting for a decision. The
main window opens it from the task inbox through `claimBotProposal`. The IPC
handler accepts only the task ID and original operation ID. It loads the task
from the ledger, checks the native session, profile, canonical workspace and
Bot owner, and re-reads the original pending proposal from the Host. An
unverified tool hint only enables `checkBotReceipt`, a read-only refresh.

The source link can carry a `botClaim` with the task ID, destination owner key,
new session ID and, once known, child operation ID. The main process persists
the reservation before invoking Host handoff. It checks the child's lineage
and rejects inherited confirmation, execution or artifact facts. Only the
child review can request confirmation, and running requires another click.
Foreground decisions refresh the task receipt without changing its delivery
or acknowledgement. A cancelled child remains attached to its parent.

If the handoff response was lost, reopening the card looks for exactly one ID
in the managed Host database under the reserved owner, session, workspace and
parent identity. The Host must revalidate that ID and its lineage. A missing
or ambiguous match blocks the claim without issuing another handoff.

## Durable parent index and recovery

Development and older desktops use `userData/rpe-workflow/state.json`.
Packaged desktops with `desktop-v1/host.sqlite` use the sibling
`rpe-workflow/state-v1.json` index. The component manager commits the new
directory before publishing a staged copy of the original index. The service
waits for that generation to be checked before loading profiles, allowing
opt-in changes or using the Host. After a failed upgrade, different standalone
indexes are preserved and the workflow stays paused. Keep both copies for
review. Do not rename, merge or remove either one. After a completed upgrade,
changing the old index or database requires explicit consent to resume the
separate newer records. The version 1 JSON document contains:

```json
{
  "version": 1,
  "owners": [{ "key": "<main-generated UUID>", "identity": "main", "enabled": true }],
  "links": [
    {
      "ownerKey": "<same UUID>",
      "jobId": "<parent job UUID>",
      "operationId": "<RPE operation ID>",
      "sessionId": "<Hermes session ID>",
      "workspace": "/explicit/workspace",
      "createdAt": "2026-11-27T00:00:00.000Z"
    }
  ]
}
```

There are no proposals, digests, generations, approvals, run receipts,
cancellation/reconciliation results, artifacts or lifecycle states in this file.
Those remain exclusively in RPE SQLite. The service's richer linkage list is an
in-memory projection: restored records begin `unknown`, with empty Host facts,
until `show` reads the ledger. Enablement is per durable owner; disabling retains
the links and permits inspection, cancellation and reconciliation.

Writes use an exclusive `0600` temporary sibling, file `fsync`, close and atomic
`rename`; temporary files are removed on failure and never used for recovery.
Missing files start enabled (default-on) with no links. Invalid JSON, unsupported
versions, invalid records, duplicate identities/operation IDs/job IDs, or dangling
owner references reject the entire index, restore no opt-in or links, and fail
closed to disabled for new owners. A recovery notice is returned in status. Reads do not replace a corrupt file; an explicit
opt-in update writes a fresh validated index. RPE's database is never reset.
Opt-in changes commit to disk before changing the in-memory flag; a write failure
therefore cannot enable new drafts. If Host start succeeds but the parent-index
write fails, the service retains the operation in memory, reports `unknown` with
the persistence error, and instructs reconciliation instead of retrying start.

Each durable UUID becomes `newcc-owner-<UUID>` in Host commands. On restart,
the same trusted window registry identity binds to that UUID even if the
Electron sender ID or window-opening order changes. A profile cannot be bound
to two live senders; re-binding within one process requires the previous sender
to be destroyed, as checked in the main process. Other live windows keep
separate opt-in flags and task lists. Host ownership checks still apply to every
read/action, and forbidden projections discard all task facts.

For injected services without a trusted identity resolver, restored profiles
are claimed exclusively in saved order, once per service lifetime. This fallback
supports standalone single-window embedders/tests; the application always uses
the registry resolver. Omitting `statePath` explicitly provides the legacy
ephemeral service for isolated integrations/tests. `dispose()` fences further
service access; acknowledged synchronous writes require no shutdown flush. One
main-process singleton owns the file; multiple processes writing the same index
are not supported.

Conversation cards read the proposal ledger through the owner’s durable parent
references. The Host re-checks ownership, digest, and generation before it
accepts confirmation. The receipt action re-reads the Host’s current state.

The JSON index and Host SQLite are separate transactions. For a regular start,
a crash after Host acceptance but before Oria receives and persists its operation
ID can leave an unindexed operation. Reserved Bot claims have the scoped
lookup above. Managed MCP conversations also reserve a Host session before
launch. Reopening their review list can recover a pending proposal after
the owner, profile and workspace have been matched. Oria does not retry an
uncertain start or migrate N1's
lost in-memory references. Corrupt-index recovery likewise cannot reconstruct
lost parent references from the Host ledger.

## Safety Boundary

Enablement defaults on per window owner; a persisted setting always wins, and a
corrupt index fails closed to disabled (see recovery above). Disabling blocks new
drafts while retaining access to existing tasks and artifacts. Confirmation uses a per-operation single-flight
guard and an authoritative Host re-read of ownership, digest, generation and
confirmability before a trusted action is constructed. Cancellation never
assumes success after a timeout; reconcile only reads authoritative facts.

Packaged builds run Host and MCP with the same bundled Oria Engine Python.
The build installs the four hash-pinned, pure-Python wheels in
`runtime/rpe-wheels/` offline, before sealing the runtime tree. Both transports
use isolated Python and ignore ambient RPE source and interpreter overrides in
packaged builds. No dependency is installed at application startup.

In development the main process may set `NEW_CC_RPE_PYTHON` to an absolute
interpreter path and `NEW_CC_RPE_SOURCE_ROOT` to an editable checkout's
`src` directory. A source override must match the isolated interpreter's
actual import. With neither variable set, a provisioned sibling
`../rpe-harness/.venv` is used when present, followed by bundled Python.
The bridge never creates a nested virtual environment. The Host database is
`userData/rpe-workflow/host.sqlite`. The renderer controls none of these paths.
Commands use `execFile`, isolated Python, bounded I/O and timeouts, an environment
allowlist and no shell. Missing worker dependencies disable new operations.
Existing operations can still be inspected, reconciled or cancelled if the
Host supports those commands. Per-owner capability probes are coalesced and
cached for 60 seconds on success and 5 seconds on failure during chat. Every
turn still binds the current owner, conversation and real workspace.

## Verification

Focused service tests cover ownership, enablement, authoritative stale checks,
confirmation single-flight, cancellation uncertainty and reconcile. A real
subprocess smoke uses a temporary database/workspace and the reference RPE
source and its provisioned interpreter. It records the real
XLSX adapter outcome and also verifies successful confirmation/cancel/reconcile
using the Host's built-in JSON capability, without widening the renderer API.
Runner regressions distinguish complete lifecycle JSON on the Host's normal
exit code 1 from timeouts, signals, overflow and malformed/partial responses.
IPC tests exercise
strict schemas and sender identity. Panel tests exercise the three steps,
unresolved boundaries, cancellation, reconcile and fresh-workbook reset. Durable
tests cover service/IPC restart with changed sender IDs, stable window identities,
concurrent-window isolation, disabled-owner history, corrupt/missing files,
write failures, thin JSON contents and authoritative Host hydration. Panel
regressions cover automatic session reload, history switching, latest-active
selection, failed hydration and session-wide unresolved-task guards.
Both package verification commands require a real MCP proposal, Host adoption,
confirmation and execution, then read the published JSON and the Host receipt.
Default-service tests cover sibling discovery and bundled interpreter selection; browser-mock tests cover default-on preview metadata and explicit
opt-out without Host availability.

Run `npm run typecheck`, `npm run lint`, `npm run check:boundaries`,
`npm run verify:ipc`, `npm run build`, then:

```sh
npx vitest run tests/unit/rpe-workflow-service.test.ts tests/unit/rpe-workflow-ipc.test.ts tests/unit/rpe-workflow-runner.test.ts tests/unit/rpe-workflow-default-service.test.ts tests/unit/rpe-workflow-browser-mock.test.ts
npx tsc -b --pretty false
```

Desktop smoke: open the explicit Workbook export / listing entry in a Hermes
session with a workspace (the package is enabled by default), submit a draft,
inspect sources and defaults, confirm, then cancel/reconcile. Ordinary chat remains independent.
`npm run verify:electron` is the repository's broader desktop verification gate.

## Known Gaps

Oria presents Host verification facts and leaves business validation to the
reviewer. Concurrent window owners retain separate proposal access.
The reference Host currently reports its XLSX adapter as unbound, so a real XLSX
draft returns `unsupported` until the independent RPE installation has a reviewed
binding. This module does not install or simulate that adapter. The deterministic
panel requires users to explicitly narrow their goal to the displayed mode,
sheet and output controls; it does not claim to interpret arbitrary prose.
The browser mock defaults on and advertises sample capability metadata, but
still reports Host unavailable and produces no execution receipts.

## Experimental scoped JSON turns

A desktop turn can opt in by placing one of these commands in the user message.
Supply the record separately for preview. A preview does not grant file-reading rights.

```text
[RPE] preview input.json
[RPE] pretty input.json output.json
[RPE] minify input.json result.json
```

Only the two exact copy forms allow a proposal. Use different workspace-root JSON
basenames without spaces. Other messages starting with the marker, including
incomplete requests, restrict this RPE connection to capabilities. Ordinary chat
and Bot turns retain their existing behavior. This policy does not cover shell
tools or unrelated MCP servers.

The desktop passes a digest of the trimmed copy command or the literal preview
mode to a fresh RPE stdio server. The gateway preserves this launch restriction
across queue restore. The server checks the quoted command, capability, style,
paths and constraints before creating a proposal. Confirmation and execution
remain separate Host actions. The digest commits to the command but does not
authenticate a caller. Trust depends on the desktop controlling process launch.

Requires a compatible RPE with the proposal-scope option and an isolated
database. Packaged clients using channel-v2 can opt into 2.5.0rc1. The existing 2.4.2 wheel does not implement scoped turns. Do not
reuse a production ledger or retry a failed scoped launch without its scope.

### Scoped JSON turns

A supported standalone sentence such as `帮我看看 order.json，先别改` or
`format order.json as pretty.json` selects one action before inference.
Preview sends up to 8192 bytes of named JSON to the selected model.
Copy binds the original sentence, source, target and style. It can only
produce a review. Confirming and running remain separate desktop actions.
An ambiguous recognized request stays in the composer. Unsupported prose
may follow ordinary chat rules. Do not rely on this grammar for other tasks.
The development Host must advertise `scoped_json_v1`. Never downgrade a
scoped request to an unscoped turn if the gateway or Host rejects it.

### Editable JSON drafts

For example, `Could you format order.json as pretty.json?` and
`请把刚才预览的文件压缩另存为 small.json` can offer an editable command.
The offer needs an enabled, compatible host and a live session. It checks
metadata in the current project root only (up to 4096 entries). It rejects
links, ambiguous names, existing destinations, and previews over 8192 bytes.
The one-use selection is checked again on fill and before submitting the
unchanged draft. Filling makes no model request and writes no project file.
If a filled command expires or its file changes, rechecking displays the
current source and destination. Selecting again replaces the old binding
after another metadata check. Sending remains a separate user action.

An explicit reference can reuse only the source of the immediately preceding
completed, acknowledged scoped turn in this window and session, for up to
two minutes. It carries no destination or permission forward. Vague pronouns,
partial reads, filters, redaction and compound instructions need clarification.
A manual edit is a new request. All sends still use the existing scope checks.

### Mismatched model calls and missing authorization

For a named natural-language operation, the desktop additionally supplies
the exact admitted arguments on the private turn surface. The gateway checks
their digest before activation. One mismatched structured JSON call can be
discarded and replaced with the original preview or review request before
dispatch. RPE then checks the arguments again. No execution or approval is
inferred. No calls are synthesized from prose. Extra calls, batches and
unrelated tools are stopped. This is a per-turn guard, not a retry of an
already dispatched operation or a cross-process exactly-once guarantee.

Recognized questions can fill an editable preview draft. A separate send is
required. Incomplete copy requests ask for a new name without guessing one.
Other prose outside the supported grammar can still follow ordinary chat.

### Desktop downgrade and component verification

Beta.14 keeps the 2.4.2 base. The signed v3 offer list lives in
`components/catalog-v3.json`. The old settings catalog remains readable by
Beta.13. Both signatures and sequence floors matter. A corrupt v3 cache
blocks new offers but leaves recovery of a separately verified pair available.
Do not reset a sequence to make an older client accept an update.

Before a desktop downgrade switch back in the new desktop, restart and
verify the selection. In particular Beta.13 cannot traverse the RC1 parent
of an installed 2.5.0 ledger. Back up the full offline profile and workspace
and preserve later records separately. Never overlay databases or replay approvals.

For an unsigned release rehearsal run the installer workflow on a branch with
`verify_upgrade` enabled. The default baseline is Beta.13. Select
`legacy_baseline` only for the Beta.12 skip upgrade. The default rehearsal checks
real installer launches, unchanged bundled receipts and separate RC1 → 2.5.0
chains with a disposable catalog and pinned public wheel. It produces no channel
signature. Run component compatibility with explicit version 2.5.0 on the final
commit and review all three reports before a separate signing decision.

### Withdrawing a review and resuming a scoped request

A withdrawal from a review card carries both the local ledger ID and the Host
proposal ID. The main process checks the owner, live session, workspace, digest,
confirmation, operation and generation against a fresh Host read. A stale card
must be refreshed. The Host still enforces the generation in its transaction.

For a supported desktop JSON request, Core can reject a mismatched tool call
before dispatch. A live start and completion for the same generation, submission
and admission must corroborate the original request before the desktop offers
a choice for two minutes. A timeout, replay or model response alone cannot
authorize recovery. The renderer sends only the session and one-use ticket.
The main process checks the original scope again before invoking the built-in
tool. Recovery may return untrusted text or create a pending proposal. It cannot
confirm or execute one. An uncertain result is never retried automatically.
Beta.15 bundles 2.5.0. Fresh installs and migrations use desktop-v1/host.sqlite
and state-v1.json. Startup validates the old selection, snapshots an idle ledger,
checks receipts and database integrity in staging, then promotes the directory.
The previous desktop keeps its own profile state. Version pinning, pending approvals
and inconsistent metadata require review. A changed old ledger requires consent to
resume the new one. Never combine the generations. See the [rollback guide](../../../runtime/rpe-wheels/UPDATES.md).

Natural JSON requests use a shared interpretation for direct and suggested text.
A file preflight checks existence, identity, preview limits and destination collisions.
A suggestion edits only the composer. Withdrawal guidance focuses a review without
mutating it. The Host still requires separate confirmation and execution.
