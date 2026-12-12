# bot-task-ledger

Main-process ledger for Bot tasks. It records what every task is doing, survives
window reloads and application restarts, and keeps the structured result until
the user has collected it.

## Responsibility

- Task records with a tier (`short` / `long` / `long-running` / `overnight`), a
  backend mode and a strict status machine.
- Durable storage: an atomically replaced snapshot plus an append-only JSONL
  trail per task.
- Checkpoints, approvals, retry scheduling, time/token guardrails.
- Startup recovery of tasks the previous process left mid-flight.
- A reference-counted power-save lock while long tasks are active.
- Result delivery and acknowledgement.

## Non-Goals

- It does not run anything. Spawning CLIs or talking to Hermes belongs to the
  executors (M2); they report into the ledger.
- M2 adds main-window IPC in `ipc.ts` and the `botTaskLedger` preload API;
  scheduling belongs to `../bot-task-runner`. Bot panel migration is M3.
- No scheduling loop: `nextRetryAt` says when a retry is due, the caller acts.

## Public Entry

`index.ts` re-exports:

- `BotTaskLedgerService` — `createTask`, `transitionTask`, `recordCheckpoint`,
  `recordUsage`, `bindSession`, `requestApproval`, `resolveApproval`, `guardOperation`,
  `recordFailure`, `evaluateGuardrails`, `recordDelivery`,
  `acknowledgeDelivery`, `recoverOnStartup`, `subscribe`, `getTask`,
  `listTasks`, `getTaskEvents`, `dispose`.
- `BotTaskLedgerStore` — persistence, usable on its own.
- `PowerSaveAdapter` / `PowerSaveGuard`, `classifyRetryableError`,
  `computeBackoffMs`, `decideRetry`, `isCheckpointDue`, `checkTaskLimits`,
  `assessOperationRisk`.
- All types in `types.ts`.

Lifecycle constructs the ledger after `app.whenReady()`:

```ts
const ledger = new BotTaskLedgerService({
  rootDir: path.join(app.getPath('userData'), 'bot-task-ledger'),
  powerSave: {
    start: () => powerSaveBlocker.start('prevent-app-suspension'),
    stop: (id) => powerSaveBlocker.stop(id),
  },
});
// BotTaskRunnerService.start() owns recovery and scheduling. The IPC binding
// owns main-window snapshot broadcasts and subscription cleanup.
```

## Status machine

| From                               | To                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `queued`                           | `running`, `paused`, `failed`, `cancelled`                                    |
| `running`                          | `awaiting_approval`, `paused`, `retrying`, `completed`, `failed`, `cancelled` |
| `awaiting_approval`                | `running`, `paused`, `retrying`, `failed`, `cancelled`                        |
| `paused`                           | `queued`, `running`, `failed`, `cancelled`                                    |
| `retrying`                         | `running`, `paused`, `failed`, `cancelled`                                    |
| `completed`, `failed`, `cancelled` | — (terminal)                                                                  |

A task with undecided approvals cannot enter `running`.

## Storage

Under `rootDir`:

- `tasks.json` — current state of all tasks; written to a temporary file,
  flushed, then renamed over the old one.
- `events/<taskId>.jsonl` — one line per event. Readers skip lines that do not
  parse. The snapshot event sequence is the commit boundary. Reads exclude
  unfinished appends and retain the last committed entry for a reused sequence.
  Before the next append, the store reconciles stale entries and separates any
  torn final line. Event bytes are flushed before replacing the snapshot.
- Unknown snapshot versions or envelope shapes stop reads and writes. Valid v1
  snapshots containing invalid task entries are backed up intact before the
  healthy records are used. The task inbox displays the backup path.

All reads and writes go through one serial queue per store.

## Safety Boundary

- Task ids are restricted to a file-safe pattern before they are used in paths.
- High-risk operations (`assessOperationRisk`) park the task in
  `awaiting_approval`; the ledger never executes them.
- Unrecognised errors are not retried.

## Verification

```bash
npx vitest run tests/unit/bot-task-ledger.test.ts
npm run typecheck
npm run check:boundaries
```

## Known Gaps

- One process owns a ledger directory; there is no cross-process lock.
- `tasks.json` is rewritten in full on every change and finished tasks are never
  pruned. Fine for hundreds of tasks; add archiving before thousands.
- An unreadable `tasks.json` is moved aside (`tasks.json.corrupt-<uuid>`) and the
  ledger starts empty; it is not rebuilt from the trails.
- Duration limits use wall-clock time since the first start, including time
  spent paused.
