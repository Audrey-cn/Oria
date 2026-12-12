/**
 * Text embedding via a local Ollama model (`nomic-embed-text`, 768-dim). Injectable
 * transport for tests; every failure path returns `null` so semantic search degrades
 * gracefully (no embeddings → fall back to lexical repo-map only).
 */

export interface EmbedConfig {
  baseUrl?: string;
  model?: string;
}

export interface EmbedResponse {
  ok: boolean;
  json: () => Promise<unknown>;
}
export type EmbedTransport = (url: string, body: string) => Promise<EmbedResponse>;

export const DEFAULT_EMBED_MODEL = 'nomic-embed-text';

function resolveUrl(baseUrl?: string): string {
  const base = (baseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '');
  return `${base}/api/embed`;
}

const defaultTransport: EmbedTransport = async (url, body) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  return { ok: res.ok, json: () => res.json() };
};

/**
 * Embed a batch of texts → one vector each (order preserved). Returns `null` on any
 * failure or a length/shape mismatch.
 */
export async function embedTexts(
  texts: readonly string[],
  config: EmbedConfig = {},
  transport: EmbedTransport = defaultTransport
): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  const url = resolveUrl(config.baseUrl);
  const body = JSON.stringify({ model: config.model || DEFAULT_EMBED_MODEL, input: texts });
  try {
    const res = await transport(url, body);
    if (!res.ok) return null;
    const data = (await res.json()) as { embeddings?: unknown };
    const embeddings = data.embeddings;
    if (
      !Array.isArray(embeddings) ||
      embeddings.length !== texts.length ||
      !embeddings.every((v) => Array.isArray(v) && v.length > 0)
    ) {
      return null;
    }
    return embeddings as number[][];
  } catch {
    return null;
  }
}

/** Embed a single query string → its vector, or null on failure. */
export async function embedQuery(
  text: string,
  config: EmbedConfig = {},
  transport: EmbedTransport = defaultTransport
): Promise<number[] | null> {
  const result = await embedTexts([text], config, transport);
  return result && result[0] ? result[0] : null;
}
