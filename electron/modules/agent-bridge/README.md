# Agent Bridge

## Responsibility

Agent Bridge is the Electron host boundary around Oria's owned Agent Core. It:

- builds the context pack and model binding for each run;
- starts every product turn through `NativeKernelAdapter` and the owned Agent Core loop;
- maps native runtime events into the renderer-facing run-event contract;
- owns host safety boundaries: Workspace Contract, Tool Gateway, approvals, diffs, and proposals;
- persists run evidence and exposes recovery, cancellation, steering, and diagnostics through IPC.

The renderer never receives raw provider transports, child processes, or protocol objects.

Desktop product state is projected separately by `app-protocol`. Agent Bridge supplies the live
kernel diagnostic and runtime evidence; renderer components must not infer a live thread from an old
run event.

Provider usage samples preserve input, output, cache-read, cache-write, total-token, and effective
runtime context-window evidence through persistence and replay. App Protocol prefers that evidence
for completed runs; Context Engine estimates remain an explicitly labelled fallback when a provider
does not report usage.

## Runtime architecture

```text
Renderer
  -> preload agent API
    -> AgentBridgeService / RunOrchestrator
      -> NativeKernelAdapter
        -> @newcc/agent-core
          -> owned model, tool, skill, memory, automation, and delegation ports
```

`NativeKernelAdapter` is the sole registered product kernel. `RunOrchestrator` owns desktop
lifecycle and persistence around that loop; it is not a second Agent kernel.

The generic CLI protocol adapter remains test-only compatibility code. It is not registered as a
product runtime. Hermes is used only by the isolated experience-parity benchmark.

## External advisers

Codex CLI and Claude Code are manual, one-shot, read-only advisers. They run only after an
explicit leading `@Codex` or `@Claude` mention. The main process independently verifies the
original mention, selected adviser, source, mode, and cleaned task before starting a process.

Adviser output is untrusted evidence. It cannot call Oria tools, write files, approve actions,
select the product kernel, or continue as an autonomous execution loop. Cancellation first sends
SIGTERM and escalates to SIGKILL after the bounded grace period. Full interactive use belongs in
the terminal.

Executable discovery validates the selected invocation basename, that its absolute path resolves
and is executable, a recognizable product-specific version, and the fixed no-model safety-help
surface before a binding is ready. Symlink targets remain diagnostic evidence. This is not an OS
sandbox or publisher-signature check; the user remains responsible for trusting the installed
Codex/Claude executable selected on the host.

## Workspace and tool boundary

Every run receives an immutable Workspace Contract containing:

- readable, writable, and blocked paths;
- allowed tools;
- permission, memory, and write policies;
- the project instruction file.

The Tool Gateway validates the contract and risk classification before execution. Browser and
MCP tools remain native capabilities; MCP calls are conservatively treated as approval-gated
external writes because their side effects cannot be inferred from the local tool name alone.

Model-visible durable state tools reuse existing owned services:

- `automation_create` / `automation_list` use the automation registry;
- `checkpoint_create` / `checkpoint_list` / `checkpoint_restore` use change-tracker snapshots;
- checkpoint deletion is intentionally not model-visible.

## Native sub-agents

`SubAgentCoordinator` launches bounded child runs through the same owned Agent Core:

- concurrency and recursion depth are bounded;
- every child inherits a frozen least-privilege capability snapshot;
- cancellation and timeout reach the underlying child run;
- child results are returned result-only and do not replace the main run's approval owner;
- reviewer roles add critical-review framing without creating a peer kernel.

## Steering and recovery

Native steering uses the owned `SteeringQueue`. An active run can accept user steering without
changing kernel identity. Interrupted session recovery rebuilds the request from persisted state
and replays it through the current context pipeline; it is context replay, not a byte-for-byte VM
checkpoint.

Durable automations persist attempt state before execution and reconcile interrupted attempts on
restart. Project checkpoints support explicit, non-destructive restore through the normal diff
and review boundary.

## Public entry points

- `registerAgentBridgeIpc`
- `AgentBridgeService`
- `RunOrchestrator`
- `NativeKernelAdapter`
- agent request, run-event, diagnostics, and kernel descriptor contracts

Legacy channel names may remain for renderer compatibility, but they route to the owned native
runtime. No IPC exposes kernel selection for an external runtime.

## Verification

Use the repository gates for changes to this module:

```sh
npm run quality:ci
npm run test:electron
```

Focused contracts include native kernel behavior, Workspace Contract enforcement, MCP approval,
run-event persistence, bounded delegation, explicit adviser routing, and CLI cancellation.

## Open product gates

- Live Oria/Hermes completion-rate parity remains unmeasured until a provider/cost budget and a
  disposable marked Hermes seed are explicitly authorized.
- The browser/MCP parity fixture needs a public synthetic endpoint.
- Blinded preference measurement remains P4 acceptance work. The 24-cycle scheduled-relaunch
  lifecycle soak is closed for the current release cut; a multi-hour natural wall-clock run is
  optional follow-up evidence rather than a current gate.
- The App Protocol now pushes revisioned full snapshots. Deltas and reconnect cursors are the next
  transport layer; Agent Bridge must remain the sole owner of live-run truth.
