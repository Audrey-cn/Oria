# Electron Modules

## Purpose

This folder contains Electron main-process capability modules. A module owns desktop-side state, IPC handlers, service boundaries, or integrations that must not run in the renderer.

Renderer code should enter these modules only through preload APIs, IPC handlers, or explicitly exported service functions. Do not deep-import main-process internals into `src/`.

## Module README Checklist

Every maintained module README should describe:

- Responsibility: what the module owns.
- Non-Goals: what the module must not own.
- Public Entry: exported registration functions, services, and public types.
- IPC / Events: channels or event payloads crossing the preload boundary.
- Safety Boundary: permissions, path limits, command limits, storage rules, or approval flow.
- Verification: focused tests, general gates, and Electron smoke when desktop APIs are involved.
- Known Gaps: intentional follow-up work, not hidden assumptions.

## Current Priority

`T2-3 Electron 模块 README 补齐` remains open until newly changed modules follow the checklist above. Prioritize modules that affect agent execution and host permissions:

1. `agent-bridge`
2. `tool-registry`
3. `plugins`
4. `terminal`
5. `change-tracker`
6. `context-engine`

## Cross-Module Rules

- `agent-bridge` owns agent run orchestration and routes tool requests through `tool-registry`.
- `tool-registry` owns risk classification, approval, and safe execution boundaries.
- `plugins` owns plugin discovery, manifest parsing, enablement state, and plugin runner integration.
- `terminal` owns terminal process lifecycle and IPC, but agent shell tools go through Tool Registry / Command Executor.
- `change-tracker` owns workspace change summaries and review status.
- `context-engine` owns ContextPack creation, compaction, and tool digest storage.

When adding a new capability, document which module owns the state and which module only consumes it. If ownership is unclear, add or update an ADR before wiring UI.

## Verification

General gates:

```bash
cd app
npm run -s typecheck
npm run -s lint
npm run -s check:boundaries
```

When a change touches preload, IPC, native desktop APIs, command execution, terminal lifecycle, or safe storage, also run:

```bash
cd app
npm run verify:electron
```
