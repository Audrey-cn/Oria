import { describe, it, expect } from 'vitest';
import { parseOriaCoreStarmapGraphPayload } from '../../electron/modules/oria-engine/starmap-graph';

describe('parseOriaCoreStarmapGraphPayload', () => {
  it.each([
    null,
    undefined,
    { error: 'Gateway is warming up' },
    { ok: false, detail: 'Unavailable' },
    { detail: 'Service unavailable' },
    { success: false, message: 'Starting' },
  ])('returns an empty graph for an absent or non-graph error response: %j', (payload) => {
    expect(parseOriaCoreStarmapGraphPayload(payload)).toEqual({
      nodes: [],
      edges: [],
      clusters: [],
      memory: [],
      stats: {},
    });
  });

  it('accepts empty object and returns valid graph with empty arrays', () => {
    const result = parseOriaCoreStarmapGraphPayload({});
    expect(result).toEqual({
      nodes: [],
      edges: [],
      clusters: [],
      memory: [],
      stats: {},
    });
  });

  it('accepts partial payloads with minimal fields', () => {
    const result = parseOriaCoreStarmapGraphPayload({
      nodes: [],
      edges: [],
    });
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.clusters).toEqual([]);
    expect(result.memory).toEqual([]);
    expect(result.stats).toEqual({});
  });

  it('accepts complete valid payloads', () => {
    const payload = {
      nodes: [
        {
          id: 'memory-1',
          label: 'Test Memory',
          kind: 'memory' as const,
          category: 'test',
          useCount: 5,
          state: 'active',
          createdBy: 'user',
          pinned: false,
        },
      ],
      edges: [{ source: 'node-1', target: 'node-2' }],
      clusters: [{ category: 'test', count: 1 }],
      memory: [
        {
          source: 'memory' as const,
          title: 'Test',
          body: 'Body',
        },
      ],
      stats: { density: 0.5 },
    };
    const result = parseOriaCoreStarmapGraphPayload(payload);
    expect(result.nodes).toHaveLength(1);
    expect(result.edges).toHaveLength(1);
    expect(result.clusters).toHaveLength(1);
    expect(result.memory).toHaveLength(1);
  });

  it('rejects payloads with invalid node records', () => {
    expect(() =>
      parseOriaCoreStarmapGraphPayload({
        nodes: [{ id: '', label: 'Bad', kind: 'memory' }], // id cannot be empty
        edges: [],
      })
    ).toThrow();
  });

  it('rejects payloads with unknown fields in strict mode', () => {
    expect(() =>
      parseOriaCoreStarmapGraphPayload({
        nodes: [],
        edges: [],
        clusters: [],
        memory: [],
        stats: {},
        unknownField: 'should fail',
      })
    ).toThrow();
  });
});
