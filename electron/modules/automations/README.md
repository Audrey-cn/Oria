# Automations

## Responsibility

- Own desktop-side automation storage, run requests, and automation status records.
- Store bounded run history for each automation.
- Run automations both on a time schedule (`interval`/`cron`/`rrule`) and on **events** (C-3): inbox status changes, file changes and session end.

## Non-Goals

- Does not render Settings UI.
- Does not create consent from a saved command, Run Mode, or recovery policy.
- Does not maintain a second permission authority beside `NewCcPermissionEngine`.

## Public Entry

- `index.ts`

## Internal modules

- `service.ts` preserves the automation service and lifecycle exports. It coordinates CRUD,
  durable run records, recovery, scheduler timers, and event subscriptions/file watchers.
- `registry.ts` owns registry reads, atomic writes, sorting, and the single registry mutation
  queue. Only short synchronous read-modify-write transitions enter this queue; command/Agent
  execution and permission-store operations remain outside it.
- `schedule.ts` owns definition defaults, interval/cron calculations, and RRULE calculation.
  `computeNextRun` remains available through `service.ts`.
- `execution.ts` adapts approved shell execution and Agent prompt launch into automation results,
  including the trusted execution context passed from main-process authorization.
- `unattended-binding.ts` builds exact permission targets and fingerprints, validates bounded
  Node entry bytes and expiry, and classifies current/legacy grant scope against live policy.
- `unattended-service.ts` owns preview consumption, grant management, legacy migration, grant
  matching, and workspace lease resolution. Its preview/confirmation queue and legacy migration
  queue remain separate from the registry mutation queue.

These modules do not import `service.ts`. Shared registry state and authorization queues have one
owner each; importing the public service does not start timers, subscriptions, or file watchers.

## Event triggers (C-3)

- `AutomationItem.triggers?: AutomationTrigger[]` — a discriminated union of `inbox-status` / `file-change` / `session-end` (see `types.ts`).
- `automationTriggers.ts` (pure): `triggerMatchesEvent`, `automationHasMatchingTrigger`, `automationsFiredBy` (enabled + idle + matching), `fileWatchPaths`.
- `service.ts`: `dispatchAutomationEvent(event)` runs every fired automation through the same `run()` (so command safety / permission still applies); `startAutomationTriggers()` / `stopAutomationTriggers()` subscribe to event sources at app start/quit.
- All three sources are wired: **inbox status** (`inbox/service.subscribeInboxStatusChange`, C-4), **file change** (`refreshFileWatchers` / chokidar, rebuilt on automation mutations), and **agent session-end** (`agent-bridge/runEventSignals.subscribeAgentRunEvents`).
- Trigger authoring: the renderer `AutomationTriggersEditor` (in `features/automation-management/ui`) lets users add/remove triggers per kind from the automation create/edit form; `triggers` flow through `automations:add` / `automations:update`.

## Command Security

Automation execution uses the same `NewCcPermissionEngine` authority as an Agent run.

**Execution model**:

- Manual runs require an authorized main-window sender, an explicit `sessionId`, and a
  workspace lease resolved by the main process. Renderer-provided workspace paths are not trusted.
- Shell commands are submitted to the run-scoped `ToolRegistryHost` as `run_commands`. Manual runs
  use the owner-bound ApprovalManager, while a valid scoped unattended grant preauthorizes only the
  exact automation effect. Workspace and risk projections are facts supplied to the permission
  engine, not separate consent decisions.
- Scheduled, recovery, and event-triggered execution requires an explicit durable grant scoped to
  one automation, project, canonical workspace, and capability (`shell` or `agent-prompt`). A saved
  command, `retry-safe`, or a previous interactive approval never creates a grant.
- Grants require an explicit future expiry no more than 30 days away. Revoked and expired records
  remain listable for audit but are never active. There are no default or indefinite grants.
- Every unattended run reacquires the persisted session workspace lease and compares both project id
  and canonical root with the grant before side effects. A moved, deleted, or mismatched workspace
  fails closed.
- Agent-prompt automations use per-automation model choices when configured, otherwise the active
  model settings. Shell execution still enters `ToolRegistryHost`; sandbox, workspace, capability,
  and OS checks remain structural facts that no grant can override.
- Full access does not authorize unattended execution. Scheduled, recovery, and event-triggered
  effects always require an active exact grant.
- Execution and approval failures are captured in `lastError` and `runHistory`; they are also
  returned as typed IPC failures instead of being presented as successful mutations.

**Limits**:

- Maximum command length: 10,000 characters.
- Maximum output stored: 6,000 characters.
- Run history capped to 20 entries per automation.

## Run History

Each run persists its record before command or agent execution begins. Completion updates that
same record with:

- stable run `id` and monotonic `attempt`
- trigger `source` (`manual`, `schedule`, `event`, or `recovery`)
- explicit `recoveryPolicy` (`needs-review` by default, or `retry-safe`)
- `startedAt`
- `finishedAt`
- `status`
- `output`
- `error`

The history is capped to the latest 20 entries.

Registry writes use a same-directory temporary file followed by an atomic rename. On restart,
stale `running` records become `interrupted`. Default work moves to `needs-review` and is excluded
from scheduler/event dispatch until the user runs it explicitly. Work explicitly marked
`retry-safe` queues one durable recovery attempt; repeated recovery does not duplicate that retry,
and a crash during the retry falls back to review instead of retrying indefinitely.

## Permission Preview

Automation commands are orchestrated by the Electron automation service, while
`NewCcPermissionEngine` owns the decision and Tool Registry mediates approval/execution. The
Settings UI may preview risk through `tool:classify-risk`, but renderer code and preview metadata do
not make authorization decisions.

## Basic product boundary and future direction

The current backend supports durable registry CRUD, expiring/revocable unattended grants,
manual/scheduled/event execution, bounded history and recovery. The product protocol therefore
reports Automations as `limited`, not as a generic environment-aware automation platform.
Model/project choices are consumed by the runner, while the renderer grant contract accepts only
session identity, capability and expiry; canonical project scope remains main-process-owned. Next
work is to expose the grant contract in UI and add revisioned run-status deltas.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
- `cmd /c npm run -s check:boundaries`
- `cmd /c npm run -s build`
- Electron smoke: classify automation command risk, run a temporary automation, verify output and run history
- Electron scheduler lifecycle soak: 24 real relaunch cycles in one `userDataDir`, exactly one
  successful scheduled attempt per cycle, monotonic attempts 1–24, and only the latest 20 terminal
  history records retained
