# Hooks

## Responsibility

Run project-defined shell commands at agent lifecycle points (gap vs Reasonix /
Claude Code hooks): format/lint/audit after a tool, or **block** a tool before it
runs. Config lives in the workspace at `.newcc/hooks.json`.

## Security (OPT-IN)

Hooks execute **arbitrary project-supplied commands**, so the whole system is off
unless `NEW_CC_HOOKS_ENABLED=1`. Opening a repo must never grant code execution —
`withHooks` in `tool-registry/tool-builder.ts` doesn't even wrap tools when the flag
is unset (zero overhead + zero attack surface by default).

## Config (`.newcc/hooks.json`)

```json
{
  "PreToolUse": [{ "matcher": "editor|apply_patch", "command": "guard.sh" }],
  "PostToolUse": [{ "matcher": "editor", "command": "prettier --write \"$NEWCC_TOOL_FILE\"" }],
  "UserPromptSubmit": [{ "command": "log-prompt.sh" }]
}
```

- `matcher` — regex tested against the tool name (absent = all tools; ignored for
  `UserPromptSubmit`). An invalid regex never matches.
- Command env: `NEWCC_HOOK_EVENT`, `NEWCC_TOOL_NAME`, `NEWCC_TOOL_FILE` (edit tools),
  `NEWCC_PAYLOAD` (JSON input / message, truncated).

## Events

| Event              | When                   | Effect                                                                                          |
| ------------------ | ---------------------- | ----------------------------------------------------------------------------------------------- |
| `PreToolUse`       | before a tool executes | **non-zero exit BLOCKS the tool** (stderr/stdout = reason); first block short-circuits the rest |
| `PostToolUse`      | after a tool executes  | informational (e.g. format/lint); never blocks                                                  |
| `UserPromptSubmit` | at run start           | informational; never blocks                                                                     |

## Layout

- `config.ts` (pure) — `parseHookConfig` (validate/sanitize), `matchHooks`, `hasAnyHooks`.
- `service.ts` — load `.newcc/hooks.json` (cached), `buildHookEnv`/`buildPayload`,
  `runHooksWith` (injectable runner), and the lifecycle entry points
  (`runPreToolUse`/`runPostToolUse`/`runUserPromptSubmit`) that use the command executor.

## Wiring

- `tool-registry/tool-builder.ts` `withHooks` wraps each tool's `execute`:
  PreToolUse (block) → execute → PostToolUse. Sits inside the workspace contract.
- `agent-bridge/service.ts` fires `UserPromptSubmit` at run start.

## Verified (2026-06-04, real command execution)

`PreToolUse` matching `danger` with `exit 2` blocked a tool (`{blocked:true}`);
`PostToolUse` for `editor` wrote a marker with the right `$NEWCC_TOOL_NAME` /
`$NEWCC_TOOL_FILE`. 23 unit tests (config + service with an injected runner).
