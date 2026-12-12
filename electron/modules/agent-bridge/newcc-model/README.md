# newcc-model (Oria-owned model transport)

The production native core owns model execution through `NewCcModelClient` and the
provider-independent contracts exported by `@newcc/agent-core`. This module owns the HTTP/SSE
transport, provider translation, tool serialization, and local-model tool-call shim.

## Why

Keeping the provider seam behind the owned `ModelProvider` contract puts streaming, tool
serialization, and capability handling in one Oria-owned place. The agent loop does not depend
on any provider SDK runtime type.

## Shape

- `openai-translate.ts` — pure translation for OpenAI-compatible wire formats:
  `ModelProviderRequest` → `/chat/completions` body and SSE chunks → `ModelProviderEvent`.
- `anthropic-translate.ts` — pure translation for Anthropic Messages requests and SSE events.
- `newcc-agent-model.ts` — `createNewCcAgentModel(config, deps?)` implementing
  `ModelProvider.stream()`. Transport is injectable; the default uses global `fetch` and an SSE
  reader. The stream always emits a terminal `finish` event.

## Local-model tool shim (L2-d)

`tool-call-shim.ts` makes tool use work on local models **without** native
function-calling. Enable with `ORIA_MODEL_TOOL_MODE=prompt` (config `toolMode:
'prompt'`): the request drops native `tools`, a text tool protocol is injected
into the system prompt, and the model's reply is parsed back into structured
tool calls — accepting both `<tool_call>{...}</tool_call>` blocks **and** a bare
JSON object whose name matches a known tool (bare JSON is name-validated to avoid
false positives). Prompt mode buffers the message (decides at finish) to keep
tool-call output clean rather than leaking JSON into the visible text.

**Verified against the real model:** `qwen2.5-coder:1.5b` (Ollama) ignores native
tools and emits a bare `{"name":"read_file","arguments":{...}}` with
`finish_reason:stop`; the shim reconstructs it into a real tool call. This is the
answer to "local small model tool-calling" — implemented and validated end to end.

## Status / next

- Done: OpenAI-compatible family (streaming + native tool-calling), local-model prompt-based tool shim (L2-d). Both validated against live Ollama.
- Next: model capability detection to auto-pick native vs prompt tool mode; optional
  delimiter-streaming for prompt mode.
- Tests: `tests/unit/newcc-model-openai.test.ts`, `tests/unit/newcc-model-tool-shim.test.ts`.

## How to run in-app

To exercise Oria transport with the local tool shim:
`ORIA_MODEL_TRANSPORT=oria ORIA_MODEL_TOOL_MODE=prompt npm run dev`, with the
model configured to an OpenAI-compatible endpoint (e.g. Ollama `http://localhost:11434/v1`).
