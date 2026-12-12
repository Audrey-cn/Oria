/**
 * Semantic code search (final Reasonix-parity item). Chunks code by symbol/function
 * boundaries, embeds the chunks, and retrieves by MEANING (cosine similarity) — the
 * complement to repo-map's structural/lexical ranking. Together they form a
 * structural-plus-semantic hybrid retrieval stack.
 *
 * OPT-IN (`NEW_CC_SEMANTIC_SEARCH=1`): indexing embeds the whole repo via a local
 * model (Ollama `nomic-embed-text`), which costs time + needs Ollama running.
 */

export interface CodeChunk {
  /** Stable id: `relPath:startLine`. */
  id: string;
  relPath: string;
  startLine: number;
  endLine: number;
  /** The chunk text that gets embedded. */
  text: string;
  /** Symbol name when the chunk is a function/class definition. */
  symbolName?: string;
}

export interface EmbeddedChunk extends CodeChunk {
  vector: number[];
}

export interface SemanticHit {
  chunk: CodeChunk;
  score: number;
}
