import { describe, it, expect } from 'vitest';
import {
  embedTexts,
  embedQuery,
  type EmbedTransport,
} from '@electron/modules/semantic-search/embedder';

const okTransport =
  (embeddings: number[][]): EmbedTransport =>
  async () => ({ ok: true, json: async () => ({ embeddings }) });

describe('embedTexts', () => {
  it('returns one vector per input', async () => {
    const vecs = await embedTexts(
      ['a', 'b'],
      {},
      okTransport([
        [1, 2],
        [3, 4],
      ])
    );
    expect(vecs).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it('sends model + input and the right url', async () => {
    let seenUrl = '';
    let seenBody = '';
    const transport: EmbedTransport = async (url, body) => {
      seenUrl = url;
      seenBody = body;
      return { ok: true, json: async () => ({ embeddings: [[1]] }) };
    };
    await embedTexts(
      ['x'],
      { baseUrl: 'http://host:11434/', model: 'nomic-embed-text' },
      transport
    );
    expect(seenUrl).toBe('http://host:11434/api/embed');
    expect(JSON.parse(seenBody)).toEqual({ model: 'nomic-embed-text', input: ['x'] });
  });

  it('returns [] for no input', async () => {
    expect(await embedTexts([], {}, okTransport([]))).toEqual([]);
  });

  it('returns null on a non-ok response', async () => {
    const transport: EmbedTransport = async () => ({ ok: false, json: async () => ({}) });
    expect(await embedTexts(['a'], {}, transport)).toBeNull();
  });

  it('returns null on a length/shape mismatch', async () => {
    expect(await embedTexts(['a', 'b'], {}, okTransport([[1, 2]]))).toBeNull(); // 2 in, 1 out
    expect(await embedTexts(['a'], {}, okTransport([[]]))).toBeNull(); // empty vector
  });

  it('returns null when the transport throws', async () => {
    const transport: EmbedTransport = async () => {
      throw new Error('connection refused');
    };
    expect(await embedTexts(['a'], {}, transport)).toBeNull();
  });
});

describe('embedQuery', () => {
  it('returns the single vector', async () => {
    expect(await embedQuery('q', {}, okTransport([[5, 6, 7]]))).toEqual([5, 6, 7]);
  });
  it('returns null on failure', async () => {
    const transport: EmbedTransport = async () => ({ ok: false, json: async () => ({}) });
    expect(await embedQuery('q', {}, transport)).toBeNull();
  });
});
