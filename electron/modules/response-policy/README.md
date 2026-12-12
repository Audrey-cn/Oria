# response-policy

Owns the provider-agnostic output contract for every LLM runtime used by Oria.

## Responsibilities

- Build a compact system-level output policy for each model request.
- Keep tone and structure consistent across cloud providers, OpenAI-compatible endpoints, local models, and SDK runtimes.
- Remove assistant-visible noise before text reaches the renderer: emoji, greetings, generic report headings, sign-offs, and excessive blank lines.
- Preserve code fences, JSON, diffs, and tool output blocks while cleaning surrounding prose.
- Provide a streaming sanitizer so the first visible tokens do not expose chatty prefixes.
- Normalize optional structured contracts such as `{"kind":"plan"}` and `{"kind":"final"}` into concise user-visible text before the renderer persists the final assistant message.

## Non-goals

- This module is not a DeepSeek-specific patch.
- This module does not decide which model or provider to use.
- This module does not hide tool activity; tool progress belongs in run events and workspace panels.

## Default Profile

`codex-strict` is the default profile. It treats the model as an execution layer of a local agentic IDE: concise, operational, no emoji, no greetings, no praise, no sign-offs, and no report-style padding unless the user asks for detail.

## Structured Contracts

The module accepts optional JSON contracts from any provider:

- `kind: "plan"` with `steps[].description`
- `kind: "final"` with `summary`, optional `changedFiles`, `warnings`, and `nextSteps`
- `kind: "error"` with `rootCause`, optional `resolution`, and `warnings`

These contracts are provider-agnostic. They are rendered into compact text before `agent:stream-end`, while tool status and progress continue to be shown through run events.
