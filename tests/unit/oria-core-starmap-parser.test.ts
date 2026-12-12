import { describe, expect, it } from 'vitest';

import {
  oriaCoreStarmapGraphSchema,
  parseOriaCoreStarmapGraphPayload,
} from '../../electron/modules/oria-engine/starmap-graph';

const validGraph = {
  nodes: [
    {
      id: 'skill-1',
      label: 'Codex patterns',
      kind: 'skill',
      category: 'coding',
      useCount: 3,
      state: 'active',
      createdBy: 'agent',
      pinned: true,
      timestamp: 1_700_000_000,
    },
    {
      id: 'memory-1',
      label: 'Profile preference',
      kind: 'memory',
      memorySource: 'profile',
      category: 'memory',
      useCount: 0,
      state: 'active',
      createdBy: null,
      pinned: false,
      timestamp: null,
    },
  ],
  edges: [{ source: 'skill-1', target: 'memory-1' }],
  clusters: [{ category: 'coding', count: 1 }],
  memory: [{ source: 'profile', title: 'Keep answers concise', body: 'Use short replies.' }],
  stats: { density: 0.42 },
};

describe('OriaCoreStarmapGraph parser', () => {
  it('accepts a valid learning graph with optional decorations', () => {
    expect(oriaCoreStarmapGraphSchema.safeParse(validGraph).success).toBe(true);
    expect(parseOriaCoreStarmapGraphPayload(validGraph)).toEqual(validGraph);
  });

  it('rejects a malformed node kind fail-closed', () => {
    const bad = {
      ...validGraph,
      nodes: [{ ...validGraph.nodes[0]!, kind: 'unknown' }],
    };
    expect(() => parseOriaCoreStarmapGraphPayload(bad)).toThrow(/invalid learning graph/);
  });

  it('rejects edges with empty endpoints', () => {
    const bad = {
      ...validGraph,
      edges: [{ source: '', target: 'skill-1' }],
    };
    expect(() => parseOriaCoreStarmapGraphPayload(bad)).toThrow(/invalid learning graph/);
  });

  it('defaults an omitted graph section while preserving supplied sections', () => {
    const { edges, ...missing } = validGraph;
    void edges;
    expect(parseOriaCoreStarmapGraphPayload(missing)).toEqual({ ...validGraph, edges: [] });
  });
});
