# Bot task runner (M2)

`BotTaskRunnerService` owns execution in the main process. It uses the M1 ledger
for durable state, approvals, retry classification/backoff, budgets and delivery.
Renderer subscriptions do not own the running work.

- `start()` recovers stranded tasks once. Overnight Core tasks can run automatically
  when dispatch never started or an exact receipt proves the input was absent.
  Other interrupted tasks wait for manual resume. Existing retry deadlines survive
  startup. Undecided approvals stay parked.
- `submitAndRun()` creates a ledger record and enters the global/per-backend
  concurrency queue. Backend events are serialized before changing the ledger.
- Pause, cancel and shutdown fence callbacks from the old attempt. A new attempt
  cannot consume its slot until its handle has stopped.
- Heartbeats evaluate time/token limits and save bounded output checkpoints.
- `shutdownForRestart()` saves checkpoints before cancelling backend handles and
  releasing the ledger's power-save blocker. Lifecycle awaits this barrier
  before shutting down CLI or Oria Core services.

CLI adapters submit plain text via stdin, with a checkpoint summary on resume.
The `worktree` backend passes an explicitly supplied directory; provisioning an
isolated worktree is the caller's responsibility. Oria Core defaults to projectless
sessions and binds an optional `cwd` through the runtime's existing project API.
Resume is a checkpoint-guided resubmission, not a claim of native CLI or gateway
continuation across process restarts.

Direct and routed CLI attempts save a dispatch ID and included guidance IDs
before calling the process service. CLI processes have no durable input receipt.
An interruption after dispatch pauses the task for review. A confirmed launch
refusal clears the marker and allows the configured retry or Core fallback.
Continue adds only guidance that was not in the previous CLI input. Tasks with
native attachments require Core and stop before launching a text-only CLI.

### Native prompt recovery

The GUI submission ID deduplicates task creation. Before calling Core the runner
records a separate UUID, session, prompt text, native attachment IDs and pending
guidance IDs in the task ledger. A successful acknowledgement releases the saved
payload. A failed session setup still has its original attachment IDs available.
Live guidance is consumed on acknowledgement, or included in the next prompt
and consumed when that prompt is accepted.

Connection loss and startup both query the exact input receipt. A proved
completion settles without resending. Only a fresh `absent` response allows
automatic retry of the same UUID and payload in the same session. Other outcomes
pause for review. Older ledgers can settle by matching a saved admission ID.
Without either ID, interrupted legacy Core tasks wait for manual review.
Choosing Continue submits a new input.
If the previous input may have reached Core, Continue leaves its attachments
and included guidance in history. Later undelivered notes are still queued.
A local attachment read failure before submission keeps the original references
for a manual retry after the file becomes available.

The main-window-only `window.electronAPI.botTaskLedger` API exposes creation,
queries, controls, approvals, result acknowledgement and snapshot changes.
Approval denial defaults to skipping the rejected operation and continuing;
`resolveApproval` accepts an options object for a single pause/cancel override.
No Bot panel migration is included in M2.

Verification:

```sh
npx vitest run tests/unit/bot-task-ledger.test.ts tests/unit/bot-task-runner.test.ts tests/unit/bot-task-ledger-ipc.test.ts tests/unit/cli-agent-bot.test.ts
npm run typecheck
npm run check:boundaries
npm run verify:ipc
npm run oria-core:source:verify
```

### Background RPE receipts

Each native attempt has its own main-process registration. The runtime binds its
actual profile, session and canonical workspace, including an effective directory
for projectless sessions. A tool completion supplies only a discovery hint.
The workflow checks its saved task owner and re-reads Host `show` under that
owner, matching operation, source, session and workspace. The renderer cannot
select an owner or database. Background tasks cannot confirm or execute a proposal.

The delivery records a pending read, an unavailable check, an inapplicable check,
or Host receipts. Successful verification requires a successful run, a published
artifact and a matching digest from the Host verifier. This attests to publication
at execution time. It does not check later edits to the file. A missing or
nonterminal response can be checked five more times, after 2 seconds, 10 seconds,
1 minute, 5 minutes and 1 hour. The ledger restores deadlines on startup and
preserves the delivery and acknowledgement timestamps when a receipt arrives.
