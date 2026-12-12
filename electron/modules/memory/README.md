# Memory (durable cross-session)

## Responsibility

Carry stable user **preferences / conventions / facts / decisions** across sessions —
the gap vs WeSight's `coworkMemoryExtractor`/`Judge`, and the product analogue of the
harness's own MEMORY.md. `context_summaries` only compress a single session; this
module remembers durable signal and re-injects the relevant parts into future runs.

## Non-Goals

- Not a general note-taking store; it captures terse, durable directives only.
- Not a transcript archive (that's `messages`); not single-session compaction (that's
  `context-engine`).
- v3 extraction is heuristic, not an LLM judge — see below.

## Pipeline

1. **Extract** (`extractor.ts`, pure) — scan the user message for durable-signal
   sentences (English + Chinese: "from now on", "always/never use", "我们项目用…",
   "以后都…"). Conservative: questions and fragments are skipped, so memory stays
   high-signal. Returns `MemoryCandidate`s with a `kind` + `salience`.
2. **Reconcile** (`reconcile.ts`, pure) — drop below-threshold candidates (the v3
   "judge"), and Jaccard-dedupe against stored items: a near-duplicate **reinforces**
   the existing memory (salience + recency bump) instead of inserting a copy.
3. **Store** (`workspace-store.ts`) — workspace Markdown at
   `.oria/memory.md` stores new memory. When only `.newcc/memory.md` exists,
   reads and writes continue to use that file. The old
   `userData/memory/memories.json` file is only a one-way migration input: project
   items whose `projectId` matches the current root move into the workspace file and
   are removed from JSON after the canonical write succeeds. Other-project items are
   deferred. Legacy global items remain inert and are never injected or assigned to
   the first workspace implicitly; they require an explicit user ownership decision.
4. **Retrieve** (`context-engine`) — inject the canonical Markdown file as a bounded
   `memory` ContextItem whose source/target cite the selected workspace file.

## Wiring

`memory/service.ts` only creates review-first proposals. Approved project proposals
are applied through the proposal ledger to the selected workspace memory file; the context engine
reads that same path on later runs. The workspace contract's `memoryPolicy` gates
both proposal creation and runtime recall.

## v3 limitations / next

- Heuristic extraction (no LLM judge yet) — may miss paraphrased signals; layering an
  LLM judge on the `reconcile` step is the natural upgrade.
- A preference stated inside a project is scoped to that project (no global-intent
  detection yet).
- `store.ts` and the retrieval helpers remain as legacy-format unit contracts during
  the compatibility window; production runs do not read or write JSON as an active
  memory store.
