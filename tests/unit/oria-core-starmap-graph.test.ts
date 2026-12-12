import { describe, expect, it } from 'vitest';

import { parseOriaCoreStarmapGraphPayload } from '../../electron/modules/oria-engine/starmap-graph';

const validGraph = {
  nodes: [
    {
      id: 'alpha',
      label: 'Alpha',
      kind: 'skill',
      timestamp: 1_700_000_000,
      category: 'coding',
      useCount: 3,
      state: 'active',
      createdBy: 'agent',
      pinned: true,
    },
    {
      id: 'memory:profile:0',
      label: 'A remembered rule',
      kind: 'memory',
      memorySource: 'profile',
      timestamp: null,
      category: 'memory',
      useCount: 0,
      state: 'active',
      createdBy: 'memory',
      pinned: false,
    },
  ],
  edges: [{ source: 'alpha', target: 'memory:profile:0' }],
  clusters: [
    { category: 'coding', count: 1 },
    { category: 'memory', count: 1 },
  ],
  memory: [
    {
      source: 'profile',
      timestamp: 1_700_000_001,
      title: 'A remembered rule',
      body: 'Do not guess.',
    },
  ],
  stats: { learned_skills: 1, memory_nodes: 1 },
};

describe('parseOriaCoreStarmapGraphPayload', () => {
  it('parses a valid learning graph into typed records', () => {
    const graph = parseOriaCoreStarmapGraphPayload(validGraph);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]).toMatchObject({ id: 'alpha', kind: 'skill', pinned: true });
    expect(graph.nodes[1]).toMatchObject({ kind: 'memory', memorySource: 'profile' });
    expect(graph.edges).toEqual([{ source: 'alpha', target: 'memory:profile:0' }]);
    expect(graph.stats).toEqual({ learned_skills: 1, memory_nodes: 1 });
  });

  it('rejects a graph with a malformed node (fail-closed)', () => {
    const payload = {
      ...validGraph,
      nodes: [{ ...validGraph.nodes[0], useCount: 'many' }],
    };
    expect(() => parseOriaCoreStarmapGraphPayload(payload)).toThrow(/invalid learning graph/);
  });

  it('rejects undeclared fields on graph records', () => {
    const payload = {
      ...validGraph,
      nodes: [{ ...validGraph.nodes[0], unexpected: true }],
    };
    expect(() => parseOriaCoreStarmapGraphPayload(payload)).toThrow(/invalid learning graph/);
  });

  it('rejects an unknown top-level shape', () => {
    expect(() => parseOriaCoreStarmapGraphPayload({ nodes: [], unexpected: true })).toThrow(
      /invalid learning graph/
    );
  });
});
