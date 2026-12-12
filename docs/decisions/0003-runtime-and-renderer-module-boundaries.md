# ADR-0003: Runtime and Renderer Module Boundaries

- Status: Accepted
- Date: 2026-07-28
- Accepted: 2026-07-29

## Context

New CC has a healthy, UI-independent execution kernel in `packages/agent-core`, but the desktop host
and renderer still contain transition-era dependency directions that make defects harder to isolate.
At the time of proposal, the static graph contained four runtime strongly connected components; the
largest crossed 26 Electron files. In the renderer, lower-level features and widgets imported
`modules/chat-shell` internals, and 20 cross-slice imports bypassed public entries. IPC data shapes also
had multiple owners, so main, preload, and renderer contracts could drift without the existing
channel-name verifier noticing.

This ADR establishes the target dependency direction. It does not authorize a large-bang directory
rewrite; existing violations should be removed through tested, reviewable slices.

## Decision

### 1. Agent core

`packages/agent-core` owns the execution domain, loop, and ports. It must not depend on Electron,
renderer code, GUI state, or concrete persistence and network adapters.

### 2. Desktop host

- `electron/app` and `electron/core/composition` are the only composition roots. They may know module
  implementations and bind ports to adapters.
- `electron/modules/<capability>` owns one capability's application service, domain policy, ports, and
  public entry. A module may depend on another module only through its public port or contract.
- `electron/services` contains concrete adapters such as SQLite, filesystem, shell, browser, and
  network implementations. Adapters do not become service locators.
- The dependency-injection container is a registry, not a composition root. Business services must
  receive explicit typed dependencies and must not pull implementations back from a global container.

### 3. Cross-process contracts

A future `packages/desktop-contracts` package will be the single owner of IPC request/response/event
DTOs and their runtime schemas. Main, preload, and renderer consume those contracts. Preload code only
validates and maps `invoke`/`on`; it does not own business policy.

### 4. Renderer

The allowed dependency direction is:

```text
main/routes
  -> pages/task-shell
    -> widgets
      -> features
        -> entities
          -> shared
```

- `modules/chat-shell` is treated as the transitional `pages/task-shell` composition layer.
- Code below the page layer must not import chat-shell internals.
- Cross-slice dependencies use a public entry rather than another slice's `ui/`, `model/`, or hook
  implementation.
- `shared` contains reusable UI and infrastructure only; it must not depend on product stores, agent
  state, features, or widgets.
- The renderer reaches desktop capabilities through one `shared/api/desktop` adapter whose types come
  from the shared desktop contracts.

## Migration slices

### Slice 1: Make entry points and gates truthful

1. Ensure every shipped renderer entry, including Quick Window, is built and covered by a smoke test.
2. Route Self Check's production entry through the same modular implementation exercised by tests.
3. Extend the boundary checker to include transitional renderer roots, same-layer deep imports,
   dynamic imports, and Electron module cycles. Baseline existing violations and reject new ones.

Acceptance: shipped entry smoke tests pass; production and tests resolve the same Self Check module;
the checker has positive and negative fixtures and reports the known baseline explicitly.

### Slice 2: Break the Electron service-locator cycle

1. Move default wiring out of `electron/modules/container.ts` and into the composition root.
2. Give `RunOrchestrator` explicit typed dependencies.
3. Inject Browser and Computer Use tool providers into Tool Registry from the composition root.
4. Remove barrel back-edges in Provider Catalog and plugin UI foundations.

Acceptance: runtime SCC count reaches zero and Electron cross-module deep imports decrease from the
recorded baseline of 26.

### Slice 3: Close renderer and contract ownership

1. Move model selection policy out of chat-shell and eliminate feature/widget-to-chat-shell back-edges.
2. Move run, todo, session, and message types into their owning entities.
3. Introduce `desktop-contracts`, starting with model preferences and agent message contracts.
4. Delete exact duplicates and confirmed zero-consumer compatibility implementations.

Acceptance: renderer cross-slice deep imports decrease from 20 to zero; no lower layer imports the task
page; each migrated IPC DTO has one definition and one runtime schema.

## Guardrails

- Do not split a file only to reduce line count; split when ownership, lifecycle, or dependency
  direction becomes clearer.
- Do not delete a zero-static-import candidate until worker URLs, lazy imports, preload exposure,
  tests, and packaged entry points are checked.
- Preserve the existing `agent-core` boundary rather than moving desktop responsibilities into it.
- Each migration slice requires focused behavior tests and an Electron validation proportional to the
  affected capability.

## Consequences

The target graph becomes easier to test and replace, and IPC/type drift becomes observable. During
migration, compatibility entries and an explicit violation baseline may temporarily remain. The
decision also permits a small contracts package, but this is justified by a real three-process ownership
boundary rather than by file-count aesthetics.

## Implementation status

As of 2026-07-29, the enforceable parts of this ADR are active:

- `RunOrchestratorPorts` and the application composition root removed the remaining Agent Bridge
  service-locator cycle; Coordinator event subscription is also injected.
- Renderer cross-slice dependencies use public entries, including lazy Skills/Plugins and Terminal
  boundaries, so code splitting does not require a deep-import exception.
- `tools/check-boundaries-baseline.json` contains no renderer deep-import, renderer layer, or Electron
  runtime-SCC exemptions. `npm run check:boundaries` fails on any regression from zero.
- `npm run verify:ipc` checks preload/main channel parity. Moving DTO ownership into a dedicated
  `desktop-contracts` package remains an incremental follow-up, not an exception to the dependency
  rules above.
