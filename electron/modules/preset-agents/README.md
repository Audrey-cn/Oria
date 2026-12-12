# Preset Agents

## Responsibility

A small catalog of **coding-oriented preset agents** — named personas that focus the
agent on a task (review / test / refactor / debug / architect / document). The gap vs
WeSight's `presetAgents`, reframed for a coding workstation (WeSight ships consumer
personas like 股票/健康/萌宠; these are developer workflows).

## Non-Goals

- Not a separate runtime — a preset only injects a persona instruction into the normal
  run; it does not fork the agent or change tools.
- Not user-editable yet (built-in catalog only); a custom-preset store is future work.

## Model

`PresetAgent { id, name, description, mode, persona, tags }` — `mode` is the mode a
picker should default to; `persona` is a concise, imperative system-prompt addition
(kept short — long instructions drown weak local models).

## Public API (pure)

- `listPresetAgents()` → summaries (no persona text) for a picker.
- `getPresetAgent(id)` → full preset or `undefined`.
- `buildPresetInstruction(id)` → the persona block, or `''` for unknown/missing id
  (safe to call unconditionally in the run path).

## Wiring

- `AgentMessageRequest.presetAgentId` carries the selection.
- `agent-bridge/service.ts` injects `buildPresetInstruction(request.presetAgentId)` as
  the **leading** entry of `behaviorInstructions` (persona is foundational).
- IPC `preset-agents:list` / `preset-agents:get` (`ipc/handlers/presetAgentHandlers.ts`)
  for a future picker UI.

## Verified (2026-06-04, real app via DevAgentServer)

Asking "what role are you acting as?" returned distinct personas per preset:
`code-reviewer` → "meticulous code reviewer … correctness bugs, security issues …";
`architect` → "use the planning tool … approach, affected files, trade-offs, risks …";
no preset → the default assistant. Confirms the persona reaches the system prompt and
takes effect end-to-end.
