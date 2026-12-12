/** Lightweight text tokenization + Jaccard similarity for memory dedup/retrieval. */

/**
 * Latin/digit words + CJK character **bigrams** as tokens. Single-char CJK tokens
 * over-match on high-frequency characters (的/我/用…); 2-gram shingles capture short
 * phrases far better for both dedup and retrieval. (Loose paraphrases still won't
 * fully overlap — that needs a semantic/LLM judge, a documented v1 limitation.)
 */
export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  for (const word of lower.match(/[a-z0-9]+/g) ?? []) tokens.push(word);
  for (const run of lower.match(/[一-鿿]+/g) ?? []) {
    if (run.length === 1) tokens.push(run);
    else for (let i = 0; i < run.length - 1; i += 1) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

/** Jaccard overlap of token sets, 0..1. */
export function jaccard(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersection = 0;
  for (const token of sa) if (sb.has(token)) intersection += 1;
  return intersection / (sa.size + sb.size - intersection);
}

/** Fraction of `memory`'s tokens that appear in `query` (directional overlap). */
export function overlapWithQuery(memoryText: string, queryTokens: ReadonlySet<string>): number {
  const tokens = new Set(tokenize(memoryText));
  if (tokens.size === 0 || queryTokens.size === 0) return 0;
  let hit = 0;
  for (const token of tokens) if (queryTokens.has(token)) hit += 1;
  return hit / tokens.size;
}
