export { chunkFile } from './chunking';
export { cosineSimilarity, topKChunks } from './similarity';
export {
  embedTexts,
  embedQuery,
  DEFAULT_EMBED_MODEL,
  type EmbedConfig,
  type EmbedTransport,
} from './embedder';
export {
  contentHash,
  loadStore,
  saveStore,
  emptyStore,
  allChunks,
  type SemanticStore,
} from './index-store';
export {
  semanticEnabled,
  buildOrUpdateIndex,
  searchIndex,
  semanticSearch,
  type IndexOptions,
} from './service';
export type { CodeChunk, EmbeddedChunk, SemanticHit } from './types';
