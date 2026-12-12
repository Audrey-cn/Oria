# Semantic Search

## Responsibility

Retrieve code by **meaning** (embedding similarity), complementing repo-map's
structural/lexical ranking — together a structural-plus-semantic hybrid retrieval
stack (the final Reasonix-parity item). A conceptual query like "how do we handle auth
retries?" finds the relevant code even when the words don't literally match.

## Security / cost (OPT-IN)

Off unless `NEW_CC_SEMANTIC_SEARCH=1`. Indexing embeds the repo via a local model
(Ollama `nomic-embed-text`, 768-dim) — it costs time and needs Ollama running, so it
must be opted into. Every failure path degrades to lexical repo-map only.

## Pipeline

1. **Chunk** (`chunking.ts`, pure) — split files by symbol/function boundaries (from
   tree-sitter) so each chunk is a coherent definition; overlapping line windows for
   files without symbols. Each chunk is prefixed with `path › symbol`.
2. **Embed** (`embedder.ts`) — Ollama `/api/embed` batch embeddings (injectable
   transport; `null` on any failure).
3. **Index** (`index-store.ts` + `service.ts`) — JSON store keyed per file by a content
   hash → **incremental** (only changed files re-embed; deleted files drop; a failed
   file keeps its old entry and retries). Resets if the model changes.
4. **Search** (`similarity.ts`) — embed the query, cosine top-K (≤1 hit/file for
   diversity, above a min score).

## Wiring

`context-engine/service.ts` injects top semantic chunks as a `semantic-code` context
item (priority 78, beside the `repo-map`), gated on `NEW_CC_SEMANTIC_SEARCH`.

## Verified (2026-06-04, real Ollama `nomic-embed-text`)

Query "how do we handle re-login when authentication expires?" ranked `session.ts`
(`refreshExpiredToken`) top at **0.677** vs invoice 0.35 / geometry 0.32 — semantic
match despite no literal keyword overlap. 23 unit tests (chunking 9 + embedder 8 +
service 6) with injected transport/store.

## Limitations / next

- JSON store (fine for moderate repos); a SQLite/vector-extension store would scale
  better. Capped at 150 files / 2000 new chunks per index.
- Indexing happens lazily on first search (may be slow once on a big repo; cached after).
