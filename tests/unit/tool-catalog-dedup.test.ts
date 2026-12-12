import { describe, expect, it } from 'vitest';
import type { AgentTool } from '@oria/agent-core';
import {
  canonicalizeSchemaValue,
  deduplicateAndSortTools,
} from '../../electron/modules/tool-registry/tool-catalog';

function stubTool(name: string, inputSchema: AgentTool['inputSchema']): AgentTool {
  return {
    name,
    description: `Tool ${name}`,
    inputSchema,
    execute: async () => 'ok',
  };
}

describe('tool-catalog deterministic dedup & prefix canonicalization', () => {
  it('produces identical ASCII-sorted order and JSON schema bytes regardless of discovery order', () => {
    const a1 = stubTool('mcp_github_search', {
      type: 'object',
      required: ['query'],
      properties: {
        limit: { type: 'number' },
        query: { type: 'string' },
      },
    });
    const a2 = stubTool('read_file', {
      properties: { path: { type: 'string' }, offset: { type: 'number' } },
      type: 'object',
    });
    const a3 = stubTool('bash', { type: 'object', properties: { command: { type: 'string' } } });

    const first = deduplicateAndSortTools([a1, a2, a3]);
    const second = deduplicateAndSortTools([a3, a1, a2]);

    expect(first.tools.map((t) => t.name)).toEqual(['bash', 'mcp_github_search', 'read_file']);
    expect(second.tools.map((t) => t.name)).toEqual(['bash', 'mcp_github_search', 'read_file']);
    expect(JSON.stringify(first.tools.map((t) => t.inputSchema))).toBe(
      JSON.stringify(second.tools.map((t) => t.inputSchema))
    );
    expect(Object.keys(first.tools[1].inputSchema.properties ?? {})).toEqual(['limit', 'query']);
  });

  it('deduplicates repeated tool names and reports deduplicatedNames deterministically', () => {
    const first = stubTool('mcp_notes_get', { type: 'object', properties: {} });
    const dup = stubTool('mcp_notes_get', { type: 'object', properties: {} });
    const other = stubTool('grep_files', { type: 'object', properties: {} });

    const result = deduplicateAndSortTools([first, other, dup]);
    expect(result.tools.map((t) => t.name)).toEqual(['grep_files', 'mcp_notes_get']);
    expect(result.deduplicatedNames).toEqual(['mcp_notes_get']);
  });

  it('canonicalizeSchemaValue sorts nested object keys while preserving array order', () => {
    const normalized = canonicalizeSchemaValue({
      z: 1,
      a: { d: 4, b: [3, 1, 2] },
    });
    expect(Object.keys(normalized)).toEqual(['a', 'z']);
    expect(Object.keys(normalized.a)).toEqual(['b', 'd']);
    expect(normalized.a.b).toEqual([3, 1, 2]);
  });
});
