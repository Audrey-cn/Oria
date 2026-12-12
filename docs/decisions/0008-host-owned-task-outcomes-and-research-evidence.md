# ADR 0008: Host-owned task outcomes and research evidence

- Status: Accepted
- Date: 2026-08-02

## Context

The native agent loop previously treated model text as sufficient evidence of task completion. An
ordinary turn that reached a step or tool-storm limit could enter the Goal continuation path even
without an active Goal, and a cancelled run could persist partial text and publish successful
completion telemetry. Research validation also accepted model-supplied URLs, source types, and
independence groups without proving that the source had been fetched by the current run.

These behaviors made execution state, task outcome, and answer confidence collapse into one
unreliable signal: whether the model stopped and produced text.

A later production trace exposed three remaining boundary gaps: a local Codex research request was
not classified as research, structured fetch results were formatted before the evidence ledger saw
them, and the final allowed loop step could still spend its budget on another tool call. The adapter
then projected `max_steps` as `budget_limited`, but the kernel runtime discarded that metadata by
throwing the generic error path.

## Decision

1. Represent execution and task outcome separately. Display events may carry
   `executionStatus=completed|interrupted|failed` and
   `outcomeStatus=satisfied|partial|waiting|blocked|budget_limited|not_evaluated`.
2. A user cancellation is interrupted work. Partial streamed text is not persisted as the canonical
   final answer and is not recorded as successful usage.
3. Cross-turn Goal continuation is available only when the thread has an explicit active Goal.
   Evaluator failures are `unknown`, pause the Goal, and never mean “continue”.
4. Each native `ToolRegistryHost` owns a run-local append-only research evidence ledger. Successful
   search and fetch results receive immutable receipts containing source identity, retrieval time,
   status, content hash, truncation, publisher, and a bounded excerpt.
5. Search snippets are `discoveryOnly`. Research claims must reference host-issued `sourceId` values;
   model-supplied URLs and independence groups cannot satisfy the completion gate.
6. Research completion is tiered. Lookup needs a direct receipt. Overview and evaluation need the
   evidence validator. One corrective turn is allowed; an unmet gate then produces a visible partial
   outcome instead of an unqualified completion or an unbounded retry loop.
7. Renderer activity projects observable evidence and terminal state. It does not expose or use raw
   hidden chain-of-thought as proof of quality.
8. Derive one deterministic `TaskExecutionProfile` at the run boundary. Tool routing, research
   depth, terminal policy, step budget, synthesis reserve, and corrective-turn budget consume that
   profile instead of reclassifying the request independently.
9. Reserve the last two model steps for tool-free finalization. The loop removes tool declarations
   and instructs the model to synthesize from collected evidence. Tool-call protocol emitted as plain
   text is rejected and receives one plain-language retry; another tool attempt terminates as
   budget-limited. Finalization text is buffered until that protocol check passes, so rejected markup
   never reaches the renderer's live draft.
10. Treat `max_steps` and `max_tokens` as the explicit kernel status `limited`, with
    `executionStatus=completed` and `outcomeStatus=budget_limited`. Preserve partial text, metadata,
    and usage. Provider, tool infrastructure, and unhandled runtime failures remain `error`.
11. Generate evidence receipts from the raw structured tool result before applying model-facing
    formatting. Attach receipts to a bounded output envelope and reuse identical run-local research
    retrievals instead of fetching the same source twice.
12. Assistant text emitted alongside tool calls is run narration, not a canonical conversation
    message. Keep it in live runtime events and in-memory turn context, while persisting only the
    terminal assistant answer through the conversation owner.
13. Normalize every tool failure at `ToolRegistryHost` into a stable host-owned contract. Distinguish
    model-correctable, transient-retryable, policy-blocked, cancelled, and fatal failures. Consume
    each tool's existing timeout and retry metadata, retry only explicitly retryable tools, request
    approval once before all attempts, and never cache failed retrievals. Model transport retries are
    limited to request establishment for network, 408, 429, and 5xx failures; a stream that has begun
    is never replayed. Task-terminal failures use typed, actionable runtime errors instead of a
    generic `Kernel execution failed` fallback.
14. Treat a host deadline as `termination_unconfirmed` when a tool does not acknowledge its abort
    signal. Return the timeout to the caller, but do not start an overlapping retry. A stronger
    termination guarantee requires an owned process or worker that the host can actually stop.
15. Keep cache provenance call-local. A cache hit still consumes the current authorization receipt
    and receives a new tool-call/source identity linked to the original source call.

## Consequences

### Positive

- Cancellation, failure, budget exhaustion, and partial research remain distinguishable from success.
- Fabricated or unfetched URLs cannot pass the native research validator.
- Lookup remains short while deeper research receives bounded completion enforcement.
- The implementation reuses the existing agent core, tool host, runtime events, and run-activity UI;
  it does not introduce a second agent runtime or evidence database.
- Budget exhaustion no longer becomes a generic kernel failure or a zero-token usage record.
- Local inspection instructions cannot use shell commands to bypass workspace file boundaries.
- Structured `{success:false}` results and nonzero command exits cannot be recorded as success.
- New tools inherit deadline, retry, cancellation, approval, and failure telemetry behavior through
  the shared host boundary rather than prompt-specific routing rules.

### Negative

- Research tool output grows by a small receipt envelope.
- Overview and evaluation tasks can require one additional model turn.
- Reserving two steps for finalization leaves two fewer steps for tool exploration.
- Identical research retrievals are cached only for the lifetime of one tool host/run; a new run can
  still refresh the source.
- Abort signals remain cooperative for in-process JavaScript tools. A deadline prevents overlapping
  retries, but cannot prove that a non-cooperative implementation has stopped.
- The run-local ledger is intentionally not durable across process restarts; durable evidence replay
  will require a later, separately reviewed retention and privacy policy.

## Guardrails

- Never treat evaluator transport or parse failure as evidence that a Goal is unmet.
- Never count `discoveryOnly`, failed, or unknown receipts as supporting evidence.
- Never silently upgrade a user-selected model or call an external adviser to satisfy a quality gate.
- Keep corrective research execution bounded to one turn and allow honest partial answers.
- Long-term memory or Skill proposals must not learn transient research claims automatically.
- Never retry effectful tools unless their definition explicitly declares them retryable; current
  command and patch tools remain non-retryable.
- Never replay a provider stream after it has started emitting events, because doing so can duplicate
  text or tool side effects.
