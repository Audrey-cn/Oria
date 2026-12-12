# Thread state

## Responsibility

Owns the main-process service and IPC adapter for durable thread pin state,
composer drafts and ordered pending turns. It projects database rows into
`DurableThreadState`, `ThreadComposerState` and `QueuedThreadTurn`, including
attachment references and optional kernel identity.

## Non-Goals

Does not run a queued turn, own chat history/model execution, import attachment
bytes, or implement Hermes runtime turn queues. A stored attachment path is
data, not filesystem authorization. Queue claim/ack state is not a guarantee
that model execution happened exactly once.

## Public Entry

[`index.ts`](index.ts) exports [`service.ts`](service.ts) and [`ipc.ts`](ipc.ts).
`ThreadStateService` accepts an injected `DatabaseService`; the singleton is
`threadStateService`. Its methods read state, pin threads, save revision-checked
drafts, enqueue/move/remove turns, claim/release/ack a queued turn, recover
dispatching turns and import legacy pin/queue data.

Persistence is delegated to [`services/database.ts`](../../services/database.ts)
and [`database-thread-state.ts`](../../services/database-thread-state.ts), which
support the database's SQLite and file backends. A successful draft write
increments its revision; stale `expectedRevision` values fail. A claim marks the
head `dispatching` and blocks another claim in that thread. Release restores it
to `queued`; ack deletes it and compacts positions. Dispatching turns cannot be
moved or removed through the queued-turn operations.

Renderer hydration and draft saving use
[`useChatSessions.ts`](../../../src/modules/chat-shell/hooks/useChatSessions.ts);
pin changes use `useSessionMutations.ts` in the same directory. Legacy import
skips nonexistent threads and imports a queue only when its durable queue is
empty.

## IPC / Events

`registerThreadStateIpc` registers the `thread-state:` invokes `get`,
`set-pinned`, `put-draft`, `enqueue`, `move`, `remove`, `claim`, `release`, `ack`
and `import-legacy`. The preload namespace is `electronAPI.threadState`, built
by [`preload-api/thread-state.ts`](../../preload-api/thread-state.ts); channel
contracts live in [`shared/ipc-channels.ts`](../../shared/ipc-channels.ts).
There is no module-owned push channel.

Registration also starts asynchronous recovery of previously dispatching turns
back to `queued`, logging recovery failures. This preserves pending work after
restart but leaves dispatch/retry decisions to the caller.

## Safety Boundary

IPC uses bounded strict schemas and derives authorization from `event.sender`.
Per-thread operations require `windowRegistryService.isSessionAuthorized`;
legacy import requires a live main window. Draft revision conflicts and queue
state constraints are enforced by the database layer. The service itself is a
trusted internal API and does not repeat window authorization.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/thread-state-durable.test.ts tests/unit/thread-state-ipc-boundary.test.ts
```

These cover draft conflicts, pin persistence, queue ordering and claim lifecycle,
startup recovery, deletion cascade, sender authorization and payload validation.
