# context-engine

Owns the structured context package sent to the Agent runtime.

## Responsibilities

- Build a `ContextPack` for each turn before the model request starts.
- Load project-level instructions from `AGENTS.md`, `CLAUDE.md`, `.oria/memory.md`, and `.oria/rules/*.md`. Each missing memory file or rules directory falls back independently to its `.newcc/` counterpart.
- Add recent conversation history without duplicating the active user request.
- Load persisted compact summaries for older conversation ranges.
- Estimate token usage and report which context groups were loaded.
- Render a deterministic prompt block for the current AgentBridge integration.
- Provide safe metadata for the status inspector without exposing full prompt contents.
- Feed the renderer's compact/expandable Context Inspector with budget, source, and range metadata only.
- Let the inspector route source metadata into the workspace Files or Timeline views without exposing full context content.
- Attach safe `target` metadata to context items so the inspector can distinguish files, workspaces, sessions, message ranges, tool digests, and the active request.
- Report budget pressure with fixed first-pass buckets: system rules, project instructions, recent messages, compact summaries, files/tools, and reserved headroom.
- Compact older session history on demand through `compactSession()` and reuse existing summaries when the same range was already compacted.
- Trigger threshold compaction when a pack crosses the 70% warning or 85% force pressure level.
- Build side-chat packs with a parent-session boundary so side questions can inherit reference context without continuing the main task.
- Load deterministic file context from explicit paths in the active user request and from current git dirty-file metadata.
- Accept the active `ModelRuntimeProfile` resolved by Model Settings as the capacity authority used
  by both runtime budgeting and renderer presentation.

## Current Scope

This module now owns the first production path for structured context packaging, compact summaries, and tool-result digests. It still avoids vector retrieval until the prompt path and permission model are stable.

Next layers:

- Replace extractive summaries with model-assisted summaries after the approval and cost policy is defined.
- Add jump targets from the Context Inspector to related messages and project rule files.
- Extend deterministic file retrieval to recent opened files and attachment summaries.
- Replace remaining fixed tokenizer/model fallbacks with a provider-aware tokenizer registry. Until
  then, preflight token counts are estimates and the UI must label them as such. After a model call,
  provider-reported usage wins for the matching run while Context Engine retains the explainable
  per-item estimate. Context-window capacity still comes from provider metadata, built-in catalog or
  manual override through Model Settings, with the runtime effective window retained as run evidence.

## Repo Map (self-built harness P0-a)

- `repo-map.ts` (pure, dependency-free) extracts top-level/exported definitions per file (TS/JS/Python heuristics) and ranks files by how widely their symbols are referenced across the repo, then renders the top of that ranking within a token budget. Technique adapted (not copied) from Aider's `repomap.py` — its tree-sitter + PageRank is approximated here by heuristic extractors + reference-degree scoring; upgradeable to tree-sitter later behind the same shape. See `docs/51-自建Harness与模型自主路线.md` / `docs/decisions/2026-06-04-embedded-kernel-self-built-harness.md`.
- `repo-map-source.ts` does a bounded, cached (TTL) breadth-first walk of the project root, skipping generated/hidden dirs, `.d.ts`, and oversized files.
- `ContextPack` injects one `repo-map` kind item (`filesAndTools` budget bucket) focus-boosted on the turn's changed / recent / explicitly-mentioned files, so the agent sees the codebase structure without reading every file. Best-effort: never blocks a turn.
- Tests: `tests/unit/context-repo-map.test.ts` (extraction / ranking / focus / budget), `tests/unit/context-repo-map-source.test.ts` (walk skip-rules / cache).

## Tool Digests

- Tool completion events record a compact `tool_digests` row with `tool_name`, status, optional input, raw result, digest text, and token estimates.
- `ContextPack` loads the latest digests as `tool-digest` items, so the model sees concise operational facts instead of full terminal or tool logs.
- Raw output remains available through the run event `result` field and workspace views for human inspection.
- Renderer surfaces can call `contextEngine.recordToolDigest()` for user-driven workspace events such as terminal commands. The current terminal integration records the command when the terminal completion sentinel returns an exit code, with quiet-period capture kept only as a legacy fallback. The full interactive terminal scrollback remains in the workspace panel.
